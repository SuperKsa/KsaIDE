// 审批中心：发起方 request → pending（事件 approvalRequested）→ 用户 decide；autoApproval 开启时
// request 直接 auto-approved（事件 approvalAutoApproved，source=auto 区分来源）
// - 审批结果经发起方注册的回调回传（回调表按 id 单独存放，不进审批实体；审批仅内存态，不落盘）
// - 状态走迁移表：只有 pending 能落 approve/deny；非法决定抛 409、实体缺失抛 404，路由层统一翻译
function createApprovalHub({ eventBus }) {
  let seq = 0;
  let autoApproval = false;
  const approvals = [];
  const decisionHandlers = {}; // id → 发起方结果回调
  const mkId = () => `approval-${Date.now().toString(36)}-${seq++}`;

  // 审批状态机：动作 → { 当前状态 → 目标状态 }，表外组合即非法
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

  // 发起审批：onResult 为发起方结果回调——自动批准当场回传，人工批准在 decide 时回传
  function request(kind, payload, onResult, cb) {
    const base = { id: mkId(), kind, payload, ts: Date.now() };
    if (autoApproval) {
      const auto = { ...base, status: 'approved', source: 'auto' };
      approvals.push(auto);
      eventBus.publish('approvalAutoApproved', auto);
      if (onResult) onResult(auto);
      return cb(auto);
    }
    const pending = { ...base, status: 'pending', source: 'user' };
    approvals.push(pending);
    if (onResult) decisionHandlers[pending.id] = onResult;
    eventBus.publish('approvalRequested', pending);
    return cb(pending);
  }

  // 用户裁决：pending → approved / denied，结果回调发起方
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
    eventBus.publish('approvalDecided', decided);
    const handler = decisionHandlers[id];
    if (handler) {
      delete decisionHandlers[id];
      handler(decided);
    }
    return cb(decided);
  }

  // 列表：status 缺省即全量，给了状态值就按 pending|approved|denied 过滤
  function list(status, cb) {
    return cb(approvals.filter((item) => !status || item.status === status));
  }

  const getAuto = (cb) => cb({ enabled: autoApproval });
  function setAuto(enabled, cb) {
    autoApproval = enabled;
    return cb({ enabled: autoApproval });
  }

  return { request, decide, list, getAuto, setAuto };
}

module.exports = { createApprovalHub };
