// Trae 原始数据库直读服务：直接解密读取 %APPDATA%\Trae CN\ModularData\ai-agent\database.db（含 WAL）
// 产出会话的原始 chat_message 记录（用户原文来自 chat_message_general，助手原文来自 chat_message_task），不做任何改写
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openTraeDb } = require('./cipher');
const { createSqliteReader } = require('./sqliteReader');
const { traeDb } = require('./traeKey');

// 数据库默认路径（TRAE_DB_FILE 可覆盖）：Windows 下取 %APPDATA%\Trae CN\ModularData\ai-agent\database.db
function resolveDbFile() {
  if (process.env.TRAE_DB_FILE) return process.env.TRAE_DB_FILE;
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Trae CN', 'ModularData', 'ai-agent', 'database.db');
}

// 库文件 + WAL 的轻量指纹：任一变化即重读记录
function sourceSignature(dbFile) {
  const stat = fs.statSync(dbFile);
  let walPart = '0';
  try {
    const walStat = fs.statSync(`${dbFile}-wal`);
    walPart = `${walStat.size}:${walStat.mtimeMs}`;
  } catch { walPart = '0'; }
  return `${stat.size}:${stat.mtimeMs}:${walPart}`;
}

// 索引定位：取表上以指定列作为首列的索引（值数组首个元素即该列，末元素为 rowid）
function pickIndex(schema, tableName, columnName) {
  const pattern = new RegExp(`\\(\\s*["\`]?${columnName}["\`]?\\b`);
  return schema.indexes.find((index) => index.tblName === tableName && index.sql && pattern.test(index.sql)) || null;
}

// 按列值集合找 rowid：返回 Map<列值, rowid[]>（非唯一索引一个值可命多行）
// 优先索引全扫（快且小），无索引时退回表扫描
function collectRowidsByColumn(schema, reader, tableName, columnName, wantedSet) {
  const map = new Map();
  const push = (value, rowid) => {
    if (!wantedSet.has(value)) return;
    const list = map.get(value) || [];
    list.push(rowid);
    map.set(value, list);
  };
  const index = pickIndex(schema, tableName, columnName);
  if (index) {
    reader.scanIndex(index.rootPage, (values) => push(values[0], values[values.length - 1]));
    return map;
  }
  const table = schema.tables.get(tableName);
  const columnIndex = table.columns.indexOf(columnName);
  reader.scanTable(table.rootPage, ({ rowid, values }) => push(values[columnIndex], rowid));
  return map;
}

// 读取表内若干 rowid 的指定列：返回 列值id → 单元格内容（唯一索引每条只取首行）
function readColumnValues(schema, reader, tableName, columnName, idToRowids) {
  const table = schema.tables.get(tableName);
  const columnIndex = table.columns.indexOf(columnName);
  const result = new Map();
  for (const [id, rowids] of idToRowids) {
    const row = reader.findTableRow(table.rootPage, rowids[0]);
    if (row) result.set(id, row.values[columnIndex]);
  }
  return result;
}

function createTraeDatabase({ sessionId = process.env.TRAE_SESSION_ID || traeDb.sessionId } = {}) {
  const dbFile = resolveDbFile();
  let cache = null; // { signature, payload }

  const readFromDb = () => {
    const signature = sourceSignature(dbFile);
    if (cache && cache.signature === signature) return { ...cache.payload, signature };
    const startedAt = Date.now();
    const db = openTraeDb({ dbPath: dbFile, encKeyHex: traeDb.encKeyHex });
    try {
      const reader = createSqliteReader(db);
      const schema = reader.loadSchema();

      // 1) 会话消息元信息：优先走 session_id 索引，再按 rowid 精确取行
      const chatTable = schema.tables.get('chat_message');
      const rowidMap = collectRowidsByColumn(schema, reader, 'chat_message', 'session_id', new Set([sessionId]));
      const metaRows = [];
      const sessionRowids = (rowidMap.get(sessionId) || []);
      for (const rowid of sessionRowids) {
        const row = reader.findTableRow(chatTable.rootPage, rowid);
        if (!row) continue;
        const cell = (name) => row.values[chatTable.columns.indexOf(name)];
        metaRows.push({
          messageId: cell('message_id'),
          messageType: cell('message_type'),
          messageRole: cell('message_role'),
          messageIndex: Number(cell('message_index')) || 0,
          createdAt: Number(cell('created_at')) || 0,
        });
      }
      metaRows.sort((a, b) => a.messageIndex - b.messageIndex);

      // 2) 正文：用户消息取 chat_message_general.content，助手消息取 chat_message_task.content
      const userIds = new Set(metaRows.filter((row) => row.messageRole === 'user').map((row) => row.messageId));
      const taskIds = new Set(metaRows.filter((row) => row.messageRole !== 'user').map((row) => row.messageId));
      const userRowids = userIds.size ? collectRowidsByColumn(schema, reader, 'chat_message_general', 'message_id', userIds) : new Map();
      const taskRowids = taskIds.size ? collectRowidsByColumn(schema, reader, 'chat_message_task', 'message_id', taskIds) : new Map();
      const userContents = userIds.size ? readColumnValues(schema, reader, 'chat_message_general', 'content', userRowids) : new Map();
      const taskContents = taskIds.size ? readColumnValues(schema, reader, 'chat_message_task', 'content', taskRowids) : new Map();

      const records = metaRows.map((meta) => ({
        messageId: meta.messageId,
        messageType: meta.messageType,
        messageRole: meta.messageRole,
        messageIndex: meta.messageIndex,
        createdAt: meta.createdAt,
        content: String((meta.messageRole === 'user' ? userContents.get(meta.messageId) : taskContents.get(meta.messageId)) || ''),
      }));

      // 3) 会话所属工作区（用于把导入讨论绑定到对应项目）
      let projectRoot = '';
      let sessionTitle = '';
      const sessionTable = schema.tables.get('chat_session');
      if (sessionTable) {
        let projectId = '';
        reader.scanTable(sessionTable.rootPage, ({ values }) => {
          const cell = (name) => values[sessionTable.columns.indexOf(name)];
          if (cell('session_id') !== sessionId) return;
          projectId = cell('project_id') || '';
          sessionTitle = cell('session_title') || '';
        });
        const projectTable = schema.tables.get('project');
        if (projectId && projectTable) {
          reader.scanTable(projectTable.rootPage, ({ values }) => {
            const cell = (name) => values[projectTable.columns.indexOf(name)];
            if (cell('project_id') === projectId) projectRoot = cell('absolute_path') || '';
          });
        }
      }

      const payload = {
        dbFile,
        sessionId,
        projectRoot,
        sessionTitle,
        records,
        readMs: Date.now() - startedAt,
      };
      cache = { signature, payload };
      return { ...payload, signature };
    } finally {
      db.close();
    }
  };

  const readRecords = () => readFromDb().records;

  // 轻量描述（白盒 API 用）：不返回大段 content，只给元信息与字节数
  const describe = () => {
    const data = readFromDb();
    return {
      dbFile: data.dbFile,
      sessionId: data.sessionId,
      projectRoot: data.projectRoot,
      sessionTitle: data.sessionTitle,
      recordCount: data.records.length,
      readMs: data.readMs,
      records: data.records.map((rec) => ({
        messageId: rec.messageId,
        messageRole: rec.messageRole,
        messageIndex: rec.messageIndex,
        createdAt: rec.createdAt,
        contentBytes: Buffer.byteLength(rec.content),
      })),
    };
  };

  return { dbFile, sessionId, readRecords, readFromDb, describe };
}

module.exports = { createTraeDatabase, resolveDbFile };
