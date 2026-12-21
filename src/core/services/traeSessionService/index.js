// Trae 会话原始数据服务：直接解密读取 Trae 数据库（traeDatabase），解析为讨论消息同步到讨论室
// 原始结构：
//   - 用户消息：content 为 JSON 块数组 [{ type:'text', text_content }]，原文直出；<system-reminder> 为 Trae 自动注入，标为通知行（保留原文）
//   - 助手消息：content 为 { task_id, messages:[plan_item...] }，按原始顺序展开：
//       thought（助手可见文本）→ 原文文本块；reasoning_content（内部思考）→ 可折叠步骤（原文保留）
//       tool_call_info（Shell/Read/Edit/Write/Grep/...）→ 步骤行；finish → params.summary（最终答复）→ 原文文本块
const crypto = require('node:crypto');
const { createTraeDatabase } = require('../traeDatabase');

function createTraeSessionService({ discussionHub, traeDatabase }) {
  const database = traeDatabase || createTraeDatabase();
  const sessionId = database.sessionId;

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

  // 原始记录 → 讨论消息规格（顺序与时间严格保持原始顺序；原文内容不加工）
  const buildMessages = (records) => {
    const messages = [];
    records.forEach((rec) => {
      const base = rec.createdAt * 1000;
      const turnMeta = { imported: true, source: 'traeSession', traeMessageId: rec.messageId };
      if (rec.messageRole === 'user') {
        const text = userText(rec.content);
        if (!text) return;
        if (isSystemReminder(text)) {
          // Trae 自动注入的后台任务事件通知（非用户输入）：通知行占位，原文保留供展开
          messages.push({
            role: 'agent', speaker: 'core',
            content: `系统通知 · 自动注入的后台任务事件（${text.length} 字，点击展开原文）`,
            ts: base, meta: { ...turnMeta, kind: 'systemReminder', rawText: text },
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
        const reasoning = typeof plan.reasoning_content === 'string' ? plan.reasoning_content.trim() : '';
        if (reasoning) {
          // 内部思考原文：折叠步骤呈现（不丢原始数据，也不在主列展开刷屏）
          messages.push({
            role: 'agent', speaker: 'core', content: `内部思考 · ${reasoning.slice(0, 120).replace(/\s+/g, ' ')}`,
            ts: base + 100 + offset++,
            meta: { stepKind: 'think', status: 'done', tool: 'reasoning', collapsible: true, rawText: reasoning, ...turnMeta, traePlanItemId: plan.id || null },
          });
        }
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

  // 同步数据库原始记录到讨论室：库未变化（hash 一致）跳过；变化则重建该讨论消息并广播刷新
  // options: { projectId } —— 讨论归属项目；未传时沿用现有讨论/默认项目
  const sync = (options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    const data = database.readFromDb();
    const { records } = data;
    if (!records.length) return cb({ skipped: true, turns: 0, records: 0, dbFile: data.dbFile, discussion: null });
    const hashSource = records.map((rec) => `${rec.messageId}:${rec.messageRole}:${rec.messageIndex}:${rec.content.length}`).join('|');
    const hash = crypto.createHash('sha1').update(hashSource).digest('hex');
    const messages = buildMessages(records);
    const userTurns = records.filter((rec) => rec.messageRole === 'user' && !isSystemReminder(userText(rec.content))).length;
    const assistantTurns = records.filter((rec) => rec.messageRole === 'assistant').length;
    return discussionHub.syncImportedDiscussion({
      source: 'traeSession',
      projectId: options.projectId || data.projectRoot,
      title: `Trae 会话 · ${sessionId.slice(0, 8)}`,
      summary: `Trae 数据库直读 · ${userTurns} 轮对话 / ${assistantTurns} 条助手消息 / ${messages.length} 条展示记录`,
      hash,
      files: [data.dbFile],
      turns: userTurns,
      messages,
    }, (result) => cb({ ...result, files: [data.dbFile], records: records.length }));
  };

  // 轻量描述（白盒 API 用）
  const describe = () => database.describe();

  return { sessionId, database, readRecords: () => database.readRecords(), buildMessages, describe, sync };
}

module.exports = { createTraeSessionService };
