// 右列：上半【文件区 TAB + 文件树 + 编辑区占位】，下半【终端区：垂直终端 TAB + 内容占位】
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createRightPane = ({ store, actions }) => {
    const el = ui.el('section', 'pane pane-right');

    // —— 上半：文件区 ——
    const fileSection = ui.el('div', 'file-section');
    const fileTabBar = ui.el('div', 'file-tabbar');
    const fileTabs = ui.createTabRow({
      className: 'file-tabs',
      onSelect: actions.switchFile,
      onClose: actions.closeFile,
    });
    // git 图标按钮占位：放在文件区 TAB 标题栏右侧（M3 接 gitService）
    const gitBtn = ui.createIconButton({
      iconName: 'git',
      title: 'Git（M3 接入）',
      onClick: actions.showGitPlaceholder,
    });
    fileTabBar.append(fileTabs.el, gitBtn.el);

    const fileBody = ui.el('div', 'file-body');
    const tree = ui.createTree({
      className: 'file-tree',
      menuActions: [
        { id: 'newFile', label: '新建文件' },
        { id: 'newFolder', label: '新建文件夹' },
        { id: 'rename', label: '重命名' },
        { id: 'delete', label: '删除', danger: true },
      ],
      onSelect: (node) => {
        if (node.kind === 'file') actions.openFile(node.id, node.label);
      },
      onAction: actions.fileMenuAction,
    });
    const editorEl = ui.el('div', 'editor-placeholder');
    editorEl.appendChild(ui.el('div', 'editor-placeholder-text', 'Monaco M3 接入'));
    fileBody.append(tree.el, editorEl);
    fileSection.append(fileTabBar, fileBody);

    // —— 下半：终端区 ——
    const terminalSection = ui.el('div', 'terminal-section');
    const terminalTitle = ui.createStatusBar({
      className: 'terminal-title',
      left: '终端',
      right: 'windows · CPU 70% · 内存 23GB/24GB',
    });
    const terminalBody = ui.el('div', 'terminal-body');
    const terminalTabs = ui.el('div', 'terminal-tabs'); // 左侧垂直 TAB 列
    const terminalContent = ui.el('div', 'terminal-content');
    const terminalPrompt = ui.el('span', 'terminal-prompt');
    const terminalPlaceholder = ui.el('span', 'terminal-placeholder', ' 终端内容占位 · M3 接入 xterm.js + node-pty');
    terminalContent.append(terminalPrompt, terminalPlaceholder);
    terminalBody.append(terminalTabs, terminalContent);
    terminalSection.append(terminalTitle.el, terminalBody);

    el.append(fileSection, terminalSection);

    store.subscribe((state) => {
      const project = state.projects.find((item) => item.id === state.activeProjectId);

      fileTabs.setTabs(
        project.openFiles.map((file) => ({ id: file.id, title: file.title, closeable: true })),
        state.activeFileId
      );
      tree.setNodes(project.tree);

      // 垂直终端 TAB：点击切换、每个带关闭钮
      terminalTabs.innerHTML = '';
      project.terminals.forEach((terminal) => {
        const tabEl = ui.el('div', `vtab${terminal.id === state.activeTerminalId ? ' vtab--active' : ''}`);
        tabEl.appendChild(ui.el('span', 'vtab-title', terminal.title));
        const closeEl = ui.el('button', 'vtab-close');
        closeEl.appendChild(ui.icon(ui.icons.close, 8));
        closeEl.title = `关闭 ${terminal.title}`;
        closeEl.addEventListener('click', (event) => {
          event.stopPropagation();
          actions.closeTerminal(terminal.id);
        });
        tabEl.appendChild(closeEl);
        tabEl.addEventListener('click', () => actions.switchTerminal(terminal.id));
        terminalTabs.appendChild(tabEl);
      });

      const activeTerminal = project.terminals.find((terminal) => terminal.id === state.activeTerminalId);
      terminalPrompt.textContent = `PS ${activeTerminal.cwd}>`;
    });

    return { el };
  };
})();
