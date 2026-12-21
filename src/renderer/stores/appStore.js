// 应用状态仓：M2 起以 core REST 为真值——启动全量拉取（tasks/agents/sessions），
// onCoreEvent 的状态事件只触发增量拉取或实体合并；本地 projects 结构保留 M1 的
// 讨论/文件/终端视图数据，M3/M4/M5 逐项替换为 core 数据源
(function () {
  const stores = window.soloStores;

  // 项目工厂：第二个项目与运行时新增的项目 TAB 共用一套精简 mock
  const makeProject = (id, name) => {
    const mainDiscussionId = `${id}-d1`;
    const subDiscussionId = `${id}-d2`;
    return {
      id,
      name,
      discussions: [
        { id: mainDiscussionId, title: `${name} · 主讨论` },
        { id: subDiscussionId, title: '子会议 · 需求拆解' },
      ],
      messages: {
        [mainDiscussionId]: [
          { id: `${id}-m1`, kind: 'user', title: '我', meta: '09:30', content: `${name}：按里程碑计划推进，本轮先完成布局骨架。` },
          { id: `${id}-m2`, kind: 'agent', title: '产品总监', meta: '09:31', badge: { text: '已回复', kind: 'ok' }, content: '已拆解为 4 个子任务，讨论室与任务状态行就绪。' },
          { id: `${id}-m3`, kind: 'submeeting', title: '子会议：范围确认', meta: '09:40', badge: { text: '已完成', kind: 'ok' }, conclusion: '本期只做布局与控件，业务逻辑留到下个里程碑接入。' },
        ],
        [subDiscussionId]: [
          { id: `${id}-m4`, kind: 'submeeting', title: '子会议：验收标准', meta: '09:50', badge: { text: '进行中', kind: 'info' }, conclusion: '截图可辨认四层布局，main+core 总行数 ≤900。' },
        ],
      },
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
      discussions: [
        { id: 'd11', title: '主讨论 · 布局走查' },
        { id: 'd12', title: '子会议 · 控件规范' },
        { id: 'd13', title: '子会议 · 终端皮肤' },
      ],
      messages: {
        d11: [
          { id: 'm1', kind: 'user', title: '我', meta: '10:02', content: '按技术方案第 6 节把左右布局搭出来，控件全部自研，不引第三方库。' },
          { id: 'm2', kind: 'agent', title: '架构师', meta: '10:03', badge: { text: '已回复', kind: 'ok' }, content: '目录按 ui / views / stores / styles 分层，模块间只经一级公共回调。' },
          { id: 'm3', kind: 'submeeting', title: '子会议：紧凑主题取值', meta: '10:10', badge: { text: '已完成', kind: 'ok' }, conclusion: '基础边距 6-8px、圆角 2-3px、字号 12-13px，深色高密度、细边框分隔。' },
          { id: 'm4', kind: 'submeeting', title: '子会议：窗口控制通道', meta: '10:15', badge: { text: '进行中', kind: 'info' }, conclusion: 'main 新增 windowMinimize / windowMaximize / windowClose 三通道并经 preload 暴露。' },
          { id: 'm5', kind: 'agent', title: '产品总监', meta: '10:18', content: 'M2 把发送⇄停止、任务状态行、上弹面板接到 core 的真实 REST/事件上。' },
        ],
        d12: [
          { id: 'm6', kind: 'user', title: '我', meta: '11:00', content: '卡片收起展开一律用图标，不要文字按钮。' },
          { id: 'm7', kind: 'submeeting', title: '子会议：控件回调约定', meta: '11:08', badge: { text: '已完成', kind: 'ok' }, conclusion: '控件全部 onXxx 回调对外，禁止直接操作外部模块内部状态。' },
        ],
        d13: [
          { id: 'm8', kind: 'submeeting', title: '子会议：终端标题栏监控', meta: '14:20', badge: { text: '进行中', kind: 'info' }, conclusion: '标题栏展示 windows · CPU 70% · 内存 23GB/24GB，M1 用静态 mock。' },
        ],
      },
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
    activeDiscussionId: 'd11',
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

  const timeText = () => new Date().toTimeString().slice(0, 5);

  // —— core REST 访问（渲染层只经 lanServer，地址来自 coreReady 事件）——
  const getJson = (path) => fetch(store.get().coreLan + path).then((res) => res.json());

  // 状态机操作统一 POST：真值回传由 core 事件驱动，这里只发命令
  const postJson = (path) => {
    const { coreLan } = store.get();
    if (!coreLan) return; // core 尚未上线，无地址可发
    fetch(coreLan + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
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

  // session 状态变化 → 当前讨论里的活动流条目（M4 讨论室落地前先落在本地 discussion）
  const activityLabels = {
    pending: '会话已创建',
    running: '会话已启动',
    paused: '会话已暂停',
    completed: '会话已完成',
    failed: '会话失败',
    stopped: '会话已停止',
  };

  const appendMessage = (entry) => {
    const state = store.get();
    const project = activeProject(state);
    store.set({
      projects: state.projects.map((item) =>
        item.id === project.id
          ? { ...item, messages: { ...item.messages, [state.activeDiscussionId]: [...item.messages[state.activeDiscussionId], entry] } }
          : item
      ),
    });
  };

  const pushSessionActivity = (session) => {
    appendMessage({
      id: `activity-${session.id}-${session.status}-${Date.now()}`,
      kind: 'activity',
      title: activityLabels[session.status],
      badge: { text: 'core', kind: 'info' },
      meta: timeText(),
      content: `会话 ${session.id} · 目标：${session.goal}`,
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
    // 启动全量拉取：任务 / 团队 / 会话
    loadCore() {
      Promise.all([getJson('/api/tasks'), getJson('/api/agents'), getJson('/api/sessions')]).then(([tasks, agents, sessions]) => {
        actions.applySnapshot({ tasks, agents, sessions });
      });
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
        pushSessionActivity(payload.data);
        syncTasks(); // task.status 镜像主 session，随事件回读
      }
    },

    switchProject(id) {
      const state = store.get();
      const project = state.projects.find((item) => item.id === id);
      store.set({
        activeProjectId: id,
        activeDiscussionId: project.discussions[0].id,
        activeFileId: project.openFiles[0].id,
        activeTerminalId: project.activeTerminalId,
        popupTab: null,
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
        activeDiscussionId: project.discussions[0].id,
        activeFileId: project.openFiles[0].id,
        activeTerminalId: project.activeTerminalId,
        popupTab: null,
        selectedMessageId: null,
        collapsedMessageIds: [],
      });
    },
    switchDiscussion(id) {
      store.set({ activeDiscussionId: id, selectedMessageId: null, collapsedMessageIds: [] });
    },
    addDiscussion() {
      const state = store.get();
      const project = activeProject(state);
      const discussion = { id: `${project.id}-d${Date.now()}`, title: `新讨论 ${project.discussions.length + 1}` };
      store.set({
        projects: state.projects.map((item) =>
          item.id === project.id ? { ...item, discussions: [...item.discussions, discussion], messages: { ...item.messages, [discussion.id]: [] } } : item
        ),
        activeDiscussionId: discussion.id,
        selectedMessageId: null,
        collapsedMessageIds: [],
      });
    },
    // 产品规则：至少保留一个讨论，不允许关空
    closeDiscussion(id) {
      const state = store.get();
      const project = activeProject(state);
      if (project.discussions.length === 1) return;
      const discussions = project.discussions.filter((item) => item.id !== id);
      const nextActive = state.activeDiscussionId === id ? discussions[0].id : state.activeDiscussionId;
      store.set({
        projects: state.projects.map((item) => (item.id === project.id ? { ...item, discussions } : item)),
        activeDiscussionId: nextActive,
      });
    },
    // 拖动换位后，被拖动的讨论同时成为当前讨论
    reorderDiscussions(from, to) {
      const state = store.get();
      const project = activeProject(state);
      const discussions = moveItem(project.discussions, from, to);
      store.set({
        projects: state.projects.map((item) => (item.id === project.id ? { ...item, discussions } : item)),
        activeDiscussionId: discussions[to].id,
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
    // 发送 ⇄ 停止：running→POST pause（紧急暂停）；否则先落本地消息，再按会话状态 resume/start
    toggleSend(text) {
      const state = store.get();
      const session = selectors.mainSession(state);
      if (session && session.status === 'running') {
        postJson(`/api/sessions/${session.id}/pause`);
        return;
      }
      const content = (text || '').trim();
      if (content) {
        appendMessage({ id: `m-${Date.now()}`, kind: 'user', title: '我', meta: timeText(), content });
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
