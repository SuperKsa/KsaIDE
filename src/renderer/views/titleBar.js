// 顶部标题栏：左段（项目 TAB + 添加菜单，宽度与左列对话区同步）
//             右段（左【编辑器｜设置】视图 TAB + 拖拽留白 + 固定三个窗口系统按钮）
// 去掉 core 连接状态；窗口/任务栏标题跟随当前项目名
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  // 连接远程主机表单弹窗：提交失败保留弹窗并展示服务端可读错误
  const openRemoteModal = (actions, initial = {}) => {
    const overlay = ui.el('div', 'solo-modal-overlay');
    const box = ui.el('div', 'solo-modal remote-modal');
    box.style.width = '480px';
    const header = ui.el('div', 'solo-modal-header');
    header.appendChild(ui.el('span', 'solo-modal-title', '连接远程主机'));
    const closeBtn = ui.el('button', 'solo-modal-close');
    closeBtn.appendChild(ui.icon(ui.icons.close, 10));
    header.appendChild(closeBtn);
    const body = ui.el('div', 'solo-modal-body');
    const form = ui.el('div', 'remote-form');
    const field = (label, control, hint) => {
      const row = ui.el('div', 'remote-field');
      row.appendChild(ui.el('label', 'remote-label', label));
      row.appendChild(control);
      if (hint) row.appendChild(ui.el('div', 'remote-hint', hint));
      return row;
    };
    const input = (placeholder, value) => {
      const node = ui.el('input', 'menu-prompt-input');
      node.placeholder = placeholder || '';
      if (value !== undefined) node.value = value;
      return node;
    };
    const hostInput = input('例如 192.168.1.10 或 example.com', initial.host || '');
    const portInput = input('22', initial.port || 22);
    const userInput = input('登录用户名', initial.user || '');
    const authSelect = ui.el('select', 'menu-prompt-input remote-select');
    [['password', '密码认证'], ['key', '私钥认证']].forEach(([value, label]) => {
      const option = ui.el('option', '', label);
      option.value = value;
      authSelect.appendChild(option);
    });
    authSelect.value = initial.authType === 'key' ? 'key' : 'password';
    const passwordInput = input('登录密码');
    passwordInput.type = 'password';
    const keyInput = input('私钥文件绝对路径（如 C:\\Users\\you\\.ssh\\id_rsa）', initial.privateKeyPath || '');
    const rootInput = input('远程工作目录（默认 . 即家目录）', initial.root || '.');
    const passwordRow = field('密码', passwordInput);
    const keyRow = field('私钥路径', keyInput);
    const syncAuth = () => {
      passwordRow.hidden = authSelect.value !== 'password';
      keyRow.hidden = authSelect.value !== 'key';
    };
    authSelect.addEventListener('change', syncAuth);
    syncAuth();
    const errorEl = ui.el('div', 'remote-error');
    form.append(
      field('主机 *', hostInput), field('端口', portInput), field('用户名 *', userInput),
      field('认证方式', authSelect), passwordRow, keyRow, field('远程目录', rootInput, '连接成功后自动解析为绝对路径'), errorEl
    );
    body.appendChild(form);
    const footer = ui.el('div', 'solo-modal-footer');
    const cancelBtn = ui.createButton({ label: '取消', onClick: () => overlay.remove() });
    const connectBtn = ui.createButton({
      label: '连接',
      kind: 'primary',
      onClick: () => {
        errorEl.textContent = '';
        connectBtn.setDisabled(true);
        connectBtn.setLabel('连接中…');
        actions.connectRemote({
          host: hostInput.value.trim(),
          port: Number(portInput.value) || 22,
          user: userInput.value.trim(),
          authType: authSelect.value,
          password: passwordInput.value,
          privateKeyPath: keyInput.value.trim(),
          root: rootInput.value.trim() || '.',
        })
          .then(() => overlay.remove())
          .catch((error) => {
            errorEl.textContent = error.message || '连接失败';
            connectBtn.setDisabled(false);
            connectBtn.setLabel('连接');
          });
      },
    });
    footer.append(cancelBtn.el, connectBtn.el);
    box.append(header, body, footer);
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    closeBtn.addEventListener('click', () => overlay.remove());
    hostInput.focus();
  };

  const showError = (title, error) => {
    const modal = ui.createModal({
      title,
      content: error.message || String(error),
      actions: [{ label: '知道了', kind: 'primary' }],
    });
    modal.open();
  };

  views.createTitleBar = ({ store, actions }) => {
    const el = ui.el('header', 'titlebar');

    // —— 左段：项目 TAB（宽度 = 左列宽，由 CSS 变量 --pane-left-width 同步）——
    const left = ui.el('div', 'titlebar-left');
    const projectTabs = ui.createTabRow({
      direction: 'horizontal',
      className: 'titlebar-projects',
      variant: 'title',
      showCreate: true,
      createIcon: 'plus',
      createTitle: '添加项目',
      onSelect: (id) => actions.switchProject(id).catch((error) => showError('切换项目失败', error)),
      onReorder: (from, to) => actions.reorderProjects(from, to),
      onContextMenu: (tab, event) => {
        const state = store.get();
        ui.showContextMenu({
          x: event.clientX,
          y: event.clientY,
          items: [
            { label: '关闭当前', onClick: () => actions.closeProject(tab.id).catch((error) => showError('关闭项目失败', error)) },
            { label: '关闭其他', disabled: state.openProjectIds.length <= 1, onClick: () => actions.closeOthers(tab.id).catch((error) => showError('关闭项目失败', error)) },
          ],
        });
      },
      onCreate: (event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const state = store.get();
        const recentItems = state.recentProjects.length
          ? state.recentProjects.map((project) => ({
            label: project.name,
            shortcut: project.kind === 'remote' ? `${project.user}@${project.host}` : project.root,
            onClick: () => {
              if (project.kind === 'remote') {
                if (state.openProjectIds.includes(project.id)) actions.switchProject(project.id).catch((error) => showError('切换项目失败', error));
                else openRemoteModal(actions, { ...project, authType: project.authType || 'password' });
              } else {
                actions.openLocalPath(project.root).catch((error) => showError('打开项目失败', error));
              }
            },
          }))
          : [{ label: '暂无最近项目', disabled: true }];
        ui.showContextMenu({
          x: rect.left,
          y: rect.bottom + 2,
          items: [
            { label: '打开文件夹', icon: ui.icons.folder, onClick: () => actions.openLocalFolder().catch((error) => showError('打开文件夹失败', error)) },
            { label: '连接远程主机', icon: ui.icons.cloud, onClick: () => openRemoteModal(actions) },
            { separator: true },
            { type: 'label', label: '最近' },
            ...recentItems,
          ],
        });
      },
    });
    left.appendChild(projectTabs.el);

    // —— 右段：【编辑器｜设置】+ 拖拽留白 + 窗口控制三按钮 ——
    const right = ui.el('div', 'titlebar-right');
    const mainTabs = ui.createTabRow({
      direction: 'horizontal',
      className: 'right-main-tabs',
      variant: 'title',
      onSelect: (id) => actions.setRightMainView(id),
      onClose: (id) => { if (id === 'settings') actions.setRightMainView('editor'); },
    });
    const dragFill = ui.el('div', 'titlebar-drag-fill');

    const controls = ui.el('div', 'window-controls');
    const minimizeBtn = ui.createIconButton({ iconName: 'minimize', title: '最小化', onClick: () => window.soloBridge.windowMinimize() });
    const maximizeBtn = ui.createIconButton({ iconName: 'maximize', title: '最大化 / 还原', onClick: () => window.soloBridge.windowMaximize() });
    const closeBtn = ui.createIconButton({ iconName: 'close', title: '关闭', className: 'window-btn--close', onClick: () => window.soloBridge.windowClose() });
    controls.append(minimizeBtn.el, maximizeBtn.el, closeBtn.el);

    right.append(mainTabs.el, dragFill, controls);
    el.append(left, right);

    const editorTab = { id: 'editor', title: '编辑器', icon: ui.icon(ui.icons.editor, 12), closeable: false };
    const boardTab = { id: 'board', title: '任务看板', icon: ui.icon(ui.icons.board || ui.icons.check, 12), closeable: false };
    const settingsTab = { id: 'settings', title: '设置', icon: ui.icon(ui.icons.settings, 12), closeable: true };
    const mainTabDefs = [editorTab, boardTab, settingsTab];

    let prevProjectSig = '';
    let prevMainView = '';
    store.subscribe((state) => {
      const projects = state.openProjectIds
        .map((id) => state.projects.find((project) => project.id === id))
        .filter(Boolean);
      const tabs = projects.map((project) => ({
        id: project.id,
        title: project.name,
        icon: project.kind === 'remote' ? ui.icon(ui.icons.cloud, 12) : ui.icon(ui.icons.folder, 12),
        closeable: true,
      }));
      const signature = `${tabs.map((tab) => `${tab.id}:${tab.title}`).join('|')}#${state.activeProjectId}`;
      if (signature !== prevProjectSig) {
        prevProjectSig = signature;
        projectTabs.setTabs(tabs, state.activeProjectId);
      }
      if (state.rightMainView !== prevMainView) {
        prevMainView = state.rightMainView;
        mainTabs.setTabs(mainTabDefs, state.rightMainView);
      }
      // 系统任务栏/窗口标题跟随当前项目名
      const title = state.activeProject ? state.activeProject.name : 'SoloStudio';
      if (document.title !== title) document.title = title;
    });

    return { el, openRemoteModal: (initial) => openRemoteModal(actions, initial) };
  };
})();
