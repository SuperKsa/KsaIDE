// 任务看板（右列主视图，TAB 位于编辑器与设置之间）
// 两级：①当前项目全部主卡片列表（状态 + 岗位筛选）②主卡片详情（复用 missionCard 嵌入态）
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const statusFilters = [
    { value: 'all', label: '全部任务' },
    { value: 'active', label: '进行中' },
    { value: 'completed', label: '已完成' },
    { value: 'cancelled', label: '已取消' },
  ];
  // 岗位筛选取实际拆解岗位（与 missionHub 角色模板 code 一致）
  const roleFilters = [
    { value: 'all', label: '全部岗位' },
    { value: 'research', label: '调研' },
    { value: 'design', label: '设计' },
    { value: 'frontend', label: '前端' },
    { value: 'backend', label: '后端' },
    { value: 'modeling', label: '建模' },
    { value: 'algorithm', label: '算法' },
    { value: 'environment', label: '环境' },
  ];
  const statusText = { clarifying: '需求确认中', meeting: '会议中', running: '工作中', completed: '已完成', cancelled: '已取消' };

  const formatTime = (ts) => {
    if (!ts) return '';
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  views.createTaskBoard = ({ store, actions, selectors }) => {
    const el = ui.el('section', 'task-board-view');

    // —— 顶部：标题 + 两组筛选 chips ——
    const header = ui.el('header', 'task-board-header');
    header.appendChild(ui.el('div', 'task-board-title', '任务看板'));
    const filters = ui.el('div', 'task-board-filters');
    const statusGroup = ui.el('div', 'board-filter-group board-filter-group--status');
    const roleGroup = ui.el('div', 'board-filter-group board-filter-group--role');
    filters.append(statusGroup, roleGroup);
    header.appendChild(filters);
    el.appendChild(header);

    const content = ui.el('div', 'task-board-content');
    el.appendChild(content);

    // —— 列表页 ——
    const listEl = ui.el('div', 'board-list');
    const emptyEl = ui.el('div', 'board-empty');
    emptyEl.append(
      ui.el('div', 'board-empty-title', '当前项目暂无主卡片'),
      ui.el('div', 'board-empty-hint', '在左侧对话区直接发送需求，AI 会分步确认需求、开会并安排岗位并行开发')
    );
    const listPage = ui.el('div', 'board-page board-page--list');
    listPage.append(listEl, emptyEl);

    // —— 详情页：返回栏 + missionCard 宿主 ——
    const detailPage = ui.el('div', 'board-page board-page--detail');
    const detailBar = ui.el('div', 'board-detail-bar');
    const backBtn = ui.createButton({ label: '返回看板', iconName: 'chevronRight', onClick: () => actions.backBoardList() });
    backBtn.el.classList.add('board-back-btn');
    const detailTitle = ui.el('span', 'board-detail-title');
    detailBar.append(backBtn.el, detailTitle);
    const detailHost = ui.el('div', 'board-detail-host');
    detailPage.append(detailBar, detailHost);

    content.append(listPage, detailPage);

    let detailWidget = null;
    let detailMissionId = null;

    const renderFilters = (state) => {
      statusGroup.innerHTML = '';
      statusFilters.forEach((filter) => {
        const chip = ui.el('button', `board-chip${state.boardStatusFilter === filter.value ? ' board-chip--active' : ''}`, filter.label);
        chip.type = 'button';
        chip.addEventListener('click', () => actions.setBoardFilter('status', filter.value));
        statusGroup.appendChild(chip);
      });
      roleGroup.innerHTML = '';
      roleFilters.forEach((filter) => {
        const chip = ui.el('button', `board-chip board-chip--role${state.boardRoleFilter === filter.value ? ' board-chip--active' : ''}`, filter.label);
        chip.type = 'button';
        chip.addEventListener('click', () => actions.setBoardFilter('role', filter.value));
        roleGroup.appendChild(chip);
      });
    };

    // 列表摘要行：与左流主卡片同一视觉语言，但只展示概要
    const buildRow = (mission) => {
      const row = ui.el('button', 'board-card-row');
      row.type = 'button';
      row.dataset.mid = mission.id;
      const top = ui.el('div', 'board-card-top');
      top.append(
        ui.el('span', 'mission-role-badge', '总监'),
        ui.el('span', 'board-card-title', mission.title),
        ui.el('span', `mission-status solo-badge solo-badge--${mission.status === 'completed' ? 'info' : mission.status === 'cancelled' ? 'danger' : 'ok'}`,
          statusText[mission.status] || mission.status)
      );
      const brief = ui.el('div', 'board-card-brief');
      brief.textContent = String(mission.brief || '').replace(/[#*>`-]/g, '').slice(0, 120);
      const meta = ui.el('div', 'board-card-meta');
      const doneCount = (mission.subtasks || []).filter((item) => item.status === 'done').length;
      meta.appendChild(ui.el('span', 'board-card-progress', mission.subtasks.length ? `子任务 ${doneCount}/${mission.subtasks.length}` : '需求确认中'));
      (mission.roles || []).slice(0, 6).forEach((role) => {
        meta.appendChild(ui.el('span', 'board-card-role', role.label));
      });
      meta.appendChild(ui.el('span', 'board-card-time', formatTime(mission.updatedAt)));
      row.append(top, brief, meta);
      row.addEventListener('click', () => actions.openMissionInBoard(mission.id));
      return row;
    };

    const renderList = (state) => {
      const missions = selectors.boardMissions(state);
      listEl.innerHTML = '';
      missions.forEach((mission) => listEl.appendChild(buildRow(mission)));
      emptyEl.style.display = missions.length ? 'none' : 'block';
    };

    const renderDetail = (state) => {
      const mission = selectors.boardMission(state);
      const showDetail = !!state.boardMissionId;
      listPage.classList.toggle('board-page--hidden', showDetail);
      detailPage.classList.toggle('board-page--hidden', !showDetail);
      if (!showDetail) {
        detailWidget = null;
        detailMissionId = null;
        return;
      }
      detailTitle.textContent = mission ? mission.title : '主卡片详情';
      if (!mission) return; // 事件回读到达后下一次订阅会渲染
      if (detailMissionId !== mission.id || !detailWidget) {
        detailHost.innerHTML = '';
        detailWidget = views.createMissionCard({ store, actions, selectors, embedded: 'board' });
        detailHost.appendChild(detailWidget.el);
        detailMissionId = mission.id;
      }
      detailWidget.update(mission);
    };

    store.subscribe((state) => {
      renderFilters(state);
      renderList(state);
      renderDetail(state);
    });

    // 首次挂载立即渲染一次
    const initial = store.get();
    renderFilters(initial);
    renderList(initial);
    renderDetail(initial);

    return { el };
  };
})();
