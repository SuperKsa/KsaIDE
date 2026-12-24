// 右列状态仓（Pinia）：跟随当前项目（本地 / 远程）——文件树 / 编辑 TAB / 侧栏 / 大纲 / 时间线 / git / 终端 / 监控
// 数据全部来自 core 后端 REST；加载态字段供内容区立即显示 loading
import { defineStore } from 'pinia';
import { getJson, postJson, requestJson } from '@/api/client.js';
import { openModal } from '@/services/modal.js';
import NoticeModal from '@/components/modals/NoticeModal.vue';

// 媒体扩展名 → 预览类型（与 fileService 的 /api/file/raw 白名单一致）
const mediaKindByExt = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', ico: 'image', svg: 'image',
  mp4: 'video', webm: 'video',
  mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio',
};
export const mediaKind = (path) => {
  const dot = path.lastIndexOf('.');
  return dot < 0 ? null : mediaKindByExt[path.slice(dot + 1).toLowerCase()] || null;
};

// 编辑器挂载后注册「取当前缓冲」能力：关闭脏文件时实现“保存并关闭”
let readEditorBuffer = null;
let snapshotListenerBound = false;
let monitorTimer = null;

const fileName = (target) => target.split(/[\\/]/).pop();
const moveItem = (list, from, to) => {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
};
const clearedMeta = () => ({ outline: [], timeline: [], previewSnapshotId: null, restoreRequest: null });

export const useRightStore = defineStore('right', {
  state: () => ({
    lan: null,
    projectId: null,
    projectRoot: '',
    projectKind: 'local',
    pathSep: '\\',
    tree: [],
    treeLoading: false,
    openFiles: [],
    activeFileId: null,
    fileContents: {},
    dirtyIds: [],
    pinnedIds: [],
    fileHistory: [],
    fileLoading: false,
    sidebarTab: 'explorer',
    sidebarWidth: Number(localStorage.getItem('solo.sidebarWidth')) || 248,
    terminalHeight: Number(localStorage.getItem('solo.terminalHeight')) || 230,
    outline: [],
    outlineLoading: false,
    timeline: [],
    timelineLoading: false,
    previewSnapshotId: null,
    restoreRequest: null,
    revealRequest: null,
    mdMode: {},
    git: null,
    gitDiff: null,
    gitTip: '',
    terminals: [],
    activeTerminalId: null,
    monitor: { cpu: 0, memUsed: 0, memTotal: 0, ts: 0 },
  }),

  actions: {
    logError(error) {
      if (!this.projectId) return; // 无项目时请求无意义，不刷错误
      console.error('[rightStore]', error);
    },

    // —— 连接绑定 ——
    setLan(lan) {
      if (!lan || lan === this.lan) return;
      this.lan = lan;
      this.startMonitor();
      this.bindCoreEvents();
      if (this.projectId) {
        this.refreshTree();
        this.refreshGit();
        this.initTerminals();
      }
    },
    bindCoreEvents() {
      if (snapshotListenerBound) return;
      snapshotListenerBound = true;
      window.soloBridge.onCoreEvent((payload) => {
        if (payload.event !== 'fileSnapshotRecorded') return;
        if (payload.data && payload.data.path === this.activeFileId) this.refreshTimeline();
      });
    },
    setProject(project) {
      const id = project ? project.id : null;
      if (id === this.projectId && (project ? project.root : '') === this.projectRoot) return;
      const kind = project ? project.kind : 'local';
      this.projectId = id;
      this.projectRoot = project ? project.root : '';
      this.projectKind = kind;
      this.pathSep = kind === 'remote' ? '/' : '\\';
      this.tree = [];
      this.treeLoading = false;
      this.openFiles = [];
      this.activeFileId = null;
      this.fileContents = {};
      this.dirtyIds = [];
      this.pinnedIds = [];
      this.fileHistory = [];
      this.fileLoading = false;
      this.outline = [];
      this.outlineLoading = false;
      this.timeline = [];
      this.timelineLoading = false;
      this.previewSnapshotId = null;
      this.restoreRequest = null;
      this.revealRequest = null;
      this.mdMode = {};
      this.git = null;
      this.gitDiff = null;
      this.gitTip = '';
      this.terminals = [];
      this.activeTerminalId = null;
      if (!id || !this.lan) return;
      this.refreshTree();
      this.refreshGit();
      this.initTerminals();
    },

    // —— 侧栏 TAB / 尺寸 ——
    switchSidebarTab(tab) {
      this.sidebarTab = tab;
    },
    resizeSidebar(width) {
      const value = Math.min(520, Math.max(180, Math.round(width)));
      this.sidebarWidth = value;
      localStorage.setItem('solo.sidebarWidth', String(value));
    },
    resizeTerminal(height) {
      const value = Math.min(Math.round(window.innerHeight * 0.6), Math.max(120, Math.round(height)));
      this.terminalHeight = value;
      localStorage.setItem('solo.terminalHeight', String(value));
    },

    // —— 文件树 / 文件 ——
    async refreshTree() {
      const requestProjectId = this.projectId;
      if (!this.lan || !requestProjectId) return;
      this.treeLoading = true;
      try {
        const data = await getJson(this.lan, '/api/files');
        if (this.projectId !== requestProjectId) return; // 已切走项目：丢弃迟到响应
        const rootLabel = data.path ? fileName(data.path) : '';
        this.tree = data.path ? [{ id: data.path, label: rootLabel, kind: 'folder', expanded: true, children: data.children || [] }] : [];
        this.treeLoading = false;
        if (!this.openFiles.length && this.projectKind === 'local') {
          const pkg = (data.children || []).find((child) => child.kind === 'file' && child.label === 'package.json');
          if (pkg) this.openFile(pkg.id, pkg.label);
        }
      } catch (error) {
        if (this.projectId === requestProjectId) this.treeLoading = false;
        this.logError(error);
      }
    },
    loadFile(path) {
      this.refreshOutline();
      this.refreshTimeline();
      if (mediaKind(path)) {
        this.fileLoading = true;
        return Promise.resolve();
      }
      if (this.fileContents[path] !== undefined) {
        this.fileLoading = false;
        return Promise.resolve();
      }
      this.fileLoading = true;
      return getJson(this.lan, `/api/file?path=${encodeURIComponent(path)}`)
        .then((data) => {
          if (this.activeFileId !== path) return;
          this.fileContents = { ...this.fileContents, [path]: data.content };
          this.fileLoading = false;
        })
        .catch((error) => {
          if (this.activeFileId === path) this.fileLoading = false;
          if (this.projectId) this.logError(error);
        });
    },
    finishFileLoading(path) {
      if (this.activeFileId === (path || this.activeFileId)) this.fileLoading = false;
    },
    async loadFolder(dir) {
      const requestProjectId = this.projectId;
      if (!this.lan || !requestProjectId) return;
      try {
        const data = await getJson(this.lan, `/api/files?path=${encodeURIComponent(dir)}`);
        if (this.projectId !== requestProjectId) return;
        const attach = (list) => list.map((node) => {
          if (node.id === dir) return { ...node, children: data.children || [] };
          if (node.children) return { ...node, children: attach(node.children) };
          return node;
        });
        this.tree = attach(this.tree);
      } catch (error) {
        this.logError(error);
      }
    },
    openFile(path, title) {
      if (!path) return Promise.resolve();
      if (this.openFiles.some((file) => file.id === path)) return this.switchFile(path);
      const history = this.activeFileId
        ? [...this.fileHistory.filter((item) => item !== path && item !== this.activeFileId), this.activeFileId]
        : this.fileHistory;
      this.openFiles = [...this.openFiles, { id: path, title: title || fileName(path) }];
      this.mdMode = /\.md$/i.test(path) ? { ...this.mdMode, [path]: this.mdMode[path] || 'preview' } : this.mdMode;
      this.activeFileId = path;
      this.fileHistory = history;
      this.fileLoading = true;
      Object.assign(this, clearedMeta());
      return this.loadFile(path);
    },
    // 虚拟文件预览（静态展示阶段：文档内容来自前端静态数据，不读后端/不落盘；后续接入真实 .ksaIDE 文件）
    openVirtualFile(path, title, content) {
      if (!path) return;
      if (!this.openFiles.some((file) => file.id === path)) {
        const history = this.activeFileId && this.activeFileId !== path
          ? [...this.fileHistory.filter((item) => item !== path && item !== this.activeFileId), this.activeFileId]
          : this.fileHistory;
        this.openFiles = [...this.openFiles, { id: path, title: title || fileName(path) }];
        this.fileHistory = history;
      }
      this.fileContents = { ...this.fileContents, [path]: content };
      if (/\.md$/i.test(path)) this.mdMode = { ...this.mdMode, [path]: 'preview' };
      this.activeFileId = path;
      this.fileLoading = false;
      this.dirtyIds = this.dirtyIds.filter((item) => item !== path);
      Object.assign(this, clearedMeta());
    },
    switchFile(id) {
      if (!id || id === this.activeFileId) return;
      const history = this.activeFileId
        ? [...this.fileHistory.filter((item) => item !== id && item !== this.activeFileId), this.activeFileId]
        : this.fileHistory;
      this.activeFileId = id;
      this.fileHistory = history;
      this.fileLoading = true;
      Object.assign(this, clearedMeta());
      this.loadFile(id);
    },
    closeFile(id, options) {
      const index = this.openFiles.findIndex((file) => file.id === id);
      if (index < 0) return;
      if (!(options && options.force) && this.dirtyIds.includes(id)) {
        this.confirmCloseFile(id);
        return;
      }
      const openFiles = this.openFiles.filter((file) => file.id !== id);
      const fileContents = { ...this.fileContents };
      delete fileContents[id];
      const mdMode = { ...this.mdMode };
      delete mdMode[id];
      const closingActive = this.activeFileId === id;
      let nextActive = this.activeFileId;
      if (closingActive) {
        nextActive = null;
        for (let i = this.fileHistory.length - 1; i >= 0; i -= 1) {
          const candidate = this.fileHistory[i];
          if (openFiles.some((file) => file.id === candidate)) { nextActive = candidate; break; }
        }
        if (!nextActive) {
          const adjacent = openFiles[Math.min(index, openFiles.length - 1)];
          nextActive = adjacent ? adjacent.id : null;
        }
      }
      this.openFiles = openFiles;
      this.fileContents = fileContents;
      this.mdMode = mdMode;
      this.pinnedIds = this.pinnedIds.filter((item) => openFiles.some((file) => file.id === item));
      this.activeFileId = nextActive;
      this.fileHistory = this.fileHistory.filter((item) => item !== id && openFiles.some((file) => file.id === item));
      this.dirtyIds = this.dirtyIds.filter((item) => item !== id);
      this.fileLoading = false;
      if (closingActive) {
        Object.assign(this, clearedMeta());
        this.refreshOutline();
        this.refreshTimeline();
        if (nextActive) this.loadFile(nextActive);
      }
    },
    closeActiveFile() {
      const target = this.activeFileId;
      if (target) this.closeFile(target);
    },
    bindEditorBuffer(read) {
      readEditorBuffer = read;
    },
    confirmCloseFile(id) {
      const file = this.openFiles.find((item) => item.id === id);
      if (!file) return;
      openModal({
        title: '关闭文件',
        className: 'file-close-confirm',
        component: NoticeModal,
        props: {
          lines: [`「${file.title}」有未保存的修改。`, '关闭后这些修改将丢失。'],
          actions: [
            { label: '取消' },
            { label: '不保存', kind: 'danger', onClick: () => this.closeFile(id, { force: true }) },
            {
              label: '保存并关闭',
              kind: 'primary',
              onClick: () => {
                const content = readEditorBuffer ? readEditorBuffer() : null;
                if (content === null) { this.closeFile(id, { force: true }); return; }
                this.saveFile(id, content).then(() => this.closeFile(id, { force: true }));
              },
            },
          ],
        },
      });
    },
    closeOtherFiles(id) {
      const keep = (file) => file.id === id || this.pinnedIds.includes(file.id);
      const openFiles = this.openFiles.filter(keep);
      const fileContents = { ...this.fileContents };
      const mdMode = { ...this.mdMode };
      this.openFiles.forEach((file) => {
        if (keep(file)) return;
        delete fileContents[file.id];
        delete mdMode[file.id];
      });
      let activeFileId = this.activeFileId;
      if (!openFiles.some((file) => file.id === activeFileId)) {
        activeFileId = openFiles.some((file) => file.id === id) ? id : (openFiles[0] && openFiles[0].id) || null;
      }
      const changed = activeFileId !== this.activeFileId;
      this.openFiles = openFiles;
      this.fileContents = fileContents;
      this.mdMode = mdMode;
      this.dirtyIds = this.dirtyIds.filter((item) => openFiles.some((file) => file.id === item));
      this.fileHistory = this.fileHistory.filter((item) => openFiles.some((file) => file.id === item));
      this.activeFileId = activeFileId;
      if (changed) {
        Object.assign(this, clearedMeta());
        this.fileLoading = true;
        if (activeFileId) this.loadFile(activeFileId);
      }
    },
    togglePin(id) {
      const pinned = this.pinnedIds.includes(id);
      const pinnedIds = pinned ? this.pinnedIds.filter((item) => item !== id) : [...this.pinnedIds, id];
      this.pinnedIds = pinnedIds;
      this.openFiles = [...this.openFiles].sort((a, b) => (pinnedIds.includes(b.id) ? 1 : 0) - (pinnedIds.includes(a.id) ? 1 : 0));
    },
    reorderFiles(from, to) {
      this.openFiles = moveItem(this.openFiles, from, to);
    },
    mdModeOf(path) {
      if (this.mdMode[path]) return this.mdMode[path];
      return /\.md$/i.test(path) ? 'preview' : 'edit';
    },
    setMdMode(path, mode) {
      this.mdMode = { ...this.mdMode, [path]: mode === 'edit' ? 'edit' : 'preview' };
    },

    // —— 路径工具 ——
    relativePath(path) {
      const norm = (value) => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
      const rootNorm = norm(this.projectRoot);
      const pathNorm = String(path || '').replace(/\\/g, '/');
      if (rootNorm && pathNorm.toLowerCase().startsWith(`${rootNorm.toLowerCase()}/`)) return pathNorm.slice(rootNorm.length + 1);
      return pathNorm;
    },
    copyPath(path) {
      return postStrictSafe(this.lan, '/api/file/copyPath', { path }).then((data) => {
        if (data && data.path) window.soloBridge.clipboardWrite(data.path);
        return data;
      }).catch((error) => this.logError(error));
    },
    copyRelativePath(path) {
      const relative = this.relativePath(path);
      window.soloBridge.clipboardWrite(relative);
      return relative;
    },
    revealInFileManager(path) {
      if (this.projectKind === 'remote') return false;
      window.soloBridge.showItemInFolder(path);
      return true;
    },
    saveFile(path, content) {
      return postJson(this.lan, '/api/file', { path, content })
        .then(() => {
          this.fileContents = { ...this.fileContents, [path]: content };
          this.dirtyIds = this.dirtyIds.filter((item) => item !== path);
          this.previewSnapshotId = null;
          if (path === this.activeFileId) {
            this.refreshOutline();
            this.refreshTimeline();
          }
        })
        .catch((error) => this.logError(error));
    },
    markDirty(path, dirty) {
      const has = this.dirtyIds.includes(path);
      if (dirty === has) return;
      this.dirtyIds = dirty ? [...this.dirtyIds, path] : this.dirtyIds.filter((item) => item !== path);
    },

    // —— 大纲 / 时间线 ——
    fetchForActive(endpoint, field, loadingField) {
      const activeFileId = this.activeFileId;
      if (!activeFileId || !this.lan || !this.projectId || mediaKind(activeFileId)) {
        this[field] = [];
        this[loadingField] = false;
        return Promise.resolve();
      }
      this[loadingField] = true;
      return getJson(this.lan, `${endpoint}?path=${encodeURIComponent(activeFileId)}`)
        .then((data) => {
          if (this.activeFileId !== activeFileId) return;
          this[field] = data.items || [];
          this[loadingField] = false;
        })
        .catch((error) => {
          if (this.activeFileId === activeFileId) {
            this[field] = [];
            this[loadingField] = false;
          }
          this.logError(error);
        });
    },
    refreshOutline() {
      return this.fetchForActive('/api/file/outline', 'outline', 'outlineLoading');
    },
    refreshTimeline() {
      return this.fetchForActive('/api/file/timeline', 'timeline', 'timelineLoading');
    },
    revealLine(line, column) {
      this.revealRequest = { line, column: column || 1, ts: Date.now() };
    },
    previewSnapshot(id) {
      return getJson(this.lan, `/api/file/snapshot/${id}`)
        .then((snapshot) => {
          this.restoreRequest = { path: snapshot.path, content: snapshot.content, ts: Date.now() };
          this.previewSnapshotId = id;
        })
        .catch((error) => this.logError(error));
    },

    // —— 文件操作 ——
    renameFile(from, to) {
      return postJson(this.lan, '/api/file/rename', { from, to })
        .then(() => {
          const fileContents = {};
          for (const [key, value] of Object.entries(this.fileContents)) fileContents[key === from ? to : key] = value;
          const activeChanged = this.activeFileId === from;
          this.openFiles = this.openFiles.map((file) => (file.id === from ? { id: to, title: fileName(to) } : file));
          this.pinnedIds = this.pinnedIds.map((item) => (item === from ? to : item));
          this.fileContents = fileContents;
          this.dirtyIds = this.dirtyIds.map((item) => (item === from ? to : item));
          this.fileHistory = this.fileHistory.map((item) => (item === from ? to : item));
          this.activeFileId = activeChanged ? to : this.activeFileId;
          if (activeChanged) Object.assign(this, clearedMeta());
          this.refreshTree();
          if (activeChanged) {
            this.refreshOutline();
            this.refreshTimeline();
          }
        })
        .catch((error) => this.logError(error));
    },
    removeFile(path) {
      return postJson(this.lan, '/api/file/remove', { path })
        .then(() => {
          const targets = this.openFiles.filter((file) => file.id === path || file.id.startsWith(`${path}\\`) || file.id.startsWith(`${path}/`));
          targets.forEach((file) => this.closeFile(file.id));
          this.refreshTree();
        })
        .catch((error) => this.logError(error));
    },
    createEntry(target, kind) {
      return postJson(this.lan, '/api/file/create', { path: target, kind })
        .then(() => this.refreshTree())
        .catch((error) => this.logError(error));
    },

    // —— git ——
    refreshGit() {
      const requestProjectId = this.projectId;
      if (!this.lan || !requestProjectId) return Promise.resolve();
      return requestJson(this.lan, '/api/git/status')
        .then((git) => {
          if (this.projectId !== requestProjectId) return;
          this.git = git;
          this.gitDiff = null;
          this.gitTip = '';
        })
        .catch((error) => {
          if (this.projectId !== requestProjectId) return;
          this.git = null;
          this.gitTip = error.message;
        });
    },
    selectGitFile(path) {
      return getJson(this.lan, `/api/git/diff?path=${encodeURIComponent(path)}`)
        .then((diff) => { this.gitDiff = diff; })
        .catch((error) => { this.gitTip = error.message; });
    },
    commitGit(msg) {
      return postJson(this.lan, '/api/git/commit', { msg })
        .then(() => {
          this.gitTip = '提交成功';
          this.refreshGit();
        })
        .catch((error) => { this.gitTip = error.message; });
    },

    // —— 终端 ——
    initTerminals() {
      const stateProjectId = this.projectId;
      if (!this.lan || !stateProjectId) return Promise.resolve();
      return getJson(this.lan, `/api/terminals?projectId=${encodeURIComponent(stateProjectId)}`)
        .then((list) => {
          if (this.projectId !== stateProjectId) return;
          if (list.length) {
            this.terminals = list;
            this.activeTerminalId = list[0].id;
            return;
          }
          this.createTerminal();
        })
        .catch((error) => {
          if (this.projectId === stateProjectId) this.logError(error);
        });
    },
    createTerminal(cwd) {
      const stateProjectId = this.projectId;
      if (!stateProjectId || !this.lan) return Promise.resolve();
      return postJson(this.lan, '/api/terminals', { projectId: stateProjectId, ...(cwd ? { cwd } : {}) })
        .then((terminal) => {
          if (this.projectId !== stateProjectId) return;
          this.terminals = [...this.terminals, terminal];
          this.activeTerminalId = terminal.id;
        })
        .catch((error) => {
          if (this.projectId === stateProjectId) this.logError(error);
        });
    },
    switchTerminal(id) {
      if (this.terminals.some((item) => item.id === id)) this.activeTerminalId = id;
    },
    closeActiveTerminal() {
      const id = this.activeTerminalId;
      if (id) this.closeTerminal(id);
    },
    closeTerminal(id) {
      return postJson(this.lan, `/api/terminals/${id}/close`, {})
        .then(() => {
          const terminals = this.terminals.filter((item) => item.id !== id);
          this.terminals = terminals;
          this.activeTerminalId = this.activeTerminalId === id ? (terminals[0] && terminals[0].id) || null : this.activeTerminalId;
        })
        .catch((error) => this.logError(error));
    },
    sendInput(id, data) {
      return postJson(this.lan, `/api/terminals/${id}/input`, { data }).catch(() => {});
    },
    sendResize(id, cols, rows) {
      return postJson(this.lan, `/api/terminals/${id}/resize`, { cols, rows }).catch(() => {});
    },

    // —— 系统监控 ——
    startMonitor() {
      if (monitorTimer) return;
      const poll = () =>
        getJson(this.lan, '/api/system/monitor')
          .then((monitor) => { if (monitor) this.monitor = monitor; })
          .catch(() => {});
      poll();
      monitorTimer = setInterval(poll, 1000);
    },
  },
});

// 严格错误的 POST 小工具（copyPath 等处需要 2xx 校验）
const postStrictSafe = (base, path, body) => requestJson(base, path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {}),
});
