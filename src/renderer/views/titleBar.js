// 顶部标题栏：左【项目 TAB 行 + 新增钮】、中【core 状态】、右【最小化/最大化/关闭】
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createTitleBar = ({ store, actions }) => {
    const el = ui.el('header', 'titlebar');

    // 项目 TAB：点击切换整窗 mock 内容，"+" 新增项目 TAB（不带关闭钮）
    const projectTabs = ui.createTabRow({
      className: 'titlebar-projects',
      showCreate: true,
      createTitle: '新增项目',
      onSelect: actions.switchProject,
      onCreate: actions.addProject,
    });

    const coreStatus = ui.el('span', 'core-status', 'core 连接中…');

    const controls = ui.el('div', 'window-controls');
    const minimizeBtn = ui.createIconButton({
      iconName: 'minimize',
      title: '最小化',
      onClick: () => window.soloBridge.windowMinimize(),
    });
    const maximizeBtn = ui.createIconButton({
      iconName: 'maximize',
      title: '最大化 / 还原',
      onClick: () => window.soloBridge.windowMaximize(),
    });
    const closeBtn = ui.createIconButton({
      iconName: 'close',
      title: '关闭',
      className: 'window-btn--close',
      onClick: () => window.soloBridge.windowClose(),
    });
    controls.append(minimizeBtn.el, maximizeBtn.el, closeBtn.el);

    el.append(projectTabs.el, coreStatus, controls);

    store.subscribe((state) => {
      projectTabs.setTabs(
        state.projects.map((project) => ({ id: project.id, title: project.name })),
        state.activeProjectId
      );
      coreStatus.textContent = state.coreLan ? `core 已连接 · ${state.coreLan}` : 'core 连接中…';
      coreStatus.className = state.coreLan ? 'core-status core-status--ok' : 'core-status';
    });

    return { el };
  };
})();
