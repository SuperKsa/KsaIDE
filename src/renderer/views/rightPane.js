// 右列装配：.pane-right = 编辑工作区（编辑器列 + 侧栏拖拽条 + 右侧栏 + 终端拖拽条 + 终端区）| 设置视图
// 全部 TAB（文件 / 侧栏 / 终端 / 右侧顶部 编辑器·设置）复用统一 tabRow 控件
// 项目切换：监听 appStore 激活项目变化，重置并加载右列该项目数据（文件树 / git / 终端）
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const gb = (bytes) => `${Math.round(bytes / 1024 ** 3)}GB`;

  const sidebarTabDefs = [
    { id: 'explorer', label: '资源管理器', iconName: 'folder' },
    { id: 'scm', label: '源代码管理', iconName: 'git' },
  ];

  const showNotice = (title, message) => {
    ui.createModal({ title, content: message, actions: [{ label: '知道了', kind: 'primary' }] }).open();
  };

  views.createRightPane = ({ store, actions }) => {
    const right = window.soloStores.rightStore;
    const rightStore = right.store;
    const rightActions = right.actions;
    const appActions = store && store.get ? actions : null;

    const el = ui.el('section', 'pane pane-right');
    const workspaceEl = ui.el('div', 'right-workspace');
    const rightMain = ui.el('div', 'right-main');

    // —— 编辑器列：文件 TAB 行（统一控件：图标/关闭/固定/拖动/右键菜单）+ 编辑区 ——
    const editorColumn = ui.el('div', 'editor-column');
    const fileTabBar = ui.el('div', 'file-tabbar');
    const fileTabs = ui.createTabRow({
      direction: 'horizontal',
      className: 'file-tabs',
      variant: 'file',
      onSelect: (id) => rightActions.switchFile(id),
      onClose: (id) => rightActions.closeFile(id),
      onReorder: (from, to) => rightActions.reorderFiles(from, to),
      onContextMenu: (tab, event) => {
        const state = rightStore.get();
        const pinned = state.pinnedIds.includes(tab.id);
        const items = [
          { label: '关闭当前', onClick: () => rightActions.closeFile(tab.id) },
          { label: '关闭其他', onClick: () => rightActions.closeOtherFiles(tab.id) },
          { separator: true },
          { label: '复制路径', icon: ui.icons.copy, onClick: () => rightActions.copyPath(tab.id) },
          { label: '复制相对路径', onClick: () => rightActions.copyRelativePath(tab.id) },
          { label: '添加到对话', onClick: () => appActions.addToComposer('fileRef', { path: tab.id, title: tab.title }) },
          { separator: true },
          { label: pinned ? '取消固定' : '固定', checked: pinned, onClick: () => rightActions.togglePin(tab.id) },
          {
            label: '打开文件位置(电脑文件夹)',
            icon: ui.icons.folderOpen,
            onClick: () => {
              if (!rightActions.revealInFileManager(tab.id)) showNotice('打开文件位置', '远程项目文件位于远程主机，无法在本地资源管理器中定位。');
            },
          },
        ];
        ui.showContextMenu({ x: event.clientX, y: event.clientY, items });
      },
    });
    fileTabBar.appendChild(fileTabs.el);
    const editorHost = ui.el('div', 'editor-host');
    editorColumn.append(fileTabBar, editorHost);
    views.createEditorView({ store: rightStore, actions: rightActions, mount: editorHost });

    // —— 侧栏拖拽条（改 .right-sidebar 宽）——
    const sidebarResizer = views.createResizer({
      className: 'resizer resizer--sidebar',
      axis: 'x',
      min: 180,
      max: 520,
      getValue: () => rightStore.get().sidebarWidth,
      onResize: rightActions.resizeSidebar,
    });

    // —— 右侧栏：统一侧栏 TAB（资源管理器 / 源代码管理）→ 内容 → 大纲 / 时间线 ——
    const sidebar = ui.el('aside', 'right-sidebar');
    const sidebarTabs = ui.el('div', 'sidebar-tabs');
    const sidebarTabRow = ui.createTabRow({
      direction: 'horizontal',
      className: 'sidebar-tabrow',
      variant: 'line',
      onSelect: (id) => rightActions.switchSidebarTab(id),
    });
    sidebarTabs.appendChild(sidebarTabRow.el);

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
    views.createTerminalView({ store: rightStore, actions: rightActions, mount: terminalContent });
    const terminalTabs = ui.createTabRow({
      direction: 'vertical',
      className: 'terminal-tabs',
      variant: 'terminal',
      showCreate: true,
      createIcon: 'plus',
      createTitle: '新建终端',
      onSelect: (id) => rightActions.switchTerminal(id),
      onClose: (id) => rightActions.closeTerminal(id),
      onCreate: () => rightActions.createTerminal(),
    });
    terminalBody.append(terminalContent, terminalTabs.el);
    terminalSection.append(terminalTitle.el, terminalBody);

    workspaceEl.append(rightMain, terminalResizer.el, terminalSection);

    // —— 设置视图（右侧顶部【设置】TAB 激活时显示，覆盖工作区）——
    const settingsPanel = views.createSettingsPanel({ store, actions, selectors: window.soloStores.appStore.selectors });

    // —— 任务看板视图（右侧顶部【任务看板】TAB：主卡片列表 + 详情两级）——
    const taskBoard = views.createTaskBoard({ store, actions, selectors: window.soloStores.appStore.selectors });

    const coreConnecting = ui.el('div', 'core-connecting');
    coreConnecting.append(ui.el('span', 'loading-spinner'), ui.el('span', 'loading-text', '正在连接内核…'));

    // 内核未就绪错误态：等待超时后替代转圈，给出原因与【重试连接】
    const coreError = ui.el('div', 'core-error');
    coreError.append(
      ui.el('div', 'core-error-icon', '!'),
      ui.el('div', 'core-error-title', '内核未就绪'),
      ui.el('div', 'core-error-hint', 'core 子进程未上报服务地址（127.0.0.1:7788）。请确认它已启动，然后重试连接。')
    );
    coreError.appendChild(
      ui.createButton({ label: '重试连接', kind: 'primary', onClick: () => actions.retryCore() }).el
    );

    el.append(workspaceEl, taskBoard.el, settingsPanel.el, coreConnecting, coreError);

    // appStore → 右列：core 地址、项目切换、右侧主视图切换
    let lastProjectKey = '__init__';
    let prevMainView = null;
    store.subscribe((state) => {
      rightActions.setLan(state.coreLan);
      coreConnecting.classList.toggle('core-connecting--visible', state.coreStatus === 'connecting');
      coreError.classList.toggle('core-error--visible', state.coreStatus === 'timeout');
      const project = state.activeProject ? { id: state.activeProject.id, root: state.activeProject.root, kind: state.activeProject.kind } : null;
      const projectKey = project ? `${project.id}|${project.root}|${project.kind}` : '';
      if (projectKey !== lastProjectKey) {
        lastProjectKey = projectKey;
        rightActions.setProject(project);
      }
      if (state.rightMainView !== prevMainView) {
        prevMainView = state.rightMainView;
        const settingsActive = state.rightMainView === 'settings';
        const boardActive = state.rightMainView === 'board';
        // 看板/设置均覆盖编辑工作区；二者互斥
        workspaceEl.classList.toggle('right-workspace--hidden', settingsActive || boardActive);
        settingsPanel.el.classList.toggle('settings-view--visible', settingsActive);
        taskBoard.el.classList.toggle('task-board-view--visible', boardActive);
      }
    });

    // —— 右列渲染：字段级对比，监控秒级刷新不引起文件树/TAB 重绘 ——
    let prev = {};
    rightStore.subscribe((state) => {
      if (state.openFiles !== prev.openFiles || state.activeFileId !== prev.activeFileId
        || state.dirtyIds !== prev.dirtyIds || state.pinnedIds !== prev.pinnedIds) {
        fileTabs.setTabs(
          state.openFiles.map((file) => ({
            id: file.id,
            title: state.dirtyIds.includes(file.id) ? `${file.title} ●` : file.title,
            icon: ui.fileIconFor(file.title, 12),
            closeable: true,
            pinned: state.pinnedIds.includes(file.id),
          })),
          state.activeFileId
        );
      }
      if (state.sidebarTab !== prev.sidebarTab || prev.sidebarTab === undefined) {
        sidebarTabRow.setTabs(
          sidebarTabDefs.map((def) => ({ id: def.id, title: def.label, icon: ui.icon(ui.icons[def.iconName], 12) })),
          state.sidebarTab
        );
      }
      if (state.sidebarWidth !== prev.sidebarWidth) sidebar.style.width = `${state.sidebarWidth}px`;
      if (state.terminalHeight !== prev.terminalHeight) terminalSection.style.height = `${state.terminalHeight}px`;
      if (state.monitor !== prev.monitor) {
        const { cpu, memUsed, memTotal } = state.monitor;
        terminalTitle.setRight(`windows · CPU ${cpu}% · 内存 ${gb(memUsed)}/${gb(memTotal)}`);
      }
      if (state.terminals !== prev.terminals || state.activeTerminalId !== prev.activeTerminalId) {
        terminalTabs.setTabs(
          state.terminals.map((terminal) => ({ id: terminal.id, title: terminal.title, closeable: true })),
          state.activeTerminalId
        );
      }
      prev = state;
    });

    return { el };
  };
})();
