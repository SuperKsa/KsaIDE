// 右列状态仓：跟随当前项目（本地 / 远程）——文件树 / 编辑 TAB（历史回退+固定+缓冲）/ 侧栏 / 大纲 / 时间线 / git / 终端 / 监控
// 数据全部来自 lanServer（真实数据）；加载态字段 fileLoading / outlineLoading / timelineLoading 供内容区立即显示 loading
(function () {
  const stores = window.soloStores;

  // 媒体扩展名 → 预览类型（表驱动；与 fileService 的 /api/file/raw 白名单一致）
  const mediaKindByExt = {
    png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', bmp: 'image', ico: 'image', svg: 'image',
    mp4: 'video', webm: 'video',
    mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio',
  };
  const mediaKind = (path) => {
    const dot = path.lastIndexOf('.');
    return dot < 0 ? null : mediaKindByExt[path.slice(dot + 1).toLowerCase()] || null;
  };

  // 编辑器挂载后注册「取当前缓冲」能力：关闭脏文件时用它实现"保存并关闭"
  let readEditorBuffer = null;

  const store = stores.createStore({
    lan: null,
    projectId: null,
    projectRoot: '',
    projectKind: 'local',
    pathSep: '\\',
    tree: [],
    treeLoading: false,
    openFiles: [], // { id: 绝对路径, title: 文件名 }
    activeFileId: null,
    fileContents: {}, // 路径 → 文本（初始/保存后内容；编辑态以 Monaco 模型为准）
    dirtyIds: [],
    pinnedIds: [], // 固定的编辑 TAB（排序在前、不显示关闭钮）
    fileHistory: [], // 激活历史栈（关闭当前后回退上一个打开的标签）
    fileLoading: false, // 当前激活文件加载中 → 编辑区/预览区显示 loading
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
    mdMode: {}, // md 文件 → 'preview' | 'edit'（默认 preview）
    git: null,
    gitDiff: null,
    gitTip: '',
    terminals: [],
    activeTerminalId: null,
    monitor: { cpu: 0, memUsed: 0, memTotal: 0, ts: 0 },
  });

  const lanUrl = () => store.get().lan;
  // 关闭到 0 个项目或切换项目的在途请求失败不再刷错误（无项目时请求无意义）
  const logError = (error) => {
    if (!store.get().projectId) return;
    console.error('[rightStore]', error);
  };

  const json = (url, options) =>
    fetch(url, options).then((response) =>
      response.json().then((data) => {
        if (!response.ok) throw new Error(data.error || response.statusText);
        return data;
      })
    );
  const post = (path, body) =>
    json(`${lanUrl()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  const fileName = (target) => target.split(/[\\/]/).pop();

  // 切文件时清掉上一文件的大纲/时间线/还原请求，避免短暂显示旧数据
  const clearedMeta = () => ({ outline: [], timeline: [], previewSnapshotId: null, restoreRequest: null });

  const moveItem = (list, from, to) => {
    if (from < 0 || from >= list.length || to < 0 || to >= list.length) return [...list];
    const next = [...list];
    next.splice(to, 0, next.splice(from, 1)[0]);
    return next;
  };

  // 懒加载器：按当前文件拉大纲/时间线，切文件竞态时丢弃迟到响应
  const fetchForActive = (endpoint, field, loadingField) => {
    const { activeFileId, lan, projectId } = store.get();
    if (!activeFileId || !lan || !projectId || mediaKind(activeFileId)) {
      store.set({ [field]: [], [loadingField]: false });
      return Promise.resolve();
    }
    store.set({ [loadingField]: true });
    return json(`${lan}${endpoint}?path=${encodeURIComponent(activeFileId)}`)
      .then((data) => {
        if (store.get().activeFileId !== activeFileId) return;
        store.set({ [field]: data.items || [], [loadingField]: false });
      })
      .catch((error) => {
        if (store.get().activeFileId === activeFileId) store.set({ [field]: [], [loadingField]: false });
        logError(error);
      });
  };

  let monitorTimer = null;
  let snapshotListenerBound = false;

  const actions = {
    // core 地址绑定：右列一切请求的入口
    setLan(lan) {
      if (!lan || lan === store.get().lan) return;
      store.set({ lan });
      actions.startMonitor();
      actions.bindCoreEvents();
      if (store.get().projectId) {
        actions.refreshTree();
        actions.refreshGit();
        actions.initTerminals();
      }
    },

    bindCoreEvents() {
      if (snapshotListenerBound) return;
      snapshotListenerBound = true;
      window.soloBridge.onCoreEvent((payload) => {
        if (payload.event !== 'fileSnapshotRecorded') return;
        if (payload.data && payload.data.path === store.get().activeFileId) actions.refreshTimeline();
      });
    },

    // 项目切换：清空该项目专属状态并重新加载（由 rightPane 监听 appStore 激活项目变化调用）
    setProject(project) {
      const id = project ? project.id : null;
      if (id === store.get().projectId && (project ? project.root : '') === store.get().projectRoot) return;
      const kind = project ? project.kind : 'local';
      store.set({
        projectId: id,
        projectRoot: project ? project.root : '',
        projectKind: kind,
        pathSep: kind === 'remote' ? '/' : '\\',
        tree: [],
        treeLoading: false,
        openFiles: [],
        activeFileId: null,
        fileContents: {},
        dirtyIds: [],
        pinnedIds: [],
        fileHistory: [],
        fileLoading: false,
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
      });
      if (!id || !lanUrl()) return;
      actions.refreshTree();
      actions.refreshGit();
      actions.initTerminals();
    },

    // —— 侧栏 TAB / 尺寸 ——
    switchSidebarTab(tab) {
      store.set({ sidebarTab: tab });
    },
    resizeSidebar(width) {
      const value = Math.min(520, Math.max(180, Math.round(width)));
      store.set({ sidebarWidth: value });
      localStorage.setItem('solo.sidebarWidth', String(value));
    },
    resizeTerminal(height) {
      const value = Math.min(Math.round(window.innerHeight * 0.6), Math.max(120, Math.round(height)));
      store.set({ terminalHeight: value });
      localStorage.setItem('solo.terminalHeight', String(value));
    },

    // —— 文件树 / 文件 ——
    refreshTree() {
      const lan = lanUrl();
      const requestProjectId = store.get().projectId;
      if (!lan || !requestProjectId) return Promise.resolve();
      store.set({ treeLoading: true });
      return json(`${lan}/api/files`)
        .then((data) => {
          if (store.get().projectId !== requestProjectId) return; // 已切走项目：丢弃迟到响应
          const rootLabel = data.path ? fileName(data.path) : '';
          const tree = data.path ? [{ id: data.path, label: rootLabel, kind: 'folder', expanded: true, children: data.children || [] }] : [];
          store.set({ tree, treeLoading: false });
          // 首启自动打开 package.json：编辑区开箱即有内容（仅本地项目且存在）
          const state = store.get();
          if (!state.openFiles.length && state.projectKind === 'local') {
            const pkg = (data.children || []).find((child) => child.kind === 'file' && child.label === 'package.json');
            if (pkg) actions.openFile(pkg.id, pkg.label);
          }
        })
        .catch((error) => {
          if (store.get().projectId === requestProjectId) store.set({ treeLoading: false });
          logError(error);
        });
    },

    // 加载当前激活文件：媒体由预览视图在加载完成后回调 finishFileLoading；文本拉取完也解除 loading
    loadFile(path) {
      actions.refreshOutline();
      actions.refreshTimeline();
      if (mediaKind(path)) {
        store.set({ fileLoading: true });
        return Promise.resolve();
      }
      const cached = store.get().fileContents[path];
      if (cached !== undefined) {
        store.set({ fileLoading: false });
        return Promise.resolve();
      }
      store.set({ fileLoading: true });
      return json(`${lanUrl()}/api/file?path=${encodeURIComponent(path)}`)
        .then((data) => {
          if (store.get().activeFileId !== path) return;
          store.set({ fileContents: { ...store.get().fileContents, [path]: data.content }, fileLoading: false });
        })
        .catch((error) => {
          if (store.get().activeFileId === path) store.set({ fileLoading: false });
          if (store.get().projectId) logError(error);
        });
    },

    finishFileLoading(path) {
      if (store.get().activeFileId === (path || store.get().activeFileId)) store.set({ fileLoading: false });
    },

    // 懒加载目录：拉取单层子项并挂到对应树节点（大仓库只按需展开，不再启动时递归建树阻塞内核）
    loadFolder(dir) {
      const lan = lanUrl();
      const requestProjectId = store.get().projectId;
      if (!lan || !requestProjectId) return Promise.resolve();
      return json(`${lan}/api/files?path=${encodeURIComponent(dir)}`)
        .then((data) => {
          if (store.get().projectId !== requestProjectId) return;
          const attach = (list) => list.map((node) => {
            if (node.id === dir) return { ...node, children: data.children || [] };
            if (node.children) return { ...node, children: attach(node.children) };
            return node;
          });
          store.set({ tree: attach(store.get().tree) });
        })
        .catch(logError);
    },

    openFile(path, title) {
      const state = store.get();
      if (!path) return Promise.resolve();
      if (state.openFiles.some((file) => file.id === path)) return actions.switchFile(path);
      const history = state.activeFileId
        ? [...state.fileHistory.filter((item) => item !== path && item !== state.activeFileId), state.activeFileId]
        : state.fileHistory;
      const openFiles = [...state.openFiles, { id: path, title: title || fileName(path) }];
      const mdMode = /\.md$/i.test(path) ? { ...state.mdMode, [path]: state.mdMode[path] || 'preview' } : state.mdMode;
      store.set({
        openFiles,
        activeFileId: path,
        fileHistory: history,
        mdMode,
        fileLoading: true,
        ...clearedMeta(),
      });
      return actions.loadFile(path);
    },

    // 切换文件：立即置 loading（缓存命中时 loadFile 当帧解除）
    switchFile(id) {
      const state = store.get();
      if (!id || id === state.activeFileId) return;
      const history = state.activeFileId
        ? [...state.fileHistory.filter((item) => item !== id && item !== state.activeFileId), state.activeFileId]
        : state.fileHistory;
      store.set({ activeFileId: id, fileHistory: history, fileLoading: true, ...clearedMeta() });
      actions.loadFile(id);
    },

    // 关闭文件：脏文件先确认（保存并关闭 / 不保存 / 取消）；回退历史栈最近仍打开的标签，否则相邻标签
    closeFile(id, options) {
      const state = store.get();
      const index = state.openFiles.findIndex((file) => file.id === id);
      if (index < 0) return;
      if (!(options && options.force) && state.dirtyIds.includes(id)) {
        actions.confirmCloseFile(id);
        return;
      }
      const openFiles = state.openFiles.filter((file) => file.id !== id);
      const fileContents = { ...state.fileContents };
      delete fileContents[id];
      const mdMode = { ...state.mdMode };
      delete mdMode[id];
      const closingActive = state.activeFileId === id;
      let nextActive = state.activeFileId;
      if (closingActive) {
        nextActive = null;
        for (let i = state.fileHistory.length - 1; i >= 0; i -= 1) {
          const candidate = state.fileHistory[i];
          if (openFiles.some((file) => file.id === candidate)) { nextActive = candidate; break; }
        }
        if (!nextActive) {
          const adjacent = openFiles[Math.min(index, openFiles.length - 1)];
          nextActive = adjacent ? adjacent.id : null;
        }
      }
      store.set({
        openFiles,
        fileContents,
        mdMode,
        pinnedIds: state.pinnedIds.filter((item) => openFiles.some((file) => file.id === item)),
        activeFileId: nextActive,
        fileHistory: state.fileHistory.filter((item) => item !== id && openFiles.some((file) => file.id === item)),
        dirtyIds: state.dirtyIds.filter((item) => item !== id),
        fileLoading: false,
        ...(closingActive ? clearedMeta() : {}),
      });
      if (closingActive) {
        actions.refreshOutline();
        actions.refreshTimeline();
        if (nextActive) actions.loadFile(nextActive);
      }
    },

    closeActiveFile() {
      const target = store.get().activeFileId;
      if (target) actions.closeFile(target);
    },

    // 供编辑器在挂载时注册缓冲读取器（保存并关闭用）
    bindEditorBuffer(read) {
      readEditorBuffer = read;
    },

    // 关闭未保存文件前的确认弹窗：取消 / 不保存 / 保存并关闭
    confirmCloseFile(id) {
      const state = store.get();
      const file = state.openFiles.find((item) => item.id === id);
      if (!file) return;
      const list = window.soloUi.el('div', 'quit-confirm-list');
      list.appendChild(window.soloUi.el('div', 'quit-confirm-warn', `「${file.title}」有未保存的修改。`));
      list.appendChild(window.soloUi.el('div', 'quit-confirm-hint', '关闭后这些修改将丢失。'));
      const modal = window.soloUi.createModal({
        title: '关闭文件',
        content: list,
        actions: [
          { label: '取消' },
          { label: '不保存', kind: 'danger', onClick: () => actions.closeFile(id, { force: true }) },
          {
            label: '保存并关闭',
            kind: 'primary',
            onClick: () => {
              const content = readEditorBuffer ? readEditorBuffer() : null;
              if (content === null) return actions.closeFile(id, { force: true });
              return actions.saveFile(id, content).then(() => actions.closeFile(id, { force: true }));
            },
          },
        ],
      });
      modal.el.classList.add('file-close-confirm');
      modal.open();
    },

    // 关闭其他：保留当前项与所有固定项
    closeOtherFiles(id) {
      const state = store.get();
      const keep = (file) => file.id === id || state.pinnedIds.includes(file.id);
      const openFiles = state.openFiles.filter(keep);
      const fileContents = { ...state.fileContents };
      const mdMode = { ...state.mdMode };
      state.openFiles.forEach((file) => {
        if (keep(file)) return;
        delete fileContents[file.id];
        delete mdMode[file.id];
      });
      let activeFileId = state.activeFileId;
      if (!openFiles.some((file) => file.id === activeFileId)) {
        activeFileId = openFiles.some((file) => file.id === id) ? id : (openFiles[0] && openFiles[0].id) || null;
      }
      store.set({
        openFiles,
        fileContents,
        mdMode,
        dirtyIds: state.dirtyIds.filter((item) => openFiles.some((file) => file.id === item)),
        fileHistory: state.fileHistory.filter((item) => openFiles.some((file) => file.id === item)),
        activeFileId,
        ...(activeFileId !== state.activeFileId ? { ...clearedMeta(), fileLoading: true } : {}),
      });
      if (activeFileId && activeFileId !== state.activeFileId) actions.loadFile(activeFileId);
    },

    // 固定/取消固定：固定项排在前面
    togglePin(id) {
      const state = store.get();
      const pinned = state.pinnedIds.includes(id);
      const pinnedIds = pinned ? state.pinnedIds.filter((item) => item !== id) : [...state.pinnedIds, id];
      const openFiles = [...state.openFiles].sort((a, b) => (pinnedIds.includes(b.id) ? 1 : 0) - (pinnedIds.includes(a.id) ? 1 : 0));
      store.set({ pinnedIds, openFiles });
    },

    reorderFiles(from, to) {
      const state = store.get();
      store.set({ openFiles: moveItem(state.openFiles, from, to) });
    },

    mdModeOf(path) {
      const state = store.get();
      if (state.mdMode[path]) return state.mdMode[path];
      return /\.md$/i.test(path) ? 'preview' : 'edit';
    },

    setMdMode(path, mode) {
      const state = store.get();
      store.set({ mdMode: { ...state.mdMode, [path]: mode === 'edit' ? 'edit' : 'preview' } });
    },

    // 相对项目根的路径（统一 / 分隔），供应右键“复制相对路径”与“添加到对话”
    relativePath(path) {
      const { projectRoot } = store.get();
      const norm = (value) => String(value || '').replace(/\\/g, '/').replace(/\/+$/, '');
      const rootNorm = norm(projectRoot);
      const pathNorm = String(path || '').replace(/\\/g, '/');
      if (rootNorm && pathNorm.toLowerCase().startsWith(`${rootNorm.toLowerCase()}/`)) return pathNorm.slice(rootNorm.length + 1);
      return pathNorm;
    },

    // 复制绝对路径（服务端规整后写系统剪贴板）
    copyPath(path) {
      return post('/api/file/copyPath', { path }).then((data) => {
        if (data && data.path) window.soloBridge.clipboardWrite(data.path);
        return data;
      }).catch(logError);
    },

    // 复制相对项目根的路径（统一 / 分隔）并写剪贴板
    copyRelativePath(path) {
      const relative = actions.relativePath(path);
      window.soloBridge.clipboardWrite(relative);
      return relative;
    },

    revealInFileManager(path) {
      if (store.get().projectKind === 'remote') return false;
      window.soloBridge.showItemInFolder(path);
      return true;
    },

    saveFile(path, content) {
      return post('/api/file', { path, content })
        .then(() => {
          const state = store.get();
          store.set({
            fileContents: { ...state.fileContents, [path]: content },
            dirtyIds: state.dirtyIds.filter((item) => item !== path),
            previewSnapshotId: null,
          });
          if (path === store.get().activeFileId) {
            actions.refreshOutline();
            actions.refreshTimeline();
          }
        })
        .catch(logError);
    },

    markDirty(path, dirty) {
      const state = store.get();
      const has = state.dirtyIds.includes(path);
      if (dirty === has) return;
      store.set({ dirtyIds: dirty ? [...state.dirtyIds, path] : state.dirtyIds.filter((item) => item !== path) });
    },

    // —— 大纲 / 时间线 ——
    refreshOutline() {
      return fetchForActive('/api/file/outline', 'outline', 'outlineLoading');
    },
    refreshTimeline() {
      return fetchForActive('/api/file/timeline', 'timeline', 'timelineLoading');
    },
    revealLine(line, column) {
      store.set({ revealRequest: { line, column: column || 1, ts: Date.now() } });
    },
    previewSnapshot(id) {
      return json(`${lanUrl()}/api/file/snapshot/${id}`)
        .then((snapshot) => {
          store.set({
            restoreRequest: { path: snapshot.path, content: snapshot.content, ts: Date.now() },
            previewSnapshotId: id,
          });
        })
        .catch(logError);
    },

    renameFile(from, to) {
      return post('/api/file/rename', { from, to })
        .then(() => {
          const state = store.get();
          const fileContents = {};
          for (const [key, value] of Object.entries(state.fileContents)) fileContents[key === from ? to : key] = value;
          const activeChanged = state.activeFileId === from;
          store.set({
            openFiles: state.openFiles.map((file) => (file.id === from ? { id: to, title: fileName(to) } : file)),
            pinnedIds: state.pinnedIds.map((item) => (item === from ? to : item)),
            fileContents,
            dirtyIds: state.dirtyIds.map((item) => (item === from ? to : item)),
            fileHistory: state.fileHistory.map((item) => (item === from ? to : item)),
            activeFileId: activeChanged ? to : state.activeFileId,
            ...(activeChanged ? clearedMeta() : {}),
          });
          actions.refreshTree();
          if (activeChanged) {
            actions.refreshOutline();
            actions.refreshTimeline();
          }
        })
        .catch(logError);
    },

    removeFile(path) {
      return post('/api/file/remove', { path })
        .then(() => {
          const state = store.get();
          const targets = state.openFiles.filter((file) => file.id === path || file.id.startsWith(`${path}\\`) || file.id.startsWith(`${path}/`));
          targets.forEach((file) => actions.closeFile(file.id));
          actions.refreshTree();
        })
        .catch(logError);
    },

    createEntry(target, kind) {
      return post('/api/file/create', { path: target, kind })
        .then(() => actions.refreshTree())
        .catch(logError);
    },

    // —— git ——
    refreshGit() {
      const requestProjectId = store.get().projectId;
      if (!lanUrl() || !requestProjectId) return Promise.resolve();
      return json(`${lanUrl()}/api/git/status`)
        .then((git) => {
          if (store.get().projectId !== requestProjectId) return;
          store.set({ git, gitDiff: null, gitTip: '' });
        })
        .catch((error) => {
          if (store.get().projectId !== requestProjectId) return;
          store.set({ git: null, gitTip: error.message });
        });
    },
    selectGitFile(path) {
      return json(`${lanUrl()}/api/git/diff?path=${encodeURIComponent(path)}`)
        .then((diff) => store.set({ gitDiff: diff }))
        .catch((error) => store.set({ gitTip: error.message }));
    },
    commitGit(msg) {
      return post('/api/git/commit', { msg })
        .then(() => {
          store.set({ gitTip: '提交成功' });
          actions.refreshGit();
        })
        .catch((error) => store.set({ gitTip: error.message }));
    },

    // —— 终端（按项目过滤，切换项目只展示该项目终端）——
    initTerminals() {
      const lan = lanUrl();
      const state = store.get();
      if (!lan || !state.projectId) return Promise.resolve();
      return json(`${lan}/api/terminals?projectId=${encodeURIComponent(state.projectId)}`)
        .then((list) => {
          if (store.get().projectId !== state.projectId) return;
          if (list.length) {
            store.set({ terminals: list, activeTerminalId: list[0].id });
            return;
          }
          actions.createTerminal();
        })
        .catch((error) => {
          if (store.get().projectId === state.projectId) logError(error);
        });
    },
    createTerminal(cwd) {
      const state = store.get();
      if (!state.projectId || !lanUrl()) return Promise.resolve();
      return post('/api/terminals', { projectId: state.projectId, ...(cwd ? { cwd } : {}) })
        .then((terminal) => {
          const current = store.get();
          if (current.projectId !== state.projectId) return;
          store.set({ terminals: [...current.terminals, terminal], activeTerminalId: terminal.id });
        })
        .catch((error) => {
          if (store.get().projectId === state.projectId) logError(error);
        });
    },
    switchTerminal(id) {
      if (store.get().terminals.some((item) => item.id === id)) store.set({ activeTerminalId: id });
    },
    closeActiveTerminal() {
      const id = store.get().activeTerminalId;
      if (id) actions.closeTerminal(id);
    },
    closeTerminal(id) {
      return post(`/api/terminals/${id}/close`, {})
        .then(() => {
          const state = store.get();
          const terminals = state.terminals.filter((item) => item.id !== id);
          store.set({
            terminals,
            activeTerminalId: state.activeTerminalId === id ? (terminals[0] && terminals[0].id) || null : state.activeTerminalId,
          });
        })
        .catch(logError);
    },
    sendInput(id, data) {
      return post(`/api/terminals/${id}/input`, { data }).catch(() => {});
    },
    sendResize(id, cols, rows) {
      return post(`/api/terminals/${id}/resize`, { cols, rows }).catch(() => {});
    },

    // —— 系统监控 ——
    startMonitor() {
      if (monitorTimer) return;
      const poll = () =>
        json(`${lanUrl()}/api/system/monitor`)
          .then((monitor) => store.set({ monitor }))
          .catch(() => {}); // core 重启窗口期的请求失败忽略，下一轮自愈
      poll();
      monitorTimer = setInterval(poll, 1000);
    },
  };

  stores.rightStore = { store, actions, mediaKind };
})();
