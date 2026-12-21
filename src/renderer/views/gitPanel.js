// 源代码管理视图（原 git 面板）：分支 + 变更列表（status）+ 选中文件差异（diff）+ 提交输入（commit）
// 精修：合并进资源管理器侧栏 TAB，作为 .source-control-view 内容，显隐由 sidebarTab 控制（explorerPanel 切类）
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createGitPanel = ({ store, actions }) => {
    const el = ui.el('div', 'source-control-view');

    const head = ui.el('div', 'git-head');
    const branchEl = ui.el('span', 'git-branch', '未连接');
    const tipEl = ui.el('span', 'git-tip');
    const refreshBtn = ui.createIconButton({ iconName: 'refresh', title: '刷新变更', onClick: actions.refreshGit });
    head.append(ui.icon(ui.icons.git, 13), branchEl, tipEl, refreshBtn.el);

    const statusList = ui.el('div', 'git-status');
    const diffPre = ui.el('pre', 'git-diff');
    diffPre.textContent = '选择变更文件查看差异';

    const commitRow = ui.el('div', 'git-commit');
    const input = ui.el('input', 'git-commit-input');
    input.type = 'text';
    input.placeholder = '提交说明…';
    const commitBtn = ui.createButton({
      label: '提交',
      kind: 'primary',
      onClick: () => {
        const msg = input.value.trim();
        if (!msg) return; // 空说明不发请求（git 也会拒）
        actions.commitGit(msg).then(() => { input.value = ''; });
      },
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') commitBtn.el.click();
    });
    commitRow.append(input, commitBtn.el);

    el.append(head, statusList, diffPre, commitRow);

    let selectedPath = null; // 变更列表选中项（本地视图态）

    const renderStatus = (git) => {
      branchEl.textContent = git ? `分支 ${git.branch}` : '未连接';
      statusList.innerHTML = '';
      if (!git || !git.files.length) {
        statusList.appendChild(ui.el('div', 'git-empty', '工作区干净，无变更'));
        return;
      }
      git.files.forEach((file) => {
        const row = ui.el('div', `git-status-row${file.path === selectedPath ? ' git-status-row--active' : ''}`);
        row.appendChild(ui.el('span', 'git-code', file.code));
        row.appendChild(ui.el('span', 'git-path', file.path));
        row.addEventListener('click', () => {
          selectedPath = file.path;
          renderStatus(store.get().git);
          actions.selectGitFile(file.path);
        });
        statusList.appendChild(row);
      });
    };

    let prev = {};
    store.subscribe((state) => {
      if (state.git !== prev.git || state.gitDiff !== prev.gitDiff || state.gitTip !== prev.gitTip) {
        renderStatus(state.git);
        diffPre.textContent = state.gitDiff
          ? state.gitDiff.text || `${state.gitDiff.path} 无未提交差异`
          : '选择变更文件查看差异';
        tipEl.textContent = state.gitTip;
      }
      prev = state;
    });

    return { el };
  };
})();
