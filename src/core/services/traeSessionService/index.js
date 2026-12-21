// Trae 会话数据加载服务：直接读取本次会话的数据文件（session_memory_<sessionId>.jsonl），
// 把每轮「意图 / 动作 / 结果 / 学到」映射为讨论消息，经 discussionHub 公共出入函数落库展示。
// 数据文件位置：~/.trae-cn/memory/projects/<项目>/<YYYYMMDD>/session_memory_<sessionId>.jsonl
// （可用 TRAE_SESSION_ID / TRAE_MEMORY_ROOT / TRAE_SESSION_FILE 覆盖，便于换会话或白盒验证）
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

function createTraeSessionService({ discussionHub }) {
  const sessionId = process.env.TRAE_SESSION_ID || '6b28a4f850dfa003fe476544';
  const memoryRoot = process.env.TRAE_MEMORY_ROOT || path.join(os.homedir(), '.trae-cn', 'memory', 'projects');

  // 会话数据文件定位：显式文件路径优先，否则在项目记忆目录下按天收集 session_memory_<id>.jsonl
  const resolveFiles = () => {
    const explicit = process.env.TRAE_SESSION_FILE;
    if (explicit) return explicit.split(',').map((item) => item.trim()).filter((item) => fs.existsSync(item));
    if (!fs.existsSync(memoryRoot)) return [];
    const found = [];
    for (const project of fs.readdirSync(memoryRoot, { withFileTypes: true })) {
      if (!project.isDirectory()) continue;
      const projectDir = path.join(memoryRoot, project.name);
      for (const day of fs.readdirSync(projectDir, { withFileTypes: true })) {
        if (!day.isDirectory()) continue;
        const file = path.join(projectDir, day.name, `session_memory_${sessionId}.jsonl`);
        if (fs.existsSync(file)) found.push({ day: day.name, file });
      }
    }
    return found.sort((a, b) => a.day.localeCompare(b.day)).map((item) => item.file);
  };

  // "2026-12-21 12:23:09" → 本地时间戳（毫秒）
  const parseTime = (text) => {
    const [date, time] = String(text || '').split(' ');
    const ts = new Date(`${date}T${time}`).getTime();
    return Number.isFinite(ts) ? ts : Date.now();
  };

  // 读全部轮次：按 ts 升序，message_id 去重（跨天文件可能有重叠）
  const readTurns = () => {
    const files = resolveFiles();
    const seen = new Set();
    const turns = [];
    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim());
      for (const line of lines) {
        let entry;
        try { entry = JSON.parse(line); } catch { continue; } // 数据文件是外部边界：坏行跳过
        if (!entry || !entry.intent) continue;
        const key = entry.message_id || `${entry.message_summary_time}|${entry.intent}`;
        if (seen.has(key)) continue;
        seen.add(key);
        turns.push({ ...entry, ts: parseTime(entry.message_summary_time), file });
      }
    }
    turns.sort((a, b) => a.ts - b.ts);
    return { files, turns };
  };

  // 动作文本 → 步骤类别（决定对话流步骤图标），表驱动
  const kindPatterns = [
    { kind: 'search', pattern: /检索|分析|扫描|调研|排查|查看|读取|统计|核对|对比|搜索/ },
    { kind: 'edit', pattern: /编辑|修改|写入|实现|新增|修复|重构|补充|更新|创建|编写/ },
    { kind: 'command', pattern: /执行|运行|命令|构建|打包|启动|安装|克隆|部署|提交/ },
    { kind: 'verify', pattern: /验收|验证|测试|自检|回归|检查/ },
  ];
  const kindLabels = { think: '思考', search: '检索', edit: '编辑', command: '执行', verify: '验证' };
  const actionKind = (text) => (kindPatterns.find((item) => item.pattern.test(text)) || { kind: 'think' }).kind;

  // 每轮映射为：用户气泡（意图）→ 步骤行（每个动作）→ AI 块（结果 + 学到）
  const buildMessages = (turns) => {
    const messages = [];
    turns.forEach((turn) => {
      const base = turn.ts;
      const turnId = turn.message_id || null;
      messages.push({
        role: 'user',
        speaker: null,
        content: String(turn.intent || ''),
        ts: base - 3000,
        meta: { imported: true, source: 'traeSession', turnId },
      });
      (turn.actions || []).forEach((action, index) => {
        const kind = actionKind(action);
        messages.push({
          role: 'agent',
          speaker: 'core',
          content: `${kindLabels[kind]} · ${action}`,
          ts: base - 2000 + index,
          meta: { stepKind: kind, status: 'done', imported: true, source: 'traeSession', turnId },
        });
      });
      const learned = (turn.learned || []).filter(Boolean).map((item) => `• ${item}`).join('\n');
      messages.push({
        role: 'agent',
        speaker: '会话记忆',
        content: `结果：${turn.outcome || '—'}${learned ? `\n\n学到：\n${learned}` : ''}`,
        ts: base + 500,
        meta: { imported: true, source: 'traeSession', turnId },
      });
    });
    return messages;
  };

  // 同步数据文件到讨论室：同一份文件内容（hash 一致）不重写；有新增轮次则重建该讨论消息
  const sync = (cb) => {
    const { files, turns } = readTurns();
    if (!turns.length) return cb({ skipped: true, turns: 0, files, discussion: null });
    const hash = crypto.createHash('sha1')
      .update(JSON.stringify(turns.map((turn) => [turn.message_id, turn.message_summary_time])))
      .digest('hex');
    return discussionHub.syncImportedDiscussion({
      source: 'traeSession',
      title: `Trae 会话 · ${sessionId.slice(0, 8)}`,
      summary: `加载自 ${files.length} 个会话数据文件（session ${sessionId}）`,
      hash,
      files,
      turns: turns.length,
      messages: buildMessages(turns),
    }, (result) => cb({ ...result, files }));
  };

  return { sessionId, resolveFiles, readTurns, sync };
}

module.exports = { createTraeSessionService };
