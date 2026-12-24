// 应用状态仓（Pinia）：core REST 为真值——项目 / 讨论（按项目隔离）/ 消息 / 模型 / 主卡片 / 审批 / 发送框队列
// 事件只触发增量拉取或合并；视图只读 store，不直接操作 DOM 数据
import { defineStore } from 'pinia';
import { getJson, postJson, postStrict } from '@/api/client.js';

const moveItem = (list, from, to) => {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
};

const pickActiveTask = (tasks, preferredId) => {
  if (preferredId && tasks.some((task) => task.id === preferredId)) return preferredId;
  const running = tasks.filter((task) => task.status === 'running');
  const pool = running.length ? running : tasks;
  if (!pool.length) return null;
  return pool.reduce((latest, task) => (task.updatedAt > latest.updatedAt ? task : latest)).id;
};

export const useAppStore = defineStore('app', {
  state: () => ({
    // 项目域（顶部项目 TAB 真值）
    projects: [],
    openProjectIds: [],
    activeProjectId: null,
    recentProjects: [],
    activeProject: null,
    projectRoot: '',
    projectKind: 'local',

    coreLan: null,
    coreLoaded: false,
    coreStatus: 'connecting', // connecting | ready | timeout

    // core 任务 / Agent / 会话（发送框 Agent 与停止态沿用）
    tasks: [],
    agents: [],
    sessions: [],
    activeTaskId: null,

    // 主卡片 / 任务看板（按当前项目隔离）
    missions: [],
    boardMissionId: null,
    boardSubtaskId: null,
    boardStatusFilter: 'all',
    boardRoleFilter: 'all',

    // 讨论室（按项目隔离）
    discussions: [],
    discussionsLoading: false,
    messages: {},
    messagesLoading: false,
    submeetings: {},
    meetingDetails: {},
    activeDiscussionId: null,
    activeSubmeetingId: null,
    discussionHistory: [],
    activeDiscussionByProject: {},

    // 发送框 / 模型
    autoApprove: false,
    selectedAgent: 'coder',
    models: [],
    selectedModel: localStorage.getItem('solo.selectedModel') || null,
    composerQueue: [],

    // 布局与右列视图
    leftWidth: Number(localStorage.getItem('solo.leftWidth')) || 420,
    rightMainView: 'editor', // editor | board | settings
    settingsSection: 'models', // models | editor
    settingsModelDialogTick: 0,

    approvals: [],
  }),

  getters: {
    activeTask: (state) => state.tasks.find((task) => task.id === state.activeTaskId) || null,
    mainSession(state) {
      const task = this.activeTask;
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
    // 当前讨论对应的最新主卡片：沟通区按讨论隔离（任务看板仍展示项目下全部卡片）
    activeMission(state) {
      const discussionId = state.activeDiscussionId;
      if (!discussionId) return null;
      return state.missions
        .filter((mission) => mission.discussionId === discussionId)
        .reduce((latest, mission) => (!latest || (mission.updatedAt || 0) > (latest.updatedAt || 0) ? mission : latest), null);
    },
    // AI 是否正在工作（发送框【停止】唯一真值）：运行/会议阶段，或澄清阶段模型理解请求在途；
    // clarifying 等用户答题、paused 断点暂停均不算工作中 → 显示【发送】
    missionBusy() {
      const mission = this.activeMission;
      if (!mission) return false;
      if (mission.status === 'running' || mission.status === 'meeting') return true;
      if (mission.status === 'clarifying') return !!(mission.pending || mission.understandingPending);
      return false;
    },
    visibleDiscussions: (state) => state.discussions.filter((item) => item.status === 'open'),
    activeDiscussion: (state) => state.discussions.find((item) => item.id === state.activeDiscussionId) || null,
    currentMessages: (state) => state.messages[state.activeDiscussionId] || [],
    currentSubmeetings: (state) => state.submeetings[state.activeDiscussionId] || [],
    activeSubmeeting: (state) => (state.submeetings[state.activeDiscussionId] || []).find((item) => item.id === state.activeSubmeetingId) || null,
    enabledModels: (state) => state.models.filter((model) => model.enabled !== false),
    selectedModelInfo: (state) => state.models.find((model) => model.id === state.selectedModel) || null,
    boardMission: (state) => state.missions.find((mission) => mission.id === state.boardMissionId) || null,
    boardSubtask: (state) => {
      const mission = state.missions.find((item) => item.id === state.boardMissionId);
      if (!mission || !state.boardSubtaskId || state.boardSubtaskId === 'meeting') return null;
      return (mission.subtasks || []).find((sub) => sub.id === state.boardSubtaskId) || null;
    },
    // 会议讨论过程详情（点击会议结论进入，按群聊展示每个人发言）
    boardMeeting: (state) => {
      if (state.boardSubtaskId !== 'meeting') return null;
      const mission = state.missions.find((item) => item.id === state.boardMissionId);
      if (!mission) return null;
      return { mission, detail: mission.meetingId ? (state.meetingDetails[mission.meetingId] || null) : null };
    },
    currentMission: (state) =>
      state.missions.find((mission) => ['clarifying', 'meeting', 'running', 'paused'].includes(mission.status))
      || state.missions[0]
      || null,
    boardMissions: (state) => state.missions.filter((mission) => {
      const statusOk = state.boardStatusFilter === 'all'
        || (state.boardStatusFilter === 'active' && ['clarifying', 'meeting', 'running', 'paused'].includes(mission.status))
        || mission.status === state.boardStatusFilter;
      const roleOk = state.boardRoleFilter === 'all'
        || (mission.roles || []).some((role) => role.code === state.boardRoleFilter)
        || (mission.subtasks || []).some((subtask) => subtask.role === state.boardRoleFilter);
      return statusOk && roleOk;
    }),
  },

  actions: {
    // —— core 连接 ——
    setCoreLan(lan) {
      if (!lan) return;
      const loaded = this.coreLoaded;
      this.coreLan = lan;
      this.coreStatus = 'ready';
      if (!loaded) {
        this.coreLoaded = true;
        this.loadCore();
      }
    },
    markCoreExited(payload) {
      if (this.coreStatus === 'timeout') return;
      this.coreStatus = 'timeout';
      this.coreExit = payload || null;
    },
    retryCore() {
      if (this.coreStatus === 'connecting') return;
      this.coreStatus = 'connecting';
      window.soloBridge.notifyRendererReady();
      const ports = [7788, 7890, 7910];
      const probe = (index) => {
        if (index >= ports.length) {
          this.coreStatus = 'timeout';
          return;
        }
        const origin = `http://127.0.0.1:${ports[index]}`;
        fetch(`${origin}/api/ping`, { cache: 'no-store' })
          .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
          .then((info) => this.setCoreLan((info && info.local) || origin))
          .catch(() => probe(index + 1));
      };
      probe(0);
    },

    loadCore() {
      Promise.all([getJson(this.coreLan, '/api/tasks'), getJson(this.coreLan, '/api/agents'), getJson(this.coreLan, '/api/sessions')])
        .then(([tasks, agents, sessions]) => this.applySnapshot({ tasks, agents, sessions }))
        .catch((error) => console.error('[appStore]', error));
      this.syncApprovals();
      getJson(this.coreLan, '/api/approvals/auto').then((flag) => { if (flag) this.autoApprove = flag.enabled; }).catch(() => {});
      this.syncModels().catch((error) => console.error('[appStore]', error));
      getJson(this.coreLan, '/api/projects').then((data) => {
        const before = this.activeProjectId;
        this.applyProjectSnapshot(data);
        if (before === (data.activeId || null) && data.activeId) this.enterProject();
      }).catch((error) => console.error('[appStore]', error));
    },

    applySnapshot({ tasks, agents, sessions }) {
      this.activeTaskId = pickActiveTask(tasks || [], this.activeTaskId);
      this.tasks = tasks || [];
      this.agents = agents || [];
      this.sessions = sessions || [];
    },

    async syncApprovals() {
      if (!this.coreLan) return;
      const list = await getJson(this.coreLan, '/api/approvals');
      this.approvals = list || [];
    },
    async syncAgents() {
      if (!this.coreLan) return;
      this.agents = (await getJson(this.coreLan, '/api/agents')) || [];
    },
    syncTasks(preferredId = null) {
      if (!this.coreLan) return;
      getJson(this.coreLan, '/api/tasks').then((tasks) => {
        this.activeTaskId = pickActiveTask(tasks, preferredId || this.activeTaskId);
        this.tasks = tasks || [];
      });
    },

    // —— 主卡片 ——
    async syncMissions() {
      const projectId = this.activeProjectId;
      if (!this.coreLan || !projectId) {
        this.missions = [];
        return;
      }
      this.missionsSeq = (this.missionsSeq || 0) + 1;
      const seq = this.missionsSeq;
      const list = await getJson(this.coreLan, `/api/missions?projectId=${encodeURIComponent(projectId)}`);
      if (seq !== this.missionsSeq || this.activeProjectId !== projectId) return; // 切项目迟到响应丢弃
      this.missions = Array.isArray(list) ? list : [];
    },
    async fetchMissionWork(missionId, subtaskId = null) {
      if (!this.coreLan || !missionId) return [];
      const query = subtaskId ? `?subtaskId=${encodeURIComponent(subtaskId)}` : '';
      const list = await getJson(this.coreLan, `/api/missions/${missionId}/work${query}`);
      return Array.isArray(list) ? list : [];
    },

    // —— 讨论室 ——
    mergeSession(session) {
      const exists = this.sessions.some((item) => item.id === session.id);
      this.sessions = exists
        ? this.sessions.map((item) => (item.id === session.id ? session : item))
        : [...this.sessions, session];
    },
    mergeDiscussionOrder(local, incoming) {
      const ids = local.map((item) => item.id);
      const known = incoming.filter((item) => ids.includes(item.id)).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
      const fresh = incoming.filter((item) => !ids.includes(item.id));
      return [...known, ...fresh];
    },
    // silent：事件触发的静默刷新不闪 loading；切换/打开讨论时立即置 loading 且至少保留 150ms 可见反馈
    async syncMessages(discussionId, { silent = false } = {}) {
      if (!discussionId || !this.coreLan) return;
      this.messagesSeq = (this.messagesSeq || 0) + 1;
      const seq = this.messagesSeq;
      const startedAt = Date.now();
      if (!silent) this.messagesLoading = true;
      try {
        const page = await getJson(this.coreLan, `/api/discussions/${discussionId}/messages?limit=5000`);
        if (this.activeDiscussionId !== discussionId) return; // 已切走：丢弃迟到响应
        const apply = () => {
          if (this.activeDiscussionId !== discussionId) return;
          this.messages = { ...this.messages, [discussionId]: page.items };
          this.messagesLoading = false;
        };
        if (silent) { apply(); return; }
        const wait = Math.max(0, 150 - (Date.now() - startedAt));
        setTimeout(apply, wait);
      } catch {
        if (seq && this.activeDiscussionId === discussionId) this.messagesLoading = false;
      }
    },
    mergeSubmeeting(detail) {
      if (!detail || !detail.id || !detail.discussionId) return;
      const list = this.submeetings[detail.discussionId] || [];
      const exists = list.some((item) => item.id === detail.id);
      const nextList = exists
        ? list.map((item) => (item.id === detail.id ? { ...item, ...detail } : item))
        : [...list, detail];
      this.submeetings = { ...this.submeetings, [detail.discussionId]: nextList };
    },
    syncSubmeeting(submeetingId) {
      if (!submeetingId || !this.coreLan) return;
      getJson(this.coreLan, `/api/submeetings/${submeetingId}`).then((detail) => this.mergeSubmeeting(detail));
    },
    syncSubmeetings(discussionId) {
      if (!discussionId || !this.coreLan) return;
      getJson(this.coreLan, `/api/discussions/${discussionId}/submeetings`).then((items) => {
        if (this.activeDiscussionId !== discussionId) return;
        const prev = this.submeetings[discussionId] || [];
        const merged = items.map((item) => {
          const old = prev.find((entry) => entry.id === item.id);
          return old && old.transcript ? { ...old, ...item, transcript: old.transcript } : item;
        });
        this.submeetings = { ...this.submeetings, [discussionId]: merged };
        merged
          .filter((item) => item.kind === 'meeting' || item.id === this.activeSubmeetingId || !item.transcript)
          .forEach((item) => this.syncSubmeeting(item.id));
      });
    },
    async syncDiscussions(preferredId = null) {
      const projectId = this.activeProjectId;
      if (!projectId || !this.coreLan) {
        this.discussionsLoading = false;
        return;
      }
      try {
        const list = await getJson(this.coreLan, `/api/discussions?projectId=${encodeURIComponent(projectId)}`);
        if (this.activeProjectId !== projectId) return; // 项目已切换：丢弃迟到响应
        const discussions = this.mergeDiscussionOrder(this.discussions, list);
        const open = discussions.filter((item) => item.status === 'open');
        const remembered = this.activeDiscussionByProject[projectId];
        const preferred = preferredId || this.activeDiscussionId;
        let activeDiscussionId = null;
        if (open.some((item) => item.id === preferred)) activeDiscussionId = preferred;
        else if (open.some((item) => item.id === remembered)) activeDiscussionId = remembered;
        else if (open.length) activeDiscussionId = open[0].id;
        const hadMessages = activeDiscussionId ? !!this.messages[activeDiscussionId] : false;
        const hadSubs = activeDiscussionId ? !!this.submeetings[activeDiscussionId] : false;
        this.discussions = discussions;
        this.activeDiscussionId = activeDiscussionId;
        this.discussionsLoading = false;
        if (activeDiscussionId) {
          this.activeDiscussionByProject = { ...this.activeDiscussionByProject, [projectId]: activeDiscussionId };
          this.syncMessages(activeDiscussionId, { silent: hadMessages });
          if (!hadSubs) this.syncSubmeetings(activeDiscussionId);
        }
      } catch {
        this.discussionsLoading = false;
      }
    },
    async syncModels() {
      if (!this.coreLan) return;
      const models = await getJson(this.coreLan, '/api/models');
      const enabled = models.filter((model) => model.enabled !== false);
      let selectedModel = this.selectedModel;
      if (!selectedModel || !enabled.some((model) => model.id === selectedModel)) {
        selectedModel = enabled[0] ? enabled[0].id : null;
      }
      this.models = models;
      this.selectedModel = selectedModel;
      if (selectedModel) localStorage.setItem('solo.selectedModel', selectedModel);
      else localStorage.removeItem('solo.selectedModel');
    },

    applyProjectSnapshot(data) {
      if (!data) return;
      const prevActive = this.activeProjectId;
      const projects = data.projects || [];
      const activeProject = projects.find((item) => item.id === data.activeId) || null;
      this.projects = projects;
      this.openProjectIds = data.openIds || [];
      this.activeProjectId = data.activeId || null;
      this.recentProjects = data.recent || [];
      this.activeProject = activeProject;
      this.projectRoot = activeProject ? activeProject.root : '';
      this.projectKind = activeProject ? activeProject.kind : 'local';
      if (prevActive !== (data.activeId || null)) this.enterProject();
    },

    // —— 项目域动作 ——
    enterProject() {
      const projectId = this.activeProjectId;
      this.discussions = [];
      this.activeDiscussionId = null;
      this.activeSubmeetingId = null;
      this.discussionHistory = [];
      this.messages = {};
      this.missions = [];
      this.boardMissionId = null;
      this.boardSubtaskId = null;
      this.messagesLoading = false;
      this.discussionsLoading = !!projectId;
      if (!projectId) return;
      this.loadDiscussions();
      this.syncMissions();
    },
    loadDiscussions() {
      if (!this.activeProjectId) return Promise.resolve();
      this.discussionsLoading = true;
      return this.syncDiscussions();
    },
    openLocalFolder() {
      return Promise.resolve(window.soloBridge.pickFolder()).then((folder) => {
        if (!folder) return null;
        return this.openLocalPath(folder);
      });
    },
    openLocalPath(folder) {
      return postStrict(this.coreLan, '/api/projects/openLocal', { folder }).then((data) => {
        this.applyProjectSnapshot(data);
        return data;
      });
    },
    connectRemote(profile) {
      return postStrict(this.coreLan, '/api/projects/connectRemote', profile).then((data) => {
        this.applyProjectSnapshot(data);
        return data;
      });
    },
    switchProject(id) {
      if (!id || id === this.activeProjectId) return Promise.resolve(null);
      return postStrict(this.coreLan, `/api/projects/${encodeURIComponent(id)}/switch`, {}).then((data) => {
        this.applyProjectSnapshot(data);
        return data;
      });
    },
    closeProject(id) {
      return postStrict(this.coreLan, `/api/projects/${encodeURIComponent(id)}/close`, {}).then((data) => {
        this.applyProjectSnapshot(data);
        return data;
      });
    },
    closeOthers(id) {
      return postStrict(this.coreLan, `/api/projects/${encodeURIComponent(id)}/closeOthers`, {}).then((data) => {
        this.applyProjectSnapshot(data);
        return data;
      });
    },
    reorderProjects(from, to) {
      this.openProjectIds = moveItem(this.openProjectIds, from, to);
      postStrict(this.coreLan, '/api/projects/reorder', { from, to })
        .then((data) => this.applyProjectSnapshot(data))
        .catch((error) => console.error('[appStore]', error));
    },

    // —— 讨论区动作 ——
    switchDiscussion(id) {
      if (!id || this.activeDiscussionId === id) return;
      const history = this.activeDiscussionId
        ? [...this.discussionHistory.filter((item) => item !== id && item !== this.activeDiscussionId), this.activeDiscussionId]
        : this.discussionHistory;
      this.activeDiscussionId = id;
      this.activeSubmeetingId = null;
      this.discussionHistory = history;
      this.messagesLoading = true;
      this.activeDiscussionByProject = { ...this.activeDiscussionByProject, [this.activeProjectId]: id };
      this.syncMessages(id);
      this.syncSubmeetings(id);
    },
    addDiscussion() {
      if (!this.activeProjectId) return;
      const title = `新讨论 ${this.discussions.length + 1}`;
      postStrict(this.coreLan, '/api/discussions', { title, projectId: this.activeProjectId })
        .then((discussion) => this.syncDiscussions(discussion.id))
        .catch((error) => console.error('[appStore]', error));
    },
    renameDiscussion(id, title) {
      if (!title.trim()) return;
      postStrict(this.coreLan, `/api/discussions/${id}/rename`, { title: title.trim() })
        .then(() => this.syncDiscussions())
        .catch((error) => console.error('[appStore]', error));
    },
    closeDiscussion(id) {
      postStrict(this.coreLan, `/api/discussions/${id}/close`, {})
        .then(() => {
          const remaining = this.discussions.filter((item) => item.id !== id);
          const open = remaining.filter((item) => item.status === 'open');
          let nextId = this.activeDiscussionId === id ? null : this.activeDiscussionId;
          if (this.activeDiscussionId === id) {
            for (let i = this.discussionHistory.length - 1; i >= 0; i -= 1) {
              const candidate = this.discussionHistory[i];
              if (open.some((item) => item.id === candidate)) { nextId = candidate; break; }
            }
            if (!nextId && open.length) nextId = open[0].id;
          }
          this.discussions = remaining;
          this.discussionHistory = this.discussionHistory.filter((item) => item !== id);
          if (nextId && nextId !== this.activeDiscussionId) {
            this.activeDiscussionId = nextId;
            this.activeSubmeetingId = null;
            this.messagesLoading = true;
            this.activeDiscussionByProject = { ...this.activeDiscussionByProject, [this.activeProjectId]: nextId };
            this.syncMessages(nextId);
            if (!this.submeetings[nextId]) this.syncSubmeetings(nextId);
          }
          this.syncDiscussions(nextId);
        })
        .catch((error) => console.error('[appStore]', error));
    },
    closeOtherDiscussions(id) {
      const targets = this.discussions.filter((item) => item.status === 'open' && item.id !== id);
      Promise.all(targets.map((item) => postStrict(this.coreLan, `/api/discussions/${item.id}/close`, {}).catch(() => null)))
        .then(() => {
          if (this.activeDiscussionId !== id) {
            this.activeDiscussionId = id;
            this.activeSubmeetingId = null;
            this.messagesLoading = true;
            this.discussionHistory = [];
            this.activeDiscussionByProject = { ...this.activeDiscussionByProject, [this.activeProjectId]: id };
            this.syncMessages(id);
            this.syncSubmeetings(id);
          }
          this.syncDiscussions(id);
        })
        .catch((error) => console.error('[appStore]', error));
    },
    reorderDiscussions(from, to) {
      const discussions = moveItem(this.discussions, from, to);
      const activeId = discussions[to] ? discussions[to].id : this.activeDiscussionId;
      const changed = activeId !== this.activeDiscussionId;
      this.discussions = discussions;
      this.activeDiscussionId = activeId;
      if (changed && activeId) {
        this.messagesLoading = true;
        this.discussionHistory = this.activeDiscussionId
          ? [...this.discussionHistory.filter((item) => item !== activeId), this.activeDiscussionId]
          : this.discussionHistory;
        this.syncMessages(activeId);
        this.syncSubmeetings(activeId);
      }
    },
    withdrawMessage(messageId) {
      postJson(this.coreLan, `/api/discussions/${this.activeDiscussionId}/messages`, { messageId });
    },
    reEditMessage(messageId, content) {
      const trimmed = (content || '').trim();
      if (!trimmed) return;
      postJson(this.coreLan, `/api/discussions/${this.activeDiscussionId}/messages/reEdit`, { messageId, content: trimmed });
    },

    // —— 发送框队列 ——
    addToComposer(kind, payload) {
      this.composerSeq = (this.composerSeq || 0) + 1;
      const item = { id: `ci-${Date.now().toString(36)}-${this.composerSeq}`, kind, payload: payload || {} };
      this.composerQueue = [...this.composerQueue, item];
    },
    consumeComposer(ids) {
      const consumed = new Set(ids);
      this.composerQueue = this.composerQueue.filter((item) => !consumed.has(item.id));
    },
    sendComposerMessage(text) {
      const content = (text || '').trim();
      if (!content || !this.activeDiscussionId) return;
      // 消息落库后由 missionHub 统一编排：澄清答题 / 追加指令 / paused 断点自动续跑
      postJson(this.coreLan, `/api/discussions/${this.activeDiscussionId}/messages`, { role: 'user', content, modelId: this.selectedModel })
        .catch((error) => console.error('[appStore]', error));
    },
    // 发送框【停止】：暂停当前讨论的主卡片（中止在途请求，保留断点，可继续）
    stopActiveMission() {
      const mission = this.activeMission;
      if (!mission) return;
      this.pauseMission(mission.id).catch((error) => console.error('[appStore]', error));
    },
    pauseMission(missionId) {
      return postStrict(this.coreLan, `/api/missions/${missionId}/pause`, {}).then((mission) => {
        this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
        return mission;
      });
    },

    // —— 模型域 ——
    saveModel(input) {
      return postStrict(this.coreLan, '/api/models', input).then((saved) => this.syncModels().then(() => saved));
    },
    deleteModel(id) {
      return postStrict(this.coreLan, `/api/models/${encodeURIComponent(id)}/delete`, {}).then(() => this.syncModels());
    },
    toggleModel(id) {
      return postStrict(this.coreLan, `/api/models/${encodeURIComponent(id)}/toggle`, {}).then(() => this.syncModels());
    },
    testModel(id) {
      return postStrict(this.coreLan, `/api/models/${encodeURIComponent(id)}/test`, {});
    },
    selectModel(id) {
      this.selectedModel = id;
      if (id) localStorage.setItem('solo.selectedModel', id);
      else localStorage.removeItem('solo.selectedModel');
      if (id && this.coreLan) postJson(this.coreLan, `/api/models/${encodeURIComponent(id)}/select`, {}).catch(() => {});
    },

    // —— 右侧主视图（编辑器 / 任务看板 / 设置）——
    setRightMainView(view) {
      this.rightMainView = view === 'settings' ? 'settings' : view === 'board' ? 'board' : 'editor';
      // 点击顶部【任务看板】TAB 回到项目主卡片列表；卡片详情由 openMissionInBoard/openMissionMeeting 单独打开
      if (this.rightMainView === 'board') {
        this.boardMissionId = null;
        this.boardSubtaskId = null;
      }
    },
    setSettingsSection(section) {
      this.settingsSection = section === 'editor' ? 'editor' : 'models';
    },
    openSettings(section = 'models', options = {}) {
      this.rightMainView = 'settings';
      this.settingsSection = section;
      if (options.addModel) this.settingsModelDialogTick += 1;
    },

    // —— 任务看板 / 主卡片 ——
    // 任务状态栏 / 看板入口：打开项目主卡片列表（指定 missionId 时才直接进详情）
    openTaskBoard(missionId = null) {
      this.boardMissionId = missionId || null;
      this.boardSubtaskId = null;
      this.rightMainView = 'board';
      this.syncMissions();
    },
    openMissionInBoard(missionId, subtaskId = null) {
      if (!missionId) return;
      this.boardMissionId = missionId;
      this.boardSubtaskId = subtaskId || null;
      this.rightMainView = 'board';
      this.syncMissions();
    },
    // 点击会议结论：作为子任务详情打开完整会议讨论过程（群聊式）
    openMissionMeeting(missionId) {
      const mission = this.missions.find((item) => item.id === missionId);
      if (!mission) return;
      this.boardMissionId = missionId;
      this.boardSubtaskId = 'meeting';
      this.rightMainView = 'board';
      if (mission.meetingId) this.loadMeetingDetail(mission.meetingId);
    },
    async loadMeetingDetail(meetingId) {
      if (!this.coreLan || !meetingId) return null;
      try {
        const detail = await getJson(this.coreLan, `/api/submeetings/${meetingId}`);
        if (detail && detail.id) this.meetingDetails = { ...this.meetingDetails, [detail.id]: detail };
        return detail;
      } catch {
        return null;
      }
    },
    backBoardList() {
      this.boardMissionId = null;
      this.boardSubtaskId = null;
    },
    setBoardFilter(kind, value) {
      if (kind === 'status') this.boardStatusFilter = value;
      else if (kind === 'role') this.boardRoleFilter = value;
    },
    answerMission(missionId, questionId, answer, source = 'option') {
      return postStrict(this.coreLan, `/api/missions/${missionId}/answer`, { questionId, answer, source })
        .then((mission) => {
          this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
          return mission;
        })
        .catch((error) => { console.error('[appStore]', error); throw error; });
    },
    cancelMission(missionId) {
      return postStrict(this.coreLan, `/api/missions/${missionId}/cancel`, {}).then((mission) => {
        this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
      });
    },
    resumeMission(missionId) {
      return postStrict(this.coreLan, `/api/missions/${missionId}/resume`, {}).then((mission) => {
        this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
        return mission;
      });
    },
    cancelMissionFollowUps(missionId) {
      return postStrict(this.coreLan, `/api/missions/${missionId}/followups/cancel`, {}).then((mission) => {
        this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
        return mission;
      }).catch((error) => { console.error('[appStore]', error); });
    },
    forkMission(missionId) {
      return postStrict(this.coreLan, `/api/missions/${missionId}/fork`, {}).then((mission) => {
        this.missions = [mission, ...this.missions];
        if (this.rightMainView === 'board') this.boardMissionId = mission.id;
        return mission;
      });
    },

    // —— 左列宽度 ——
    resizeLeft(width) {
      const limitMax = Math.max(320, Math.min(760, window.innerWidth - 520));
      const value = Math.min(limitMax, Math.max(320, Math.round(width)));
      this.leftWidth = value;
      localStorage.setItem('solo.leftWidth', String(value));
    },

    // —— 子会议 ——
    openSubmeeting(submeetingId) {
      this.activeSubmeetingId = submeetingId;
      this.syncSubmeeting(submeetingId);
    },
    closeSubmeeting() {
      this.activeSubmeetingId = null;
    },
    speakSubmeeting(content) {
      return this.speakMeeting(this.activeSubmeetingId, content);
    },
    pauseMeeting(submeetingId) {
      if (!submeetingId) return;
      postJson(this.coreLan, `/api/submeetings/${submeetingId}/pause`, {}).then((detail) => {
        if (detail && detail.id) this.mergeSubmeeting(detail);
      });
    },
    resumeMeeting(submeetingId) {
      if (!submeetingId) return;
      postJson(this.coreLan, `/api/submeetings/${submeetingId}/resume`, {}).then((detail) => {
        if (detail && detail.id) this.mergeSubmeeting(detail);
      });
    },
    speakMeeting(submeetingId, content) {
      const trimmed = (content || '').trim();
      if (!trimmed || !submeetingId) return;
      return postJson(this.coreLan, `/api/submeetings/${submeetingId}/speak`, { content: trimmed }).then((detail) => {
        if (detail && detail.id) this.mergeSubmeeting(detail);
        this.syncSubmeeting(submeetingId);
      });
    },
    concludeSubmeeting(conclusion) {
      const submeetingId = this.activeSubmeetingId;
      postJson(this.coreLan, `/api/submeetings/${submeetingId}/conclude`, { conclusion }).then(() => {
        this.syncSubmeetings(this.activeDiscussionId);
        this.syncSubmeeting(submeetingId);
      });
    },

    // —— 审批 / Agent ——
    toggleAutoApprove() {
      const next = !this.autoApprove;
      this.autoApprove = next;
      postJson(this.coreLan, '/api/approvals/auto', { enabled: next }).then((flag) => {
        if (flag) this.autoApprove = flag.enabled;
      });
    },
    decideApproval(id, approved) {
      postJson(this.coreLan, `/api/approvals/${id}/decide`, { approved }).then(() => this.syncApprovals());
    },
    createAgent(name, role) {
      if (!name) return;
      postJson(this.coreLan, '/api/agents', { name, role: role || 'coder' }).then((agent) => {
        if (!agent) return;
        this.syncAgents().then(() => { this.selectedAgent = agent.id; });
      });
    },
    selectAgent(id) {
      this.selectedAgent = id;
    },

    // —— core 事件总入口 ——
    handleCoreEvent(payload) {
      this.setCoreLan(payload.local || payload.lan);
      if (payload.event === 'taskCreated') {
        this.syncTasks(payload.data.id);
      } else if (payload.event === 'taskUpdated' || payload.event === 'subtaskAdvanced') {
        this.syncTasks();
      } else if (payload.event === 'sessionStateChanged') {
        this.mergeSession(payload.data);
        this.syncTasks();
      } else if (payload.event === 'missionCreated' || payload.event === 'missionUpdated') {
        const mission = payload.data;
        if (!mission || mission.projectId !== this.activeProjectId) return;
        const exists = this.missions.some((item) => item.id === mission.id);
        const merged = exists ? this.missions.map((item) => (item.id === mission.id ? mission : item)) : [mission, ...this.missions];
        merged.sort((a, b) => (b.anchorTs || b.updatedAt) - (a.anchorTs || a.updatedAt));
        this.missions = merged;
      } else if (payload.event === 'approvalRequested' || payload.event === 'approvalDecided' || payload.event === 'approvalAutoApproved') {
        this.syncApprovals();
      } else if (payload.event === 'discussionCreated') {
        if (payload.data.projectId === this.activeProjectId) this.syncDiscussions(payload.data.id);
      } else if (payload.event === 'messageSent' || payload.event === 'messageWithdrawn') {
        if (payload.data.discussionId === this.activeDiscussionId) this.syncMessages(this.activeDiscussionId, { silent: true });
      } else if (payload.event === 'submeetingConvened' || payload.event === 'submeetingConcluded') {
        if (payload.data.id) {
          this.meetingDetails = { ...this.meetingDetails, [payload.data.id]: { ...(this.meetingDetails[payload.data.id] || {}), ...payload.data } };
        }
        if (payload.data.discussionId !== this.activeDiscussionId) return;
        this.mergeSubmeeting(payload.data);
        this.syncSubmeetings(payload.data.discussionId);
        if (payload.data.id === this.activeSubmeetingId) this.syncSubmeeting(payload.data.id);
      } else if (payload.event === 'submeetingUpdated') {
        if (payload.data.id) {
          this.meetingDetails = { ...this.meetingDetails, [payload.data.id]: { ...(this.meetingDetails[payload.data.id] || {}), ...payload.data } };
        }
        if (payload.data.discussionId !== this.activeDiscussionId) return;
        this.mergeSubmeeting(payload.data);
        this.syncSubmeetings(payload.data.discussionId);
        this.syncSubmeeting(payload.data.id);
      } else if (payload.event === 'projectChanged') {
        this.applyProjectSnapshot(payload.data);
      } else if (payload.event === 'modelChanged') {
        this.syncModels().catch((error) => console.error('[appStore]', error));
      }
    },
  },
});
