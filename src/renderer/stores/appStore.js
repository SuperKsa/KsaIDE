// 应用状态仓：core REST 为真值——项目 / 讨论（按项目隔离）/ 消息 / 模型 / 任务 / 审批 / 发送框队列
// onCoreEvent 的事件只触发增量拉取或实体合并；所有视图经订阅刷新
(function () {
  const stores = window.soloStores;

  const store = stores.createStore({
    // —— 项目域（顶部项目 TAB 真值）——
    projects: [], // 全部已知项目（本地文件夹 + 远程 SSH）
    openProjectIds: [], // 已打开项目（标题栏 TAB 顺序）
    activeProjectId: null,
    recentProjects: [],
    activeProject: null,
    projectRoot: '',
    projectKind: 'local',

    coreLan: null, // coreReady 事件带来的服务地址，一切 REST 都以它为根
    coreLoaded: false,
    coreStatus: 'connecting', // connecting：等待 coreReady 地址；ready：可用；timeout：等待超时（视图出错误态 + 重试）
    traeStatus: null, // 本机 Trae 数据库探测结果：{ available, dbFile, sessionTitle, recordCount } 或 { available:false, reason }

    // —— core 任务/团队/审批/终端（核心既有视图沿用）——
    tasks: [],
    agents: [],
    sessions: [],
    taskDetail: null,
    activeTaskId: null,

    // —— 讨论室（按项目隔离；只装当前项目）——
    discussions: [],
    discussionsLoading: false,
    messages: {}, // discussionId → message[]
    messagesLoading: false,
    submeetings: {}, // discussionId → submeeting[]
    activeDiscussionId: null,
    activeSubmeetingId: null,
    discussionHistory: [], // 激活历史栈（关闭当前后回退上一个打开的标签）
    activeDiscussionByProject: {}, // projectId → 上次激活讨论

    // —— 发送框 / 模型 ——
    autoApprove: false,
    selectedAgent: 'coder',
    models: [], // 用户自定义模型（只显示已配置模型）
    selectedModel: localStorage.getItem('solo.selectedModel') || null,
    composerQueue: [], // 外部插入队列（选中文字/文件引用/命令），sendBox 消费

    // —— 布局与右列视图 ——
    leftWidth: Number(localStorage.getItem('solo.leftWidth')) || 420,
    rightMainView: 'editor', // 右侧顶部【编辑器 | 设置】
    settingsSection: 'models', // 设置页左导航：models | editor
    settingsModelDialogTick: 0, // 递增一次 = 请求设置页打开“添加模型”弹层

    // —— 上弹面板 / 审批 / 产出物 ——
    subtasks: {},
    teamState: null,
    artifacts: [],
    terminals: [],
    approvals: [],
    teamError: '',
  });

  const moveItem = (list, from, to) => {
    if (from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
    const next = [...list];
    next.splice(to, 0, next.splice(from, 1)[0]);
    return next;
  };

  // —— core REST 访问（渲染层只经 lanServer，地址来自 coreReady 事件）——
  const logError = (error) => console.error('[appStore]', error);
  const getJson = (path) => fetch(store.get().coreLan + path).then((res) => res.json());
  // 旧式 POST：永远尝试解析 JSON，不抛错（兼容既有任务/审批调用）
  const postJson = (path, body = {}) => {
    const { coreLan } = store.get();
    if (!coreLan) return Promise.resolve(null); // core 尚未上线，无地址可发
    return fetch(coreLan + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then((res) => res.json());
  };
  // 严格 POST：非 2xx 抛带服务端文案的 Error（项目/模型/讨论关闭等需要错误反馈的操作）
  const postStrict = (path, body = {}) => {
    const { coreLan } = store.get();
    if (!coreLan) return Promise.reject(new Error('core 尚未连接'));
    return fetch(coreLan + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(async (res) => {
      const data = await res.json();
      if (!res.ok) {
        const error = new Error(data.error || res.statusText);
        error.status = res.status;
        throw error;
      }
      return data;
    });
  };

  // 当前任务挑选：指定 id（新建任务）优先 → 运行中池 → 池内最近更新
  const pickActiveTask = (tasks, preferredId) => {
    if (preferredId && tasks.some((task) => task.id === preferredId)) return preferredId;
    const running = tasks.filter((task) => task.status === 'running');
    const pool = running.length ? running : tasks;
    if (!pool.length) return null;
    return pool.reduce((latest, task) => (task.updatedAt > latest.updatedAt ? task : latest)).id;
  };

  const syncTaskDetail = (taskId) => {
    if (!taskId || !store.get().coreLan) {
      store.set({ taskDetail: null });
      return;
    }
    getJson(`/api/tasks/${taskId}`).then((detail) => store.set({ taskDetail: detail }));
  };

  const syncTeam = (taskId) => {
    if (!taskId || !store.get().coreLan) return;
    getJson(`/api/tasks/${taskId}/agents`).then((team) => store.set({ teamState: team }));
  };
  const syncArtifacts = (taskId) => {
    if (!taskId || !store.get().coreLan || !taskId) return;
    getJson(`/api/artifacts?taskId=${taskId}`).then((list) => store.set({ artifacts: list }));
  };
  const syncTerminals = () => {
    if (!store.get().coreLan) return;
    getJson('/api/terminals').then((list) => store.set({ terminals: list }));
  };
  const syncApprovals = () => {
    if (!store.get().coreLan) return;
    getJson('/api/approvals').then((list) => store.set({ approvals: list }));
  };
  const syncAgents = () => {
    if (!store.get().coreLan) return Promise.resolve();
    return getJson('/api/agents').then((list) => store.set({ agents: list }));
  };
  const syncTasks = (preferredId = null) => {
    if (!store.get().coreLan) return;
    getJson('/api/tasks').then((tasks) => {
      const activeTaskId = pickActiveTask(tasks, preferredId || store.get().activeTaskId);
      store.set({ tasks, activeTaskId });
      syncTaskDetail(activeTaskId);
      syncTeam(activeTaskId);
      syncArtifacts(activeTaskId);
    });
  };

  // 子任务并入按任务分组的 map（runTeam plan 来源）
  const mergeSubtask = (subtask) => {
    const state = store.get();
    const list = (state.subtasks[subtask.taskId] || []).filter((item) => item.id !== subtask.id);
    store.set({ subtasks: { ...state.subtasks, [subtask.taskId]: [...list, subtask] } });
  };

  const backfillSubtasks = () => {
    if (!store.get().coreLan) return;
    getJson('/api/events?limit=200').then((events) => {
      events.filter((item) => item.event === 'subtaskAdvanced').forEach((item) => mergeSubtask(item.data));
    });
  };

  const mergeSession = (session) => {
    const state = store.get();
    const exists = state.sessions.some((item) => item.id === session.id);
    store.set({
      sessions: exists ? state.sessions.map((item) => (item.id === session.id ? session : item)) : [...state.sessions, session],
    });
  };

  // —— 讨论室同步（REST 为真值，事件只触发拉取；按当前项目隔离）——
  const mergeDiscussionOrder = (local, incoming) => {
    const ids = local.map((item) => item.id);
    const known = incoming
      .filter((item) => ids.includes(item.id))
      .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
    const fresh = incoming.filter((item) => !ids.includes(item.id));
    return [...known, ...fresh];
  };

  let messagesSeq = 0;
  // silent：事件触发的静默刷新不闪 loading；切换/打开讨论时立即置 loading 且至少保留 150ms 可见反馈
  const syncMessages = (discussionId, { silent = false } = {}) => {
    if (!discussionId || !store.get().coreLan) return Promise.resolve();
    const seq = ++messagesSeq;
    const startedAt = Date.now();
    if (!silent) store.set({ messagesLoading: true });
    return getJson(`/api/discussions/${discussionId}/messages?limit=5000`)
      .then((page) => {
        if (store.get().activeDiscussionId !== discussionId) return; // 已切走：丢弃迟到响应
        const apply = () => {
          if (store.get().activeDiscussionId !== discussionId) return;
          store.set({
            messages: { ...store.get().messages, [discussionId]: page.items },
            messagesLoading: false,
          });
        };
        if (silent) { apply(); return; }
        const wait = Math.max(0, 150 - (Date.now() - startedAt));
        setTimeout(apply, wait);
      })
      .catch(() => {
        if (seq && store.get().activeDiscussionId === discussionId) store.set({ messagesLoading: false });
      });
  };

  const mergeSubmeeting = (detail) => {
    if (!detail || !detail.id || !detail.discussionId) return;
    const state = store.get();
    const list = state.submeetings[detail.discussionId] || [];
    const exists = list.some((item) => item.id === detail.id);
    const nextList = exists
      ? list.map((item) => (item.id === detail.id ? { ...item, ...detail } : item))
      : [...list, detail];
    store.set({ submeetings: { ...state.submeetings, [detail.discussionId]: nextList } });
  };

  const syncSubmeeting = (submeetingId) => {
    if (!submeetingId || !store.get().coreLan) return;
    getJson(`/api/submeetings/${submeetingId}`).then((detail) => mergeSubmeeting(detail));
  };

  const syncSubmeetings = (discussionId) => {
    if (!discussionId || !store.get().coreLan) return;
    getJson(`/api/discussions/${discussionId}/submeetings`).then((items) => {
      if (store.get().activeDiscussionId !== discussionId) return;
      const state = store.get();
      const prev = state.submeetings[discussionId] || [];
      const merged = items.map((item) => {
        const old = prev.find((entry) => entry.id === item.id);
        return old && old.transcript ? { ...old, ...item, transcript: old.transcript } : item;
      });
      store.set({ submeetings: { ...state.submeetings, [discussionId]: merged } });
      merged
        .filter((item) => item.kind === 'meeting' || item.id === state.activeSubmeetingId || !item.transcript)
        .forEach((item) => syncSubmeeting(item.id));
    });
  };

  // 讨论列表回读（当前项目）：本地拖动顺序保留，激活项优先 preferredId → 历史记忆 → 第一条
  const syncDiscussions = (preferredId = null) => {
    const state = store.get();
    const projectId = state.activeProjectId;
    if (!projectId || !state.coreLan) {
      store.set({ discussionsLoading: false });
      return Promise.resolve();
    }
    return getJson(`/api/discussions?projectId=${encodeURIComponent(projectId)}`)
      .then((list) => {
        if (store.get().activeProjectId !== projectId) return; // 项目已切换：丢弃迟到响应
        const current = store.get();
        const discussions = mergeDiscussionOrder(current.discussions, list);
        const open = discussions.filter((item) => item.status === 'open');
        const remembered = current.activeDiscussionByProject[projectId];
        const preferred = preferredId || current.activeDiscussionId;
        let activeDiscussionId = null;
        if (open.some((item) => item.id === preferred)) activeDiscussionId = preferred;
        else if (open.some((item) => item.id === remembered)) activeDiscussionId = remembered;
        else if (open.length) activeDiscussionId = open[0].id;
        store.set({ discussions, activeDiscussionId, discussionsLoading: false });
        if (activeDiscussionId) {
          store.set({ activeDiscussionByProject: { ...store.get().activeDiscussionByProject, [projectId]: activeDiscussionId } });
          syncMessages(activeDiscussionId, { silent: !!current.messages[activeDiscussionId] });
          if (!current.submeetings[activeDiscussionId]) syncSubmeetings(activeDiscussionId);
        }
      })
      .catch(() => store.set({ discussionsLoading: false }));
  };

  // 模型列表：只显示已配置模型；当前选中失效时自动落到首个启用模型或空（显示“配置 AI 模型”）
  const syncModels = () => {
    if (!store.get().coreLan) return Promise.resolve();
    return getJson('/api/models').then((models) => {
      const state = store.get();
      const enabled = models.filter((model) => model.enabled !== false);
      let selectedModel = state.selectedModel;
      if (!selectedModel || !enabled.some((model) => model.id === selectedModel)) {
        selectedModel = enabled[0] ? enabled[0].id : null;
      }
      store.set({ models, selectedModel });
      if (selectedModel) localStorage.setItem('solo.selectedModel', selectedModel);
      else localStorage.removeItem('solo.selectedModel');
    });
  };

  // —— 项目快照应用：激活项变化时进入新项目（清空对话状态并载入该项目讨论）——
  const applyProjectSnapshot = (data) => {
    if (!data) return;
    const prevActive = store.get().activeProjectId;
    const projects = data.projects || [];
    const activeProject = projects.find((item) => item.id === data.activeId) || null;
    store.set({
      projects,
      openProjectIds: data.openIds || [],
      activeProjectId: data.activeId || null,
      recentProjects: data.recent || [],
      activeProject,
      projectRoot: activeProject ? activeProject.root : '',
      projectKind: activeProject ? activeProject.kind : 'local',
    });
    if (prevActive !== (data.activeId || null)) actions.enterProject();
  };

  const selectors = {
    activeTask: (state) => state.tasks.find((task) => task.id === state.activeTaskId) || null,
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
    visibleDiscussions: (state) => state.discussions.filter((item) => item.status === 'open'),
    activeDiscussion: (state) => state.discussions.find((item) => item.id === state.activeDiscussionId) || null,
    currentMessages: (state) => state.messages[state.activeDiscussionId] || [],
    currentSubmeetings: (state) => state.submeetings[state.activeDiscussionId] || [],
    activeSubmeeting: (state) => (state.submeetings[state.activeDiscussionId] || []).find((item) => item.id === state.activeSubmeetingId) || null,
    enabledModels: (state) => state.models.filter((model) => model.enabled !== false),
    selectedModelInfo: (state) => state.models.find((model) => model.id === state.selectedModel) || null,
  };

  let composerSeq = 0;

  // 本机 Trae 数据库探测：读不到就给空态引导（安装/启动 Trae 后点【重新检测】）
  const readTraeStatus = () =>
    getJson('/api/trae-session')
      .then((data) => {
        if (data && data.error) return { available: false, reason: data.error };
        return {
          available: true,
          dbFile: data.dbFile,
          sessionTitle: data.sessionTitle,
          recordCount: data.recordCount,
        };
      })
      .catch((error) => ({ available: false, reason: error.message }));

  const actions = {
    // core 地址到达即全量加载一次；coreReady 与事件补发都带 lan，coreLoaded 保证只拉一次
    setCoreLan(lan) {
      if (!lan) return;
      const loaded = store.get().coreLoaded;
      store.set({ coreLan: lan, coreStatus: 'ready' });
      if (!loaded) {
        store.set({ coreLoaded: true });
        actions.loadCore();
      }
    },

    // 内核进程已退出（壳层 coreHost.exit 即时通知）：不等看门狗，立刻进错误态；点重试走 retryCore
    markCoreExited(payload) {
      if (store.get().coreStatus === 'timeout') return;
      store.set({ coreStatus: 'timeout', coreExit: payload || null });
    },

    // 重试探测本机内核：主进程若缓存了 coreReady 会先补发；再按 core 的候选端口直连 /api/ping 兜底
    retryCore() {
      if (store.get().coreStatus === 'connecting') return;
      store.set({ coreStatus: 'connecting' });
      window.soloBridge.notifyRendererReady();
      const ports = [7788, 7890, 7910];
      const probe = (index) => {
        if (index >= ports.length) {
          store.set({ coreStatus: 'timeout' });
          return;
        }
        const origin = `http://127.0.0.1:${ports[index]}`;
        fetch(`${origin}/api/ping`, { cache: 'no-store' })
          .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
          .then((info) => actions.setCoreLan((info && info.local) || origin))
          .catch(() => probe(index + 1));
      };
      probe(0);
    },

    // 重新检测本机 Trae 环境（空态引导里的按钮）
    refreshTraeStatus() {
      if (!store.get().coreLan) return Promise.resolve();
      return readTraeStatus().then((traeStatus) => store.set({ traeStatus }));
    },

    loadCore() {
      Promise.all([getJson('/api/tasks'), getJson('/api/agents'), getJson('/api/sessions')]).then(([tasks, agents, sessions]) => {
        actions.applySnapshot({ tasks, agents, sessions });
        syncTeam(store.get().activeTaskId);
        syncArtifacts(store.get().activeTaskId);
      }).catch(logError);
      syncApprovals();
      syncTerminals();
      backfillSubtasks();
      getJson('/api/approvals/auto').then((flag) => store.set({ autoApprove: flag.enabled })).catch(logError);
      syncModels().catch(logError);
      actions.refreshTraeStatus();
      // 项目首启：应用快照（激活项若与初始不同会触发 enterProject 载入该项目讨论）
      getJson('/api/projects').then((data) => {
        const before = store.get().activeProjectId;
        applyProjectSnapshot(data);
        if (before === (data.activeId || null) && data.activeId) actions.enterProject();
      }).catch(logError);
    },

    applySnapshot({ tasks, agents, sessions }) {
      const activeTaskId = pickActiveTask(tasks, store.get().activeTaskId);
      store.set({ tasks, agents, sessions, activeTaskId });
      syncTaskDetail(activeTaskId);
    },

    // —— 项目域动作 ——
    // 进入（或离开）当前激活项目：清空该项目的对话状态，重新拉取讨论列表
    enterProject() {
      const state = store.get();
      const projectId = state.activeProjectId;
      store.set({
        discussions: [],
        activeDiscussionId: null,
        activeSubmeetingId: null,
        discussionHistory: [],
        messages: {},
        messagesLoading: false,
        discussionsLoading: !!projectId,
      });
      if (!projectId) return;
      actions.loadDiscussions();
    },

    loadDiscussions() {
      const projectId = store.get().activeProjectId;
      if (!projectId) return Promise.resolve();
      store.set({ discussionsLoading: true });
      return syncDiscussions();
    },

    openLocalFolder() {
      return Promise.resolve(window.soloBridge.pickFolder()).then((folder) => {
        if (!folder) return null;
        return actions.openLocalPath(folder);
      });
    },

    openLocalPath(folder) {
      return postStrict('/api/projects/openLocal', { folder }).then((data) => {
        applyProjectSnapshot(data);
        return data;
      });
    },

    connectRemote(profile) {
      return postStrict('/api/projects/connectRemote', profile).then((data) => {
        applyProjectSnapshot(data);
        return data;
      });
    },

    switchProject(id) {
      if (!id || id === store.get().activeProjectId) return Promise.resolve(null);
      return postStrict(`/api/projects/${encodeURIComponent(id)}/switch`, {}).then((data) => {
        applyProjectSnapshot(data);
        return data;
      });
    },

    closeProject(id) {
      return postStrict(`/api/projects/${encodeURIComponent(id)}/close`, {}).then((data) => {
        applyProjectSnapshot(data);
        return data;
      });
    },

    closeOthers(id) {
      return postStrict(`/api/projects/${encodeURIComponent(id)}/closeOthers`, {}).then((data) => {
        applyProjectSnapshot(data);
        return data;
      });
    },

    // 拖动换项目标签顺序：本地先动，REST 持久化后回读
    reorderProjects(from, to) {
      const state = store.get();
      const openProjectIds = moveItem(state.openProjectIds, from, to);
      store.set({ openProjectIds });
      postStrict('/api/projects/reorder', { from, to })
        .then((data) => applyProjectSnapshot(data))
        .catch(logError);
    },

    // —— 讨论区动作 ——
    switchDiscussion(id) {
      const state = store.get();
      if (!id || state.activeDiscussionId === id) return;
      const history = state.activeDiscussionId
        ? [...state.discussionHistory.filter((item) => item !== id && item !== state.activeDiscussionId), state.activeDiscussionId]
        : state.discussionHistory;
      store.set({
        activeDiscussionId: id,
        activeSubmeetingId: null,
        selectedMessageId: null,
        collapsedMessageIds: [],
        discussionHistory: history,
        messagesLoading: true,
        activeDiscussionByProject: { ...state.activeDiscussionByProject, [state.activeProjectId]: id },
      });
      syncMessages(id);
      syncSubmeetings(id);
    },

    addDiscussion() {
      const state = store.get();
      if (!state.activeProjectId) return;
      const title = `新讨论 ${state.discussions.length + 1}`;
      postStrict('/api/discussions', { title, projectId: state.activeProjectId })
        .then((discussion) => syncDiscussions(discussion.id))
        .catch(logError);
    },

    renameDiscussion(id, title) {
      if (!title.trim()) return;
      postStrict(`/api/discussions/${id}/rename`, { title: title.trim() })
        .then(() => syncDiscussions())
        .catch(logError);
    },

    // 关闭讨论：成功后显示上一个打开的标签（历史栈最近仍存在项），没有历史才取第一条
    closeDiscussion(id) {
      postStrict(`/api/discussions/${id}/close`, {})
        .then(() => {
          const state = store.get();
          const remaining = state.discussions.filter((item) => item.id !== id);
          const open = remaining.filter((item) => item.status === 'open');
          let nextId = state.activeDiscussionId === id ? null : state.activeDiscussionId;
          if (state.activeDiscussionId === id) {
            for (let i = state.discussionHistory.length - 1; i >= 0; i -= 1) {
              const candidate = state.discussionHistory[i];
              if (open.some((item) => item.id === candidate)) { nextId = candidate; break; }
            }
            if (!nextId && open.length) nextId = open[0].id;
          }
          store.set({
            discussions: remaining,
            discussionHistory: state.discussionHistory.filter((item) => item !== id),
          });
          if (nextId && nextId !== state.activeDiscussionId) {
            store.set({
              activeDiscussionId: nextId,
              activeSubmeetingId: null,
              messagesLoading: true,
              activeDiscussionByProject: { ...store.get().activeDiscussionByProject, [store.get().activeProjectId]: nextId },
            });
            syncMessages(nextId);
            if (!store.get().submeetings[nextId]) syncSubmeetings(nextId);
          }
          syncDiscussions(nextId);
        })
        .catch(logError);
    },

    closeOtherDiscussions(id) {
      const state = store.get();
      const targets = state.discussions.filter((item) => item.status === 'open' && item.id !== id);
      Promise.all(targets.map((item) => postStrict(`/api/discussions/${item.id}/close`, {}).catch(() => null)))
        .then(() => {
          if (store.get().activeDiscussionId !== id) {
            store.set({
              activeDiscussionId: id,
              activeSubmeetingId: null,
              messagesLoading: true,
              discussionHistory: [],
              activeDiscussionByProject: { ...store.get().activeDiscussionByProject, [store.get().activeProjectId]: id },
            });
            syncMessages(id);
            syncSubmeetings(id);
          }
          syncDiscussions(id);
        })
        .catch(logError);
    },

    // 拖动换位（本地视图顺序，回读后由 mergeDiscussionOrder 保留），被拖动的讨论同时成为当前讨论
    reorderDiscussions(from, to) {
      const state = store.get();
      const discussions = moveItem(state.discussions, from, to);
      const activeId = discussions[to] ? discussions[to].id : state.activeDiscussionId;
      const changed = activeId !== state.activeDiscussionId;
      store.set({ discussions, activeDiscussionId: activeId });
      if (changed && activeId) {
        store.set({
          messagesLoading: true,
          discussionHistory: state.activeDiscussionId ? [...state.discussionHistory.filter((item) => item !== activeId), state.activeDiscussionId] : state.discussionHistory,
        });
        syncMessages(activeId);
        syncSubmeetings(activeId);
      }
    },

    // 用户消息撤回 / 编辑重发（导入消息不发这些动作，由视图拦截）
    withdrawMessage(messageId) {
      postJson(`/api/discussions/${store.get().activeDiscussionId}/messages`, { messageId });
    },

    reEditMessage(messageId, content) {
      const trimmed = (content || '').trim();
      if (!trimmed) return;
      postJson(`/api/discussions/${store.get().activeDiscussionId}/messages/reEdit`, { messageId, content: trimmed });
    },

    // —— 外部内容插入发送框（对话选区 / 编辑器选区 / 文件标签 / 资源管理器）——
    addToComposer(kind, payload) {
      composerSeq += 1;
      const item = { id: `ci-${Date.now().toString(36)}-${composerSeq}`, kind, payload: payload || {} };
      store.set({ composerQueue: [...store.get().composerQueue, item] });
    },

    consumeComposer(ids) {
      const consumed = new Set(ids);
      store.set({ composerQueue: store.get().composerQueue.filter((item) => !consumed.has(item.id)) });
    },

    // —— 发送框：Enter / 发送按钮提交消息（始终发送到当前讨论；会话处于 paused/pending 时顺带恢复）——
    sendComposerMessage(text) {
      const state = store.get();
      const content = (text || '').trim();
      if (!content || !state.activeDiscussionId) return;
      postJson(`/api/discussions/${state.activeDiscussionId}/messages`, { role: 'user', content }).catch(logError);
      const session = selectors.mainSession(state);
      if (!session) return;
      if (session.status === 'paused') postJson(`/api/sessions/${session.id}/resume`).catch(logError);
      else if (session.status === 'pending') postJson(`/api/sessions/${session.id}/start`).catch(logError);
    },

    // —— 发送框：发送 / 停止（running → pause；否则发送消息并按会话态 resume/start）——
    toggleSend(text) {
      const state = store.get();
      const session = selectors.mainSession(state);
      if (session && session.status === 'running') {
        postJson(`/api/sessions/${session.id}/pause`).catch(logError);
        return;
      }
      const content = (text || '').trim();
      if (content && state.activeDiscussionId) {
        postJson(`/api/discussions/${state.activeDiscussionId}/messages`, { role: 'user', content }).catch(logError);
      }
      if (!session) return;
      if (session.status === 'paused') postJson(`/api/sessions/${session.id}/resume`).catch(logError);
      else if (session.status === 'pending') postJson(`/api/sessions/${session.id}/start`).catch(logError);
    },

    // —— 模型域 ——
    saveModel(input) {
      return postStrict('/api/models', input).then((saved) => {
        return syncModels().then(() => saved);
      });
    },

    deleteModel(id) {
      return postStrict(`/api/models/${encodeURIComponent(id)}/delete`, {}).then(() => syncModels());
    },

    toggleModel(id) {
      return postStrict(`/api/models/${encodeURIComponent(id)}/toggle`, {}).then(() => syncModels());
    },

    testModel(id) {
      return postStrict(`/api/models/${encodeURIComponent(id)}/test`, {});
    },

    selectModel(id) {
      store.set({ selectedModel: id });
      if (id) localStorage.setItem('solo.selectedModel', id);
      else localStorage.removeItem('solo.selectedModel');
    },

    // —— 右侧主视图（编辑器 / 设置）——
    setRightMainView(view) {
      store.set({ rightMainView: view === 'settings' ? 'settings' : 'editor' });
    },

    setSettingsSection(section) {
      store.set({ settingsSection: section === 'editor' ? 'editor' : 'models' });
    },

    // 打开设置页（供编辑器右键“编辑器设置”与发送框“添加模型”直达）
    openSettings(section = 'models', options = {}) {
      const state = store.get();
      store.set({
        rightMainView: 'settings',
        settingsSection: section,
        settingsModelDialogTick: options.addModel ? state.settingsModelDialogTick + 1 : state.settingsModelDialogTick,
      });
    },

    // —— 左列宽度拖拽 ——
    resizeLeft(width) {
      const limitMax = Math.max(320, Math.min(760, window.innerWidth - 520));
      const value = Math.min(limitMax, Math.max(320, Math.round(width)));
      store.set({ leftWidth: value });
      localStorage.setItem('solo.leftWidth', String(value));
    },

    // —— 子会议详情态 ——
    openSubmeeting(submeetingId) {
      store.set({ activeSubmeetingId: submeetingId });
      syncSubmeeting(submeetingId);
    },
    closeSubmeeting() {
      store.set({ activeSubmeetingId: null });
    },
    speakSubmeeting(content) {
      return actions.speakMeeting(store.get().activeSubmeetingId, content);
    },
    pauseMeeting(submeetingId) {
      if (!submeetingId) return;
      postJson(`/api/submeetings/${submeetingId}/pause`, {}).then((detail) => {
        if (detail && detail.id) mergeSubmeeting(detail);
      });
    },
    resumeMeeting(submeetingId) {
      if (!submeetingId) return;
      postJson(`/api/submeetings/${submeetingId}/resume`, {}).then((detail) => {
        if (detail && detail.id) mergeSubmeeting(detail);
      });
    },
    speakMeeting(submeetingId, content) {
      const trimmed = (content || '').trim();
      if (!trimmed || !submeetingId) return;
      return postJson(`/api/submeetings/${submeetingId}/speak`, { content: trimmed }).then((detail) => {
        if (detail && detail.id) mergeSubmeeting(detail);
        syncSubmeeting(submeetingId);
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
      const next = state.popupTab === tabId ? null : tabId;
      store.set({ popupTab: next });
      if (next === 'team') syncTeam(state.activeTaskId);
      else if (next === 'artifacts') syncArtifacts(state.activeTaskId);
      else if (next === 'terminals') syncTerminals();
    },

    toggleAutoApprove() {
      const next = !store.get().autoApprove;
      store.set({ autoApprove: next });
      postJson('/api/approvals/auto', { enabled: next }).then((flag) => {
        if (flag) store.set({ autoApprove: flag.enabled });
      });
    },

    startTeam() {
      const state = store.get();
      const task = selectors.activeTask(state);
      const subtasks = (task && state.subtasks[task.id]) || [];
      const agents = state.agents;
      if (!task || !subtasks.length || !agents.length) return;
      const plan = agents
        .map((agent, index) => ({
          agentId: agent.id,
          subtaskIds: subtasks.filter((_, i) => i % agents.length === index).map((item) => item.id),
        }))
        .filter((entry) => entry.subtaskIds.length);
      postJson(`/api/tasks/${task.id}/runTeam`, { plan }).then((result) => {
        if (result && result.error) {
          store.set({ teamError: result.error });
          return;
        }
        store.set({ teamError: '' });
        syncTeam(task.id);
        syncTasks();
      });
    },
    pauseTeam() {
      const session = selectors.mainSession(store.get());
      if (session) postJson(`/api/sessions/${session.id}/pause`).catch(logError);
    },
    resumeTeam() {
      const session = selectors.mainSession(store.get());
      if (session) postJson(`/api/sessions/${session.id}/resume`).catch(logError);
    },
    stopTeam() {
      const session = selectors.mainSession(store.get());
      if (session) postJson(`/api/sessions/${session.id}/stop`).catch(logError);
    },
    decideApproval(id, approved) {
      postJson(`/api/approvals/${id}/decide`, { approved }).then(() => syncApprovals());
    },
    createAgent(name, role) {
      if (!name) return;
      postJson('/api/agents', { name, role: role || 'coder' }).then((agent) => {
        if (!agent) return;
        syncAgents().then(() => store.set({ selectedAgent: agent.id }));
      });
    },
    selectAgent(id) {
      store.set({ selectedAgent: id });
    },

    // core 事件总入口：维护地址 + 按事件类型增量拉取/合并（REST 为真值）
    // renderer 自身请求优先用本机回环 local（127.0.0.1），避免系统代理/Clash TUN 把局域网地址劫持成空响应
    handleCoreEvent(payload) {
      actions.setCoreLan(payload.local || payload.lan);
      const state = store.get();
      if (payload.event === 'taskCreated') {
        syncTasks(payload.data.id);
      } else if (payload.event === 'taskUpdated') {
        syncTasks();
      } else if (payload.event === 'subtaskAdvanced') {
        mergeSubtask(payload.data);
        syncTasks();
      } else if (payload.event === 'sessionStateChanged') {
        mergeSession(payload.data);
        syncTasks();
      } else if (payload.event === 'agentStarted' || payload.event === 'agentProgress' || payload.event === 'agentFinished') {
        if (payload.data.taskId === state.activeTaskId) syncTeam(payload.data.taskId);
      } else if (payload.event === 'artifactRegistered') {
        if (payload.data.taskId === state.activeTaskId) syncArtifacts(payload.data.taskId);
      } else if (payload.event === 'approvalRequested' || payload.event === 'approvalDecided' || payload.event === 'approvalAutoApproved') {
        syncApprovals();
      } else if (payload.event === 'discussionCreated') {
        if (payload.data.projectId === state.activeProjectId) syncDiscussions(payload.data.id);
      } else if (payload.event === 'messageSent' || payload.event === 'messageWithdrawn') {
        if (payload.data.discussionId === state.activeDiscussionId) syncMessages(state.activeDiscussionId, { silent: true });
      } else if (payload.event === 'submeetingConvened' || payload.event === 'submeetingConcluded') {
        if (payload.data.discussionId !== state.activeDiscussionId) return;
        mergeSubmeeting(payload.data);
        syncSubmeetings(payload.data.discussionId);
        if (payload.data.id === state.activeSubmeetingId) syncSubmeeting(payload.data.id);
      } else if (payload.event === 'submeetingUpdated') {
        if (payload.data.discussionId !== state.activeDiscussionId) return;
        mergeSubmeeting(payload.data);
        syncSubmeetings(payload.data.discussionId);
        syncSubmeeting(payload.data.id);
      } else if (payload.event === 'projectChanged') {
        applyProjectSnapshot(payload.data);
      } else if (payload.event === 'modelChanged') {
        syncModels().catch(logError);
      }
    },
  };

  stores.appStore = { store, actions, selectors };

  // 内核就绪看门狗：12s 内没收到 coreReady 地址即转超时态，视图出错误态与【重试连接】，不再永久转圈
  setTimeout(() => {
    if (store.get().coreStatus === 'connecting' && !store.get().coreLan) store.set({ coreStatus: 'timeout' });
  }, 12000);

  // 订阅 core 经 main 转发的事件：事件只驱动拉取/合并，真值始终是 REST
  window.soloBridge.onCoreEvent(actions.handleCoreEvent);
})();
