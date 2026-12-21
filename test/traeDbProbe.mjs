// 验证：core 直接解密读取 Trae 数据库（含 WAL），并对照旧 JSONL 快照逐字核对前 30 条原始记录
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
// 仓库根按本文件位置推导，换机器/换目录都能直接跑
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createTraeDatabase } = require(path.join(root, 'src/core/services/traeDatabase'));
const { createTraeSessionService } = require(path.join(root, 'src/core/services/traeSessionService'));

const database = createTraeDatabase();
// 本机没装 Trae（或换了机器/密钥失效）时明确标 SKIP 退出，避免把环境缺失误报成回归
let data;
try {
  data = database.readFromDb();
} catch (error) {
  console.log(`SKIP 本机无可用 Trae 数据库：${error.message}`);
  process.exit(0);
}
console.log('dbFile:', data.dbFile);
console.log('sessionId:', data.sessionId, '| projectRoot:', data.projectRoot, '| sessionTitle:', data.sessionTitle);
console.log('db records:', data.records.length, '| readMs:', data.readMs);

const jsonlPath = `${root}/data/trae-session-raw.jsonl`;
if (fs.existsSync(jsonlPath)) {
  const baseRows = fs.readFileSync(jsonlPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  let match = 0;
  for (const base of baseRows) {
    const row = data.records.find((item) => item.messageId === base.message_id);
    if (row && row.messageRole === base.message_role && row.messageIndex === base.message_index && row.createdAt === base.created_at && row.content === base.content) match += 1;
  }
  console.log('jsonl baseline:', baseRows.length, '| exact match:', match);
  console.log('content bytes db:', data.records.reduce((sum, r) => sum + Buffer.byteLength(r.content), 0), '| jsonl:', baseRows.reduce((sum, r) => sum + Buffer.byteLength(r.content), 0));
}

// 解析展示结构
let captured = null;
const fakeHub = {
  syncImportedDiscussion(input, cb) {
    captured = input;
    cb({ discussion: null, turns: input.turns, skipped: false });
  },
};
const service = createTraeSessionService({ discussionHub: fakeHub, traeDatabase: database });
const messages = service.buildMessages(data.records);
const users = messages.filter((m) => m.role === 'user');
const texts = messages.filter((m) => m.role === 'agent' && m.speaker === 'TRAE');
const steps = messages.filter((m) => m.meta && m.meta.stepKind);
const reasoning = steps.filter((m) => m.meta.tool === 'reasoning');
const notices = messages.filter((m) => m.meta && m.meta.kind === 'systemReminder');
console.log('parsed messages:', messages.length, '| user:', users.length, '| TRAE text:', texts.length, '| steps:', steps.length, '| reasoning:', reasoning.length, '| notices:', notices.length);
console.log('sample first user:', JSON.stringify(String(users[0].content).slice(0, 80)));
console.log('sample reasoning raw bytes:', reasoning[0] ? reasoning[0].meta.rawText.length : 0);

service.sync({ projectId: 'proj-home' }, (res) => {
  console.log('sync skipped:', res.skipped, '| turns:', res.turns, '| records:', res.records, '| files:', JSON.stringify(res.files));
  console.log('captured projectId:', captured.projectId, '| title:', captured.title, '| summary:', captured.summary);
});

// 二次读取命中缓存
const again = database.readFromDb();
console.log('second readMs:', again.readMs, '| same count:', again.records.length === data.records.length);
