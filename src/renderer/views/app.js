// 渲染层装配入口：建 store → 挂载标题栏与左右两列 → 上报渲染层就绪触发 core 消息补发
// core 事件订阅在 appStore 内完成（事件→增量拉取/合并），此处不再重复订阅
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

  window.soloBridge.notifyRendererReady();
})();
