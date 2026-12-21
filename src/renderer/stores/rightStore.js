// 右列状态仓：文件树 / 编辑 TAB 与缓冲 / 侧栏 TAB 与尺寸 / 大纲 / 时间线 / git / 终端池 / 系统监控
// 数据全部来自 lanServer（真实数据），回调订阅；core 地址由 rightPane 从 appStore 转接进来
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

  const store = stores.createStore({
    lan: null,
    tree: [],
    openFiles: [], // { id: 绝对路径, title: 文件名 }
    activeFileId: null,
    fileContents: {}, // 路径 → 文本（打开时拉取的初始内容，编辑态以 Monaco 模型为准）
    dirtyIds: [], // 未保存路径
    sidebarTab: 'explorer', // 侧栏 TAB：explorer｜scm
    sidebarWidth: Number(localStorage.getItem('solo.sidebarWidth')) || 248,
    terminalHeight: Number(localStorage.getItem('solo.terminalHeight')) || 230,
    outline: [], // 当前文件大纲符号（GET /api/file/outline）
    timeline: [], // 当前文件快照列表（GET /api/file/timeline，新→旧）
    previewSnapshotId: null, // 时间线当前预览的快照 id（未落盘）
    restoreRequest: null, // { path, content, ts } → editorView 替换模型内容
    revealRequest: null, // { line, column, ts } → editorView reveal 并聚焦
    git: null, // { branch, files }
    gitDiff: null, // { path, text }
    gitTip: '',
    terminals: [], // { id, title, cwd, status }
    activeTerminalId: null,
    monitor: { cpu: 0, memUsed: 0, memTotal: 0, ts: 0 },
  });

  const lanUrl = () => store.get().lan;

  // 统一 JSON 请求：非 2xx 抛出服务端 error 文案（路由层原样带回）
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

  const logError = (error) => console.error('[rightStore]', error);

  // 切文件时清掉上一文件的大纲/时间线/还原请求，避免短暂显示旧数据
  const clearedMeta = () => ({ outline: [], timeline: [], previewSnapshotId: null, restoreRequest: null });

  // 懒加载器：按当前文件拉大纲/时间线，切文件竞态时丢弃迟到响应
  const fetchForActive = (endpoint, field) => {
    const { activeFileId, lan } = store.get();
    if (!activeFileId || !lan || mediaKind(activeFileId)) {
      store.set({ [field]: [] });
      return Promise.resolve();
    }
    return json(`${lan}${endpoint}?path=${encodeURIComponent(activeFileId)}`)
      .then((data) => {
        if (store.get().activeFileId !== activeFileId) return;
        store.set({ [field]: data.items || [] });
      })
      .catch((error) => {
        if (store.get().activeFileId === activeFileId) store.set({ [field]: [] });
        logError(error);
      });
  };

  let monitorTimer = null;
  let snapshotListenerBound = false;

  const actions = {
    // core 地址绑定：只在首次拿到时初始化右列（订阅会反复触发，未变化直接返回）
    setLan(lan) {
      if (!lan || lan === store.get().lan) return;
      store.set({ lan });
      actions.refreshTree();
      actions.refreshGit();
      actions.startMonitor();
      actions.initTerminals();
      actions.bindCoreEvents();
    },

    // 监听 core 的 fileSnapshotRecorded：当前文件写入即刷新时间线（只注册一次，避免重复）
    bindCoreEvents() {
      if (snapshotListenerBound) return;
      snapshotListenerBound = true;
      window.soloBridge.onCoreEvent((payload) => {
        if (payload.event !== 'fileSnapshotRecorded') return;
        if (payload.data && payload.data.path === store.get().activeFileId) actions.refreshTimeline();
      });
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

    // —— 文件 ——
    refreshTree() {
      return json(`${lanUrl()}/api/files`)
        .then((data) => {
          const rootLabel = fileName(data.path);
          const tree = [{ id: data.path, label: rootLabel, kind: 'folder', expanded: true, children: data.children }];
          store.set({ tree });
          // 首启自动打开 package.json：编辑区开箱即有内容（走查/截图无需先点树）
          if (!store.get().openFiles.length) actions.openFile(`${data.path}\\package.json`);
        })
        .catch(logError);
    },

    openFile(path, title) {
      const state = store.get();
      const openFiles = state.openFiles.some((file) => file.id === path)
        ? state.openFiles
        : [...state.openFiles, { id: path, title: title || fileName(path) }];
      store.set({ openFiles, activeFileId: path, ...clearedMeta() });
      actions.refreshOutline();
      actions.refreshTimeline();
      // 媒体走预览（/api/file/raw），不拉文本内容
      if (mediaKind(path) || state.fileContents[path] !== undefined) return Promise.resolve();
      return json(`${lanUrl()}/api/file?path=${encodeURIComponent(path)}`)
        .then((data) => store.set({ fileContents: { ...store.get().fileContents, [path]: data.content } }))
        .catch(logError);
    },

    switchFile(id) {
      if (id === store.get().activeFileId) return;
      store.set({ activeFileId: id, ...clearedMeta() });
      actions.refreshOutline();
      actions.refreshTimeline();
    },

    closeFile(id) {
      const state = store.get();
      if (state.openFiles.length === 1) return; // 至少保留一个编辑 TAB（Ctrl+W 走 closeActiveFile 可关到 0）
      const openFiles = state.openFiles.filter((file) => file.id !== id);
      const fileContents = { ...state.fileContents };
      delete fileContents[id]; // 关闭即丢弃缓冲，重开时重新拉取
      const closingActive = state.activeFileId === id;
      store.set({
        openFiles,
        fileContents,
        activeFileId: closingActive ? openFiles[0].id : state.activeFileId,
        dirtyIds: state.dirtyIds.filter((item) => item !== id),
        ...(closingActive ? clearedMeta() : {}),
      });
      if (closingActive) {
        actions.refreshOutline();
        actions.refreshTimeline();
      }
    },

    // Ctrl+W 焦点区关闭：编辑器焦点时关闭当前文件（允许关到 0 个，编辑器显示空态）
    closeActiveFile() {
      const state = store.get();
      const target = state.activeFileId;
      if (!target) return;
      const index = state.openFiles.findIndex((file) => file.id === target);
      const openFiles = state.openFiles.filter((file) => file.id !== target);
      const fileContents = { ...state.fileContents };
      delete fileContents[target];
      const next = openFiles[Math.min(index < 0 ? 0 : index, openFiles.length - 1)];
      store.set({
        openFiles,
        fileContents,
        activeFileId: next ? next.id : null,
        dirtyIds: state.dirtyIds.filter((item) => item !== target),
        ...clearedMeta(),
      });
      actions.refreshOutline();
      actions.refreshTimeline();
    },

    // Ctrl+W 焦点区关闭：终端焦点时关闭当前终端
    closeActiveTerminal() {
      const id = store.get().activeTerminalId;
      if (id) return actions.closeTerminal(id);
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
          // 保存后大纲/时间线都可能变化，当前文件即时刷新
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
      return fetchForActive('/api/file/outline', 'outline');
    },

    refreshTimeline() {
      return fetchForActive('/api/file/timeline', 'timeline');
    },

    // 大纲行点击：通知编辑器跳到该行并聚焦
    revealLine(line, column) {
      store.set({ revealRequest: { line, column: column || 1, ts: Date.now() } });
    },

    // 时间线快照点击：只取快照内容交编辑器替换模型（不 POST、不落盘），用户 Ctrl+S 才保存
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
            fileContents,
            dirtyIds: state.dirtyIds.map((item) => (item === from ? to : item)),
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
          if (state.openFiles.some((file) => file.id === path)) {
            if (state.openFiles.length > 1) actions.closeFile(path);
            else if (state.activeFileId === path) actions.closeActiveFile();
          }
          actions.refreshTree();
        })
        .catch(logError);
    },

    // kind: file | dir；target 为完整路径（调用方按选中目录拼好）
    createEntry(target, kind) {
      return post('/api/file/create', { path: target, kind })
        .then(() => actions.refreshTree())
        .catch(logError);
    },

    copyPath(path) {
      return post('/api/file/copyPath', { path }).catch(logError);
    },

    // —— git ——
    refreshGit() {
      return json(`${lanUrl()}/api/git/status`)
        .then((git) => store.set({ git, gitDiff: null, gitTip: '' }))
        .catch((error) => store.set({ gitTip: error.message }));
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

    // —— 终端 ——
    initTerminals() {
      return json(`${lanUrl()}/api/terminals`)
        .then((list) => {
          if (list.length) {
            store.set({ terminals: list, activeTerminalId: list[0].id });
            return;
          }
          // 首启没有终端就建一个（产品默认有终端1）
          actions.createTerminal();
        })
        .catch(logError);
    },

    createTerminal(cwd) {
      return post('/api/terminals', cwd ? { cwd } : {})
        .then((terminal) => {
          const state = store.get();
          store.set({ terminals: [...state.terminals, terminal], activeTerminalId: terminal.id });
        })
        .catch(logError);
    },

    switchTerminal(id) {
      store.set({ activeTerminalId: id });
    },

    closeTerminal(id) {
      return post(`/api/terminals/${id}/close`, {}).then(() => {
        const state = store.get();
        const terminals = state.terminals.filter((item) => item.id !== id);
        store.set({
          terminals,
          activeTerminalId: state.activeTerminalId === id ? (terminals[0] && terminals[0].id) || null : state.activeTerminalId,
        });
      }).catch(logError);
    },

    sendInput(id, data) {
      // 输入与终端关闭存在天然竞态（关闭瞬间的在途输入），404 静默丢弃，不刷 console
      return post(`/api/terminals/${id}/input`, { data }).catch(() => {});
    },

    sendResize(id, cols, rows) {
      // 同 sendInput：fit 触发的在途 resize 打到已关闭终端属预期，静默丢弃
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
