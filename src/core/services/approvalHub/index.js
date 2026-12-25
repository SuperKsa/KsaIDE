// 审批中心：三档审批模式（manual 手动 / auto 自动 / full 完全）+ 工具执行前授权关口
// - 手动：每个写入/命令都生成 pending，等待用户批准
// - 自动：低风险直接放行；破坏性/越界等高风险动作先交给 AI 审核（auditor），审核通过放行、必要时转用户确认
// - 完全：不经审批直接在本机运行
// 审批结果经发起方注册的回调回传；审批列表与模式持久化到 jsonStore（重启后仍生效）
function createApprovalHub({ eventBus, store }) {
  const echo = (value) => value;
  let seq = 0;
  let mode = 'manual';
  let auditor = null;
  const approvals = [];
  const decisionHandlers = {}; // id → 发起方结果回调
  const waiters = {}; // id → 等待用户裁决的 authorize 回调列表
  const mkId = () => `approval-${Date.now().toString(36)}-${seq++}`;

  // 启动回读：模式优先，兼容旧版 autoApproval 布尔开关（true 等价于完全模式）
  store.get('approvalMode', (value) => { if (['manual', 'auto', 'full'].includes(value)) mode = value; });
  store.get('autoApproval', (value) => { if (value && mode === 'manual') mode = 'full'; });
  store.query('approvals', null, (rows) => { approvals.push(...rows); });

  const approvalMoves = {
    approve: { pending: 'approved' },
    deny: { pending: 'denied' },
  };

  function mustFind(id) {
    const found = approvals.find((item) => item.id === id);
    if (!found) {
      const error = new Error(`approval 不存在: ${id}`);
      error.status = 404;
      throw error;
    }
    return found;
  }

  function record(entry) {
    approvals.push(entry);
    store.insert('approvals', entry, echo);
    return entry;
  }

  // 自动放行/自动拒绝：落盘并广播，source 区分 full / auto
  function recordAuto(kind, payload, status, source, reason) {
    const entry = {
      id: mkId(), kind, payload, ts: Date.now(), status,
      source, reason: reason || '', decidedAt: Date.now(),
    };
    record(entry);
    eventBus.publish(status === 'approved' ? 'approvalAutoApproved' : 'approvalDecided', entry);
    return entry;
  }

  function recordPending(kind, payload) {
    const pending = { id: mkId(), kind, payload, ts: Date.now(), status: 'pending', source: 'user' };
    record(pending);
    eventBus.publish('approvalRequested', pending);
    return pending;
  }

  function waitForDecision(id) {
    return new Promise((resolve) => {
      waiters[id] = waiters[id] || [];
      waiters[id].push(resolve);
    });
  }

  // AI 审核：仅自动模式下对高风险动作调用；未配置审核器或调用失败时保守转人工确认
  async function audit(kind, payload) {
    if (typeof auditor !== 'function') return 'ask';
    try {
      const verdict = await auditor({ kind, payload });
      if (['allow', 'ask', 'deny'].includes(verdict)) return verdict;
    } catch (error) {
      console.warn('[approvalHub] AI 审核失败，转人工确认:', error.message || error);
    }
    return 'ask';
  }

  // 工具执行前授权关口：返回 { allowed, source, approval }；需要用户确认时阻塞等待 decide
  async function authorize({ kind, payload, risk = 'low' }) {
    if (mode === 'full') {
      const approval = recordAuto(kind, payload, 'approved', 'full', '完全模式：不经审批直接运行');
      return { allowed: true, source: 'full', approval };
    }
    if (mode === 'auto') {
      if (risk !== 'risky') {
        const approval = recordAuto(kind, payload, 'approved', 'auto', '自动审批：低风险动作放行');
        return { allowed: true, source: 'auto', approval };
      }
      const verdict = await audit(kind, payload);
      if (verdict === 'allow') {
        const approval = recordAuto(kind, payload, 'approved', 'auto', '自动审批：AI 审核判定可放行');
        return { allowed: true, source: 'auto', approval };
      }
      if (verdict === 'deny') {
        const approval = recordAuto(kind, payload, 'denied', 'auto', '自动审批：AI 审核判定风险过高');
        return { allowed: false, source: 'auto', approval };
      }
    }
    const pending = recordPending(kind, payload);
    const decided = await waitForDecision(pending.id);
    return { allowed: decided.status === 'approved', source: 'user', approval: decided };
  }

  // 发起审批（REST / 外部调用）：自动/完全模式按模式裁决，否则生成 pending 等待用户
  async function request(kind, payload, onResult, cb) {
    const risk = payload && payload.risk === 'risky' ? 'risky' : 'low';
    if (mode === 'full') {
      const entry = recordAuto(kind, payload, 'approved', 'full', '完全模式：不经审批直接运行');
      if (onResult) onResult(entry);
      return cb(entry);
    }
    if (mode === 'auto' && risk !== 'risky') {
      const entry = recordAuto(kind, payload, 'approved', 'auto', '自动审批：低风险动作放行');
      if (onResult) onResult(entry);
      return cb(entry);
    }
    const pending = recordPending(kind, payload);
    if (onResult) decisionHandlers[pending.id] = onResult;
    return cb(pending);
  }

  // 用户裁决：pending → approved / denied，结果回调发起方与等待中的工具调用
  function decide(id, approved, cb) {
    const approval = mustFind(id);
    const action = approved ? 'approve' : 'deny';
    const next = approvalMoves[action][approval.status];
    if (!next) {
      const error = new Error(`${approval.status} 状态不能执行 ${action}`);
      error.status = 409;
      throw error;
    }
    const decided = { ...approval, status: next, decidedAt: Date.now() };
    approvals[approvals.indexOf(approval)] = decided;
    store.update('approvals', id, { status: next, decidedAt: decided.decidedAt }, echo);
    eventBus.publish('approvalDecided', decided);
    const handler = decisionHandlers[id];
    if (handler) {
      delete decisionHandlers[id];
      handler(decided);
    }
    const list = waiters[id] || [];
    delete waiters[id];
    list.forEach((resolve) => resolve(decided));
    return cb(decided);
  }

  function list(status, cb) {
    return cb(approvals.filter((item) => !status || item.status === status));
  }

  function persistMode(next) {
    mode = next;
    store.set('approvalMode', next, echo);
    store.set('autoApproval', next !== 'manual', echo);
  }
  const getMode = (cb) => cb({ mode, autoApprove: mode !== 'manual' });
  function setMode(next, cb) {
    if (!['manual', 'auto', 'full'].includes(next)) {
      const error = new Error(`未知审批模式: ${next}`);
      error.status = 400;
      throw error;
    }
    persistMode(next);
    return cb({ mode, autoApprove: mode !== 'manual' });
  }
  const getAuto = (cb) => cb({ enabled: mode !== 'manual', mode });
  function setAuto(enabled, cb) {
    persistMode(enabled ? 'full' : 'manual');
    return cb({ enabled: mode !== 'manual', mode });
  }
  function setAuditor(fn) { auditor = fn; }

  return { request, authorize, decide, list, getAuto, setAuto, getMode, setMode, setAuditor };
}

module.exports = { createApprovalHub };
