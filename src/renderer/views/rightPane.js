// 右列装配：.right-main = [编辑器列(文件 TAB+编辑区) | 侧栏拖拽条 | 资源管理器侧栏(TAB+树/SCM+大纲+时间线)]
//            下方 = 终端拖拽条 + .terminal-section（内容 + 右侧垂直终端 TAB）
// 对外挂载签名 createRightPane({ store, actions }) 不变（store/actions = appStore）；
// 右列自身状态走 rightStore（core 地址由 appStore 的 coreLan 转接），各子视图自己订阅
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const gb = (bytes) => `${Math.round(bytes / 1024 ** 3)}GB`;

  const sidebarTabDefs = [
    { id: 'explorer', label: '资源管理器', iconName: 'folder' },
    { id: 'scm', label: '源代码管理', iconName: 'git' },
  ];

  views.createRightPane = ({ store, actions }) => {
    const right = window.soloStores.rightStore;
    const rightStore = right.store;
    const rightActions = right.actions;

    const el = ui.el('section', 'pane pane-right');
    const rightMain = ui.el('div', 'right-main');

    // —— 编辑器列：文件 TAB 行（去掉 git 按钮）+ 编辑区（Monaco / 媒体预览 / 空态） ——
    const editorColumn = ui.el('div', 'editor-column');
    const fileTabBar = ui.el('div', 'file-tabbar');
    const fileTabs = ui.createTabRow({
      className: 'file-tabs',
      onSelect: rightActions.switchFile,
      onClose: rightActions.closeFile,
    });
    fileTabBar.appendChild(fileTabs.el);
    const editorHost = ui.el('div', 'editor-host');
    editorColumn.append(fileTabBar, editorHost);
    views.createEditorView({ store: rightStore, actions: rightActions, mount: editorHost });

    // —— 侧栏拖拽条（改 .right-sidebar 宽） ——
    const sidebarResizer = views.createResizer({
      className: 'resizer resizer--sidebar',
      axis: 'x',
      min: 180,
      max: 520,
      getValue: () => rightStore.get().sidebarWidth,
      onResize: rightActions.resizeSidebar,
    });

    // —— 右侧栏：TAB 行（资源管理器 / 源代码管理）→ 内容 → 大纲 / 时间线 ——
    const sidebar = ui.el('aside', 'right-sidebar');
    const sidebarTabs = ui.el('div', 'sidebar-tabs');
    const tabEls = {};
    sidebarTabDefs.forEach((def) => {
      const tabEl = ui.el('button', 'sidebar-tab');
      tabEl.dataset.sidebarTab = def.id;
      tabEl.append(ui.icon(ui.icons[def.iconName], 13), ui.el('span', 'sidebar-tab-label', def.label));
      tabEl.addEventListener('click', () => rightActions.switchSidebarTab(def.id));
      tabEls[def.id] = tabEl;
      sidebarTabs.appendChild(tabEl);
    });

    const explorerPanel = views.createExplorerPanel({ store: rightStore, actions: rightActions });
    const sidebarLower = ui.el('div', 'sidebar-lower');
    sidebarLower.append(
      views.createOutlinePanel({ store: rightStore, actions: rightActions }).el,
      views.createTimelinePanel({ store: rightStore, actions: rightActions }).el
    );
    sidebar.append(sidebarTabs, explorerPanel.el, sidebarLower);

    rightMain.append(editorColumn, sidebarResizer.el, sidebar);

    // —— 终端拖拽条（改 .terminal-section 高，上限窗口 60%） + 终端区 ——
    const terminalResizer = views.createResizer({
      className: 'resizer resizer--terminal',
      axis: 'y',
      min: 120,
      max: () => Math.round(window.innerHeight * 0.6),
      getValue: () => rightStore.get().terminalHeight,
      onResize: rightActions.resizeTerminal,
    });

    const terminalSection = ui.el('div', 'terminal-section');
    const terminalTitle = ui.createStatusBar({
      className: 'terminal-title',
      left: '终端',
      right: 'windows · CPU — · 内存 —/—GB',
    });
    const terminalBody = ui.el('div', 'terminal-body');
    const terminalContent = ui.el('div', 'terminal-content');
    const terminalTabs = ui.el('div', 'terminal-tabs'); // 右侧垂直 TAB 列
    views.createTerminalView({ store: rightStore, actions: rightActions, mount: terminalContent });
    terminalBody.append(terminalContent, terminalTabs);
    terminalSection.append(terminalTitle.el, terminalBody);

    el.append(rightMain, terminalResizer.el, terminalSection);

    // appStore → 右列：core 的局域网地址是右列一切请求的入口
    store.subscribe((state) => rightActions.setLan(state.coreLan));

    // —— 渲染：字段级对比，监控秒级刷新不引起文件树/终端 TAB 重绘 ——
    let prev = {};
    rightStore.subscribe((state) => {
      if (state.openFiles !== prev.openFiles || state.activeFileId !== prev.activeFileId || state.dirtyIds !== prev.dirtyIds) {
        fileTabs.setTabs(
          state.openFiles.map((file) => ({
            id: file.id,
            title: state.dirtyIds.includes(file.id) ? `${file.title} ●` : file.title,
            closeable: true,
          })),
          state.activeFileId
        );
      }
      if (state.sidebarTab !== prev.sidebarTab) {
        Object.entries(tabEls).forEach(([id, tabEl]) => tabEl.classList.toggle('sidebar-tab--active', id === state.sidebarTab));
      }
      if (state.sidebarWidth !== prev.sidebarWidth) sidebar.style.width = `${state.sidebarWidth}px`;
      if (state.terminalHeight !== prev.terminalHeight) terminalSection.style.height = `${state.terminalHeight}px`;
      if (state.monitor !== prev.monitor) {
        const { cpu, memUsed, memTotal } = state.monitor;
        terminalTitle.setRight(`windows · CPU ${cpu}% · 内存 ${gb(memUsed)}/${gb(memTotal)}`);
      }
      if (state.terminals !== prev.terminals || state.activeTerminalId !== prev.activeTerminalId) {
        terminalTabs.innerHTML = '';
        state.terminals.forEach((terminal) => {
          const tabEl = ui.el('div', `vtab${terminal.id === state.activeTerminalId ? ' vtab--active' : ''}`);
          tabEl.appendChild(ui.el('span', 'vtab-title', terminal.title));
          const closeEl = ui.el('button', 'vtab-close');
          closeEl.appendChild(ui.icon(ui.icons.close, 8));
          closeEl.title = `关闭 ${terminal.title}`;
          closeEl.addEventListener('click', (event) => {
            event.stopPropagation();
            rightActions.closeTerminal(terminal.id);
          });
          tabEl.appendChild(closeEl);
          tabEl.addEventListener('click', () => rightActions.switchTerminal(terminal.id));
          terminalTabs.appendChild(tabEl);
        });
        // 新建终端按钮挂在 TAB 列尾
        const addEl = ui.el('button', 'vtab-add');
        addEl.appendChild(ui.icon(ui.icons.plus, 10));
        addEl.title = '新建终端';
        addEl.addEventListener('click', () => rightActions.createTerminal());
        terminalTabs.appendChild(addEl);
      }
      prev = state;
    });

    return { el };
  };
})();
