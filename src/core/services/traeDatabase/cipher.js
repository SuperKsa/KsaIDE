// SQLCipher 4 页读取器：页级 AES-256-CBC 解密 + WAL 已提交帧覆盖 + LRU 页缓存
// 页格式：page=4096、reserve=80（末 80 字节中前 16 字节为 IV、末 64 字节为 HMAC）；page1 前 16 字节为 salt
const fs = require('node:fs');
const crypto = require('node:crypto');

const pageSize = 4096;
const reserveSize = 80;
const saltSize = 16;
const ivSize = 16;
const usableSize = pageSize - reserveSize;
const sqliteHeader = Buffer.from('SQLite format 3\0', 'latin1');

// page1 HMAC-SHA512 校验：确认密钥属于当前数据库（启动时执行一次）
function verifyPage1(encKey, page1) {
  const salt = page1.subarray(0, saltSize);
  const macSalt = Buffer.from(salt.map((byte) => byte ^ 0x3a));
  const macKey = crypto.pbkdf2Sync(encKey, macSalt, 2, 32, 'sha512');
  const hmac = crypto.createHmac('sha512', macKey);
  hmac.update(page1.subarray(saltSize, pageSize - reserveSize + ivSize));
  const pageNumber = Buffer.alloc(4);
  pageNumber.writeUInt32LE(1, 0);
  hmac.update(pageNumber);
  return hmac.digest().equals(page1.subarray(pageSize - 64, pageSize));
}

// 单页解密：page1 保留前 16 字节 SQLite 文件头，密文从 salt 之后开始
function decryptPage(encKey, page, pgno) {
  const iv = page.subarray(pageSize - reserveSize, pageSize - reserveSize + ivSize);
  const decipher = crypto.createDecipheriv('aes-256-cbc', encKey, iv);
  decipher.setAutoPadding(false);
  const plain = Buffer.alloc(pageSize);
  if (pgno === 1) {
    const dec = Buffer.concat([decipher.update(page.subarray(saltSize, usableSize)), decipher.final()]);
    sqliteHeader.copy(plain, 0, 0, saltSize);
    dec.copy(plain, saltSize);
  } else {
    const dec = Buffer.concat([decipher.update(page.subarray(0, usableSize)), decipher.final()]);
    dec.copy(plain, 0);
  }
  return plain;
}

// WAL 校验和：两个 32 位累加器，magic 0x377f0682 小端 / 0x377f0683 大端
function walChecksum(buf, s0, s1, bigEndian) {
  let sum0 = s0;
  let sum1 = s1;
  for (let i = 0; i + 8 <= buf.length; i += 8) {
    const x0 = bigEndian ? buf.readUInt32BE(i) : buf.readUInt32LE(i);
    const x1 = bigEndian ? buf.readUInt32BE(i + 4) : buf.readUInt32LE(i + 4);
    sum0 = (sum0 + x0 + sum1) >>> 0;
    sum1 = (sum1 + x1 + sum0) >>> 0;
  }
  return [sum0, sum1];
}

// 解析 WAL 文件：校验头与逐帧 checksum，只收集已提交（dbSize > 0 收口）的最新页偏移
function parseWalFrames(wal, walPath) {
  const frames = new Map();
  if (!wal || wal.length < 32) return { frames, wal };
  const magic = wal.readUInt32BE(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return { frames, wal };
  const bigEndian = magic === 0x377f0683;
  const walPageSize = wal.readUInt32BE(8);
  const headerSalt = wal.subarray(16, 24);
  const [hc0, hc1] = walChecksum(wal.subarray(0, 24), 0, 0, bigEndian);
  if (hc0 !== wal.readUInt32BE(24) || hc1 !== wal.readUInt32BE(28)) return { frames, wal };
  let s0 = hc0;
  let s1 = hc1;
  let pending = new Map();
  let committed = new Map();
  let offset = 32;
  while (offset + 24 + walPageSize <= wal.length) {
    const header = wal.subarray(offset, offset + 24);
    if (!header.subarray(8, 16).equals(headerSalt)) break; // 旧代 salt，停止
    const pgno = header.readUInt32BE(0);
    const dbSize = header.readUInt32BE(4);
    const framePage = wal.subarray(offset + 24, offset + 24 + walPageSize);
    const [c0, c1] = walChecksum(Buffer.concat([header.subarray(0, 8), framePage]), s0, s1, bigEndian);
    if (c0 !== header.readUInt32BE(16) || c1 !== header.readUInt32BE(20)) break;
    s0 = c0;
    s1 = c1;
    pending.set(pgno, offset + 24);
    if (dbSize > 0) {
      committed = new Map(pending);
      frames.clear();
      for (const [pageNo, pageOffset] of committed) frames.set(pageNo, pageOffset);
    }
    offset += 24 + walPageSize;
  }
  return { frames, wal };
}

// 只读打开数据库：按需取页（主库文件 or WAL 已提交帧），LRU 缓存最近页
function openTraeDb({ dbPath, encKeyHex }) {
  const encKey = Buffer.from(encKeyHex, 'hex');
  const fd = fs.openSync(dbPath, 'r');
  const page1 = Buffer.alloc(pageSize);
  fs.readSync(fd, page1, 0, pageSize, 0);
  if (!verifyPage1(encKey, page1)) {
    fs.closeSync(fd);
    throw new Error('Trae 数据库密钥校验失败：密钥与本机 database.db 不匹配');
  }

  let mainSize = fs.statSync(dbPath).size;
  let walSignature = '';
  let walBuffer = null;
  let walFrames = new Map();
  const cache = new Map();
  const cacheLimit = 4096; // 约 16MB 解密页缓存

  // 库文件或 WAL 变化时重读 WAL（Trae 运行中持续追加）
  const refreshSources = () => {
    const stat = fs.statSync(dbPath);
    mainSize = stat.size;
    const walPath = `${dbPath}-wal`;
    let walStat = null;
    try { walStat = fs.statSync(walPath); } catch { walStat = null; }
    const signature = `${stat.size}:${stat.mtimeMs}:${walStat ? `${walStat.size}:${walStat.mtimeMs}` : '0'}`;
    if (signature === walSignature) return;
    walSignature = signature;
    if (!walStat) {
      walBuffer = null;
      walFrames = new Map();
      return;
    }
    const wal = fs.readFileSync(walPath);
    const parsed = parseWalFrames(wal, walPath);
    walBuffer = parsed.wal;
    walFrames = parsed.frames;
    cache.clear(); // 页内容可能被 WAL 覆盖，简单整体失效
  };

  // 打开时刷新一次源信息（WAL 已提交帧覆盖）；读取过程中不再逐页 stat（页数可达数千，逐页 stat 会把读取拖慢到秒级）
  refreshSources();

  const readPage = (pgno) => {
    const cached = cache.get(pgno);
    if (cached) {
      cache.delete(pgno);
      cache.set(pgno, cached);
      return cached;
    }
    let encPage;
    const walOffset = walFrames.get(pgno);
    if (walOffset !== undefined && walBuffer) {
      encPage = walBuffer.subarray(walOffset, walOffset + pageSize);
    } else {
      encPage = Buffer.alloc(pageSize);
      fs.readSync(fd, encPage, 0, pageSize, (pgno - 1) * pageSize);
    }
    const plain = decryptPage(encKey, encPage, pgno);
    cache.set(pgno, plain);
    if (cache.size > cacheLimit) cache.delete(cache.keys().next().value);
    return plain;
  };

  return {
    pageSize,
    usableSize,
    dbPath,
    readPage,
    refresh: () => refreshSources(),
    totalPages: () => {
      refreshSources();
      return Math.floor(mainSize / pageSize);
    },
    signature: () => {
      refreshSources();
      return walSignature;
    },
    close: () => fs.closeSync(fd),
  };
}

module.exports = { openTraeDb, verifyPage1, decryptPage, parseWalFrames, pageSize, usableSize, reserveSize };
