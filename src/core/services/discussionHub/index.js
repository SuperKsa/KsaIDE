// 多方讨论室服务：discussion / message / submeeting 三实体的 CRUD、产品总监规则响应与上下文治理
// - 数据一律经 jsonStore 公共出入函数读写；事件经 eventBus 广播，core 装配处统一转发 renderer
// - 撤回 = 消息置 withdrawn 占位并剔出上下文预算；重编辑 = 撤回原件（若在场）再重发为新消息
// - 上下文治理：digest() 只带最近 N 条 + 被引用条目，对应原话"剔除老旧过时信息再带入 agent"
// - 产品总监响应集中在 directorPolicy 单一函数（M4 规则化模拟，M5 接真 agent）
const { directorPolicy } = require('./directorPolicy');

function createDiscussionHub({ store, eventBus }) {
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

  // —— discussion：创建 / 列表 / 重命名 / 关闭 ——
  function createDiscussion(input, cb) {
    const order = orderedDiscussions().reduce((max, item) => Math.max(max, item.order), -1) + 1;
    const discussion = { id: mkId('discussion'), title: input.title, status: 'open', summary: '', order, createdAt: Date.now() };
    const stored = store.insert('discussions', discussion, echo);
    eventBus.publish('discussionCreated', stored);
    return cb(stored);
  }

  function listDiscussions(cb) { return cb(orderedDiscussions()); }

  function renameDiscussion(id, title, cb) {
    mustFind('discussions', id, 'discussion');
    return cb(store.update('discussions', id, { title }, echo));
  }

  function closeDiscussion(id, cb) {
    mustFind('discussions', id, 'discussion');
    // 产品规则（沿用 M2ui）：至少保留一个讨论，不允许关空
    if (openDiscussions().length <= 1) fail('至少保留一个讨论', 409);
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
    };
    const stored = store.insert('messages', message, echo);
    eventBus.publish('messageSent', stored);
    return stored;
  }

  function sendMessage(input, cb) {
    mustFind('discussions', input.discussionId, 'discussion');
    const message = insertMessage({
      discussionId: input.discussionId,
      role: input.role || 'user',
      speaker: input.speaker,
      content: input.content,
      reEditOf: input.reEditOf,
    });
    // 产品总监规则响应：需求类消息 → 理解确认 + 子会议分配（可同步召集子会议）
    const plan = directorPolicy(message);
    let reply = null;
    let submeeting = null;
    if (plan) {
      if (plan.submeeting) submeeting = conveneInternal({ discussionId: input.discussionId, ...plan.submeeting });
      reply = insertMessage({ discussionId: input.discussionId, role: 'director', speaker: '产品总监', content: plan.reply });
    }
    return cb({ message, reply, submeeting });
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

  // —— submeeting：召集 / 插话 / 收敛 ——
  function conveneInternal(input) {
    const submeeting = {
      id: mkId('submeeting'),
      discussionId: input.discussionId,
      title: input.title,
      conclusion: '',
      status: 'open',
      roles: input.roles || [],
      agenda: input.agenda || '',
      transcript: [],
      createdAt: Date.now(),
    };
    const stored = store.insert('submeetings', submeeting, echo);
    eventBus.publish('submeetingConvened', stored);
    return stored;
  }

  function convene(input, cb) {
    mustFind('discussions', input.discussionId, 'discussion');
    return cb(conveneInternal(input));
  }

  // 成员/用户插话：追加进子会议 transcript（列表卡片的过程即此）
  function speak(submeetingId, input, cb) {
    const submeeting = mustFind('submeetings', submeetingId, 'submeeting');
    if (submeeting.status !== 'open') fail('子会议已结束', 409);
    const entry = { id: mkId('utter'), role: input.role || 'user', speaker: input.speaker || null, content: input.content, ts: Date.now() };
    const stored = store.update('submeetings', submeetingId, { transcript: [...submeeting.transcript, entry] }, echo);
    return cb(stored);
  }

  function conclude(submeetingId, input, cb) {
    const submeeting = mustFind('submeetings', submeetingId, 'submeeting');
    if (submeeting.status !== 'open') fail('子会议已结束', 409);
    const stored = store.update('submeetings', submeetingId, { conclusion: input.conclusion, status: 'ended' }, echo);
    eventBus.publish('submeetingConcluded', stored);
    return cb(stored);
  }

  // 列表只要 标题+结论+状态（+参与角色），过程按详情单独取
  function listSubmeetings(discussionId, cb) {
    mustFind('discussions', discussionId, 'discussion');
    const items = all('submeetings')
      .filter((item) => item.discussionId === discussionId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map(({ transcript, ...rest }) => rest);
    return cb(items);
  }

  function getSubmeeting(id, cb) { return cb(mustFind('submeetings', id, 'submeeting')); }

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

  function logSessionActivity(session, cb) {
    const target = openDiscussions()[0];
    const label = activityLabels[session.status] || `会话状态 ${session.status}`;
    const stored = insertMessage({ discussionId: target.id, role: 'agent', speaker: 'core', content: `${label} · 会话 ${session.id} · 目标：${session.goal}` });
    return cb(stored);
  }

  // 首启种子：无讨论时建默认讨论（第一条讨论即默认讨论），已有数据则跳过
  function seed(cb) {
    if (orderedDiscussions().length) return cb();
    createDiscussion({ title: '主讨论' }, () => cb());
  }

  return {
    createDiscussion, listDiscussions, renameDiscussion, closeDiscussion,
    sendMessage, withdrawMessage, reEditMessage, listMessages,
    convene, speak, conclude, listSubmeetings, getSubmeeting,
    digest, logSessionActivity, seed,
  };
}

module.exports = { createDiscussionHub };
