// 最小 SQLite 只读解析器（配合 cipher.js 的解密页）：解析 sqlite_master、遍历表/索引 B 树、解码记录与 overflow 页
// 只覆盖读取本场景所需：架构解析、全表扫描、按 rowid 定位、索引查找

// SQLite varint：前 8 字节 7 位一组，第 9 字节 8 位全用（数值范围在本场景远小于 2^53，直接 Number）
function readVarint(buf, offset) {
  let result = 0;
  for (let i = 0; i < 8; i += 1) {
    const byte = buf[offset + i];
    result = result * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return { value: result, next: offset + i + 1 };
  }
  result = result * 256 + buf[offset + 8];
  return { value: result, next: offset + 9 };
}

// 记录头解码：serial type 表展开为值数组（整数 / 浮点 / 文本 / 二进制）
function decodeRecord(payload) {
  const headerSize = readVarint(payload, 0);
  const types = [];
  let pos = headerSize.next;
  while (pos < headerSize.value) {
    const item = readVarint(payload, pos);
    types.push(item.value);
    pos = item.next;
  }
  let dataPos = headerSize.value;
  const values = types.map((type) => {
    if (type === 0) return null;
    if (type >= 1 && type <= 6) {
      const sizes = [0, 1, 2, 3, 4, 6, 8];
      const size = sizes[type];
      let value;
      if (size === 1) value = payload.readInt8(dataPos);
      else if (size === 2) value = payload.readInt16BE(dataPos);
      else if (size === 3) value = ((payload[dataPos] << 16) | (payload[dataPos + 1] << 8) | payload[dataPos + 2]) << 8 >> 8;
      else if (size === 4) value = payload.readInt32BE(dataPos);
      else if (size === 6) {
        const high = payload.readUInt16BE(dataPos);
        const low = payload.readUInt32BE(dataPos + 2);
        value = high * 4294967296 + low;
        if (value >= 140737488355328) value -= 281474976710656; // 48 位有符号回正
      } else {
        value = Number(payload.readBigInt64BE(dataPos));
      }
      dataPos += size;
      return value;
    }
    if (type === 7) {
      const value = payload.readDoubleBE(dataPos);
      dataPos += 8;
      return value;
    }
    if (type === 8) return 0;
    if (type === 9) return 1;
    if (type === 10 || type === 11) return null;
    if (type >= 12 && type % 2 === 0) {
      const size = (type - 12) / 2;
      const value = payload.subarray(dataPos, dataPos + size);
      dataPos += size;
      return value;
    }
    const size = (type - 13) / 2;
    const value = payload.subarray(dataPos, dataPos + size).toString('utf8');
    dataPos += size;
    return value;
  });
  return values;
}

// CREATE TABLE 语句 → 列名数组（跳过约束子句，去引号取首词）
function parseColumns(sql) {
  const open = String(sql).indexOf('(');
  if (open < 0) return [];
  const columns = [];
  let depth = 0;
  let current = '';
  const parts = [];
  for (let i = open + 1; i < sql.length; i += 1) {
    const char = sql[i];
    if (char === '(') depth += 1;
    if (char === ')') {
      if (depth === 0) break;
      depth -= 1;
    }
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  const constraintHeads = ['primary', 'unique', 'check', 'foreign', 'constraint'];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const head = trimmed.split(/\s+/)[0];
    const bare = head.replace(/^["'`\[]|["'`\]]$/g, '');
    if (constraintHeads.includes(bare.toLowerCase())) continue;
    columns.push(bare);
  }
  return columns;
}

function createSqliteReader(db) {
  const U = db.usableSize;

  // 单元格本地载荷长度 + overflow 页拼接（table leaf / index leaf 两种 X、M 公式）
  const assemblePayload = (page, payloadOffset, payloadSize, isTableLeaf) => {
    const X = isTableLeaf ? U - 35 : Math.floor(((U - 12) * 64) / 255) - 23;
    let local = payloadSize;
    if (payloadSize > X) {
      const M = Math.floor(((U - 12) * 32) / 255) - 23;
      const K = M + ((payloadSize - M) % (U - 4));
      local = K <= X ? K : M;
    }
    const parts = [page.subarray(payloadOffset, payloadOffset + local)];
    let remaining = payloadSize - local;
    if (remaining > 0) {
      let nextPage = page.readUInt32BE(payloadOffset + local);
      while (remaining > 0 && nextPage) {
        const overflow = db.readPage(nextPage);
        const take = Math.min(remaining, U - 4);
        parts.push(overflow.subarray(4, 4 + take));
        remaining -= take;
        nextPage = overflow.readUInt32BE(0);
      }
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  };

  const pageInfo = (page, pgno) => {
    const base = pgno === 1 ? 100 : 0;
    const type = page[base];
    const cellCount = page.readUInt16BE(base + 3);
    const interior = type === 0x05 || type === 0x02;
    const pointersBase = base + (interior ? 12 : 8);
    return {
      type,
      interior,
      cellCount,
      rightChild: interior ? page.readUInt32BE(base + 8) : 0,
      pointersBase,
    };
  };

  // 表 B 树全表扫描：按 rowid 顺序访问记录 { rowid, values }
  const scanTable = (rootPage, visit) => {
    const walk = (pgno) => {
      const page = db.readPage(pgno);
      const info = pageInfo(page, pgno);
      for (let i = 0; i < info.cellCount; i += 1) {
        const cellOffset = page.readUInt16BE(info.pointersBase + i * 2);
        if (info.type === 0x05) {
          walk(page.readUInt32BE(cellOffset));
          continue;
        }
        if (info.type !== 0x0d) continue;
        const sizeRead = readVarint(page, cellOffset);
        const rowidRead = readVarint(page, sizeRead.next);
        const payload = assemblePayload(page, rowidRead.next, sizeRead.value, true);
        visit({ rowid: rowidRead.value, values: decodeRecord(payload) });
      }
      if (info.interior) walk(info.rightChild);
    };
    walk(rootPage);
  };

  // 按 rowid 精确定位表记录（内部页按分隔 key 二分下降，叶页线性匹配 rowid）
  const findTableRow = (rootPage, targetRowid) => {
    let pgno = rootPage;
    while (pgno) {
      const page = db.readPage(pgno);
      const info = pageInfo(page, pgno);
      if (info.type === 0x0d) {
        for (let i = 0; i < info.cellCount; i += 1) {
          const cellOffset = page.readUInt16BE(info.pointersBase + i * 2);
          const sizeRead = readVarint(page, cellOffset);
          const rowidRead = readVarint(page, sizeRead.next);
          if (rowidRead.value === targetRowid) {
            const payload = assemblePayload(page, rowidRead.next, sizeRead.value, true);
            return { rowid: rowidRead.value, values: decodeRecord(payload) };
          }
          if (rowidRead.value > targetRowid) return null;
        }
        return null;
      }
      let child = info.rightChild;
      let low = 0;
      let high = info.cellCount - 1;
      let found = -1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        const cellOffset = page.readUInt16BE(info.pointersBase + mid * 2);
        const key = readVarint(page, cellOffset + 4).value;
        if (key >= targetRowid) {
          found = mid;
          high = mid - 1;
        } else {
          low = mid + 1;
        }
      }
      if (found >= 0) {
        child = page.readUInt32BE(page.readUInt16BE(info.pointersBase + found * 2));
      }
      pgno = child;
    }
    return null;
  };

  // 索引 B 树遍历：只扫叶页，产出每条索引记录的列值（末尾为 rowid）
  const scanIndex = (rootPage, visit) => {
    const walk = (pgno) => {
      const page = db.readPage(pgno);
      const info = pageInfo(page, pgno);
      for (let i = 0; i < info.cellCount; i += 1) {
        const cellOffset = page.readUInt16BE(info.pointersBase + i * 2);
        if (info.type === 0x02) {
          walk(page.readUInt32BE(cellOffset));
          continue;
        }
        if (info.type !== 0x0a) continue;
        const sizeRead = readVarint(page, cellOffset);
        const payload = assemblePayload(page, sizeRead.next, sizeRead.value, false);
        visit(decodeRecord(payload));
      }
      if (info.interior) walk(info.rightChild);
    };
    walk(rootPage);
  };

  // 读取 sqlite_master（表根页 = page 1）
  const loadSchema = () => {
    const tables = new Map();
    const indexes = [];
    scanTable(1, ({ values }) => {
      const [type, name, tblName, rootPage, sql] = values;
      if (type === 'table') {
        tables.set(name, { name, rootPage, columns: parseColumns(sql), sql });
      } else if (type === 'index' && rootPage) {
        indexes.push({ name, tblName, rootPage, sql });
      }
    });
    return { tables, indexes };
  };

  return { scanTable, findTableRow, scanIndex, loadSchema, decodeRecord };
}

module.exports = { createSqliteReader, decodeRecord, readVarint, parseColumns };
