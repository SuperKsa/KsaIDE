// 文件页：项目根目录懒加载树 + 代码预览 + Unified Diff View（对应 Trae 移动端「产物预览」）
(function () {
  const M = window.soloMobile;
  const { h, icon, toast } = M;

  const lineLimit = 2000;

  function activeProject(state) {
    const projects = state.overview ? state.overview.projects : null;
    if (!projects || !projects.activeId) return null;
    return projects.projects.find((item) => item.id === projects.activeId) || null;
  }

  function treeRow(item, depth, ctx, container) {
    const isFolder = item.kind === 'folder';
    const row = h('div', {
      class: `tree-item${isFolder ? ' tree-item--folder' : ''}`,
      style: `padding-left:${14 + depth * 16}px`,
    },
    icon(isFolder ? 'folder' : 'doc'),
    h('span', { class: 'tree-name', text: item.label }),
    isFolder ? icon('chevron') : null);

    let expanded = false;
    let childBox = null;

    row.addEventListener('click', async () => {
      if (!isFolder) {
        ctx.navigate(`#/file/${encodeURIComponent(item.id)}`);
        return;
      }
      if (!childBox) {
        childBox = h('div', {});
        row.after(childBox);
        await loadDir(item.id, depth + 1, ctx, childBox);
      }
      expanded = !expanded;
      childBox.style.display = expanded ? '' : 'none';
      row.lastChild.style.transform = expanded ? 'rotate(90deg)' : '';
    });
    return row;
  }

  async function loadDir(path, depth, ctx, container) {
    container.append(h('div', { class: 'tree-hint', text: '加载中…' }));
    try {
      const data = await M.net.api(`/api/files${path ? `?path=${encodeURIComponent(path)}` : ''}`);
      container.firstChild.remove();
      if (!data.children.length) container.append(h('div', { class: 'tree-hint', text: '空目录' }));
      data.children.forEach((item) => container.append(treeRow(item, depth, ctx, container)));
    } catch (error) {
      container.firstChild.remove();
      container.append(h('div', { class: 'tree-hint', text: `读取失败：${error.message}` }));
    }
  }

  M.views.files = (ctx) => {
    const { state } = ctx;
    const project = activeProject(state);
    const tree = h('div', { class: 'tree' });
    const gitBox = h('div', { class: 'field' });

    if (!project) {
      return {
        el: h('div', { class: 'screen' },
          h('div', { class: 'empty', text: '桌面端还没有打开项目。在桌面端打开一个文件夹后，这里会显示文件树。' })),
      };
    }

    loadDir(null, 0, ctx, tree);

    (async () => {
      try {
        const status = await M.net.api('/api/git/status');
        M.clear(gitBox);
        gitBox.append(h('div', { class: 'card' },
          h('div', { class: 'card-head' },
            h('div', { class: 'card-title', text: `分支 ${status.branch || 'HEAD'}` }),
            h('span', { class: 'badge', text: `${status.files.length} 个变更` })),
          status.files.length
            ? h('div', { class: 'row-actions' },
              ...status.files.slice(0, 8).map((file) => h('button', {
                class: 'chip',
                type: 'button',
                text: `${file.code} ${file.path.split(/[\\/]/).pop()}`,
                onclick: () => ctx.navigate(`#/diff/${encodeURIComponent(file.path)}`),
              })))
            : h('div', { class: 'hint', style: 'margin-top:6px', text: '工作区干净，没有未提交的变更。' })));
      } catch (error) {
        M.clear(gitBox);
        gitBox.append(h('div', { class: 'hint', text: `git 状态不可用：${error.message}` }));
      }
    })();

    return {
      el: h('div', { class: 'screen screen--flush' },
        h('div', { style: 'padding:12px 14px 0' },
          h('div', { class: 'card', style: 'margin-bottom:8px' },
            h('div', { class: 'card-head' },
              h('div', { class: 'card-title', text: project.name }),
              h('span', { class: 'badge', text: project.kind === 'remote' ? '远程' : '本地' })),
            h('div', { class: 'card-meta' }, h('span', { text: project.root }))),
          gitBox),
        tree),
      onEvent: (entry) => { if (entry.event === 'projectChanged') ctx.rerender(); },
    };
  };

  M.views.file = (ctx, rawPath) => {
    const filePath = decodeURIComponent(rawPath || '');
    const name = filePath.split(/[\\/]/).pop();
    const body = h('div', {});

    const renderCode = (content) => {
      const lines = content.split('\n');
      const shown = lines.slice(0, lineLimit);
      const view = h('pre', { class: 'code-view' },
        ...shown.map((line, index) => h('div', { class: 'code-line' },
          h('span', { class: 'code-line-no', text: String(index + 1) }),
          h('span', { class: 'code-line-text', text: line }))));
      body.append(view);
      if (lines.length > lineLimit) body.append(h('div', { class: 'hint', style: 'padding:8px 14px', text: `文件较长，仅显示前 ${lineLimit} 行（共 ${lines.length} 行）。` }));
    };

    const renderDiff = (text) => {
      if (!text) { body.append(h('div', { class: 'empty', text: '该文件没有未提交的差异。' })); return; }
      body.append(h('pre', { class: 'diff-view' },
        ...text.split('\n').map((line) => {
          let kind = '';
          if (/^(diff |index |--- |\+\+\+ )/.test(line)) kind = 'diff-line--meta';
          else if (line.startsWith('@@')) kind = 'diff-line--hunk';
          else if (line.startsWith('+')) kind = 'diff-line--add';
          else if (line.startsWith('-')) kind = 'diff-line--del';
          return h('div', { class: `diff-line ${kind}`.trim(), text: line || ' ' });
        })));
    };

    const showCode = async () => {
      M.clear(body);
      body.append(h('div', { class: 'tree-hint', text: '加载中…' }));
      try {
        const data = await M.net.api(`/api/file?path=${encodeURIComponent(filePath)}`);
        M.clear(body);
        renderCode(data.content);
      } catch (error) {
        M.clear(body);
        body.append(h('div', { class: 'empty', text: `读取失败：${error.message}` }));
      }
    };

    const showDiff = async () => {
      M.clear(body);
      body.append(h('div', { class: 'tree-hint', text: '加载差异…' }));
      try {
        const data = await M.net.api(`/api/git/diff?path=${encodeURIComponent(filePath)}`);
        M.clear(body);
        renderDiff(data.text);
      } catch (error) {
        M.clear(body);
        body.append(h('div', { class: 'empty', text: `差异不可用：${error.message}` }));
      }
    };

    const tabRow = h('div', { class: 'chip-row', style: 'padding:8px 14px' },
      h('button', { class: 'chip chip--active', type: 'button', text: '代码', onclick: (event) => { setActive(event.currentTarget); showCode(); } }),
      h('button', { class: 'chip', type: 'button', text: 'Diff', onclick: (event) => { setActive(event.currentTarget); showDiff(); } }));
    const setActive = (target) => {
      tabRow.querySelectorAll('.chip').forEach((chip) => chip.classList.toggle('chip--active', chip === target));
    };

    showCode();
    return { el: h('div', { class: 'screen screen--flush' }, tabRow, body) };
  };

  // git 变更直达 Diff：与文件页共用渲染路径，只是默认切到差异
  M.views.diff = (ctx, rawPath) => {
    const filePath = decodeURIComponent(rawPath || '');
    const name = filePath.split(/[\\/]/).pop();
    const body = h('div', { class: 'empty', text: '加载差异…' });
    M.net.api(`/api/git/diff?path=${encodeURIComponent(filePath)}`)
      .then((data) => {
        M.clear(body);
        if (!data.text) { body.append(h('div', { class: 'empty', text: '该文件没有未提交的差异。' })); return; }
        body.className = '';
        body.append(h('pre', { class: 'diff-view' },
          ...data.text.split('\n').map((line) => {
            let kind = '';
            if (/^(diff |index |--- |\+\+\+ )/.test(line)) kind = 'diff-line--meta';
            else if (line.startsWith('@@')) kind = 'diff-line--hunk';
            else if (line.startsWith('+')) kind = 'diff-line--add';
            else if (line.startsWith('-')) kind = 'diff-line--del';
            return h('div', { class: `diff-line ${kind}`.trim(), text: line || ' ' });
          })));
      })
      .catch((error) => { body.textContent = `差异不可用：${error.message}`; });
    return { el: h('div', { class: 'screen screen--flush' }, body) };
  };
})();
