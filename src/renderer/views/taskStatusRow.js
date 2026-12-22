// 任务状态栏（第 8 轮瘦身）：整条 = 任务看板入口
// 左侧显示当前主卡片进度摘要（活跃优先，否则最近一张）；右侧“任务看板 ›”提示
// 旧的【团队/产出物/终端】分段上弹面板已删除：终端在右列常驻，团队/产出物/文件统计由任务看板详情承接
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const statusText = {
    clarifying: '需求确认中',
    meeting: '会议确认中',
    running: '工作中',
    completed: '已完成',
    cancelled: '已取消',
  };

  views.createTaskStatusRow = ({ store, actions, selectors }) => {
    const el = ui.el('button', 'task-entrybar');
    el.type = 'button';

    const dot = ui.el('span', 'task-entry-dot');
    const left = ui.el('span', 'task-entry-left');
    const labelEl = ui.el('span', 'task-entry-label', '任务 0/0');
    const currentEl = ui.el('span', 'task-entry-current', '暂无进行中的任务');
    left.append(labelEl, currentEl);

    const right = ui.el('span', 'task-entry-right');
    const boardText = ui.el('span', 'task-entry-board', '任务看板');
    const chevron = ui.el('span', 'task-entry-chevron');
    chevron.appendChild(ui.icon(ui.icons.chevronRight, 11));
    right.append(boardText, chevron);

    el.append(dot, left, right);
    el.addEventListener('click', () => actions.openTaskBoard());

    store.subscribe((state) => {
      const mission = selectors.currentMission(state);
      el.classList.toggle('task-entrybar--active', !!mission && ['clarifying', 'meeting', 'running'].includes(mission.status));
      el.classList.toggle('task-entrybar--done', !!mission && mission.status === 'completed');
      if (!mission) {
        labelEl.textContent = '任务 0/0';
        currentEl.textContent = '暂无进行中的任务 · 点击打开任务看板';
        dot.className = 'task-entry-dot';
        return;
      }
      const total = (mission.subtasks || []).length;
      const done = (mission.subtasks || []).filter((item) => item.status === 'done').length;
      labelEl.textContent = total ? `任务 ${done}/${total}` : '需求澄清';
      currentEl.textContent = `${mission.title} · ${statusText[mission.status] || mission.status}`;
      dot.className = `task-entry-dot task-entry-dot--${mission.status}`;
    });

    return { el };
  };
})();
