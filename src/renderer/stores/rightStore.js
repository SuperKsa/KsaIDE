// 右列状态仓：文件树 / 编辑 TAB 与缓冲 / git 面板 / 终端池 / 系统监控
// 数据全部来自 lanServer（M3 真实数据），回调订阅；core 地址由 rightPane 从 appStore 转接进来
(function () {
  const stores = window.soloStores;

  const store = stores.createStore({
    lan: null,
    tree: [],
    openFiles: [], // { id: 绝对路径, title: 文件名 }
    activeFileId: null,
    fileContents: {}, // 路径 → 文本（打开时拉取的初始内容，编辑态以 Monaco 模型为准）
    dirtyIds: [], // 未保存路径
    gitOpen: false,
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

  const actions = {
    // core 地址绑定：只在首次拿到时初始化右列（订阅会反复触发，未变化直接返回）
    setLan(lan) {
      if (!lan || lan === store.get().lan) return;
      store.set({ lan });
      actions.refreshTree();
      actions.refreshGit();
      actions.startMonitor();
      actions.initTerminals();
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
      store.set({ openFiles, activeFileId: path });
      if (state.fileContents[path] !== undefined) return Promise.resolve();
      return json(`${lanUrl()}/api/file?path=${encodeURIComponent(path)}`)
        .then((data) => store.set({ fileContents: { ...store.get().fileContents, [path]: data.content } }))
        .catch(logError);
    },

    switchFile(id) {
      store.set({ activeFileId: id });
    },

    closeFile(id) {
      const state = store.get();
      if (state.openFiles.length === 1) return; // 至少保留一个编辑 TAB
      const openFiles = state.openFiles.filter((file) => file.id !== id);
      const fileContents = { ...state.fileContents };
      delete fileContents[id]; // 关闭即丢弃缓冲，重开时重新拉取
      store.set({
        openFiles,
        fileContents,
        activeFileId: state.activeFileId === id ? openFiles[0].id : state.activeFileId,
        dirtyIds: state.dirtyIds.filter((item) => item !== id),
      });
    },

    saveFile(path, content) {
      return post('/api/file', { path, content })
        .then(() => {
          const state = store.get();
          store.set({
            fileContents: { ...state.fileContents, [path]: content },
            dirtyIds: state.dirtyIds.filter((item) => item !== path),
          });
        })
        .catch(logError);
    },

    markDirty(path, dirty) {
      const state = store.get();
      const has = state.dirtyIds.includes(path);
      if (dirty === has) return;
      store.set({ dirtyIds: dirty ? [...state.dirtyIds, path] : state.dirtyIds.filter((item) => item !== path) });
    },

    renameFile(from, to) {
      return post('/api/file/rename', { from, to })
        .then(() => {
          const state = store.get();
          const fileContents = {};
          for (const [key, value] of Object.entries(state.fileContents)) fileContents[key === from ? to : key] = value;
          store.set({
            openFiles: state.openFiles.map((file) => (file.id === from ? { id: to, title: fileName(to) } : file)),
            fileContents,
            dirtyIds: state.dirtyIds.map((item) => (item === from ? to : item)),
            activeFileId: state.activeFileId === from ? to : state.activeFileId,
          });
          actions.refreshTree();
        })
        .catch(logError);
    },

    removeFile(path) {
      return post('/api/file/remove', { path })
        .then(() => {
          const state = store.get();
          if (state.openFiles.some((file) => file.id === path)) actions.closeFile(path);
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
    toggleGit() {
      const open = !store.get().gitOpen;
      store.set({ gitOpen: open });
      if (open) actions.refreshGit();
    },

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

  let monitorTimer = null;

  stores.rightStore = { store, actions };
})();
