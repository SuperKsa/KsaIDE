// 任务状态行 + 上弹面板：整行左【任务 x/y | 当前任务】右【团队/产出物/终端】分段 TAB，
// 点击分段向上弹出铺满面板，与状态行无缝衔接（非阴影卡片）
// 数据源：团队=GET /api/agents；产出物/终端=GET /api/tasks/:id 的 artifacts/terminals 字段（M3/M5 补端点前恒为 0）
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const roleLabels = { coder: '开发', reviewer: '评审' };
  const statusLabels = { idle: '待命', running: '运行中' };

  const buildRows = (container, rows) => {
    container.innerHTML = '';
    rows.forEach((row) => {
      const rowEl = ui.el('div', 'task-popup-row');
      rowEl.appendChild(ui.el('span', 'task-popup-primary', row.primary));
      rowEl.appendChild(ui.el('span', 'task-popup-secondary', row.secondary));
      rowEl.appendChild(ui.el('span', `task-popup-state task-popup-state--${row.stateKind}`, row.state));
      container.appendChild(rowEl);
    });
  };

  // 空分组的占位行：端点接入前不显示空白面板
  const withEmpty = (rows, hint) =>
    rows.length ? rows : [{ primary: '—', secondary: hint, state: '暂无', stateKind: 'idle' }];

  views.createTaskStatusRow = ({ store, actions, selectors }) => {
    const wrap = ui.el('div', 'task-status-wrap');

    // 上弹面板：三个分组面板共用一个容器，按当前分段切换显示
    const popupEl = ui.el('div', 'task-popup');
    const teamPanel = ui.createPanel({ title: '团队', className: 'task-popup-panel' });
    const artifactsPanel = ui.createPanel({ title: '产出物', className: 'task-popup-panel' });
    const terminalsPanel = ui.createPanel({ title: '终端', className: 'task-popup-panel' });
    popupEl.append(teamPanel.el, artifactsPanel.el, terminalsPanel.el);

    const row = ui.createStatusBar({
      className: 'task-status-row',
      left: '任务 0/0',
      segments: [
        { id: 'team', label: '团队0' },
        { id: 'artifacts', label: '产出物0' },
        { id: 'terminals', label: '终端0' },
      ],
      onSegment: actions.togglePopup,
    });

    wrap.append(popupEl, row.el);

    store.subscribe((state) => {
      const task = selectors.activeTask(state);
      const progress = task ? task.progress : { completed: 0, total: 0 };
      row.setLeft(
        task ? `任务 ${progress.completed}/${progress.total} | 当前任务：${task.title}` : '任务 0/0 | 当前任务：—'
      );

      // 详情只在属于当前任务时计数，避免旧任务详情串到新任务上
      const detail = state.taskDetail && state.taskDetail.id === state.activeTaskId ? state.taskDetail : null;
      const artifacts = (detail && detail.artifacts) || [];
      const terminals = (detail && detail.terminals) || [];

      row.setSegments(
        [
          { id: 'team', label: `团队${state.agents.length}` },
          { id: 'artifacts', label: `产出物${artifacts.length}` },
          { id: 'terminals', label: `终端${terminals.length}` },
        ],
        state.popupTab
      );

      popupEl.classList.toggle('task-popup--visible', !!state.popupTab);
      teamPanel.el.classList.toggle('task-popup-panel--active', state.popupTab === 'team');
      artifactsPanel.el.classList.toggle('task-popup-panel--active', state.popupTab === 'artifacts');
      terminalsPanel.el.classList.toggle('task-popup-panel--active', state.popupTab === 'terminals');

      teamPanel.setTitle(`团队 · ${state.agents.length} 人`);
      artifactsPanel.setTitle(`产出物 · ${artifacts.length} 项`);
      terminalsPanel.setTitle(`终端 · ${terminals.length} 个`);

      buildRows(
        teamPanel.body,
        withEmpty(
          state.agents.map((agent) => ({
            primary: agent.name,
            secondary: roleLabels[agent.role] || agent.role,
            state: statusLabels[agent.status] || agent.status,
            stateKind: agent.status === 'running' ? 'ok' : 'idle',
          })),
          'POST /api/agents 创建团队成员'
        )
      );
      buildRows(
        artifactsPanel.body,
        withEmpty(
          artifacts.map((artifact) => ({
            primary: artifact.name,
            secondary: artifact.path,
            state: '就绪',
            stateKind: 'ok',
          })),
          'M5 接入产出物端点后展示'
        )
      );
      buildRows(
        terminalsPanel.body,
        withEmpty(
          terminals.map((terminal) => ({
            primary: terminal.title,
            secondary: terminal.cwd,
            state: '运行中',
            stateKind: 'ok',
          })),
          'M3 接入终端端点后展示'
        )
      );
    });

    return { el: wrap };
  };
})();
