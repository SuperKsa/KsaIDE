// 任务状态行 + 上弹面板：整行左【任务 x/y | 当前任务】右【团队/产出物/终端】分段 TAB，
// 点击分段向上弹出铺满面板，与状态行无缝衔接（非阴影卡片）
// 数据源（M5 接真）：团队计数=GET /api/agents 主档、TAB 内执行状态=GET /api/tasks/:id/agents
// （agentStarted/Progress/Finished 事件驱动回读）；产出物=GET /api/artifacts?taskId=；
// 终端=GET /api/terminals（开面板时拉取）；底部【启动团队执行】→ runTeam plan 按 agent 轮转子任务
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const roleLabels = { coder: '开发', reviewer: '评审' };
  // agent 执行状态徽标（agentRuntime 单元状态机）：运行中 / 挂起 / 完成 / 停止 / 待命
  const execLabels = { running: '运行中', paused: '挂起', completed: '完成', stopped: '停止', idle: '待命' };
  const execKinds = { running: 'ok', paused: 'warn', completed: 'ok', stopped: 'danger', idle: 'idle' };

  // 行构建：primary/secondary 支持字符串或节点（团队行带进度条、产出物行带图标）
  const buildRows = (container, rows) => {
    container.innerHTML = '';
    rows.forEach((row) => {
      const rowEl = ui.el('div', `task-popup-row${row.className || ''}`);
      const primary = ui.el('span', 'task-popup-primary');
      if (typeof row.primary === 'string') primary.textContent = row.primary;
      else if (row.primary) primary.appendChild(row.primary);
      const secondary = ui.el('span', 'task-popup-secondary');
      if (typeof row.secondary === 'string') secondary.textContent = row.secondary;
      else if (row.secondary) secondary.appendChild(row.secondary);
      rowEl.append(primary, secondary, ui.el('span', `task-popup-state task-popup-state--${row.stateKind}`, row.state));
      if (row.onClick) rowEl.addEventListener('click', row.onClick);
      container.appendChild(rowEl);
    });
  };

  // 空分组的占位行：无数据时不显示空白面板
  const withEmpty = (rows, hint) =>
    rows.length ? rows : [{ primary: '—', secondary: hint, state: '暂无', stateKind: 'idle' }];

  // 团队执行行：名 + 角色 + 进度条 + 状态徽标（百分比随进度条宽度与徽标文本同步）
  const teamRow = (agent) => {
    const fill = ui.el('span', 'team-bar-fill');
    fill.style.width = `${agent.progress || 0}%`;
    const bar = ui.el('span', 'team-bar');
    bar.appendChild(fill);
    const secondary = document.createDocumentFragment();
    secondary.append(bar, ui.el('span', 'team-role', roleLabels[agent.role] || agent.role));
    return {
      className: ' task-popup-row--team',
      primary: agent.name,
      secondary,
      state: `${execLabels[agent.status] || agent.status} ${agent.progress || 0}%`,
      stateKind: execKinds[agent.status] || 'idle',
    };
  };

  views.createTaskStatusRow = ({ store, actions, selectors }) => {
    const wrap = ui.el('div', 'task-status-wrap');

    // 上弹面板：三个分组面板共用一个容器，按当前分段切换显示
    const popupEl = ui.el('div', 'task-popup');
    const teamPanel = ui.createPanel({ title: '团队', className: 'task-popup-panel' });
    const artifactsPanel = ui.createPanel({ title: '产出物', className: 'task-popup-panel' });
    const terminalsPanel = ui.createPanel({ title: '终端', className: 'task-popup-panel' });
    popupEl.append(teamPanel.el, artifactsPanel.el, terminalsPanel.el);

    // 团队 TAB 行区 + 底部动作区（行区与动作区分开容器，刷新行不冲掉按钮）
    const teamRows = ui.el('div', 'team-rows');
    const teamFooter = ui.el('div', 'team-footer');
    const teamActions = ui.el('div', 'team-actions');
    const teamError = ui.el('div', 'team-error');
    const startBtn = ui.createButton({ label: '启动团队执行', kind: 'primary', onClick: actions.startTeam });
    const pauseBtn = ui.createButton({ label: '紧急暂停', onClick: actions.pauseTeam });
    const resumeBtn = ui.createButton({ label: '恢复执行', kind: 'primary', onClick: actions.resumeTeam });
    const stopBtn = ui.createButton({ label: '停止', kind: 'danger', onClick: actions.stopTeam });
    teamActions.append(startBtn.el, pauseBtn.el, resumeBtn.el, stopBtn.el);
    teamFooter.append(teamActions, teamError);
    teamPanel.body.append(teamRows, teamFooter);

    const artifactRows = ui.el('div', 'artifact-rows');
    artifactsPanel.body.appendChild(artifactRows);
    const terminalRows = ui.el('div', 'terminal-rows');
    terminalsPanel.body.appendChild(terminalRows);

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

      row.setSegments(
        [
          { id: 'team', label: `团队${state.agents.length}` },
          { id: 'artifacts', label: `产出物${state.artifacts.length}` },
          { id: 'terminals', label: `终端${state.terminals.length}` },
        ],
        state.popupTab
      );

      popupEl.classList.toggle('task-popup--visible', !!state.popupTab);
      teamPanel.el.classList.toggle('task-popup-panel--active', state.popupTab === 'team');
      artifactsPanel.el.classList.toggle('task-popup-panel--active', state.popupTab === 'artifacts');
      terminalsPanel.el.classList.toggle('task-popup-panel--active', state.popupTab === 'terminals');

      teamPanel.setTitle(`团队 · ${state.agents.length} 人`);
      artifactsPanel.setTitle(`产出物 · ${state.artifacts.length} 项`);
      terminalsPanel.setTitle(`终端 · ${state.terminals.length} 个`);

      // 团队 TAB：执行状态列表（最近一次 runTeam 的单元态并联主档；未启动时主档待命态）
      const team = state.teamState && task && state.teamState.taskId === task.id ? state.teamState : null;
      const execByAgent = {};
      if (team) team.agents.forEach((unit) => { execByAgent[unit.agentId] = unit; });
      buildRows(
        teamRows,
        withEmpty(
          state.agents.map((agent) => {
            const unit = execByAgent[agent.id];
            return teamRow(
              unit
                ? { name: agent.name, role: agent.role, status: unit.status, progress: unit.progress }
                : { name: agent.name, role: agent.role, status: 'idle', progress: 0 }
            );
          }),
          'POST /api/agents 创建团队成员'
        )
      );

      // 底部动作区流转：执行中 → 紧急暂停/停止；挂起 → 恢复/停止；未启动或已收口 → 启动
      const teamStateName = team ? team.state : 'idle';
      const executing = teamStateName === 'running' || teamStateName === 'paused';
      startBtn.el.hidden = executing;
      pauseBtn.el.hidden = teamStateName !== 'running';
      resumeBtn.el.hidden = teamStateName !== 'paused';
      stopBtn.el.hidden = !executing;
      // 子任务与成员齐备才可启动（plan 需要两者；缺子任务时提示见下方占位行）
      startBtn.setDisabled(!state.agents.length || !(task && (state.subtasks[task.id] || []).length));
      teamError.textContent = state.teamError;

      buildRows(
        artifactRows,
        withEmpty(
          state.artifacts.map((artifact) => {
            const title = artifact.title || (artifact.path ? artifact.path.split(/[\\/]/).pop() : artifact.kind);
            const primary = document.createDocumentFragment();
            const icon = ui.icon(ui.icons.file, 10);
            primary.append(icon, ui.el('span', '', title));
            return {
              className: ' task-popup-row--artifact',
              primary,
              secondary: artifact.path || '—',
              state: artifact.kind,
              stateKind: 'ok',
            };
          }),
          '暂无产出物'
        )
      );

      buildRows(
        terminalRows,
        withEmpty(
          state.terminals.map((terminal) => ({
            className: ' task-popup-row--terminal',
            primary: terminal.title,
            secondary: terminal.cwd,
            state: terminal.status === 'running' ? '运行中' : '已退出',
            stateKind: terminal.status === 'running' ? 'ok' : 'idle',
            // 点开即收起面板，跳到右列终端区并高亮（简单实现：切终端 + 一次性高亮动画）
            onClick: () => {
              store.set({ popupTab: null });
              window.soloStores.rightStore.actions.switchTerminal(terminal.id);
              const section = document.querySelector('.terminal-section');
              if (!section) return;
              section.classList.add('terminal-section--flash');
              setTimeout(() => section.classList.remove('terminal-section--flash'), 1200);
            },
          })),
          '暂无终端'
        )
      );
    });

    return { el: wrap };
  };
})();
