// 渲染层装配入口：建 store → 挂载标题栏与左右两列 → 上报渲染层就绪触发 core 消息补发
// 同时接管退出确认（Ctrl+W 无焦点区 / 标题栏关闭经主进程拦截回发 quitRequested 共用同一模态）
(function () {
  const { store, actions, selectors } = window.soloStores.appStore;
  const ui = window.soloUi;
  const views = window.soloViews;

  const titleBar = views.createTitleBar({ store, actions });
  const leftPane = views.createLeftPane({ store, actions, selectors });
  const rightPane = views.createRightPane({ store, actions });

  const workspace = ui.el('main', 'workspace');
  workspace.append(leftPane.el, rightPane.el);

  document.getElementById('app').append(titleBar.el, workspace);

  // —— 退出确认模态（防重复：已有 .quit-confirm 则不重弹）——
  const showQuitConfirm = () => {
    if (document.querySelector('.quit-confirm')) return;
    const modal = ui.createModal({
      title: '退出 SoloStudio',
      content: '当前没有可关闭的窗口区域，确认退出 SoloStudio？',
      actions: [
        { label: '取消' },
        { label: '退出', kind: 'danger', onClick: () => window.soloBridge.windowForceClose() },
      ],
    });
    modal.el.classList.add('quit-confirm');
    modal.open();
  };

  // 主进程 close 拦截（标题栏关闭 / 系统关闭）回发 → 复用同一确认弹窗
  window.soloBridge.onQuitRequested(showQuitConfirm);

  // Ctrl/Cmd+W：按焦点区域关闭——编辑器关当前文件 / 终端关当前终端 / 其余弹退出确认
  window.addEventListener(
    'keydown',
    (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key !== 'w' && event.key !== 'W') return;
      event.preventDefault();
      const active = document.activeElement;
      if (active && active.closest('.editor-host')) {
        window.soloStores.rightStore.actions.closeActiveFile();
        return;
      }
      if (active && active.closest('.terminal-section')) {
        window.soloStores.rightStore.actions.closeActiveTerminal();
        return;
      }
      showQuitConfirm();
    },
    true
  );

  window.soloBridge.notifyRendererReady();
})();
