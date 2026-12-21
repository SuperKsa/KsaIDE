// 路由表（服务层，不计内核骨架）：把 lanServer 的 REST 路径集中成表驱动结构
// 支持同步/异步（Promise）处理结果：远程项目文件、git、SSH 探测都会返回 Promise，由分发层统一等待
function createRoutes({
  eventBus, orchestrator, services, corsHeaders, getLan, getLocal, describeDevice, getHttpPort, discoveryPort,
}) {
  const {
    fileService, outlineService, gitService, terminalHost, systemMonitor, discussionHub,
    agentRuntime, approvalHub, artifactStore, traeSessionService, modelService, projectService,
  } = services;
  const echo = (value) => value; // 编排层回调同步回传，直接把结果交还路由层

  const get = (path, fn) => ({
    method: 'GET',
    path,
    handle: (ctx) => Promise.resolve(fn(ctx)).then((data) => ({ code: 200, data })),
  });
  // 裸字节 GET：handle 返回 { contentType, buffer }，由 respond 直接写出二进制
  const rawGet = (path, fn) => ({
    method: 'GET',
    path,
    handle: (ctx) => Promise.resolve(fn(ctx)).then((raw) => ({ code: 200, raw })),
  });
  // 字段校验收在路由边界：缺字段 400；状态机非法迁移 409 / 实体缺失 404 由外层统一翻译
  const post = (path, fields, fn) => ({
    method: 'POST',
    path,
    handle: ({ body, params }) => {
      const missing = fields.find((field) => !(body && body[field]));
      if (missing) return { code: 400, data: { error: `缺少字段: ${missing}` } };
      return Promise.resolve(fn(body, params)).then((data) => ({ code: 200, data }));
    },
  });

  // 终端输出流（SSE 自研，不引 ws）：建立即回放缓冲，输出即推；终端退出或客户端断开即止
  const attachTerminalStream = ({ params, response }) => {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      ...corsHeaders,
    });
    const send = (event) => {
      response.write(`data: ${JSON.stringify(event)}\n\n`);
      if (event.type === 'exit') response.end(); // 终端关闭 → 流收口
    };
    const unsubscribe = terminalHost.subscribe(params.id, send);
    response.on('close', unsubscribe); // 客户端断开即止
  };

  // 全局事件流（手机端实时刷新）：事件总线全量订阅 → SSE，15s 注释帧保活，断开即退订
  const attachEventStream = ({ response }) => {
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      ...corsHeaders,
    });
    const send = (entry) => response.write(`data: ${JSON.stringify(entry)}\n\n`);
    const unsubscribe = eventBus.subscribeAll(send);
    const heartbeat = setInterval(() => response.write(': alive\n\n'), 15000);
    response.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  };

  // 设备身份：手机端发现列表与「当前桌面」信息同源（发现报文与 HTTP 用同一份描述）
  const deviceView = () => ({
    ...(describeDevice ? describeDevice() : {}),
    lan: getLan(),
    local: getLocal ? getLocal() : '',
    port: getHttpPort ? getHttpPort() : 0,
    discoveryPort: discoveryPort || 0,
  });

  return [
    { method: 'GET', path: '/api/ping', handle: () => ({ code: 200, data: { ok: true, lan: getLan(), local: getLocal ? getLocal() : '' } }) },
    { method: 'GET', path: '/api/device', handle: () => ({ code: 200, data: deviceView() }) },
    { method: 'GET', path: '/api/events/stream', handle: (ctx) => ({ stream: () => attachEventStream(ctx) }) },
    // 手机首屏聚合：一次往返拿到设备/项目/任务/会话/讨论/模型，避免弱网多次请求
    get('/api/mobile/overview', (ctx) => ({
      device: deviceView(),
      projects: projectService.list(),
      tasks: orchestrator.listTasks(echo),
      sessions: orchestrator.listSessions(echo),
      subtasks: orchestrator.listSubtasks(null, echo),
      discussions: discussionHub.listDiscussions(echo, ctx.query.get('projectId') || null),
      models: modelService.list(echo),
      agents: orchestrator.listAgents(echo),
      events: eventBus.recent(30, echo),
    })),

    get('/api/tasks', () => orchestrator.listTasks(echo)),
    post('/api/tasks', ['title'], (body) => orchestrator.createTask({ title: body.title, goal: body.goal }, (created) => created.task)),
    { method: 'GET', path: '/api/tasks/:id', handle: ({ params }) => ({ code: 200, data: orchestrator.getTask(params.id, echo) }) },
    get('/api/tasks/:id/subtasks', (ctx) => orchestrator.listSubtasks(ctx.params.id, echo)),
    get('/api/sessions', () => orchestrator.listSessions(echo)),
    post('/api/sessions', ['taskId', 'goal'], (body) => orchestrator.createSession({ taskId: body.taskId, goal: body.goal }, echo)),
    post('/api/sessions/:id/start', [], (body, params) => orchestrator.startSession(params.id, echo)),
    post('/api/sessions/:id/pause', [], (body, params) => orchestrator.pauseSession(params.id, echo)),
    post('/api/sessions/:id/resume', [], (body, params) => orchestrator.resumeSession(params.id, echo)),
    post('/api/sessions/:id/stop', [], (body, params) => orchestrator.stopSession(params.id, echo)),
    post('/api/subtasks', ['sessionId', 'title'], (body) => orchestrator.createSubtask({ sessionId: body.sessionId, title: body.title, agentId: body.agentId }, echo)),
    post('/api/subtasks/:id/advance', [], (body, params) => orchestrator.advanceSubtask(params.id, echo)),
    get('/api/agents', () => orchestrator.listAgents(echo)),
    post('/api/agents', ['name', 'role'], (body) => orchestrator.createAgent({ name: body.name, role: body.role, avatar: body.avatar }, echo)),
    get('/api/events', (ctx) => eventBus.recent(Number(ctx.query.get('limit')) || 50, echo)),

    // —— 项目（projectService）：本地文件夹 / SSH 远程项目 ——
    get('/api/projects', () => projectService.list()),
    post('/api/projects/openLocal', ['folder'], (body) => projectService.openLocal(body.folder)),
    post('/api/projects/:id/switch', [], (body, params) => projectService.switchProject(params.id)),
    post('/api/projects/:id/close', [], (body, params) => projectService.closeProject(params.id)),
    post('/api/projects/:id/closeOthers', [], (body, params) => projectService.closeOthers(params.id)),
    {
      method: 'POST',
      path: '/api/projects/connectRemote',
      handle: ({ body }) => Promise.resolve(projectService.connectRemote(body || {})).then((data) => ({ code: 200, data })),
    },
    {
      method: 'POST',
      path: '/api/projects/reorder',
      handle: ({ body }) => {
        if (!body || body.from === undefined || body.to === undefined) {
          return { code: 400, data: { error: '缺少字段: from/to' } };
        }
        return { code: 200, data: projectService.reorderProjects(Number(body.from), Number(body.to)) };
      },
    },

    // —— 模型配置（modelService）：只存用户自定义模型，不预置内置模型 ——
    get('/api/models', () => modelService.list(echo)),
    get('/api/model-providers', () => modelService.providers(echo)),
    post('/api/models', [], (body) => modelService.save(body || {}, echo)),
    post('/api/models/:id/delete', [], (body, params) => modelService.remove(params.id, echo)),
    post('/api/models/:id/toggle', [], (body, params) => modelService.toggle(params.id, echo)),
    post('/api/models/:id/test', [], (body, params) => modelService.test(params.id)),

    // —— 文件（fileService）——
    get('/api/files', (ctx) => fileService.list(ctx.query.get('path'), echo)),
    get('/api/file', (ctx) => fileService.read(ctx.query.get('path'), echo)),
    // 写文件单独走手写路由：content 允许为空串（清空文件），post 的真值校验会误伤
    {
      method: 'POST',
      path: '/api/file',
      handle: ({ body }) => {
        if (!body || body.path === undefined || body.content === undefined) {
          return { code: 400, data: { error: '缺少字段: path/content' } };
        }
        return Promise.resolve(fileService.write(body.path, body.content, echo, { source: body.source }))
          .then((data) => ({ code: 200, data }));
      },
    },
    // 大纲 / 时间线（快照）/ 快照详情 / 媒体原始字节
    get('/api/file/outline', (ctx) => outlineService.outline(ctx.query.get('path'), echo)),
    get('/api/file/timeline', (ctx) => fileService.timeline(ctx.query.get('path'), echo)),
    get('/api/file/snapshot/:id', (ctx) => fileService.snapshot(ctx.params.id, echo)),
    rawGet('/api/file/raw', (ctx) => fileService.raw(ctx.query.get('path'), echo)),
    post('/api/file/rename', ['from', 'to'], (body) => fileService.rename(body.from, body.to, echo)),
    post('/api/file/remove', ['path'], (body) => fileService.remove(body.path, echo)),
    post('/api/file/create', ['path', 'kind'], (body) => fileService.create(body.path, body.kind, echo)),
    post('/api/file/copyPath', ['path'], (body) => fileService.copyPath(body.path, echo)),

    // —— git（gitService）——
    get('/api/git/status', () => gitService.status(echo)),
    get('/api/git/diff', (ctx) => gitService.diff(ctx.query.get('path'), echo)),
    get('/api/git/log', (ctx) => gitService.log(Number(ctx.query.get('n')) || 20, echo)),
    get('/api/git/branch', () => gitService.branch(echo)),
    post('/api/git/commit', ['msg'], (body) => gitService.commit(body.msg, echo)),

    // —— 终端（terminalHost，输出走 SSE；按项目归属过滤）——
    get('/api/terminals', (ctx) => terminalHost.list(ctx.query.get('projectId'), echo)),
    post('/api/terminals', [], (body) => terminalHost.create(body && body.cwd, echo, body && body.projectId)),
    post('/api/terminals/:id/input', ['data'], (body, params) => terminalHost.input(params.id, body.data, echo)),
    post('/api/terminals/:id/resize', ['cols', 'rows'], (body, params) => terminalHost.resize(params.id, body.cols, body.rows, echo)),
    post('/api/terminals/:id/close', [], (body, params) => terminalHost.close(params.id, echo)),
    {
      method: 'GET',
      path: '/api/terminals/:id/stream',
      handle: (ctx) => {
        const exists = terminalHost.list(null, echo).some((item) => item.id === ctx.params.id);
        if (!exists) return { code: 404, data: { error: `终端不存在: ${ctx.params.id}` } };
        return { stream: () => attachTerminalStream(ctx) };
      },
    },

    // —— 系统监控（systemMonitor，1 秒粒度采样）——
    get('/api/system/monitor', () => systemMonitor.read(echo)),

    // —— Trae 会话原始数据库（直读 SQLCipher 库，密钥在服务内）——
    get('/api/trae-session', () => traeSessionService.describe()),
    post('/api/trae-session/sync', [], () => traeSessionService.sync(echo)),

    // —— 讨论室（discussionHub）：按 projectId 隔离 ——
    get('/api/discussions', (ctx) => discussionHub.listDiscussions(echo, ctx.query.get('projectId') || null)),
    post('/api/discussions', ['title'], (body) => discussionHub.createDiscussion({ title: body.title, projectId: body.projectId }, echo)),
    post('/api/discussions/:id/rename', ['title'], (body, params) => discussionHub.renameDiscussion(params.id, body.title, echo)),
    post('/api/discussions/:id/close', [], (body, params) => discussionHub.closeDiscussion(params.id, echo)),
    post('/api/discussions/:id/messages/reEdit', ['messageId', 'content'], (body, params) =>
      discussionHub.reEditMessage(params.id, { messageId: body.messageId, content: body.content }, echo)),
    post('/api/discussions/:id/digest', [], (body, params) => discussionHub.digest({ ...(body || {}), discussionId: params.id }, echo)),

    // 消息：GET 分页（?limit=&before=）；POST 双语义——带 messageId=撤回、带 content=发送
    {
      method: 'GET',
      path: '/api/discussions/:id/messages',
      handle: ({ params, query }) => ({
        code: 200,
        data: discussionHub.listMessages(params.id, { limit: Number(query.get('limit')) || 50, before: query.get('before') || null }, echo),
      }),
    },
    {
      method: 'POST',
      path: '/api/discussions/:id/messages',
      handle: ({ params, body }) => {
        if (body && body.messageId) return { code: 200, data: discussionHub.withdrawMessage(params.id, body.messageId, echo) };
        if (!body || !body.content) return { code: 400, data: { error: '缺少字段: content' } };
        return {
          code: 200,
          data: discussionHub.sendMessage({ discussionId: params.id, role: body.role, speaker: body.speaker, content: body.content, reEditOf: body.reEditOf }, echo),
        };
      },
    },

    // —— 子会议：列表 / 召集 / 详情 / 插话 / 收敛 ——
    get('/api/discussions/:id/submeetings', (ctx) => discussionHub.listSubmeetings(ctx.params.id, echo)),
    post('/api/discussions/:id/submeetings', ['title'], (body, params) =>
      discussionHub.convene({ discussionId: params.id, title: body.title, roles: body.roles, agenda: body.agenda }, echo)),
    { method: 'GET', path: '/api/submeetings/:id', handle: ({ params }) => ({ code: 200, data: discussionHub.getSubmeeting(params.id, echo) }) },
    post('/api/submeetings/:id/speak', ['content'], (body, params) =>
      discussionHub.speak(params.id, { role: body.role, speaker: body.speaker, content: body.content }, echo)),
    post('/api/submeetings/:id/pause', [], (body, params) => discussionHub.pause(params.id, echo)),
    post('/api/submeetings/:id/resume', [], (body, params) => discussionHub.resume(params.id, echo)),
    post('/api/submeetings/:id/conclude', ['conclusion'], (body, params) => discussionHub.conclude(params.id, { conclusion: body.conclusion }, echo)),

    // —— 多 Agent 并行运行时（agentRuntime）——
    {
      method: 'POST',
      path: '/api/tasks/:id/runTeam',
      handle: ({ body, params }) => {
        if (!body || !body.plan || !body.plan.length) {
          return { code: 400, data: { error: '缺少字段: plan（[{agentId, subtaskIds}] 非空数组）' } };
        }
        return { code: 202, data: agentRuntime.runTeam(params.id, body.plan, echo) };
      },
    },
    {
      method: 'GET',
      path: '/api/tasks/:id/agents',
      handle: ({ params }) => ({ code: 200, data: agentRuntime.listTeam(params.id, echo) }),
    },

    // —— 审批（approvalHub）——
    get('/api/approvals', (ctx) => approvalHub.list(ctx.query.get('status'), echo)),
    post('/api/approvals', ['kind'], (body) => approvalHub.request(body.kind, body.payload, null, echo)),
    {
      method: 'POST',
      path: '/api/approvals/:id/decide',
      handle: ({ body, params }) => {
        if (!body || body.approved === undefined) return { code: 400, data: { error: '缺少字段: approved' } };
        return { code: 200, data: approvalHub.decide(params.id, body.approved, echo) };
      },
    },
    get('/api/approvals/auto', () => approvalHub.getAuto(echo)),
    {
      method: 'POST',
      path: '/api/approvals/auto',
      handle: ({ body }) => {
        if (!body || body.enabled === undefined) return { code: 400, data: { error: '缺少字段: enabled' } };
        return { code: 200, data: approvalHub.setAuto(body.enabled, echo) };
      },
    },

    // —— 产出物（artifactStore）——
    get('/api/artifacts', (ctx) => artifactStore.list(ctx.query.get('taskId'), echo)),
    post('/api/artifacts', ['taskId', 'kind'], (body) => artifactStore.register(body, echo)),
  ];
}

module.exports = { createRoutes };
