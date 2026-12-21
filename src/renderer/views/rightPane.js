// 右列装配：上半【文件 TAB + git 面板 + 文件树 + Monaco 编辑区】，下半【终端标题栏 + 垂直终端 TAB + xterm】
// 对外挂载签名 createRightPane({ store, actions }) 不变（store/actions = appStore）；
// 右列自身状态走 rightStore（core 地址由 appStore 的 coreLan 转接），各子视图自己订阅
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const fileName = (target) => target.split(/[\\/]/).pop();
  const parentOf = (target) => target.slice(0, target.lastIndexOf('\\'));
  const gb = (bytes) => `${Math.round(bytes / 1024 ** 3)}GB`;

  views.createRightPane = ({ store, actions }) => {
    const right = window.soloStores.rightStore;
    const rightStore = right.store;
    const rightActions = right.actions;

    const el = ui.el('section', 'pane pane-right');

    // —— 上半：文件区 ——
    const fileSection = ui.el('div', 'file-section');
    const fileTabBar = ui.el('div', 'file-tabbar');
    const fileTabs = ui.createTabRow({
      className: 'file-tabs',
      onSelect: rightActions.switchFile,
      onClose: rightActions.closeFile,
    });
    // git 图标按钮：文件区 TAB 标题栏右侧，点击弹出 git 面板（规格第 6 条）
    const gitBtn = ui.createIconButton({ iconName: 'git', title: 'Git', onClick: rightActions.toggleGit });
    fileTabBar.append(fileTabs.el, gitBtn.el);

    const gitPanel = views.createGitPanel({ store: rightStore, actions: rightActions });

    const fileBody = ui.el('div', 'file-body');
    const tree = ui.createTree({
      className: 'file-tree',
      menuActions: [
        { id: 'open', label: '打开' },
        { id: 'newFile', label: '新建文件' },
        { id: 'newFolder', label: '新建文件夹' },
        { id: 'rename', label: '重命名' },
        { id: 'delete', label: '删除', danger: true },
        { id: 'copyPath', label: '复制路径' },
      ],
      onSelect: (node) => {
        if (node.kind === 'file') rightActions.openFile(node.id, node.label);
      },
      onAction: menuAction,
    });
    const editorHost = ui.el('div', 'editor-host');
    fileBody.append(tree.el, editorHost);
    fileSection.append(fileTabBar, gitPanel.el, fileBody);
    views.createEditorView({ store: rightStore, actions: rightActions, mount: editorHost });

    // —— 下半：终端区 ——
    const terminalSection = ui.el('div', 'terminal-section');
    const terminalTitle = ui.createStatusBar({
      className: 'terminal-title',
      left: '终端',
      right: 'windows · CPU — · 内存 —/—GB',
    });
    const terminalBody = ui.el('div', 'terminal-body');
    const terminalTabs = ui.el('div', 'terminal-tabs'); // 左侧垂直 TAB 列
    const terminalContent = ui.el('div', 'terminal-content');
    views.createTerminalView({ store: rightStore, actions: rightActions, mount: terminalContent });
    terminalBody.append(terminalTabs, terminalContent);
    terminalSection.append(terminalTitle.el, terminalBody);

    el.append(fileSection, terminalSection);

    // —— 右键菜单动作（真实执行；输入类动作用模态框收名字） ——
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
        actions: [{ id: 'ok', label: '删除', kind: 'danger', onClick: () => rightActions.removeFile(node.id) }],
      });
      modal.open();
    };

    function menuAction(actionId, node) {
      const isRoot = rightStore.get().tree[0] && node.id === rightStore.get().tree[0].id;
      switch (actionId) {
        case 'open':
          rightActions.openFile(node.id, node.label);
          break;
        case 'copyPath':
          rightActions.copyPath(node.id).then((data) => {
            if (!data) return;
            navigator.clipboard.writeText(data.path);
            console.log('[right] 路径已复制', data.path);
          });
          break;
        case 'newFile':
        case 'newFolder': {
          const dir = node.kind === 'folder' ? node.id : parentOf(node.id);
          const isDir = actionId === 'newFolder';
          promptName(isDir ? '新建文件夹' : '新建文件', '', (name) => rightActions.createEntry(`${dir}\\${name}`, isDir ? 'dir' : 'file'));
          break;
        }
        case 'rename':
          if (isRoot) return; // 产品规则：工作区根不可改名（项目根路径由 data/project.json 固定）
          promptName('重命名', node.label, (name) => rightActions.renameFile(node.id, `${parentOf(node.id)}\\${name}`));
          break;
        case 'delete':
          if (isRoot) return; // 产品规则：工作区根不可删除
          confirmRemove(node);
          break;
        default:
      }
    }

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
      if (state.tree !== prev.tree) tree.setNodes(state.tree);
      if (state.gitOpen !== prev.gitOpen) {
        gitPanel.el.classList.toggle('git-panel--open', state.gitOpen);
        gitBtn.setActive(state.gitOpen);
      }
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
