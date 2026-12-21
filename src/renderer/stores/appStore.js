// 应用状态仓：以 core REST 为真值——启动全量拉取（tasks/agents/sessions/discussions），
// onCoreEvent 的状态事件只触发增量拉取或实体合并；M4 起讨论/消息/子会议全部来自
// discussionHub（projects 只余文件/终端等右列视图 mock，M5 起逐项替换为 core 数据源）
(function () {
  const stores = window.soloStores;

  // 项目工厂：第二个项目与运行时新增的项目 TAB 共用一套精简 mock（讨论已迁 core，此处不再有讨论数据）
  const makeProject = (id, name) => {
    return {
      id,
      name,
      task: { done: 2, total: 4, current: '布局骨架走查' },
      team: [
        { name: '架构师', role: '守门', status: '运行中' },
        { name: '核心组', role: '服务层', status: '运行中' },
        { name: '控件组', role: 'UI', status: '等待' },
        { name: '测试组', role: '验收', status: '等待' },
      ],
      artifacts: [
        { name: '技术方案.md', path: 'docs/' },
        { name: '工作交接文档.md', path: '.' },
        { name: 'layout.css', path: 'src/renderer/styles/' },
      ],
      openFiles: [
        { id: 'f-html', title: 'index.html' },
        { id: 'f-theme', title: 'theme.css' },
      ],
      tree: [
        {
          id: 'n-root', label: name, kind: 'folder', expanded: true,
          children: [
            {
              id: 'n-src', label: 'src', kind: 'folder', expanded: true,
              children: [
                { id: 'n-renderer', label: 'renderer', kind: 'folder', expanded: true, children: [{ id: 'f-html', label: 'index.html', kind: 'file' }] },
                { id: 'f-pkg', label: 'package.json', kind: 'file' },
              ],
            },
          ],
        },
      ],
      terminals: [
        { id: 't1', title: '终端1', cwd: 'd:\\JOB\\KsaIDE2' },
        { id: 't2', title: '终端2', cwd: 'd:\\JOB\\KsaIDE2\\solo-studio' },
      ],
      activeTerminalId: 't1',
    };
  };

  const projects = [
    {
      id: 'p1',
      name: 'Solo 复刻',
      task: { done: 3, total: 5, current: '任务状态行上弹面板' },
      team: [
        { name: '架构师', role: '守门', status: '运行中' },
        { name: '核心组', role: '服务层', status: '运行中' },
        { name: '控件组', role: 'UI', status: '运行中' },
        { name: '视图组', role: '布局', status: '运行中' },
        { name: '测试组', role: '验收', status: '等待' },
      ],
      artifacts: [
        { name: '技术方案.md', path: 'docs/' },
        { name: '工作交接文档.md', path: '.' },
        { name: 'eventBus', path: 'src/core/eventBus/' },
        { name: 'lanServer', path: 'src/core/lanServer/' },
        { name: 'm1-layout.png', path: 'docs/screenshots/' },
      ],
      openFiles: [
        { id: 'f-html', title: 'index.html' },
        { id: 'f-theme', title: 'theme.css' },
        { id: 'f-app', title: 'app.js' },
      ],
      tree: [
        {
          id: 'n-root', label: 'solo-studio', kind: 'folder', expanded: true,
          children: [
            {
              id: 'n-src', label: 'src', kind: 'folder', expanded: true,
              children: [
                {
                  id: 'n-main', label: 'main', kind: 'folder', expanded: true,
                  children: [
                    { id: 'f-mainidx', label: 'index.js', kind: 'file' },
                    { id: 'f-preload', label: 'preload.js', kind: 'file' },
                  ],
                },
                {
                  id: 'n-renderer', label: 'renderer', kind: 'folder', expanded: true,
                  children: [
                    { id: 'f-html', label: 'index.html', kind: 'file' },
                    { id: 'f-app', label: 'app.js', kind: 'file' },
                    {
                      id: 'n-styles', label: 'styles', kind: 'folder', expanded: true,
                      children: [
                        { id: 'f-theme', label: 'theme.css', kind: 'file' },
                        { id: 'f-layout', label: 'layout.css', kind: 'file' },
                      ],
                    },
                  ],
                },
              ],
            },
            { id: 'f-pkg', label: 'package.json', kind: 'file' },
          ],
        },
      ],
      terminals: [
        { id: 't1', title: '终端1', cwd: 'd:\\JOB\\KsaIDE2' },
        { id: 't2', title: '终端2', cwd: 'd:\\JOB\\KsaIDE2\\solo-studio' },
        { id: 't3', title: '终端3', cwd: 'C:\\Users\\cr180' },
      ],
      activeTerminalId: 't1',
    },
    makeProject('p2', '官网改版'),
  ];

  const store = stores.createStore({
    projects,
    activeProjectId: 'p1',
    activeFileId: 'f-html',
    activeTerminalId: 't1',
    selectedMessageId: null,
    collapsedMessageIds: [],
    popupTab: null, // null=上弹面板收起 / team|artifacts|terminals
    coreLan: null, // coreReady 事件带来的服务地址，一切 REST 都以它为根
    coreLoaded: false, // 首次拿到地址只全量加载一次
    // —— core 真实数据（REST 为真值）——
    tasks: [],
    agents: [],
    sessions: [],
    taskDetail: null, // GET /api/tasks/:id 结果，产出物/终端计数接线点（M3/M5 补端点字段）
    activeTaskId: null, // 状态行展示的当前任务
    // —— 讨论室（M4，discussionHub 真值）——
    discussions: [], // 讨论列表（含已关闭，视图只显示 open）
    messages: {}, // discussionId → message[]（活动流）
    submeetings: {}, // discussionId → submeeting[]（详情态另存 transcript）
    activeDiscussionId: null, // 当前讨论（加载后取第一条 = 默认讨论）
    activeSubmeetingId: null, // 子会议详情态（左列内详情，null = 消息流）
    // —— 发送框底栏三控件（mock 选项，M5 接真实配置）——
    autoApprove: false,
    selectedAgent: 'coder',
    selectedModel: 'mock-fast',
  });

  const activeProject = (state) => state.projects.find((project) => project.id === state.activeProjectId);

  const moveItem = (list, from, to) => {
    const next = [...list];
    next.splice(to, 0, next.splice(from, 1)[0]);
    return next;
  };

  // —— core REST 访问（渲染层只经 lanServer，地址来自 coreReady 事件）——
  const getJson = (path) => fetch(store.get().coreLan + path).then((res) => res.json());

  // 状态机操作统一 POST：真值回传由 core 事件驱动，这里只发命令；返回解析结果供动作衔接
  const postJson = (path, body = {}) => {
    const { coreLan } = store.get();
    if (!coreLan) return Promise.resolve(null); // core 尚未上线，无地址可发
    return fetch(coreLan + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then((res) => res.json());
  };

  // 当前任务挑选：指定 id（新建任务）优先 → 运行中池 → 池内最近更新
  const pickActiveTask = (tasks, preferredId) => {
    if (preferredId && tasks.some((task) => task.id === preferredId)) return preferredId;
    const running = tasks.filter((task) => task.status === 'running');
    const pool = running.length ? running : tasks;
    if (!pool.length) return null;
    return pool.reduce((latest, task) => (task.updatedAt > latest.updatedAt ? task : latest)).id;
  };

  // 任务详情：产出物/终端计数读 GET /api/tasks/:id（M3/M5 补字段前恒为 0）
  const syncTaskDetail = (taskId) => {
    if (!taskId || !store.get().coreLan) {
      store.set({ taskDetail: null });
      return;
    }
    getJson(`/api/tasks/${taskId}`).then((detail) => store.set({ taskDetail: detail }));
  };

  // 任务列表拉取：进度与状态一律以 REST 回读为准
  const syncTasks = (preferredId = null) => {
    if (!store.get().coreLan) return; // core 未上线，等 coreReady 地址到达再拉
    getJson('/api/tasks').then((tasks) => {
      const activeTaskId = pickActiveTask(tasks, preferredId || store.get().activeTaskId);
      store.set({ tasks, activeTaskId });
      syncTaskDetail(activeTaskId);
    });
  };

  const mergeSession = (session) => {
    const state = store.get();
    const exists = state.sessions.some((item) => item.id === session.id);
    store.set({
      sessions: exists ? state.sessions.map((item) => (item.id === session.id ? session : item)) : [...state.sessions, session],
    });
  };

  // —— 讨论室同步（M4）：REST 为真值，事件只触发拉取 ——
  // 本地拖动换位的顺序在每次回读后保留：已知讨论按本地次序取 REST 新值，新讨论追加在后
  const mergeDiscussionOrder = (local, incoming) => {
    const ids = local.map((item) => item.id);
    const known = incoming
      .filter((item) => ids.includes(item.id))
      .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    const fresh = incoming.filter((item) => !ids.includes(item.id));
    return [...known, ...fresh];
  };

  const syncMessages = (discussionId) => {
    if (!discussionId || !store.get().coreLan) return;
    getJson(`/api/discussions/${discussionId}/messages`).then((page) => {
      store.set({ messages: { ...store.get().messages, [discussionId]: page.items } });
    });
  };

  const syncSubmeetings = (discussionId) => {
    if (!discussionId || !store.get().coreLan) return;
    getJson(`/api/discussions/${discussionId}/submeetings`).then((items) => {
      store.set({ submeetings: { ...store.get().submeetings, [discussionId]: items } });
    });
  };

  // 子会议详情：带回 transcript 的完整实体，覆盖列表条目
  const syncSubmeeting = (submeetingId) => {
    if (!submeetingId || !store.get().coreLan) return;
    getJson(`/api/submeetings/${submeetingId}`).then((detail) => {
      const state = store.get();
      store.set({
        submeetings: { ...state.submeetings, [detail.discussionId]: (state.submeetings[detail.discussionId] || []).map((item) => (item.id === detail.id ? detail : item)) },
      });
    });
  };

  // 讨论列表回读：activeDiscussionId 保持有效（新建优先，否则第一条 = 默认讨论）
  const syncDiscussions = (preferredId = null) => {
    if (!store.get().coreLan) return;
    getJson('/api/discussions').then((list) => {
      const discussions = mergeDiscussionOrder(store.get().discussions, list);
      const open = discussions.filter((item) => item.status === 'open');
      const preferred = preferredId || store.get().activeDiscussionId;
      const activeDiscussionId = open.some((item) => item.id === preferred) ? preferred : (open[0] ? open[0].id : null);
      store.set({ discussions, activeDiscussionId });
      syncMessages(activeDiscussionId);
      syncSubmeetings(activeDiscussionId);
    });
  };

  const selectors = {
    activeTask: (state) => state.tasks.find((task) => task.id === state.activeTaskId) || null,
    // 主会话（PM 拍板：单任务单主会话，task.status 镜像它）
    mainSession: (state) => {
      const task = selectors.activeTask(state);
      if (!task) return null;
      const own = state.sessions.filter((session) => session.taskId === task.id);
      return (
        own.find((session) => session.status === 'running') ||
        own.find((session) => session.status === 'paused') ||
        own.find((session) => session.status === 'pending') ||
        own[0] ||
        null
      );
    },
    // —— 讨论室选择器（M4）——
    visibleDiscussions: (state) => state.discussions.filter((item) => item.status === 'open'),
    activeDiscussion: (state) => state.discussions.find((item) => item.id === state.activeDiscussionId) || null,
    currentMessages: (state) => state.messages[state.activeDiscussionId] || [],
    currentSubmeetings: (state) => state.submeetings[state.activeDiscussionId] || [],
    activeSubmeeting: (state) => (state.submeetings[state.activeDiscussionId] || []).find((item) => item.id === state.activeSubmeetingId) || null,
  };

  const actions = {
    // core 地址到达即全量加载一次；coreReady 与事件补发都带 lan，coreLoaded 保证只拉一次
    setCoreLan(lan) {
      const loaded = store.get().coreLoaded;
      store.set({ coreLan: lan });
      if (lan && !loaded) {
        store.set({ coreLoaded: true });
        actions.loadCore();
      }
    },
    // 启动全量拉取：任务 / 团队 / 会话 / 讨论
    loadCore() {
      Promise.all([getJson('/api/tasks'), getJson('/api/agents'), getJson('/api/sessions')]).then(([tasks, agents, sessions]) => {
        actions.applySnapshot({ tasks, agents, sessions });
      });
      syncDiscussions(); // 讨论室首启回读（activeDiscussionId 落到默认讨论）
    },
    // REST 快照入库并解析当前任务（探针与 loadCore 共用入口）
    applySnapshot({ tasks, agents, sessions }) {
      const activeTaskId = pickActiveTask(tasks, store.get().activeTaskId);
      store.set({ tasks, agents, sessions, activeTaskId });
      syncTaskDetail(activeTaskId);
    },
    // core 事件总入口：维护地址 + 按事件类型增量拉取/合并（REST 为真值）
    handleCoreEvent(payload) {
      actions.setCoreLan(payload.lan);
      if (payload.event === 'taskCreated') {
        syncTasks(payload.data.id); // 新建任务即成为当前任务
      } else if (payload.event === 'taskUpdated' || payload.event === 'subtaskAdvanced') {
        syncTasks(); // 进度/状态回读
      } else if (payload.event === 'sessionStateChanged') {
        mergeSession(payload.data);
        syncTasks(); // task.status 镜像主 session，随事件回读（活动条目已由 core 落讨论消息流）
      } else if (payload.event === 'discussionCreated') {
        syncDiscussions(payload.data.id); // 新建讨论即成为当前讨论
      } else if (payload.event === 'messageSent' || payload.event === 'messageWithdrawn') {
        syncMessages(payload.data.discussionId);
      } else if (payload.event === 'submeetingConvened' || payload.event === 'submeetingConcluded') {
        syncSubmeetings(payload.data.discussionId);
        if (payload.data.id === store.get().activeSubmeetingId) syncSubmeeting(payload.data.id);
      }
    },

    switchProject(id) {
      const state = store.get();
      const project = state.projects.find((item) => item.id === id);
      store.set({
        activeProjectId: id,
        activeFileId: project.openFiles[0].id,
        activeTerminalId: project.activeTerminalId,
        popupTab: null,
        activeSubmeetingId: null, // 讨论是全局的，仅收起子会议详情态
        selectedMessageId: null,
        collapsedMessageIds: [],
      });
    },
    addProject() {
      const state = store.get();
      const index = state.projects.length + 1;
      const project = makeProject(`p${Date.now()}`, `新项目 ${index}`);
      store.set({
        projects: [...state.projects, project],
        activeProjectId: project.id,
        activeFileId: project.openFiles[0].id,
        activeTerminalId: project.activeTerminalId,
        popupTab: null,
        activeSubmeetingId: null,
        selectedMessageId: null,
        collapsedMessageIds: [],
      });
    },
    // 切换讨论：拉取该讨论的消息与子会议，收起子会议详情态
    switchDiscussion(id) {
      store.set({ activeDiscussionId: id, activeSubmeetingId: null, selectedMessageId: null, collapsedMessageIds: [] });
      syncMessages(id);
      syncSubmeetings(id);
    },
    addDiscussion() {
      const state = store.get();
      const title = `新讨论 ${state.discussions.length + 1}`;
      postJson('/api/discussions', { title }).then((discussion) => {
        if (discussion) actions.switchDiscussion(discussion.id); // 事件 discussionCreated 会同步列表
      });
    },
    // 重命名（TAB 双击/右键）：REST 回读后由 syncDiscussions 刷新标题
    renameDiscussion(id, title) {
      if (!title.trim()) return;
      postJson(`/api/discussions/${id}/rename`, { title: title.trim() }).then(() => syncDiscussions());
    },
    // 关闭讨论：core 侧"至少保留一个"规则拒绝时静默不动（与 M2ui 行为一致）
    closeDiscussion(id) {
      postJson(`/api/discussions/${id}/close`).then(() => syncDiscussions(id === store.get().activeDiscussionId ? null : id));
    },
    // 拖动换位（本地视图顺序，回读后由 mergeDiscussionOrder 保留），被拖动的讨论同时成为当前讨论
    reorderDiscussions(from, to) {
      const state = store.get();
      const discussions = moveItem(state.discussions, from, to);
      store.set({ discussions, activeDiscussionId: discussions[to].id });
    },
    // 用户消息撤回：原件转"已撤回"占位并剔出上下文预算（事件 messageWithdrawn 驱动回读）
    withdrawMessage(messageId) {
      postJson(`/api/discussions/${store.get().activeDiscussionId}/messages`, { messageId });
    },
    // 编辑重发：原件（若在场）撤回，内容重发为新消息
    reEditMessage(messageId, content) {
      const trimmed = (content || '').trim();
      if (!trimmed) return;
      postJson(`/api/discussions/${store.get().activeDiscussionId}/messages/reEdit`, { messageId, content: trimmed });
    },
    // —— 子会议详情态（左列内详情，带返回）——
    openSubmeeting(submeetingId) {
      store.set({ activeSubmeetingId: submeetingId });
      syncSubmeeting(submeetingId);
    },
    closeSubmeeting() {
      store.set({ activeSubmeetingId: null });
    },
    // 插话：输入即 speak（Enter/按钮都走这里），回传即刷新详情与列表
    speakSubmeeting(content) {
      const trimmed = (content || '').trim();
      if (!trimmed) return;
      const submeetingId = store.get().activeSubmeetingId;
      postJson(`/api/submeetings/${submeetingId}/speak`, { content: trimmed }).then((detail) => {
        if (detail && detail.id) {
          const state = store.get();
          store.set({ submeetings: { ...state.submeetings, [detail.discussionId]: (state.submeetings[detail.discussionId] || []).map((item) => (item.id === detail.id ? detail : item)) } });
        }
      });
    },
    concludeSubmeeting(conclusion) {
      const submeetingId = store.get().activeSubmeetingId;
      postJson(`/api/submeetings/${submeetingId}/conclude`, { conclusion }).then(() => {
        syncSubmeetings(store.get().activeDiscussionId);
        syncSubmeeting(submeetingId);
      });
    },
    toggleMessage(id, collapsed) {
      const state = store.get();
      const next = collapsed
        ? [...state.collapsedMessageIds, id]
        : state.collapsedMessageIds.filter((item) => item !== id);
      store.set({ collapsedMessageIds: next });
    },
    selectMessage(id) {
      store.set({ selectedMessageId: id });
    },
    togglePopup(tabId) {
      const state = store.get();
      store.set({ popupTab: state.popupTab === tabId ? null : tabId });
    },
    // 发送 ⇄ 停止：running→POST pause（紧急暂停，不消费输入）；
    // 否则先把消息 POST 进当前讨论（产品总监规则响应经 messageSent 事件回流），再按会话状态 resume/start
    toggleSend(text) {
      const state = store.get();
      const session = selectors.mainSession(state);
      if (session && session.status === 'running') {
        postJson(`/api/sessions/${session.id}/pause`);
        return;
      }
      const content = (text || '').trim();
      if (content && state.activeDiscussionId) {
        postJson(`/api/discussions/${state.activeDiscussionId}/messages`, { role: 'user', content });
      }
      if (!session) return;
      if (session.status === 'paused') postJson(`/api/sessions/${session.id}/resume`);
      else if (session.status === 'pending') postJson(`/api/sessions/${session.id}/start`);
    },
    toggleAutoApprove() {
      store.set({ autoApprove: !store.get().autoApprove });
    },
    selectAgent(id) {
      store.set({ selectedAgent: id });
    },
    selectModel(id) {
      store.set({ selectedModel: id });
    },
    switchFile(id) {
      store.set({ activeFileId: id });
    },
    // 文件树单击文件：不在打开列表里则补进 TAB 再激活（mock 视图行为）
    openFile(id, title) {
      const state = store.get();
      const project = activeProject(state);
      const exists = project.openFiles.some((file) => file.id === id);
      const openFiles = exists ? project.openFiles : [...project.openFiles, { id, title }];
      store.set({
        projects: state.projects.map((item) => (item.id === project.id ? { ...item, openFiles } : item)),
        activeFileId: id,
      });
    },
    closeFile(id) {
      const state = store.get();
      const project = activeProject(state);
      if (project.openFiles.length === 1) return; // 至少保留一个编辑 TAB
      const openFiles = project.openFiles.filter((file) => file.id !== id);
      const nextActive = state.activeFileId === id ? openFiles[0].id : state.activeFileId;
      store.set({
        projects: state.projects.map((item) => (item.id === project.id ? { ...item, openFiles } : item)),
        activeFileId: nextActive,
      });
    },
    switchTerminal(id) {
      store.set({ activeTerminalId: id });
    },
    closeTerminal(id) {
      const state = store.get();
      const project = activeProject(state);
      if (project.terminals.length === 1) return; // 至少保留一个终端
      const terminals = project.terminals.filter((item) => item.id !== id);
      const nextActive = state.activeTerminalId === id ? terminals[0].id : state.activeTerminalId;
      store.set({
        projects: state.projects.map((item) => (item.id === project.id ? { ...item, terminals, activeTerminalId: nextActive } : item)),
        activeTerminalId: nextActive,
      });
    },
    // 右键菜单动作占位：M3 接 core fileService 后在此分发
    fileMenuAction(actionId, node) {
      console.log(`[mock] 文件菜单动作 ${actionId} → ${node.label}`);
    },
    // git 按钮占位：M3 接 gitService
    showGitPlaceholder() {
      console.log('[mock] Git 面板 M3 接入');
    },
  };

  stores.appStore = { store, actions, selectors };

  // 订阅 core 经 main 转发的事件：事件只驱动拉取/合并，真值始终是 REST
  window.soloBridge.onCoreEvent(actions.handleCoreEvent);
})();
