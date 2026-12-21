// 时间线面板：展示当前文件的快照列表（新→旧），点击行切到该快照内容（仅替换编辑器模型，不落盘）
// 用 .sidebar-panel[data-panel="timeline"] 结构，标题右侧显示当前文件名，可折叠
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  // source → 徽标文案（表驱动；未知来源按用户保存兜底）
  const sourceLabels = { ai: 'AI 修改', user: '用户保存' };
  const mediaLabels = { image: '图片', video: '视频', audio: '音频' };

  const formatTime = (ts) =>
    new Date(ts).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const formatSize = (bytes) => (bytes >= 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${bytes}B`);

  views.createTimelinePanel = ({ store, actions }) => {
    const el = ui.el('section', 'sidebar-panel');
    el.dataset.panel = 'timeline';
    const head = ui.el('div', 'sidebar-panel-head');
    const chevronEl = ui.el('span', 'sidebar-panel-chevron');
    chevronEl.appendChild(ui.icon(ui.icons.chevronDown, 10));
    const fileEl = ui.el('span', 'sidebar-panel-file');
    head.append(chevronEl, ui.el('span', 'sidebar-panel-title', '时间线'), fileEl);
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
        body.appendChild(ui.el('div', 'sidebar-empty', `${mediaLabels[mediaKind]}文件不记录保存点`));
        return;
      }
      if (!state.timeline.length) {
        body.appendChild(ui.el('div', 'sidebar-empty', '还没有保存点'));
        return;
      }
      state.timeline.forEach((item) => {
        const row = ui.el('div', `timeline-row${item.id === state.previewSnapshotId ? ' timeline-row--active' : ''}`);
        row.dataset.snapshotId = item.id;
        row.dataset.source = item.source;
        row.title = item.preview || '';
        row.appendChild(ui.el('span', 'timeline-time', formatTime(item.ts)));
        row.appendChild(ui.el('span', `timeline-badge timeline-badge--${item.source}`, sourceLabels[item.source] || '用户保存'));
        row.appendChild(ui.el('span', 'timeline-size', formatSize(item.size)));
        row.addEventListener('click', () => actions.previewSnapshot(item.id));
        body.appendChild(row);
      });
    };

    let prev = {};
    store.subscribe((state) => {
      if (
        state.activeFileId !== prev.activeFileId ||
        state.timeline !== prev.timeline ||
        state.previewSnapshotId !== prev.previewSnapshotId
      ) {
        render(state);
      }
      prev = state;
    });

    return { el };
  };
})();
