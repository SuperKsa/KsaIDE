// 渲染层装配入口：建 store → 挂载标题栏与左右两列（含左列宽度拖拽条）→ 上报就绪触发 core 消息补发
// 全局：Ctrl+滚轮分区缩放（编辑器内缩放代码字号 / 外部缩放整界面）、Ctrl+W 按焦点关闭/退出确认
(function () {
  const { store, actions, selectors } = window.soloStores.appStore;
  const ui = window.soloUi;
  const views = window.soloViews;

  const titleBar = views.createTitleBar({ store, actions });
  const leftPane = views.createLeftPane({ store, actions, selectors });
  const rightPane = views.createRightPane({ store, actions });

  // 左列右缘拖拽条：向右拖增大左列宽度（标题栏左段同步跟随）
  const leftResizer = views.createResizer({
    className: 'resizer resizer--left',
    axis: 'x',
    sign: 1,
    min: 320,
    max: () => Math.max(320, Math.min(760, window.innerWidth - 520)),
    getValue: () => store.get().leftWidth,
    onResize: actions.resizeLeft,
  });

  const workspace = ui.el('main', 'workspace');
  workspace.append(leftPane.el, leftResizer.el, rightPane.el);

  document.getElementById('app').append(titleBar.el, workspace);

  // —— 整界面缩放（Ctrl+滚轮在编辑器外）—— 缓存缩放因子并持久化
  let uiZoom = Number(localStorage.getItem('solo.uiZoom')) || 1;
  uiZoom = Math.min(1.6, Math.max(0.7, uiZoom));
  window.soloBridge.setZoomFactor(uiZoom);

  window.addEventListener(
    'wheel',
    (event) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      // 鼠标在代码编辑器内：只缩放编辑器字体（由编辑设置仓驱动 Monaco updateOptions）
      const target = event.target;
      if (target && target.closest && target.closest('.monaco-editor')) {
        window.soloStores.editorSettings.actions.adjustFontSize(event.deltaY < 0 ? 1 : -1);
        return;
      }
      // 外部：缩放整个界面文字
      const step = event.deltaY < 0 ? 0.1 : -0.1;
      uiZoom = Math.min(1.6, Math.max(0.7, Math.round((uiZoom + step) * 10) / 10));
      localStorage.setItem('solo.uiZoom', String(uiZoom));
      window.soloBridge.setZoomFactor(uiZoom);
    },
    { passive: false, capture: true }
  );

  // —— 关闭未保存文件 / 退出确认（与壳层握手）——
  // 主进程 close 拦截后回发 solo/quitRequested（≈ app:beforeClose）；确认退出发 solo/windowForceClose（≈ app:closeConfirmed）；
  // 取消不发任何 IPC，壳层保持 close 拦截（≈ app:closeCanceled）。
  const dirtyFileTitles = () => {
    const right = window.soloStores.rightStore;
    if (!right) return [];
    const state = right.store.get();
    return state.dirtyIds.map((id) => {
      const file = state.openFiles.find((item) => item.id === id);
      return file ? file.title : id;
    });
  };

  const showQuitConfirm = () => {
    if (document.querySelector('.quit-confirm')) return;
    const dirty = dirtyFileTitles();
    let content;
    if (dirty.length) {
      const list = ui.el('div', 'quit-confirm-list');
      list.appendChild(ui.el('div', 'quit-confirm-warn', `有 ${dirty.length} 个文件尚未保存：`));
      dirty.slice(0, 8).forEach((title) => list.appendChild(ui.el('div', 'quit-confirm-file', title)));
      if (dirty.length > 8) list.appendChild(ui.el('div', 'quit-confirm-file', `…另有 ${dirty.length - 8} 个文件`));
      list.appendChild(ui.el('div', 'quit-confirm-hint', '退出后这些修改将丢失。'));
      content = list;
    } else {
      content = '当前没有未保存的更改，确认退出 SoloStudio？';
    }
    const modal = ui.createModal({
      title: '退出 SoloStudio',
      content,
      actions: [
        { label: '取消', onClick: () => window.soloBridge.cancelAppClose() },
        { label: dirty.length ? '仍然退出' : '退出', kind: 'danger', onClick: () => window.soloBridge.confirmAppClose() },
      ],
    });
    modal.el.classList.add('quit-confirm');
    modal.open();
  };

  // 主进程 close 拦截（标题栏关闭 / 系统关闭）：新握手 app:beforeClose 与旧 solo/quitRequested 双订阅，
  // showQuitConfirm 自带去重（已有 .quit-confirm 时直接返回），两条通道同时到达也只弹一个
  window.soloBridge.onAppBeforeClose(() => showQuitConfirm());
  window.soloBridge.onQuitRequested(showQuitConfirm);

  // 内核进程退出（壳层即时通知）：不用等 12s 看门狗，直接进错误态并给重试入口
  window.soloBridge.onCoreExited((payload) => {
    console.log('[renderer] 内核已退出', payload);
    actions.markCoreExited(payload);
  });

  // Ctrl/Cmd+W：按焦点区域关闭——编辑器/媒体预览关当前文件；终端关当前终端；其余弹退出确认
  window.addEventListener(
    'keydown',
    (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key !== 'w' && event.key !== 'W') return;
      event.preventDefault();
      const active = document.activeElement;
      const right = window.soloStores.rightStore;
      if (active && active.closest('.editor-host')) {
        right.actions.closeActiveFile();
        return;
      }
      if (active && active.closest('.terminal-section')) {
        right.actions.closeActiveTerminal();
        return;
      }
      // 点击图片/预览后焦点可能落到 body：右列编辑器视图存在激活文件时仍按关闭当前文件处理
      if ((!active || active === document.body) && store.get().rightMainView === 'editor' && right.store.get().activeFileId) {
        right.actions.closeActiveFile();
        return;
      }
      // 其余场景统一走壳层关闭请求：由主进程回发 beforeClose，再按脏文件确认
      window.soloBridge.windowClose();
    },
    true
  );

  window.soloBridge.notifyRendererReady();
})();
