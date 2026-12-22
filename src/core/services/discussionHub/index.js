// 多方讨论室服务：discussion / message / submeeting 三实体的 CRUD、产品总监规则响应与上下文治理
// - 数据一律经 jsonStore 公共出入函数读写；事件经 eventBus 广播，core 装配处统一转发 renderer
// - 撤回 = 消息置 withdrawn 占位并剔出上下文预算；重编辑 = 撤回原件（若在场）再重发为新消息
// - 上下文治理：digest() 只带最近 N 条 + 被引用条目，对应原话"剔除老旧过时信息再带入 agent"
// - 第 8 轮：产品总监编排（需求澄清/会议/岗位并行）移至 missionHub；本服务只做讨论/消息/会议实体与落库
// - 精修：submeeting 分 kind:'submeeting'|'meeting'，会议按角色 800ms 节拍模拟发言，可暂停/恢复/插话/收敛

// 会议模拟节拍（ms）与角色发言模板（表驱动，表外角色走通用句）
const meetingBeatMs = 800;
const roleLines = {
  产品总监: (topic) => `先对齐目标：围绕「${topic}」明确范围与优先级。`,
  架构师: (topic) => `建议拆分模块边界、控制耦合，让「${topic}」可持续演进。`,
  'UI 设计师': (topic) => `界面保持紧凑密度与一致交互，让「${topic}」体验连贯。`,
  测试工程师: (topic) => `验收覆盖关键路径与边界场景，确保「${topic}」质量可控。`,
  前端开发: (topic) => `前端按组件粒度逐项过「${topic}」，补齐交互细节。`,
  服务端开发: (topic) => `服务端理清接口与状态流，保障「${topic}」稳定可观测。`,
  评审: (topic) => `从评审视角检查风险点，确认「${topic}」方案可验收。`,
  开发工程师: (topic) => `拆成可执行的小步，逐步落地「${topic}」。`,
};
const meetingLine = (speaker, topic) => (roleLines[speaker] || ((text) => `${speaker}：围绕「${text}」给出可执行建议。`))(topic);

function createDiscussionHub({ store, eventBus, getActiveProjectId = () => null }) {
  const echo = (value) => value;
  let seq = 0;
  // 时间戳 + 进程内序号：重启后也不会与已落盘的 id 撞号
  const mkId = (prefix) => `${prefix}-${Date.now().toString(36)}-${seq++}`;

  const all = (collection) => {
    let rows = [];
    store.query(collection, null, (result) => { rows = result; });
    return rows;
  };

  // 实体缺失抛 404 / 状态机非法抛 409，由 lanServer 路由层原样翻译成响应
  function fail(message, status) {
    const error = new Error(message);
    error.status = status;
    throw error;
  }

  function mustFind(collection, id, label) {
    const found = all(collection).find((item) => item.id === id);
    if (!found) fail(`${label} 不存在: ${id}`, 404);
    return found;
  }

  // 讨论展示顺序 = order 字段（创建序递增），首条即默认讨论
  const orderedDiscussions = () => all('discussions').sort((a, b) => a.order - b.order);
  const openDiscussions = () => orderedDiscussions().filter((item) => item.status === 'open');

  // —— discussion：创建 / 列表 / 重命名 / 关闭（按项目隔离，每个项目独立讨论列表）——
  function createDiscussion(input, cb) {
    const projectId = input.projectId || getActiveProjectId() || '';
    const sameProject = orderedDiscussions().filter((item) => item.projectId === projectId);
    const order = sameProject.reduce((max, item) => Math.max(max, item.order), -1) + 1;
    const discussion = { id: mkId('discussion'), title: input.title, status: 'open', summary: '', order, projectId, createdAt: Date.now() };
    const stored = store.insert('discussions', discussion, echo);
    eventBus.publish('discussionCreated', stored);
    return cb(stored);
  }

  // projectId 传 null 返回全部（兼容旧探针）；传值只返回该项目的讨论
  function listDiscussions(cb, projectId) {
    const rows = projectId ? orderedDiscussions().filter((item) => item.projectId === projectId) : orderedDiscussions();
    return cb(rows);
  }

  function renameDiscussion(id, title, cb) {
    mustFind('discussions', id, 'discussion');
    return cb(store.update('discussions', id, { title }, echo));
  }

  function closeDiscussion(id, cb) {
    const target = mustFind('discussions', id, 'discussion');
    // 产品规则（沿用 M2ui）：同一项目内至少保留一个讨论，不允许关空
    const sameOpen = openDiscussions().filter((item) => item.projectId === target.projectId);
    if (sameOpen.length <= 1) fail('至少保留一个讨论', 409);
    return cb(store.update('discussions', id, { status: 'ended' }, echo));
  }

  // —— message：统一落库 + 发布 messageSent（发送与总监回复共用）——
  function insertMessage(fields) {
    const message = {
      id: mkId('msg'),
      discussionId: fields.discussionId,
      role: fields.role,
      speaker: fields.speaker || null,
      content: fields.content,
      ts: Date.now(),
      status: 'sent',
      contextBudget: true, // 上下文预算标记：false = 已剔除，不带入 agent
      reEditOf: fields.reEditOf || null,
      meta: fields.meta || null, // 精修：结构化元信息（如 agent 步骤 { stepKind, agentId, taskId, status }）
    };
    const stored = store.insert('messages', message, echo);
    eventBus.publish('messageSent', stored);
    return stored;
  }

  // 用户发送消息：只负责落库与广播；需求理解/澄清/派工由 core 装配的 missionHub 订阅 messageSent 编排
  function sendMessage(input, cb) {
    mustFind('discussions', input.discussionId, 'discussion');
    const message = insertMessage({
      discussionId: input.discussionId,
      role: input.role || 'user',
      speaker: input.speaker,
      content: input.content,
      reEditOf: input.reEditOf,
    });
    return cb({ message });
  }

  // 产品编排层（missionHub）写入 Agent/总监消息：与普通消息同表同流，meta 带步骤/主卡片归属
  function appendAgentMessage(fields) {
    return insertMessage({
      discussionId: fields.discussionId,
      role: fields.role || 'agent',
      speaker: fields.speaker || null,
      content: fields.content,
      meta: fields.meta || null,
    });
  }

  // 主卡片澄清选项/卡片内回答的用户消息留痕（meta.missionAnswer 让订阅方跳过二次驱动）
  function recordUserMessage(fields) {
    return insertMessage({
      discussionId: fields.discussionId,
      role: 'user',
      speaker: null,
      content: fields.content,
      meta: fields.meta || null,
    });
  }

  // 供产品编排层读取讨论实体（不存在返回 null，事件订阅里不抛错）
  function getDiscussion(id) {
    return all('discussions').find((item) => item.id === id) || null;
  }

  // 撤回：原件保留为"已撤回"占位，同时剔出上下文预算
  function withdrawMessage(discussionId, messageId, cb) {
    const message = mustFind('messages', messageId, 'message');
    if (message.discussionId !== discussionId) fail(`消息不属于讨论: ${messageId}`, 404);
    if (message.role !== 'user') fail('只有用户消息可撤回', 409);
    if (message.status === 'withdrawn') fail('消息已撤回', 409);
    const stored = store.update('messages', messageId, { status: 'withdrawn', contextBudget: false }, echo);
    eventBus.publish('messageWithdrawn', stored);
    return cb(stored);
  }

  // 重编辑重发：原件若在场先撤回（原话"撤回重新编辑"），内容重发为一条新消息
  function reEditMessage(discussionId, input, cb) {
    const original = mustFind('messages', input.messageId, 'message');
    if (original.discussionId !== discussionId) fail(`消息不属于讨论: ${input.messageId}`, 404);
    let withdrawn = original;
    if (original.status === 'sent') {
      withdrawn = store.update('messages', original.id, { status: 'withdrawn', contextBudget: false }, echo);
      eventBus.publish('messageWithdrawn', withdrawn);
    }
    const message = insertMessage({ discussionId, role: original.role, speaker: original.speaker, content: input.content, reEditOf: original.id });
    return cb({ original: withdrawn, message });
  }

  // 分页拉取：按 ts 升序，before = 上一页最后一条 id，返回最近 limit 条
  function listMessages(discussionId, input, cb) {
    mustFind('discussions', discussionId, 'discussion');
    const rows = all('messages').filter((item) => item.discussionId === discussionId).sort((a, b) => a.ts - b.ts);
    let scope = rows;
    if (input.before) {
      const index = rows.findIndex((item) => item.id === input.before);
      if (index < 0) fail(`分页锚点不存在: ${input.before}`, 404);
      scope = rows.slice(0, index);
    }
    const limit = input.limit || 50;
    const items = scope.slice(-limit);
    return cb({ items, total: rows.length, hasMore: scope.length > items.length });
  }

  // —— submeeting：召集 / 插话 / 暂停 / 恢复 / 收敛 ——
  // 模拟会议的定时器句柄：submeetingId → { id, index, timer }（内存态，暂停时停表保留 index）
  const meetingRuns = new Map();

  const mkUtter = (fields) => ({
    id: mkId('utter'), role: fields.role, speaker: fields.speaker || null, content: fields.content, ts: Date.now(),
  });

  // 统一落下 submeeting 变更并广播 submeetingUpdated（payload = 完整子会议实体含 transcript）
  function commitSub(id, patch, concluded) {
    const stored = store.update('submeetings', id, patch, echo);
    eventBus.publish('submeetingUpdated', stored);
    if (concluded) eventBus.publish('submeetingConcluded', stored);
    return stored;
  }

  function armMeeting(run) {
    run.timer = setTimeout(() => stepMeeting(run), meetingBeatMs);
  }

  // 会议节拍：按 roles 顺序逐条发言 → 全部说完由产品总监收敛并结束
  function stepMeeting(run) {
    const sub = all('submeetings').find((item) => item.id === run.id);
    if (!sub || sub.status !== 'open') return; // 暂停/收敛由对应入口停表并清理
    const topic = sub.agenda || sub.title;
    if (run.index < sub.roles.length) {
      const speaker = sub.roles[run.index];
      run.index += 1;
      const entry = mkUtter({ role: 'agent', speaker, content: meetingLine(speaker, topic) });
      commitSub(run.id, { transcript: [...sub.transcript, entry] });
      armMeeting(run);
      return;
    }
    const conclusion = `会议结论：围绕「${topic}」已达成共识，按各角色分工推进落地。`;
    const entry = mkUtter({ role: 'director', speaker: '产品总监', content: conclusion });
    meetingRuns.delete(run.id);
    commitSub(run.id, { transcript: [...sub.transcript, entry], conclusion, status: 'ended' }, true);
  }

  function conveneInternal(input) {
    const kind = input.kind || 'submeeting';
    const submeeting = {
      id: mkId('submeeting'),
      discussionId: input.discussionId,
      title: input.title,
      kind,
      conclusion: '',
      status: 'open',
      roles: input.roles || [],
      agenda: input.agenda || '',
      transcript: [],
      createdAt: Date.now(),
    };
    const stored = store.insert('submeetings', submeeting, echo);
    eventBus.publish('submeetingConvened', stored);
    eventBus.publish('submeetingUpdated', stored);
    if (kind === 'meeting' && stored.roles.length) {
      const run = { id: stored.id, index: 0, timer: null };
      meetingRuns.set(stored.id, run);
      armMeeting(run);
    }
    return stored;
  }

  function convene(input, cb) {
    mustFind('discussions', input.discussionId, 'discussion');
    return cb(conveneInternal(input));
  }

  // 成员/用户插话：open/paused 均可追加 transcript，广播 submeetingUpdated；已结束 409
  function speak(submeetingId, input, cb) {
    const submeeting = mustFind('submeetings', submeetingId, 'submeeting');
    if (submeeting.status === 'ended') fail('子会议已结束', 409);
    const entry = mkUtter({ role: input.role || 'user', speaker: input.speaker, content: input.content });
    return cb(commitSub(submeetingId, { transcript: [...submeeting.transcript, entry] }));
  }

  // 暂停：仅 open 可暂停；停模拟定时器，已发言保留
  function pause(submeetingId, cb) {
    const submeeting = mustFind('submeetings', submeetingId, 'submeeting');
    if (submeeting.status !== 'open') fail('子会议当前状态不能暂停', 409);
    const run = meetingRuns.get(submeetingId);
    if (run) { clearTimeout(run.timer); run.timer = null; }
    return cb(commitSub(submeetingId, { status: 'paused' }));
  }

  // 恢复：仅 paused 可恢复；续跑未完成的会议节拍
  function resume(submeetingId, cb) {
    const submeeting = mustFind('submeetings', submeetingId, 'submeeting');
    if (submeeting.status !== 'paused') fail('子会议当前状态不能恢复', 409);
    const stored = commitSub(submeetingId, { status: 'open' });
    const run = meetingRuns.get(submeetingId);
    if (run) armMeeting(run);
    return cb(stored);
  }

  // 手动收敛：ended 前（open/paused）均可；停定时器并广播 updated + concluded
  function conclude(submeetingId, input, cb) {
    const submeeting = mustFind('submeetings', submeetingId, 'submeeting');
    if (submeeting.status === 'ended') fail('子会议已结束', 409);
    const run = meetingRuns.get(submeetingId);
    if (run) { clearTimeout(run.timer); meetingRuns.delete(submeetingId); }
    return cb(commitSub(submeetingId, { conclusion: input.conclusion, status: 'ended' }, true));
  }

  // 旧数据无 kind 时补默认值
  const withKind = (item) => ({ kind: 'submeeting', ...item });

  // 列表只要 标题+结论+状态（+kind/roles），过程按详情单独取
  function listSubmeetings(discussionId, cb) {
    mustFind('discussions', discussionId, 'discussion');
    const items = all('submeetings')
      .filter((item) => item.discussionId === discussionId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(({ transcript, ...rest }) => withKind(rest));
    return cb(items);
  }

  function getSubmeeting(id, cb) { return cb(withKind(mustFind('submeetings', id, 'submeeting'))); }

  // —— 上下文治理：投递给 agent 前的摘要 ——
  // 原话："在带入上下文之前应该先分析并剔除老旧过时信息，及时调整推进方向，不污染上下文"
  // 规则：只取最近 limit 条 contextBudget 未剔除的条目 + 显式被引用条目（再旧也带上）
  function digest(input, cb) {
    const limit = input.limit || 8;
    const refIds = input.refIds || [];
    let rows;
    let label;
    if (input.submeetingId) {
      const submeeting = mustFind('submeetings', input.submeetingId, 'submeeting');
      rows = submeeting.transcript;
      label = submeeting.title;
    } else {
      const discussion = mustFind('discussions', input.discussionId, 'discussion');
      rows = all('messages').filter((item) => item.discussionId === discussion.id).sort((a, b) => a.ts - b.ts);
      label = discussion.title;
    }
    const inBudget = rows.filter((row) => row.contextBudget !== false);
    const recent = inBudget.slice(-limit);
    const referenced = inBudget.filter((row) => refIds.includes(row.id) && !recent.some((item) => item.id === row.id));
    return cb({
      label,
      items: [...referenced, ...recent],
      kept: referenced.length + recent.length,
      dropped: rows.length - referenced.length - recent.length, // 被剔除的老化/撤回条目数
    });
  }

  // 会话活动落讨论消息流（M2ui 本地活动条目按计划迁入 discussionHub）：落默认讨论（第一条 open）
  const activityLabels = {
    pending: '会话已创建',
    running: '会话已启动',
    paused: '会话已暂停',
    completed: '会话已完成',
    failed: '会话失败',
    stopped: '会话已停止',
  };

  // 活动落点：当前项目第一条 open 讨论，但跳过外部会话数据导入的讨论（不污染导入内容）
  const activityTarget = () => {
    const projectId = getActiveProjectId();
    const open = openDiscussions();
    const own = projectId ? open.filter((item) => item.projectId === projectId) : open;
    return own.find((item) => item.source !== 'traeSession') || own[0] || open[0];
  };

  // 活动落库：没有任何讨论时（如首启 0 项目）直接跳过，活动条目只在有讨论流时才有落点
  function logSessionActivity(session, cb) {
    const target = activityTarget();
    if (!target) return cb(null);
    const label = activityLabels[session.status] || `会话状态 ${session.status}`;
    const stored = insertMessage({ discussionId: target.id, role: 'agent', speaker: 'core', content: `${label} · 会话 ${session.id} · 目标：${session.goal}` });
    return cb(stored);
  }

  // 外部会话数据文件导入：按 source 定位讨论，内容指纹一致则跳过；否则整体重建消息并广播刷新
  // projectId：所属项目（Trae 会话绑定其工作区项目）
  function syncImportedDiscussion(input, cb) {
    const existing = orderedDiscussions().find((item) => item.source === input.source);
    const projectId = input.projectId || (existing && existing.projectId) || getActiveProjectId() || '';
    if (existing && existing.sourceHash === input.hash && existing.projectId === projectId) {
      return cb({ discussion: existing, turns: input.turns, skipped: true });
    }
    let discussion = existing;
    if (!discussion) {
      // order = -1：排在该项目首位，启动后即默认展示
      discussion = store.insert('discussions', {
        id: mkId('discussion'), title: input.title, status: 'open', summary: input.summary || '',
        order: -1, source: input.source, projectId, createdAt: Date.now(),
      }, echo);
    }
    const rows = input.messages.map((spec) => ({
      id: mkId('msg'), discussionId: discussion.id, role: spec.role, speaker: spec.speaker || null,
      content: spec.content, ts: spec.ts, status: 'sent', contextBudget: true, reEditOf: null, meta: spec.meta || null,
    }));
    // 重建已有讨论：旧消息整体替换为本次新消息，一次落盘（避免逐条写/两次全量写放大耗时）
    if (existing) store.replaceMany('messages', (item) => item.discussionId === discussion.id, rows, echo);
    else if (rows.length) store.insertMany('messages', rows, echo);
    discussion = store.update('discussions', discussion.id, {
      title: input.title, summary: input.summary || '', sourceHash: input.hash, sourceFiles: input.files || [], projectId,
    }, echo);
    eventBus.publish('discussionCreated', discussion);
    return cb({ discussion, turns: input.turns, skipped: false });
  }

  // Agent 执行步骤完成落默认讨论消息（精修：步骤持久化展示，content 为「标题 · 细节」，meta 带步骤元信息）
  function logAgentStep(step, cb) {
    const target = activityTarget();
    if (!target) return cb(null);
    const stored = insertMessage({
      discussionId: target.id,
      role: 'agent',
      speaker: 'core',
      content: `${step.title} · ${step.detail}`,
      meta: { stepKind: step.kind, agentId: step.agentId, taskId: step.taskId, status: 'done' },
    });
    return cb(stored);
  }

  // 项目级默认讨论保障：该项目无 open 讨论时建「主讨论」（切项目/首启调用，返回项目内已有讨论）
  function ensureProjectDiscussion(projectId, cb) {
    if (!projectId) return cb(null);
    const own = openDiscussions().filter((item) => item.projectId === projectId);
    if (own.length) return cb(own[0]);
    return createDiscussion({ title: '主讨论', projectId }, (created) => cb(created));
  }

  // 首启种子（兼容旧调用）：当前项目无讨论时建默认讨论，已有数据则跳过
  function seed(cb) {
    const projectId = getActiveProjectId() || '';
    const own = orderedDiscussions().filter((item) => item.projectId === projectId);
    if (own.length) return cb();
    createDiscussion({ title: '主讨论', projectId }, () => cb());
  }

  return {
    createDiscussion, listDiscussions, renameDiscussion, closeDiscussion,
    sendMessage, withdrawMessage, reEditMessage, listMessages,
    appendAgentMessage, recordUserMessage, getDiscussion,
    convene, speak, pause, resume, conclude, listSubmeetings, getSubmeeting,
    digest, logSessionActivity, logAgentStep, syncImportedDiscussion, seed, ensureProjectDiscussion,
  };
}

module.exports = { createDiscussionHub };
