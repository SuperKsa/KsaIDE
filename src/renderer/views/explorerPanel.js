// 资源管理器侧栏主体：.explorer-view（根行 + 文件树 + 右键菜单）与 .source-control-view（git）互斥显隐
// 本轮：双击目录展开收起（tree 内置）、彩色文件类型图标、右键新增复制相对路径/添加到对话/打开文件位置、
//       折叠/展开按钮为两个事件（全部折叠 ↔ 全部展开）、刷新保持当前展开态
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createExplorerPanel = ({ store, actions }) => {
    const el = ui.el('div', 'sidebar-body');
    const appActions = () => window.soloStores.appStore.actions;

    const explorerView = ui.el('div', 'explorer-view');
    const rootRow = ui.el('div', 'explorer-root');
    const rootChevron = ui.el('span', 'explorer-root-chevron');
    const rootLabel = ui.el('span', 'explorer-root-label');
    const toolsEl = ui.el('div', 'explorer-tools');
    rootRow.append(rootChevron, rootLabel, toolsEl);

    const treeHost = ui.el('div', 'explorer-tree-host');
    const treeLoading = ui.el('div', 'explorer-loading', '正在加载目录…');
    explorerView.append(rootRow, treeHost, treeLoading);

    const sepLocal = () => store.get().pathSep || '\\';
    const joinPath = (dir, name) => (dir.endsWith('/') || dir.endsWith('\\') ? `${dir}${name}` : `${dir}${sepLocal()}${name}`);
    const parentOf = (target) => {
      const normalized = target.replace(/[\\/]+$/, '');
      const index = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'));
      if (index <= 0) return normalized.slice(0, 1) || normalized;
      return normalized.slice(0, index);
    };
    const rootId = () => (store.get().tree[0] && store.get().tree[0].id) || '';

    const promptName = (title, initial, done) => {
      const input = ui.el('input', 'menu-prompt-input');
      input.type = 'text';
      input.value = initial;
      const modal = ui.createModal({
        title,
        content: input,
        actions: [{ id: 'ok', label: '确定', kind: 'primary', onClick: () => { const value = input.value.trim(); if (value) done(value); } }],
      });
      modal.open();
      input.focus();
      input.select();
    };

    const confirmRemove = (node) => {
      const modal = ui.createModal({
        title: '删除',
        content: `确认删除 ${node.kind === 'folder' ? '文件夹' : '文件'}「${node.label}」？此操作不可恢复。`,
        actions: [{ id: 'ok', label: '删除', kind: 'danger', onClick: () => actions.removeFile(node.id) }],
      });
      modal.open();
    };

    function menuAction(actionId, node) {
      const isRoot = node.id === rootId();
      switch (actionId) {
        case 'open':
          actions.openFile(node.id, node.label);
          break;
        case 'copyPath':
          actions.copyPath(node.id);
          break;
        case 'copyRelative':
          actions.copyRelativePath(node.id);
          break;
        case 'addToChat':
          appActions().addToComposer('pathRef', { path: node.id, name: node.label });
          break;
        case 'reveal':
          if (!actions.revealInFileManager(node.id)) {
            ui.createModal({
              title: '打开文件位置',
              content: '远程项目文件位于远程主机，无法在本地资源管理器中定位。',
              actions: [{ label: '知道了', kind: 'primary' }],
            }).open();
          }
          break;
        case 'newFile':
        case 'newFolder': {
          const dir = node.kind === 'folder' ? node.id : parentOf(node.id);
          const isDir = actionId === 'newFolder';
          promptName(isDir ? '新建文件夹' : '新建文件', '', (name) => actions.createEntry(joinPath(dir, name), isDir ? 'dir' : 'file'));
          break;
        }
        case 'rename':
          if (isRoot) return;
          promptName('重命名', node.label, (name) => actions.renameFile(node.id, joinPath(parentOf(node.id), name)));
          break;
        case 'delete':
          if (isRoot) return;
          confirmRemove(node);
          break;
        default:
      }
    }

    const menuActions = [
      { id: 'open', label: '打开' },
      { id: 'newFile', label: '新建文件' },
      { id: 'newFolder', label: '新建文件夹' },
      { id: 'rename', label: '重命名', disabled: (node) => node.id === rootId() },
      { id: 'delete', label: '删除', danger: true, disabled: (node) => node.id === rootId() },
      { separator: true },
      { id: 'copyPath', label: '复制路径' },
      { id: 'copyRelative', label: '复制相对路径' },
      { id: 'addToChat', label: '添加到对话' },
      { id: 'reveal', label: '打开文件位置（电脑文件夹）' },
    ];

    // 文件树实例只建一次：刷新 setNodes 保留展开态（不再重建控件导致展开状态丢失）
    const fileTree = ui.createTree({
      className: 'file-tree explorer-tree',
      menuActions,
      onSelect: (node) => {
        if (node.kind === 'file') actions.openFile(node.id, node.label);
      },
      onAction: menuAction,
      onExpandChange: () => updateToggleButton(),
      onLoadChildren: (node) => actions.loadFolder(node.id),
    });
    treeHost.appendChild(fileTree.el);

    // 折叠/展开两态按钮：存在展开项 → 全部折叠；全部折叠 → 全部展开
    const toggleBtn = ui.el('button', 'solo-icon-btn explorer-toggle-btn');
    const toggleIconWrap = ui.el('span', 'explorer-toggle-icon');
    toggleBtn.appendChild(toggleIconWrap);
    function updateToggleButton() {
      const expanded = fileTree.hasExpanded();
      toggleIconWrap.replaceChildren(ui.icon(expanded ? ui.icons.chevronUp : ui.icons.chevronDown, 12));
      toggleBtn.title = expanded ? '折叠全部' : '展开全部';
    }
    toggleBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (fileTree.hasExpanded()) fileTree.collapseAll();
      else fileTree.expandAll();
    });

    const newFileBtn = ui.createIconButton({ iconName: 'newFile', title: '新建文件', onClick: () => promptName('新建文件', '', (name) => actions.createEntry(joinPath(rootId(), name), 'file')) });
    const newFolderBtn = ui.createIconButton({ iconName: 'newFolder', title: '新建文件夹', onClick: () => promptName('新建文件夹', '', (name) => actions.createEntry(joinPath(rootId(), name), 'dir')) });
    const refreshBtn = ui.createIconButton({ iconName: 'refresh', title: '刷新', onClick: () => actions.refreshTree() });
    toolsEl.append(newFileBtn.el, newFolderBtn.el, toggleBtn, refreshBtn.el);

    // 根行箭头：仅控制根节点子项显示/隐藏
    let rootCollapsed = false;
    const renderRootChevron = () => rootChevron.replaceChildren(ui.icon(rootCollapsed ? ui.icons.chevronRight : ui.icons.chevronDown, 10));
    renderRootChevron();
    rootChevron.addEventListener('click', () => {
      rootCollapsed = !rootCollapsed;
      treeHost.classList.toggle('explorer-tree-host--collapsed', rootCollapsed);
      renderRootChevron();
    });

    const gitPanel = views.createGitPanel({ store, actions });
    el.append(explorerView, gitPanel.el);

    let prev = {};
    store.subscribe((state) => {
      if (state.tree !== prev.tree) {
        const root = state.tree[0];
        rootLabel.textContent = root ? root.label : '未打开项目';
        fileTree.setNodes(root ? root.children || [] : []);
        updateToggleButton();
      }
      if (state.treeLoading !== prev.treeLoading) {
        treeLoading.classList.toggle('explorer-loading--visible', !!state.treeLoading && !state.tree.length);
      }
      if (state.sidebarTab !== prev.sidebarTab) {
        const showExplorer = state.sidebarTab === 'explorer';
        explorerView.classList.toggle('explorer-view--hidden', !showExplorer);
        gitPanel.el.classList.toggle('source-control-view--hidden', showExplorer);
      }
      prev = state;
    });

    return { el };
  };
})();
