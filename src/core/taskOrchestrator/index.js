// 任务编排服务：task / session / subtask / agent 四实体的 CRUD、状态机与事件发布
// - 状态机走迁移表，非法迁移直接抛错（error.status 供路由层映射 409/404），不做防御兜底
// - 数据一律经 jsonStore 公共出入函数读写，不直连文件
// - 每次状态变更经 eventBus 发布事件，payload 携带实体全量（task 另附派生进度）
// - 回调同步回传并以 return cb(...) 透传，路由层可直接取到返回值
function createTaskOrchestrator({ store, eventBus }) {
  // 会话状态机：动作 → { 当前状态 → 目标状态 }，表外组合即非法迁移
  const sessionMoves = {
    start: { pending: 'running' },
    pause: { running: 'paused' },
    resume: { paused: 'running' },
    stop: { pending: 'stopped', running: 'stopped', paused: 'stopped' },
    fail: { pending: 'failed', running: 'failed', paused: 'failed' },
  };
  // 子任务只有推进完成一条边；任务由会话启动 / 全部子任务完成驱动，新增子任务时重开
  const subtaskMoves = { advance: { pending: 'completed', running: 'completed', retrying: 'completed' } };
  const taskMoves = {
    // stopped 重开：M5 拍板级联出 stopped 后，会话再启 / 团队重跑要能回到 running
    start: { pending: 'running', stopped: 'running' },
    complete: { pending: 'completed', running: 'completed' },
    reopen: { completed: 'running' },
    // M5 拍板：agentRuntime 全部执行单元因 stop 终止 → 任务级联 stopped（不留 running 假态）
    stop: { pending: 'stopped', running: 'stopped' },
  };

  const echo = (value) => value;
  let seq = 0;
  // 时间戳 + 进程内序号：重启后也不会与已落盘的 id 撞号
  const mkId = (prefix) => `${prefix}-${Date.now().toString(36)}-${seq++}`;

  const all = (collection) => {
    let rows = [];
    store.query(collection, null, (result) => { rows = result; });
    return rows;
  };

  // 非法迁移统一从这里抛出：409 + 原因由路由层原样翻译成响应
  function transition(entity, table, action) {
    const next = table[action] && table[action][entity.status];
    if (!next) {
      const error = new Error(`${entity.status} 状态不能执行 ${action}`);
      error.status = 409;
      throw error;
    }
    return next;
  }

  // 实体缺失抛 404；GET 路由与变更操作共用同一条错误通道
  function mustFind(collection, id, label) {
    const found = all(collection).find((item) => item.id === id);
    if (!found) {
      const error = new Error(`${label} 不存在: ${id}`);
      error.status = 404;
      throw error;
    }
    return found;
  }

  // 任务视图 = 实体全量 + 派生进度（完成数/总数，即状态行 3/5 语义）
  function taskView(task) {
    const sessionIds = all('sessions').filter((s) => s.taskId === task.id).map((s) => s.id);
    const subs = all('subtasks').filter((sub) => sessionIds.includes(sub.sessionId));
    const completed = subs.filter((s) => s.status === 'completed').length;
    return { ...task, progress: { completed, total: subs.length } };
  }

  function createTask(input, cb) {
    const now = Date.now();
    const task = { id: mkId('task'), title: input.title, status: 'pending', priority: 'normal', pinned: false, createdAt: now, updatedAt: now };
    // 初始会话：未给 goal 就以任务标题为目标
    const session = { id: mkId('session'), taskId: task.id, status: 'pending', goal: input.goal || input.title, model: 'default', sandbox: 'local', createdAt: now };
    const storedTask = store.insert('tasks', task, echo);
    const storedSession = store.insert('sessions', session, echo);
    eventBus.publish('taskCreated', taskView(storedTask));
    // 初始会话同样发布状态事件，渲染层无需区分会话来自哪条创建路径
    eventBus.publish('sessionStateChanged', storedSession);
    return cb({ task: taskView(storedTask), session: storedSession });
  }

  function createSession(input, cb) {
    const task = mustFind('tasks', input.taskId, 'task');
    const session = { id: mkId('session'), taskId: task.id, status: 'pending', goal: input.goal, model: 'default', sandbox: 'local', createdAt: Date.now() };
    const stored = store.insert('sessions', session, echo);
    eventBus.publish('sessionStateChanged', stored);
    return cb(stored);
  }

  // 会话状态迁移统一入口：迁移表校验（非法直接抛 409）→ 落盘 → 发布事件
  function moveSession(id, action, cb) {
    const session = mustFind('sessions', id, 'session');
    const next = transition(session, sessionMoves, action);
    const stored = store.update('sessions', id, { status: next }, echo);
    eventBus.publish('sessionStateChanged', stored);
    if (action === 'start') {
      // 级联：会话启动时任务 pending → running；表中无定义则任务状态不动
      const task = mustFind('tasks', stored.taskId, 'task');
      const taskNext = taskMoves.start[task.status];
      if (taskNext) {
        const updated = store.update('tasks', task.id, { status: taskNext, updatedAt: Date.now() }, echo);
        eventBus.publish('taskUpdated', taskView(updated));
      }
    }
    // M5 拍板：stop 是 agentRuntime 执行单元终止的唯一入口（其订阅 sessionStateChanged → stopAll），
    // 会话发布后全部单元已进终态，任务随即级联 stopped，taskUpdated 事件照发
    if (action === 'stop') markTaskStopped(stored.taskId, echo);
    return cb(stored);
  }

  const startSession = (id, cb) => moveSession(id, 'start', cb);
  const pauseSession = (id, cb) => moveSession(id, 'pause', cb);
  const resumeSession = (id, cb) => moveSession(id, 'resume', cb);
  const stopSession = (id, cb) => moveSession(id, 'stop', cb);
  const failSession = (id, cb) => moveSession(id, 'fail', cb);

  function createSubtask(input, cb) {
    const session = mustFind('sessions', input.sessionId, 'session');
    const task = mustFind('tasks', session.taskId, 'task');
    let count = 0;
    store.query('subtasks', (s) => s.sessionId === input.sessionId, (rows) => { count = rows.length; });
    const subtask = { id: mkId('subtask'), sessionId: input.sessionId, title: input.title, status: 'pending', agentId: input.agentId || null, order: count + 1 };
    const stored = store.insert('subtasks', subtask, echo);
    eventBus.publish('subtaskAdvanced', { ...stored, taskId: task.id });
    // 子任务总数变化 → 任务进度行同步刷新；任务若已 completed，因新增工作重开为 running
    const patch = { updatedAt: Date.now() };
    const reopened = taskMoves.reopen[task.status];
    if (reopened) patch.status = reopened;
    const updatedTask = store.update('tasks', task.id, patch, echo);
    eventBus.publish('taskUpdated', taskView(updatedTask));
    return cb(stored);
  }

  // 完成一个子任务：子任务推进 + 任务进度推进，全部完成时任务 → completed
  function advanceSubtask(id, cb) {
    const subtask = mustFind('subtasks', id, 'subtask');
    const next = transition(subtask, subtaskMoves, 'advance');
    const session = mustFind('sessions', subtask.sessionId, 'session');
    const task = mustFind('tasks', session.taskId, 'task');
    const stored = store.update('subtasks', id, { status: next }, echo);
    eventBus.publish('subtaskAdvanced', { ...stored, taskId: task.id });
    const view = taskView(task);
    const allDone = view.progress.total > 0 && view.progress.completed === view.progress.total;
    const patch = { updatedAt: Date.now() };
    const taskNext = allDone ? taskMoves.complete[task.status] : null;
    if (taskNext) patch.status = taskNext;
    const updatedTask = store.update('tasks', task.id, patch, echo);
    eventBus.publish('taskUpdated', taskView(updatedTask));
    return cb(stored);
  }

  // M5 追加（最小改动，按需）：runTeam 启动时把任务态拉到 running——单会话语义下任务态镜像主会话，
  // 主会话可能已在跑（startSession 无边可走），改由任务迁移表选边：pending→running，completed→running 重开
  function markTaskRunning(taskId, cb) {
    const task = mustFind('tasks', taskId, 'task');
    // M5 拍板：对 completed 任务重复 runTeam → 409，明确错误文案，不再静默重开
    if (task.status === 'completed') {
      const error = new Error(`任务已完成，禁止重复启动团队执行: ${taskId}`);
      error.status = 409;
      throw error;
    }
    const next = taskMoves.start[task.status];
    if (!next) return cb(task); // 已是 running 等表外状态：无边即不动
    const updated = store.update('tasks', taskId, { status: next, updatedAt: Date.now() }, echo);
    eventBus.publish('taskUpdated', taskView(updated));
    return cb(updated);
  }

  // M5 拍板：agentRuntime 全部执行单元因 stop 终止 → 任务级联 stopped，taskUpdated 事件照发
  function markTaskStopped(taskId, cb) {
    const task = mustFind('tasks', taskId, 'task');
    const next = taskMoves.stop[task.status];
    if (!next) return cb(task); // 表外状态（如 completed）无边即不动
    const updated = store.update('tasks', taskId, { status: next, updatedAt: Date.now() }, echo);
    eventBus.publish('taskUpdated', taskView(updated));
    return cb(updated);
  }

  // 初始空闲，M5 多 Agent 执行时再迁移状态
  function createAgent(input, cb) {
    const agent = { id: mkId('agent'), name: input.name, role: input.role, status: 'idle', avatar: input.avatar || '' };
    return cb(store.insert('agents', agent, echo));
  }

  function listTasks(cb) { return cb(all('tasks').map(taskView)); }
  // 子任务列表：taskId 为空返回全部（手机端首屏聚合用），否则只返回该任务下所有会话的子任务
  function listSubtasks(taskId, cb) {
    const sessionIds = taskId
      ? all('sessions').filter((session) => session.taskId === taskId).map((session) => session.id)
      : null;
    const rows = all('subtasks').filter((sub) => (sessionIds ? sessionIds.includes(sub.sessionId) : true));
    return cb(rows.sort((a, b) => a.order - b.order));
  }
  function getTask(id, cb) { return cb(taskView(mustFind('tasks', id, 'task'))); }
  function listSessions(cb) { return cb(all('sessions')); }
  function listAgents(cb) { return cb(all('agents')); }

  // 首启种子：预置 1 条演示任务（2 个子任务 + 1 个 running session，第 1 个子任务已完成以展示进度），
  // 供 UI 并行联调；seeded 标记落盘，重启读到标记即跳过，重复启动不会二次灌入
  function seedDemo(cb) {
    store.get('seeded', (flag) => {
      if (flag) return cb();
      createTask({ title: '演示任务：本地调试环境巡检' }, (created) => {
        startSession(created.session.id, () => {
          createSubtask({ sessionId: created.session.id, title: '扫描项目目录结构' }, (first) => {
            createSubtask({ sessionId: created.session.id, title: '生成依赖清单' }, () => {
              advanceSubtask(first.id, () => store.set('seeded', true, () => cb()));
            });
          });
        });
      });
    });
  }

  return {
    createTask, createSession, startSession, pauseSession, resumeSession, stopSession, failSession,
    createSubtask, advanceSubtask, createAgent, markTaskRunning, markTaskStopped, seedDemo,
    listTasks, getTask, listSessions, listAgents, listSubtasks,
  };
}

module.exports = { createTaskOrchestrator };
