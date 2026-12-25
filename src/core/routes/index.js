// 路由表（服务层，不计内核骨架）：把 lanServer 的 REST 路径集中成表驱动结构
// 支持同步/异步（Promise）处理结果：远程项目文件、git、SSH 探测都会返回 Promise，由分发层统一等待
function createRoutes({ eventBus, services, corsHeaders, getLan, getLocal }) {
  const {
    fileService, outlineService, gitService, terminalHost, systemMonitor, discussionHub, missionHub,
    approvalHub, artifactStore, modelService, projectService, skillConfig, projectSkill,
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
  // PUT 与 post 同一响应包装：服务层 cb 风格返回的实体统一包成 { code:200, data }
  const put = (path, fn) => ({
    method: 'PUT',
    path,
    handle: ({ body, params }) => Promise.resolve(fn(body || {}, params)).then((data) => ({ code: 200, data })),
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

  return [
    { method: 'GET', path: '/api/ping', handle: () => ({ code: 200, data: { ok: true, lan: getLan(), local: getLocal ? getLocal() : '' } }) },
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
    post('/api/models/:id/select', [], (body, params) => modelService.select(params.id, echo)),

    // —— IdeSkill 配置（内置 IdeSkill + 当前项目 .ksaIDE/Skill 动态岗位/通用技能总览）——
    get('/api/ide-skill', () => {
      const summary = skillConfig.summary();
      if (projectSkill) {
        const extra = projectSkill.summary();
        summary.agents = [...summary.agents, ...extra.agents];
        summary.skills = [...summary.skills, ...extra.skills];
      }
      return summary;
    }),
    get('/api/ide-skill/skill/:id', (ctx) => skillConfig.loadSkill(ctx.params.id)),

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
          data: discussionHub.sendMessage({ discussionId: params.id, role: body.role, speaker: body.speaker, content: body.content, reEditOf: body.reEditOf, modelId: body.modelId }, echo),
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

    // —— 主卡片 / 任务看板（missionHub）：澄清回答、取消、Fork、工作细节同源消息 ——
    get('/api/missions', (ctx) => missionHub.listMissions(ctx.query.get('projectId') || null, echo)),
    get('/api/missions/:id', (ctx) => missionHub.getMissionView(ctx.params.id, echo)),
    get('/api/missions/:id/work', (ctx) => missionHub.workMessages(ctx.params.id, ctx.query.get('subtaskId') || null, echo)),
    // —— 子沟通区（用户 ↔ 岗位执行人现场对话）——
    get('/api/missions/:id/subtasks/:subtaskId/messages', (ctx) => missionHub.listSubMessages(ctx.params.id, ctx.params.subtaskId, echo)),
    post('/api/missions/:id/subtasks/:subtaskId/messages', ['content'], (body, params) => missionHub.sendSubMessage(params.id, params.subtaskId, body.content, { quote: body.quote || null })),
    // —— 主沟通区消息重试（只重生成该条产品总监回复）——
    post('/api/messages/:id/retry', [], (body, params) => missionHub.retryMessage(params.id)),
    // —— 会议续聊与发言操作（结束后仍可发言；@ 谁谁回；未 @ 由产品总监对接）——
    post('/api/submeetings/:id/messages', ['content'], (body, params) => missionHub.sendMeetingMessage(params.id, body.content, { quote: body.quote || null })),
    post('/api/submeetings/:id/utterances/:utteranceId/delete', [], (body, params) => missionHub.deleteMeetingUtterance(params.id, params.utteranceId, echo)),
    post('/api/submeetings/:id/utterances/:utteranceId/regenerate', [], (body, params) => missionHub.regenerateMeetingUtterance(params.id, params.utteranceId)),
    post('/api/missions/:id/answer', ['questionId', 'answer'], (body, params) =>
      missionHub.answer(params.id, { questionId: body.questionId, answer: body.answer, source: body.source }, echo)),
    post('/api/missions/:id/cancel', [], (body, params) => missionHub.cancel(params.id, echo)),
    post('/api/missions/:id/pause', [], (body, params) => missionHub.pause(params.id, echo)),
    post('/api/missions/:id/resume', [], (body, params) => missionHub.resume(params.id, echo)),
    post('/api/missions/:id/followups/cancel', [], (body, params) => missionHub.cancelFollowUps(params.id, echo)),
    post('/api/missions/:id/fork', [], (body, params) => missionHub.fork(params.id, echo)),

    // —— 主卡片批次：工作安排编辑/确认、理解复述编辑/重生、后续启动建议保存/启动 ——
    put('/api/missions/:id/plan', (body, params) => missionHub.updatePlan(params.id, body, echo)),
    post('/api/missions/:id/plan/confirm', [], (body, params) => missionHub.confirmPlan(params.id, echo)),
    put('/api/missions/:id/understanding', (body, params) => missionHub.updateUnderstanding(params.id, body, echo)),
    post('/api/missions/:id/understanding/regenerate', [], (body, params) => missionHub.regenerateUnderstanding(params.id, echo)),
    {
      method: 'PUT',
      path: '/api/missions/:id/followups',
      handle: ({ body, params }) => {
        if (!body || !Array.isArray(body.items)) return { code: 400, data: { error: '缺少字段: items（数组）' } };
        return Promise.resolve(missionHub.updateFollowUps(params.id, body.items, echo)).then((data) => ({ code: 200, data }));
      },
    },
    post('/api/missions/:id/followups/:itemId/start', [], (body, params) => missionHub.startFollowUp(params.id, params.itemId, echo)),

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
    // 三档审批模式：manual 手动 / auto 自动（低风险放行、高风险 AI 审核）/ full 完全直接运行
    get('/api/approvals/mode', () => approvalHub.getMode(echo)),
    {
      method: 'POST',
      path: '/api/approvals/mode',
      handle: ({ body }) => {
        if (!body || !body.mode) return { code: 400, data: { error: '缺少字段: mode' } };
        return { code: 200, data: approvalHub.setMode(body.mode, echo) };
      },
    },

    // —— 产出物（artifactStore）——
    get('/api/artifacts', (ctx) => artifactStore.list(ctx.query.get('taskId'), echo)),
    post('/api/artifacts', ['taskId', 'kind'], (body) => artifactStore.register(body, echo)),
  ];
}

module.exports = { createRoutes };
