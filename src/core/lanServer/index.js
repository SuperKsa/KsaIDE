// 自研局域网 HTTP 服务（node:http，不引 express）：0.0.0.0 监听
// 端口 7788 被占用则顺延 7890；提供 /api/ping 与任务/会话/子任务/Agent/事件 REST
// 路由分发表驱动：先按路径段匹配（: 取参），路径命中再比方法，非法迁移 409 由编排层抛出
// M3 追加域服务路由：文件 / git / 终端（含 SSE 输出流）/ 系统监控
const http = require('node:http');
const os = require('node:os');

function findLanIp() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const entry of interfaces[name]) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
}

function startLanServer(eventBus, orchestrator, services) {
  const {
    fileService, outlineService, gitService, terminalHost, systemMonitor, discussionHub,
    agentRuntime, approvalHub, artifactStore, traeSessionService,
  } = services;
  // 多实例并行开发时端口可能被占：7788 → 7890 → 7910 顺延
  const candidatePorts = [7788, 7890, 7910];
  const lanIp = findLanIp();
  let currentLan = '';
  const echo = (value) => value; // 编排层回调同步回传，直接把结果交还路由层
  // 渲染层以 file:// 起页，跨源读取接口需放行（M2 联调）
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  };

  const get = (path, fn) => ({ method: 'GET', path, handle: (ctx) => ({ code: 200, data: fn(ctx) }) });
  // 裸字节 GET：handle 返回 result.raw = { contentType, buffer }，由 respond 直接写出二进制
  const rawGet = (path, fn) => ({ method: 'GET', path, handle: (ctx) => ({ code: 200, raw: fn(ctx) }) });
  // 字段校验收在路由边界：缺字段 400；状态机非法迁移 409 / 实体缺失 404 由外层统一翻译
  const post = (path, fields, fn) => ({
    method: 'POST',
    path,
    handle: ({ body, params }) => {
      const missing = fields.find((field) => !(body && body[field]));
      if (missing) return { code: 400, data: { error: `缺少字段: ${missing}` } };
      return { code: 200, data: fn(body, params) };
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

  const routes = [
    { method: 'GET', path: '/api/ping', handle: () => ({ code: 200, data: { ok: true, lan: currentLan } }) },
    get('/api/tasks', () => orchestrator.listTasks(echo)),
    post('/api/tasks', ['title'], (body) => orchestrator.createTask({ title: body.title }, (created) => created.task)),
    { method: 'GET', path: '/api/tasks/:id', handle: ({ params }) => ({ code: 200, data: orchestrator.getTask(params.id, echo) }) },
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
        return { code: 200, data: fileService.write(body.path, body.content, echo, { source: body.source }) };
      },
    },
    // 精修：大纲 / 时间线（快照）/ 快照详情 / 媒体原始字节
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

    // —— 终端（terminalHost，输出走 SSE）——
    get('/api/terminals', () => terminalHost.list(echo)),
    post('/api/terminals', [], (body) => terminalHost.create(body && body.cwd, echo)),
    post('/api/terminals/:id/input', ['data'], (body, params) => terminalHost.input(params.id, body.data, echo)),
    post('/api/terminals/:id/resize', ['cols', 'rows'], (body, params) => terminalHost.resize(params.id, body.cols, body.rows, echo)),
    post('/api/terminals/:id/close', [], (body, params) => terminalHost.close(params.id, echo)),
    {
      method: 'GET',
      path: '/api/terminals/:id/stream',
      handle: (ctx) => {
        const exists = terminalHost.list(echo).some((item) => item.id === ctx.params.id);
        if (!exists) return { code: 404, data: { error: `终端不存在: ${ctx.params.id}` } };
        return { stream: () => attachTerminalStream(ctx) };
      },
    },

    // —— 系统监控（systemMonitor，1 秒粒度采样）——
    get('/api/system/monitor', () => systemMonitor.read(echo)),

    // —— 本次 Trae 会话数据文件（session_memory jsonl 直接加载展示）——
    get('/api/trae-session', () => {
      const { files, turns } = traeSessionService.readTurns();
      return { sessionId: traeSessionService.sessionId, files, turns };
    }),
    post('/api/trae-session/sync', [], () => traeSessionService.sync(echo)),

    // —— 讨论室（discussionHub）：discussion CRUD ——
    get('/api/discussions', () => discussionHub.listDiscussions(echo)),
    post('/api/discussions', ['title'], (body) => discussionHub.createDiscussion({ title: body.title }, echo)),
    post('/api/discussions/:id/rename', ['title'], (body, params) => discussionHub.renameDiscussion(params.id, body.title, echo)),
    post('/api/discussions/:id/close', [], (body, params) => discussionHub.closeDiscussion(params.id, echo)),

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
    post('/api/discussions/:id/messages/reEdit', ['messageId', 'content'], (body, params) =>
      discussionHub.reEditMessage(params.id, { messageId: body.messageId, content: body.content }, echo)),
    post('/api/discussions/:id/digest', [], (body, params) =>
      discussionHub.digest({ ...(body || {}), discussionId: params.id }, echo)),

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
    // runTeam 立即返回 202：执行单元在后台并行推进，轮询 /api/tasks/:id/agents 看状态
    {
      method: 'POST',
      path: '/api/tasks/:id/runTeam',
      handle: ({ body, params }) => {
        // plan 是非空数组才放行（post 构造器的真值校验拦不住空数组）
        if (!body || !body.plan || !body.plan.length) {
          return { code: 400, data: { error: '缺少字段: plan（[{agentId, subtaskIds}] 非空数组）' } };
        }
        return { code: 202, data: agentRuntime.runTeam(params.id, body.plan, echo) };
      },
    },
    // :id 取参显式声明（与 GET /api/tasks/:id 同风格）；任务实体缺失由编排层抛 404
    {
      method: 'GET',
      path: '/api/tasks/:id/agents',
      handle: ({ params }) => ({ code: 200, data: agentRuntime.listTeam(params.id, echo) }),
    },

    // —— 审批（approvalHub）——
    get('/api/approvals', (ctx) => approvalHub.list(ctx.query.get('status'), echo)),
    post('/api/approvals', ['kind'], (body) => approvalHub.request(body.kind, body.payload, null, echo)),
    // decide 的 approved 是布尔（false 合法）、auto 开关的 enabled 同理，真值校验会误伤，单独手写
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

  // 表驱动分发：命中路径但方法不符 → 405，全未命中 → 404；response 交给需要裸写响应的路由（SSE）
  function dispatch(method, path, query, body, response) {
    const segments = path.split('/').filter(Boolean);
    let pathMatched = false;
    for (const route of routes) {
      const routeSegments = route.path.split('/').filter(Boolean);
      if (routeSegments.length !== segments.length) continue;
      const params = {};
      let matched = true;
      for (let i = 0; i < routeSegments.length; i += 1) {
        const expected = routeSegments[i];
        if (expected.startsWith(':')) params[expected.slice(1)] = decodeURIComponent(segments[i]);
        else if (expected !== segments[i]) { matched = false; break; }
      }
      if (!matched) continue;
      pathMatched = true;
      if (route.method === method) return route.handle({ params, query, body, response });
    }
    if (pathMatched) return { code: 405, data: { error: `方法不允许: ${method}` } };
    return { code: 404, data: { error: `路由不存在: ${path}` } };
  }

  function respond(response, result) {
    // 精修：媒体原始字节（/api/file/raw）：直接写 Content-Type/Content-Length + buffer
    if (result.raw) {
      response.writeHead(200, {
        'Content-Type': result.raw.contentType, 'Content-Length': result.raw.buffer.length, ...corsHeaders,
      });
      response.end(result.raw.buffer);
      return;
    }
    response.writeHead(result.code, { 'Content-Type': 'application/json', ...corsHeaders });
    response.end(JSON.stringify(result.data));
  }

  function readBody(request, done) {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => done(raw));
  }

  const server = http.createServer((request, response) => {
    if (request.method === 'OPTIONS') { // 跨源预检
      response.writeHead(204, corsHeaders);
      response.end();
      return;
    }
    const [path, search = ''] = request.url.split('?');
    readBody(request, (raw) => {
      let body = null;
      if (raw) {
        try { body = JSON.parse(raw); }
        catch { return respond(response, { code: 400, data: { error: '请求体不是合法 JSON' } }); }
      }
      let result;
      try {
        result = dispatch(request.method, path, new URLSearchParams(search), body, response);
      } catch (error) {
        // 编排层抛出的非法迁移(409)/实体缺失(404)在此翻译成 HTTP 响应，原因原样带出
        result = { code: error.status || 500, data: { error: error.message } };
      }
      if (result.stream) { // SSE 路由已接管响应，不再走 JSON 应答
        result.stream();
        return;
      }
      respond(response, result);
    });
  });

  function tryListen(index) {
    const port = candidatePorts[index];
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE' && index + 1 < candidatePorts.length) {
        tryListen(index + 1);
        return;
      }
      throw error;
    });
    server.listen(port, '0.0.0.0', () => {
      currentLan = `http://${lanIp}:${port}`;
      // 经事件总线广播，core 入口订阅后向 main 上报 coreReady
      eventBus.publish('lanListening', currentLan);
      console.log(`[core] lanServer 监听 http://0.0.0.0:${port} → ${currentLan}`);
    });
  }

  tryListen(0);
  return server;
}

module.exports = { startLanServer };
