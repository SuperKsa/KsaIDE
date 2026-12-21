// 多 Agent 并行执行内核：runTeam 按 plan（[{agentId, subtaskIds}]）把子任务分组，多个 agent 各占一个
// 异步执行单元同时推进——“并行开发”语义的核心即同一任务多个单元并行 running
// - 当前是可替换的模拟执行内核：setTimeout 节拍推进，每个子任务模拟 1-3 秒工作量 + 进度回调
//   （模拟执行，M6 后接真实 LLM/工具）
// - 执行单元受全局紧急暂停约束：订阅 sessionStateChanged，paused 挂起 / running 恢复 / stopped|failed 终止
//   （PM 拍板单会话语义：暂停即全局挂起所有执行单元，不区分由哪条会话触发）
// - 全部单元 completed → 按 plan 汇总推进子任务（进度与任务状态由 taskOrchestrator 状态机落盘发事件）
function createAgentRuntime({ eventBus, orchestrator }) {
  const echo = (value) => value;
  const tickMs = 200; // 模拟执行的推进节拍
  const teams = []; // 每次 runTeam 一条团队记录；listTeam 取该任务最近一次

  // 执行单元状态机：动作 → { 当前状态 → 目标状态 }，表外组合即无操作（如对 completed 挂起）
  const unitMoves = {
    pause: { running: 'paused' },
    resume: { paused: 'running' },
    stop: { running: 'stopped', paused: 'stopped' },
  };
  // 终态表：单元全部进终态才触发团队收口
  const unitEnds = ['completed', 'stopped'];

  // 事件与路由的统一 payload：agentId / subtaskIds / status 为规格必带字段
  function unitView(unit) {
    return {
      taskId: unit.taskId,
      agentId: unit.agentId,
      subtaskIds: unit.subtaskIds,
      status: unit.status,
      progress: unit.progress,
    };
  }

  // 单个 agent 的异步执行单元：每个子任务模拟 1-3 秒工作量（模拟执行，M6 后接真实 LLM/工具）
  function startUnit(team, entry) {
    const total = Math.round(entry.subtaskIds.length * (1000 + Math.random() * 2000));
    const unit = {
      team,
      taskId: team.taskId,
      agentId: entry.agentId,
      subtaskIds: entry.subtaskIds,
      status: 'running',
      total,
      remaining: total,
      progress: 0,
      timer: null,
    };
    team.units.push(unit);
    eventBus.publish('agentStarted', unitView(unit));
    scheduleUnit(unit);
    return unit;
  }

  // 节拍推进：扣减剩余时长、发进度回调，走完即完成收口
  function scheduleUnit(unit) {
    unit.timer = setTimeout(() => {
      unit.remaining -= tickMs;
      unit.progress = Math.round(((unit.total - unit.remaining) / unit.total) * 100);
      if (unit.remaining <= 0) {
        unit.status = 'completed';
        unit.progress = 100;
        eventBus.publish('agentFinished', unitView(unit));
        settleTeam(unit.team);
        return;
      }
      eventBus.publish('agentProgress', unitView(unit));
      scheduleUnit(unit);
    }, tickMs);
  }

  // 执行单元状态迁移：表内才动——挂起即停表、恢复即续表、终止进终态即触发团队收口
  function moveUnit(unit, action) {
    const next = unitMoves[action] && unitMoves[action][unit.status];
    if (!next) return;
    clearTimeout(unit.timer);
    unit.status = next;
    if (next === 'running') scheduleUnit(unit);
    eventBus.publish(next === 'stopped' ? 'agentFinished' : 'agentProgress', unitView(unit));
    if (unitEnds.includes(next)) settleTeam(unit.team);
  }

  // 团队收口汇总：单元全到终态才收；全 completed 才推进子任务，出现 stopped 即终止、不推进
  function settleTeam(team) {
    if (!team.units.every((unit) => unitEnds.includes(unit.status))) return;
    const allCompleted = team.units.every((unit) => unit.status === 'completed');
    team.endState = allCompleted ? 'finished' : 'stopped';
    if (!allCompleted) return;
    for (const subtaskId of team.subtaskIds) {
      try {
        orchestrator.advanceSubtask(subtaskId, echo);
      } catch (error) {
        // 409 = 子任务已是 completed（同一任务重复 runTeam），状态机语义即跳过该条
        if (error.status !== 409) throw error;
      }
    }
  }

  // 团队状态由执行单元派生：有 paused 即挂起、有 running 即在跑，全终态用收口写入的 endState
  function teamState(team) {
    if (team.units.some((unit) => unit.status === 'paused')) return 'paused';
    if (team.units.some((unit) => unit.status === 'running')) return 'running';
    return team.endState;
  }

  // 全局紧急暂停三件套：遍历所有团队的执行单元（单会话语义，全局生效）
  function eachUnit(fn) {
    for (const team of teams) {
      for (const unit of team.units) fn(unit);
    }
  }
  const pauseAll = () => eachUnit((unit) => moveUnit(unit, 'pause'));
  const resumeAll = () => eachUnit((unit) => moveUnit(unit, 'resume'));
  const stopAll = () => eachUnit((unit) => moveUnit(unit, 'stop'));

  // 与 taskOrchestrator 状态机联动：会话暂停/停止/失败直接驱动执行单元挂起/终止，恢复即续跑
  eventBus.subscribe('sessionStateChanged', (session) => {
    if (session.status === 'paused') pauseAll();
    else if (session.status === 'running') resumeAll();
    else if (session.status === 'stopped' || session.status === 'failed') stopAll();
  });

  function runTeam(taskId, plan, cb) {
    orchestrator.getTask(taskId, echo); // 取任务，缺失即 404（编排层抛出）
    // plan 引用的 agent 必须在册：与编排层 mustFind 同一语义，先校验再动状态
    const agents = orchestrator.listAgents(echo);
    for (const entry of plan) {
      if (!agents.some((agent) => agent.id === entry.agentId)) {
        const error = new Error(`agent 不存在: ${entry.agentId}`);
        error.status = 404;
        throw error;
      }
    }
    // 主会话联动（单会话语义）：pending 先启动（级联任务 → running）；已 running 则直接把任务态拉到 running
    const session = orchestrator.listSessions(echo).find((item) => item.taskId === taskId);
    if (session && session.status === 'pending') orchestrator.startSession(session.id, echo);
    else orchestrator.markTaskRunning(taskId, echo);

    const team = {
      taskId,
      endState: 'running',
      units: [],
      subtaskIds: plan.reduce((ids, entry) => ids.concat(entry.subtaskIds), []),
    };
    teams.push(team);
    for (const entry of plan) startUnit(team, entry);
    return cb({ taskId, state: teamState(team), agents: team.units.map(unitView) });
  }

  // GET /api/tasks/:id/agents：该任务最近一次 runTeam 的执行状态，并联 agent 主档补 name/role
  function listTeam(taskId, cb) {
    orchestrator.getTask(taskId, echo); // :id 必须落到任务实体，缺失即 404（与 GET /api/tasks/:id 同语义）
    const team = teams.slice().reverse().find((item) => item.taskId === taskId);
    if (!team) return cb({ taskId, state: 'idle', agents: [] });
    const agents = orchestrator.listAgents(echo);
    const rows = team.units.map((unit) => {
      const profile = agents.find((agent) => agent.id === unit.agentId);
      return { ...unitView(unit), name: profile.name, role: profile.role };
    });
    return cb({ taskId, state: teamState(team), agents: rows });
  }

  return { runTeam, listTeam };
}

module.exports = { createAgentRuntime };
