// 大纲面板：展示当前文件的大纲符号（outlineService 真数据），点击行让编辑器跳到对应行并聚焦
// 用 .sidebar-panel[data-panel="outline"] 结构，标题右侧显示当前文件名，可折叠
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  // kind → 图标（表驱动；heading/key/selector/id 等兜底用圆点）
  const iconByKind = {
    function: 'symFunction', method: 'symFunction',
    class: 'symClass', interface: 'symInterface', type: 'symInterface', enum: 'symInterface',
    variable: 'symVariable', const: 'symVariable', property: 'symVariable',
  };
  const mediaLabels = { image: '图片', video: '视频', audio: '音频' };

  views.createOutlinePanel = ({ store, actions }) => {
    const el = ui.el('section', 'sidebar-panel');
    el.dataset.panel = 'outline';
    const head = ui.el('div', 'sidebar-panel-head');
    const chevronEl = ui.el('span', 'sidebar-panel-chevron');
    chevronEl.appendChild(ui.icon(ui.icons.chevronDown, 10));
    const fileEl = ui.el('span', 'sidebar-panel-file');
    head.append(chevronEl, ui.el('span', 'sidebar-panel-title', '大纲'), fileEl);
    const body = ui.el('div', 'sidebar-panel-body');
    el.append(head, body);

    let collapsed = false;
    head.addEventListener('click', () => {
      collapsed = !collapsed;
      el.classList.toggle('sidebar-panel--collapsed', collapsed);
      chevronEl.replaceChildren(ui.icon(collapsed ? ui.icons.chevronRight : ui.icons.chevronDown, 10));
    });

    const render = (state) => {
      const path = state.activeFileId;
      fileEl.textContent = path ? path.split(/[\\/]/).pop() : '';
      body.innerHTML = '';
      if (!path) {
        body.appendChild(ui.el('div', 'sidebar-empty', '还没有打开的文件'));
        return;
      }
      const mediaKind = window.soloStores.rightStore.mediaKind(path);
      if (mediaKind) {
        body.appendChild(ui.el('div', 'sidebar-empty', `${mediaLabels[mediaKind]}文件不提供大纲`));
        return;
      }
      if (state.outlineLoading) {
        const loading = ui.el('div', 'sidebar-empty sidebar-loading');
        loading.append(ui.el('span', 'loading-spinner'), ui.el('span', '', '正在分析大纲…'));
        body.appendChild(loading);
        return;
      }
      if (!state.outline.length) {
        body.appendChild(ui.el('div', 'sidebar-empty', '当前文件无可提取的符号'));
        return;
      }
      state.outline.forEach((item) => {
        const row = ui.el('div', 'outline-row');
        row.dataset.kind = item.kind;
        row.dataset.line = String(item.line);
        row.appendChild(ui.icon(ui.icons[iconByKind[item.kind] || 'dot'], 12));
        row.appendChild(ui.el('span', 'outline-name', item.name));
        if (item.detail) row.appendChild(ui.el('span', 'outline-detail', item.detail));
        row.title = item.doc || item.detail || item.name;
        row.addEventListener('click', () => actions.revealLine(item.line, item.column));
        body.appendChild(row);
      });
    };

    let prev = {};
    store.subscribe((state) => {
      if (state.activeFileId !== prev.activeFileId || state.outline !== prev.outline || state.outlineLoading !== prev.outlineLoading) render(state);
      prev = state;
    });

    return { el };
  };
})();
