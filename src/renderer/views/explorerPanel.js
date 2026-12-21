// 资源管理器侧栏主体：.sidebar-body 内含 .explorer-view（根行 + 文件树）与 .source-control-view（git 能力）
// 两个视图按 rightStore.sidebarTab 互斥显隐；右键菜单动作（新建/重命名/删除/复制路径）真实执行
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const parentOf = (target) => target.slice(0, target.lastIndexOf('\\'));

  // 折叠全部文件夹：仅重建一份全部 expanded=false 的节点树
  const collapseNodes = (nodes) =>
    nodes.map((node) =>
      node.kind === 'folder' ? { ...node, expanded: false, children: node.children ? collapseNodes(node.children) : undefined } : node
    );

  views.createExplorerPanel = ({ store, actions }) => {
    const el = ui.el('div', 'sidebar-body');

    // —— 资源管理器视图 ——
    const explorerView = ui.el('div', 'explorer-view');
    const rootRow = ui.el('div', 'explorer-root');
    const rootChevron = ui.el('span', 'explorer-root-chevron');
    rootChevron.appendChild(ui.icon(ui.icons.chevronDown, 10));
    const rootLabel = ui.el('span', 'explorer-root-label');
    const toolsEl = ui.el('div', 'explorer-tools');
    rootRow.append(rootChevron, rootLabel, toolsEl);

    const treeHost = ui.el('div', 'explorer-tree-host');
    explorerView.append(rootRow, treeHost);

    const rootId = () => (store.get().tree[0] && store.get().tree[0].id) || '';

    // 右键菜单动作（真实执行；输入类动作用模态框收名字）
    const promptName = (title, initial, done) => {
      const input = ui.el('input', 'menu-prompt-input');
      input.type = 'text';
      input.value = initial;
      const modal = ui.createModal({
        title,
        content: input,
        actions: [
          { id: 'ok', label: '确定', kind: 'primary', onClick: () => { const value = input.value.trim(); if (value) done(value); } },
        ],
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
          actions.copyPath(node.id).then((data) => {
            if (!data) return;
            navigator.clipboard.writeText(data.path);
            console.log('[right] 路径已复制', data.path);
          });
          break;
        case 'newFile':
        case 'newFolder': {
          const dir = node.kind === 'folder' ? node.id : parentOf(node.id);
          const isDir = actionId === 'newFolder';
          promptName(isDir ? '新建文件夹' : '新建文件', '', (name) => actions.createEntry(`${dir}\\${name}`, isDir ? 'dir' : 'file'));
          break;
        }
        case 'rename':
          if (isRoot) return; // 产品规则：工作区根不可改名（项目根路径由 data/project.json 固定）
          promptName('重命名', node.label, (name) => actions.renameFile(node.id, `${parentOf(node.id)}\\${name}`));
          break;
        case 'delete':
          if (isRoot) return; // 产品规则：工作区根不可删除
          confirmRemove(node);
          break;
        default:
      }
    }

    const menuActions = [
      { id: 'open', label: '打开' },
      { id: 'newFile', label: '新建文件' },
      { id: 'newFolder', label: '新建文件夹' },
      { id: 'rename', label: '重命名' },
      { id: 'delete', label: '删除', danger: true },
      { id: 'copyPath', label: '复制路径' },
    ];

    // 新建树实例（根行单独渲染，树只挂项目根的孩子）
    const buildTree = (nodes) => {
      const tree = ui.createTree({
        className: 'file-tree explorer-tree',
        menuActions,
        onSelect: (node) => {
          if (node.kind === 'file') actions.openFile(node.id, node.label);
        },
        onAction: menuAction,
      });
      tree.setNodes(nodes);
      treeHost.replaceChildren(tree.el);
    };

    buildTree([]);

    const collapseAll = () => {
      const root = store.get().tree[0];
      if (!root) return;
      buildTree(collapseNodes(root.children || []));
    };

    // 根行工具栏：新建文件 / 新建文件夹 / 折叠 / 刷新
    const toolDefs = [
      { iconName: 'newFile', title: '新建文件', onClick: () => promptName('新建文件', '', (name) => actions.createEntry(`${rootId()}\\${name}`, 'file')) },
      { iconName: 'newFolder', title: '新建文件夹', onClick: () => promptName('新建文件夹', '', (name) => actions.createEntry(`${rootId()}\\${name}`, 'dir')) },
      { iconName: 'chevronUp', title: '折叠全部', onClick: collapseAll },
      { iconName: 'refresh', title: '刷新', onClick: actions.refreshTree },
    ];
    toolDefs.forEach((def) => toolsEl.appendChild(ui.createIconButton(def).el));
    rootChevron.addEventListener('click', collapseAll);

    // —— 源代码管理视图（复用 gitPanel 能力） ——
    const gitPanel = views.createGitPanel({ store, actions });

    el.append(explorerView, gitPanel.el);

    let prev = {};
    store.subscribe((state) => {
      if (state.tree !== prev.tree) {
        const root = state.tree[0];
        rootLabel.textContent = root ? root.label : '';
        buildTree(root ? root.children || [] : []);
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
