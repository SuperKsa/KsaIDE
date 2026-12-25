// 应用状态仓（Pinia）：core REST 为真值——项目 / 讨论（按项目隔离）/ 消息 / 模型 / 主卡片 / 审批 / 发送框队列
// 事件只触发增量拉取或合并；视图只读 store，不直接操作 DOM 数据
import { defineStore } from 'pinia';
import { getJson, postJson, postStrict, putStrict } from '@/api/client.js';

const moveItem = (list, from, to) => {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
};

const readRememberedDiscussions = () => {
  try { return JSON.parse(localStorage.getItem('solo.activeDiscussionByProject') || '{}') || {}; } catch { return {}; }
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
    meetingDetails: {},
    subMessages: {}, // 子沟通区现场对话缓存：key = missionId:subtaskId
    streams: {}, // AI 流式输出实时缓存：key = streamId，值含 { scope, targetId, speaker, text, reasoning, active, error }
    activeDiscussionId: null,
    discussionHistory: [],
    activeDiscussionByProject: readRememberedDiscussions(),

    // 发送框 / 模型
    approvalMode: 'manual', // 三档审批：manual 手动 / auto 自动 / full 完全
    autoApprove: false, // 兼容旧字段：非手动模式即为 true
    skillCatalog: [], // 内置 IdeSkill + 项目 .ksaIDE/Skill 的技能清单（+ 菜单「技能」子菜单展示）
    models: [],
    selectedModel: localStorage.getItem('solo.selectedModel') || null,
    composerQueue: [],

    // 布局与右列视图
    leftWidth: Number(localStorage.getItem('solo.leftWidth')) || 480,
    rightMainView: 'editor', // editor | board | settings
    settingsSection: 'models', // models | editor
    settingsModelDialogTick: 0,

    approvals: [],
  }),

  getters: {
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
        || (state.boardStatusFilter === 'active' && ['clarifying', 'meeting', 'planning', 'running', 'paused'].includes(mission.status))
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
      this.syncApprovals();
      getJson(this.coreLan, '/api/approvals/mode').then((flag) => {
        if (flag && flag.mode) this.approvalMode = flag.mode;
        if (flag) this.autoApprove = !!flag.autoApprove;
      }).catch(() => {});
      this.syncModels().catch((error) => console.error('[appStore]', error));
      getJson(this.coreLan, '/api/projects').then((data) => {
        const before = this.activeProjectId;
        this.applyProjectSnapshot(data);
        if (before === (data.activeId || null) && data.activeId) this.enterProject();
      }).catch((error) => console.error('[appStore]', error));
    },

    async syncApprovals() {
      if (!this.coreLan) return;
      const list = await getJson(this.coreLan, '/api/approvals');
      this.approvals = list || [];
    },
    async syncSkillCatalog() {
      if (!this.coreLan) return;
      const summary = await getJson(this.coreLan, '/api/ide-skill').catch(() => null);
      this.skillCatalog = summary && Array.isArray(summary.skills) ? summary.skills : [];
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
    // —— 子沟通区（用户 ↔ 岗位执行人）：按 missionId:subtaskId 缓存现场对话 ——
    async loadSubMessages(missionId, subtaskId) {
      if (!this.coreLan || !missionId || !subtaskId) return [];
      const key = `${missionId}:${subtaskId}`;
      const list = await getJson(this.coreLan, `/api/missions/${missionId}/subtasks/${subtaskId}/messages`);
      const rows = Array.isArray(list) ? list : [];
      this.subMessages = { ...this.subMessages, [key]: rows };
      return rows;
    },
    async sendSubMessage(missionId, subtaskId, content, quote = null) {
      if (!this.coreLan || !missionId || !subtaskId) return [];
      const key = `${missionId}:${subtaskId}`;
      const list = await postJson(this.coreLan, `/api/missions/${missionId}/subtasks/${subtaskId}/messages`, { content, quote });
      const rows = Array.isArray(list) ? list : [];
      this.subMessages = { ...this.subMessages, [key]: rows };
      return rows;
    },
    // 主沟通区消息重试：仅重生成该条产品总监回复文本
    async retryMessage(messageId) {
      if (!this.coreLan || !messageId) return null;
      const message = await postJson(this.coreLan, `/api/messages/${messageId}/retry`, {});
      if (message && message.id) this.syncMessages(this.activeDiscussionId, { silent: true });
      return message;
    },

    // —— 讨论室 ——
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
        else if (open.length) {
          // 首次打开且无记忆时，优先最近有消息的讨论，避免重开应用后落到空的“主讨论”
          const latest = open.slice().sort((a, b) => (b.lastMessageAt || b.updatedAt || b.createdAt || 0) - (a.lastMessageAt || a.updatedAt || a.createdAt || 0))[0];
          activeDiscussionId = latest.id;
        }
        const hadMessages = activeDiscussionId ? !!this.messages[activeDiscussionId] : false;
        this.discussions = discussions;
        this.activeDiscussionId = activeDiscussionId;
        this.discussionsLoading = false;
        if (activeDiscussionId) {
          this.rememberActiveDiscussion(projectId, activeDiscussionId);
          this.syncMessages(activeDiscussionId, { silent: hadMessages });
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
      this.discussionHistory = [];
      this.messages = {};
      this.missions = [];
      this.boardMissionId = null;
      this.boardSubtaskId = null;
      this.messagesLoading = false;
      this.discussionsLoading = !!projectId;
      this.syncSkillCatalog();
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
    rememberActiveDiscussion(projectId, id) {
      if (!projectId || !id) return;
      const next = { ...this.activeDiscussionByProject, [projectId]: id };
      this.activeDiscussionByProject = next;
      try { localStorage.setItem('solo.activeDiscussionByProject', JSON.stringify(next)); } catch { /* 存储不可用时忽略 */ }
    },
    switchDiscussion(id) {
      if (!id || this.activeDiscussionId === id) return;
      const history = this.activeDiscussionId
        ? [...this.discussionHistory.filter((item) => item !== id && item !== this.activeDiscussionId), this.activeDiscussionId]
        : this.discussionHistory;
      this.activeDiscussionId = id;
      this.discussionHistory = history;
      this.messagesLoading = true;
      this.rememberActiveDiscussion(this.activeProjectId, id);
      this.syncMessages(id);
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
            this.messagesLoading = true;
            this.rememberActiveDiscussion(this.activeProjectId, nextId);
            this.syncMessages(nextId);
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
            this.messagesLoading = true;
            this.discussionHistory = [];
            this.rememberActiveDiscussion(this.activeProjectId, id);
            this.syncMessages(id);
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
    // —— 主卡片批次：理解复述编辑保存 / 重新生成（错误向组件传播以给出反馈） ——
    saveUnderstanding(missionId, lines) {
      return putStrict(this.coreLan, `/api/missions/${missionId}/understanding`, { lines }).then((mission) => {
        this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
        return mission;
      });
    },
    regenerateUnderstanding(missionId) {
      return postStrict(this.coreLan, `/api/missions/${missionId}/understanding/regenerate`, {}).then((mission) => {
        this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
        return mission;
      });
    },
    // —— 工作安排：保存框架（排序/岗位/依赖/细节）/ 确认后开工 ——
    saveWorkPlan(missionId, payload) {
      return putStrict(this.coreLan, `/api/missions/${missionId}/plan`, payload).then((mission) => {
        this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
        return mission;
      });
    },
    confirmWorkPlan(missionId) {
      return postStrict(this.coreLan, `/api/missions/${missionId}/plan/confirm`, {}).then((mission) => {
        this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
        return mission;
      });
    },
    // —— 后续启动建议：整体保存（排序/补充）/ 启动单条 ——
    saveFollowUps(missionId, items) {
      return putStrict(this.coreLan, `/api/missions/${missionId}/followups`, { items }).then((mission) => {
        this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
        return mission;
      });
    },
    startFollowUp(missionId, itemId) {
      return postStrict(this.coreLan, `/api/missions/${missionId}/followups/${encodeURIComponent(itemId)}/start`, {}).then((mission) => {
        this.missions = this.missions.map((item) => (item.id === mission.id ? mission : item));
        return mission;
      });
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

    // —— 会议讨论（任务看板会议详情 + 续聊/发言操作）——
    // 会议续聊：用户发言立即落库返回；AI 回复经 missionStream 流式到达并广播 submeetingUpdated
    async sendMeetingMessage(submeetingId, content, quote = null) {
      if (!this.coreLan || !submeetingId) return null;
      const detail = await postJson(this.coreLan, `/api/submeetings/${submeetingId}/messages`, { content, quote });
      if (detail && detail.id) this.meetingDetails = { ...this.meetingDetails, [detail.id]: detail };
      return detail;
    },
    async regenerateMeetingUtterance(submeetingId, utteranceId) {
      if (!this.coreLan || !submeetingId || !utteranceId) return null;
      const detail = await postJson(this.coreLan, `/api/submeetings/${submeetingId}/utterances/${utteranceId}/regenerate`, {});
      if (detail && detail.id) this.meetingDetails = { ...this.meetingDetails, [detail.id]: detail };
      return detail;
    },
    async deleteMeetingUtterance(submeetingId, utteranceId) {
      if (!this.coreLan || !submeetingId || !utteranceId) return null;
      const detail = await postJson(this.coreLan, `/api/submeetings/${submeetingId}/utterances/${utteranceId}/delete`, {});
      if (detail && detail.id) this.meetingDetails = { ...this.meetingDetails, [detail.id]: detail };
      return detail;
    },

    // —— 审批 ——
    setApprovalMode(mode) {
      if (!['manual', 'auto', 'full'].includes(mode)) return Promise.resolve();
      this.approvalMode = mode;
      this.autoApprove = mode !== 'manual';
      return postJson(this.coreLan, '/api/approvals/mode', { mode }).then((flag) => {
        if (flag && flag.mode) this.approvalMode = flag.mode;
        if (flag) this.autoApprove = flag.autoApprove !== false && flag.mode !== 'manual';
        return flag;
      }).catch((error) => {
        console.error('[appStore] 切换审批模式失败:', error);
        return null;
      });
    },
    toggleAutoApprove() {
      const next = this.approvalMode === 'manual' ? 'auto' : 'manual';
      return this.setApprovalMode(next);
    },
    decideApproval(id, approved) {
      postJson(this.coreLan, `/api/approvals/${id}/decide`, { approved }).then(() => this.syncApprovals());
    },

    // 流式增量合并：start/reset 清空，delta 追加，done/error 保留最终文本并延迟清理
    applyStreamChunk(chunk) {
      const id = chunk && chunk.streamId;
      if (!id) return;
      const prev = this.streams[id] || {};
      if (chunk.kind === 'start' || chunk.kind === 'reset') {
        this.streams = { ...this.streams, [id]: { ...prev, ...chunk, text: chunk.text || '', reasoning: chunk.reasoning || '', active: true, error: '' } };
        return;
      }
      if (chunk.kind === 'delta') {
        this.streams = {
          ...this.streams,
          [id]: {
            ...prev,
            ...chunk,
            text: `${prev.text || ''}${chunk.text || ''}`,
            reasoning: `${prev.reasoning || ''}${chunk.reasoning || ''}`,
            active: true,
          },
        };
        return;
      }
      if (chunk.kind === 'done' || chunk.kind === 'error') {
        const next = {
          ...prev,
          ...chunk,
          text: chunk.text !== undefined ? chunk.text : (prev.text || ''),
          reasoning: chunk.reasoning !== undefined ? chunk.reasoning : (prev.reasoning || ''),
          active: false,
        };
        this.streams = { ...this.streams, [id]: next };
        const cleanupMs = chunk.kind === 'error' ? 4000 : 900;
        setTimeout(() => {
          if (this.streams[id] && this.streams[id].active === false && this.streams[id].ts === next.ts) {
            const copy = { ...this.streams };
            delete copy[id];
            this.streams = copy;
          }
        }, cleanupMs);
      }
    },

    // —— core 事件总入口 ——
    handleCoreEvent(payload) {
      this.setCoreLan(payload.local || payload.lan);
      if (payload.event === 'missionStream') {
        this.applyStreamChunk(payload.data || {});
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
      } else if (payload.event === 'messageSent' || payload.event === 'messageUpdated' || payload.event === 'messageWithdrawn') {
        if (payload.data.discussionId === this.activeDiscussionId) this.syncMessages(this.activeDiscussionId, { silent: true });
        const meta = payload.data && payload.data.meta;
        if ((payload.event === 'messageSent' || payload.event === 'messageUpdated') && meta && meta.subChat && meta.missionId && meta.missionSubtaskId) {
          const key = `${meta.missionId}:${meta.missionSubtaskId}`;
          if (this.boardMissionId === meta.missionId && this.boardSubtaskId === meta.missionSubtaskId) {
            this.loadSubMessages(meta.missionId, meta.missionSubtaskId).catch(() => {});
          } else if (this.subMessages[key]) {
            this.loadSubMessages(meta.missionId, meta.missionSubtaskId).catch(() => {});
          }
        }
      } else if (payload.event === 'submeetingConvened' || payload.event === 'submeetingUpdated' || payload.event === 'submeetingConcluded') {
        // 会议详情（任务看板会议聊天与主卡片最新消息）随会议事件实时更新
        if (payload.data && payload.data.id) {
          this.meetingDetails = { ...this.meetingDetails, [payload.data.id]: { ...(this.meetingDetails[payload.data.id] || {}), ...payload.data } };
        }
      } else if (payload.event === 'projectChanged') {
        this.applyProjectSnapshot(payload.data);
      } else if (payload.event === 'modelChanged') {
        this.syncModels().catch((error) => console.error('[appStore]', error));
      }
    },
  },
});
