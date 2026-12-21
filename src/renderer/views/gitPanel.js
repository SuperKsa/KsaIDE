// git 面板视图：分支 + 变更列表（status）+ 选中文件差异（diff）+ 提交输入（commit）
// 挂在文件区 TAB 标题栏下方，显隐由 gitOpen 控制（rightPane 切 class），内容随 store 增量刷新
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createGitPanel = ({ store, actions }) => {
    const el = ui.el('div', 'git-panel');

    const head = ui.el('div', 'git-head');
    const branchEl = ui.el('span', 'git-branch', '未连接');
    const tipEl = ui.el('span', 'git-tip');
    const refreshBtn = ui.createButton({ label: '刷新', onClick: actions.refreshGit });
    head.append(branchEl, tipEl, refreshBtn.el);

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

    const renderStatus = (git) => {
      branchEl.textContent = git ? `分支 ${git.branch}` : '未连接';
      statusList.innerHTML = '';
      if (!git || !git.files.length) {
        statusList.appendChild(ui.el('div', 'git-empty', '工作区干净，无变更'));
        return;
      }
      git.files.forEach((file) => {
        const row = ui.el('div', 'git-status-row');
        row.appendChild(ui.el('span', 'git-code', file.code));
        row.appendChild(ui.el('span', 'git-path', file.path));
        row.addEventListener('click', () => actions.selectGitFile(file.path));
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
