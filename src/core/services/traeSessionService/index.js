// Trae 会话原始数据加载服务：直接读取本会话的原始消息文件 trae-session-raw.jsonl
// 数据来源：Trae CN 本地数据库（SQLCipher 解密）的 chat_message + chat_message_general / chat_message_task，
// 原样导出（每行一条 chat_message：message_id / message_role / message_index / created_at / content 原文）。
// 本服务只做「解析原始结构 → 对话消息」的映射，不做任何改写/摘要：
//   - 用户消息：content 为 JSON 块数组 [{ type:'text', text_content }]，原文直出；系统自动注入的 <system-reminder> 标为通知行
//   - 助手消息：content 为 { task_id, messages:[plan_item...] }，按原始顺序展开：
//       thought（助手可见文本）→ 原文文本块
//       tool_call_info（Shell/Read/Edit/Write/Grep/...）→ 步骤行
//       finish → params.summary（助手最终答复）→ 原文文本块
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function createTraeSessionService({ discussionHub }) {
  const sessionId = process.env.TRAE_SESSION_ID || '6b28a4f850dfa003fe476544';
  const appRoot = path.resolve(__dirname, '..', '..', '..', '..'); // services/traeSessionService → solo-studio
  const dataDir = process.env.SOLO_DATA_DIR || path.join(appRoot, 'data');

  // 原始数据文件定位：显式环境变量 → 数据目录 → 项目 data 目录兜底
  const resolveFile = () => {
    const candidates = [
      process.env.TRAE_SESSION_RAW_FILE,
      path.join(dataDir, 'trae-session-raw.jsonl'),
      path.join(appRoot, 'data', 'trae-session-raw.jsonl'),
    ].filter(Boolean);
    return candidates.find((file) => fs.existsSync(file)) || null;
  };

  // 读原始 JSONL：每行一条 chat_message 原始记录（content 为数据库原文）
  const readRecords = () => {
    const file = resolveFile();
    if (!file) return { file: null, records: [] };
    const records = [];
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim());
    for (const line of lines) {
      let row;
      try { row = JSON.parse(line); } catch { continue; } // 外部数据文件边界：坏行跳过
      if (!row || !row.message_id) continue;
      records.push({
        messageId: row.message_id,
        messageRole: row.message_role || '',
        messageIndex: Number(row.message_index) || 0,
        createdAt: Number(row.created_at) || 0,
        content: typeof row.content === 'string' ? row.content : '',
        raw: row,
      });
    }
    records.sort((a, b) => a.messageIndex - b.messageIndex);
    return { file, records };
  };

  // 用户消息 content：JSON 文本块数组，拼接 text_content 原文
  const userText = (content) => {
    let blocks;
    try { blocks = JSON.parse(content); } catch { return String(content || '').trim(); }
    if (!Array.isArray(blocks)) return String(content || '').trim();
    return blocks
      .map((block) => (block && (block.text_content || block.text)) || '')
      .join('')
      .trim();
  };

  const isSystemReminder = (text) => text.trimStart().startsWith('<system-reminder>');

  // 工具调用 → 对话步骤行（按原始 tool 名 + 参数提炼展示字段，表驱动）
  const clip = (text) => String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim().slice(0, 500);
  const toolSpecs = {
    Shell: (p) => ({ kind: 'command', title: '执行命令', detail: p.command || p.description }),
    StopCommand: (p) => ({ kind: 'command', title: '停止命令', detail: p.command_id }),
    Read: (p) => ({ kind: 'search', title: '读取文件', detail: `${p.file_path || ''}${p.limit ? ` (前 ${p.limit} 行)` : ''}` }),
    Grep: (p) => ({ kind: 'search', title: '检索代码', detail: `${p.pattern || ''}${p.path ? ` @ ${p.path}` : ''}` }),
    Glob: (p) => ({ kind: 'search', title: '查找文件', detail: `${p.pattern || ''}${p.path ? ` @ ${p.path}` : ''}` }),
    Write: (p) => ({ kind: 'edit', title: '写入文件', detail: p.file_path }),
    Edit: (p) => ({ kind: 'edit', title: '编辑文件', detail: p.file_path }),
    DeleteFile: (p) => ({ kind: 'edit', title: '删除文件', detail: (p.file_paths || []).join(', ') }),
    Task: (p) => ({ kind: 'think', title: '子代理', detail: p.description || p.subagent_type || '委派子任务' }),
    WebSearch: (p) => ({ kind: 'search', title: '网络搜索', detail: p.query }),
    TodoWrite: (p) => ({ kind: 'think', title: '更新任务清单', detail: (p.todos || []).map((t) => `${t.status || ''} ${t.content || ''}`.trim()).join('；') }),
    update_goal: (p) => ({ kind: 'think', title: '更新目标', detail: p.status }),
  };
  const toolSpec = (name, params) => {
    const build = toolSpecs[name];
    const spec = build ? build(params || {}) : { kind: 'think', title: name, detail: JSON.stringify(params || {}) };
    return { kind: spec.kind, title: spec.title, detail: clip(spec.detail) || '—' };
  };

  // 原始记录 → 讨论消息规格（用户气泡 / TRAE 文本块 / 步骤行，顺序与时间严格保持原始顺序）
  const buildMessages = (records) => {
    const messages = [];
    records.forEach((rec) => {
      const base = rec.createdAt * 1000;
      const turnMeta = { imported: true, source: 'traeSession', traeMessageId: rec.messageId };
      if (rec.messageRole === 'user') {
        const text = userText(rec.content);
        if (!text) return;
        if (isSystemReminder(text)) {
          // 非用户输入：Trae 自动注入的后台任务事件通知，原始内容保留在数据文件中，这里只展示通知占位行
          messages.push({
            role: 'agent', speaker: 'core',
            content: `系统通知 · 自动注入的后台任务事件（${text.length} 字，非用户输入，原文见数据文件）`,
            ts: base, meta: { ...turnMeta, kind: 'systemReminder' },
          });
          return;
        }
        messages.push({ role: 'user', speaker: null, content: text, ts: base, meta: turnMeta });
        return;
      }
      // 助手消息：原始 task JSON
      let task = null;
      try { task = JSON.parse(rec.content); } catch { task = null; }
      if (!task || !Array.isArray(task.messages)) {
        messages.push({ role: 'agent', speaker: 'TRAE', content: String(rec.content || '').slice(0, 2000), ts: base + 100, meta: { ...turnMeta, fallback: true } });
        return;
      }
      let offset = 0;
      for (const item of task.messages) {
        const plan = item && item.plan_item ? item.plan_item : {};
        const tool = plan.tool_call_info || {};
        const thought = typeof plan.thought === 'string' ? plan.thought.trim() : '';
        if (thought) {
          messages.push({ role: 'agent', speaker: 'TRAE', content: thought, ts: base + 100 + offset++, meta: { ...turnMeta, traePlanItemId: plan.id || null } });
        }
        if (tool.name === 'finish') {
          const summary = tool.params && tool.params.summary ? String(tool.params.summary) : '';
          if (summary.trim()) {
            messages.push({ role: 'agent', speaker: 'TRAE', content: summary, ts: base + 100 + offset++, meta: { ...turnMeta, final: true, traePlanItemId: plan.id || null } });
          }
          continue;
        }
        if (tool.name) {
          const spec = toolSpec(tool.name, tool.params);
          messages.push({
            role: 'agent', speaker: 'core', content: `${spec.title} · ${spec.detail}`,
            ts: base + 100 + offset++,
            meta: { stepKind: spec.kind, status: 'done', tool: tool.name, ...turnMeta, traePlanItemId: plan.id || null },
          });
        }
      }
    });
    return messages;
  };

  // 同步原始数据文件到讨论室：同一份文件（hash 一致）跳过；文件变化则重建该讨论消息并广播刷新
  const sync = (cb) => {
    const { file, records } = readRecords();
    if (!records.length) return cb({ skipped: true, turns: 0, records: 0, file, discussion: null });
    const raw = fs.readFileSync(file);
    const hash = crypto.createHash('sha1').update(raw).digest('hex');
    const messages = buildMessages(records);
    const userTurns = records.filter((rec) => rec.messageRole === 'user' && !isSystemReminder(userText(rec.content))).length;
    const assistantTurns = records.filter((rec) => rec.messageRole === 'assistant').length;
    return discussionHub.syncImportedDiscussion({
      source: 'traeSession',
      title: `Trae 会话 · ${sessionId.slice(0, 8)}`,
      summary: `原始数据文件 ${path.basename(file)} · ${userTurns} 轮对话 / ${assistantTurns} 条助手消息 / ${messages.length} 条展示记录`,
      hash,
      files: [file],
      turns: userTurns,
      messages,
    }, (result) => cb({ ...result, files: [file], records: records.length }));
  };

  // 轻量描述（白盒 API 用）：原始记录元信息 + 文件路径，不返回 8MB 原始 content
  const describe = () => {
    const { file, records } = readRecords();
    return {
      sessionId,
      file,
      recordCount: records.length,
      records: records.map((rec) => ({
        messageId: rec.messageId,
        messageRole: rec.messageRole,
        messageIndex: rec.messageIndex,
        createdAt: rec.createdAt,
        contentBytes: Buffer.byteLength(rec.content),
      })),
    };
  };

  return { sessionId, resolveFile, readRecords, buildMessages, describe, sync };
}

module.exports = { createTraeSessionService };
