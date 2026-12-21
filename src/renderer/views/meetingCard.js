// 会议 / 子会议卡片（.run-card）：头（图标+标题+状态徽标+折叠+查看详情）+ 实时 transcript + 结论 + 操作区
// 卡片一经创建即原地更新（transcript 追加 / 状态切换），保证插话输入框在会议节拍刷新时不丢焦点与草稿
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const statusMeta = {
    open: { text: '讨论中', kind: 'ok' },
    paused: { text: '已暂停', kind: 'warn' },
    ended: { text: '已结束', kind: 'info' },
  };
  const timeText = (ts) => new Date(ts).toTimeString().slice(0, 5);
  const speakerName = (entry) => (entry.role === 'user' ? '我' : entry.role === 'director' ? '产品总监' : entry.speaker || 'Agent');

  // 单条发言：角色名 + 时间 + 文本（用户插话带 --user 右对齐高亮）
  const buildUtterance = (entry) => {
    const row = ui.el('div', `run-utterance${entry.role === 'user' ? ' run-utterance--user' : ''}`);
    row.dataset.utterId = entry.id;
    row.dataset.role = entry.role;
    const meta = ui.el('div', 'run-utterance-meta');
    meta.append(ui.el('span', 'run-speaker', speakerName(entry)), ui.el('span', 'run-time', timeText(entry.ts)));
    row.append(meta, ui.el('div', 'run-text', entry.content));
    return row;
  };

  views.createMeetingCard = ({ actions }) => {
    const el = ui.el('div', 'solo-card run-card');
    let currentId = null;
    let currentStatus = 'open';
    let collapsed = false;

    // —— 头：图标 + 标题 + 状态徽标 + 折叠 / 查看详情 ——
    const head = ui.el('div', 'run-card-head');
    const iconEl = ui.el('span', 'run-card-icon');
    const titleEl = ui.el('span', 'run-card-title solo-card-title');
    const badgeEl = ui.el('span', 'run-badge solo-badge');
    const toggleBtn = ui.el('button', 'run-card-toggle');
    toggleBtn.title = '收起卡片';
    toggleBtn.appendChild(ui.icon(ui.icons.chevronUp, 10));
    toggleBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      collapsed = !collapsed;
      el.classList.toggle('run-card--collapsed', collapsed);
      toggleBtn.title = collapsed ? '展开卡片' : '收起卡片';
      toggleBtn.innerHTML = '';
      toggleBtn.appendChild(ui.icon(collapsed ? ui.icons.chevronDown : ui.icons.chevronUp, 10));
    });
    const detailBtn = ui.el('button', 'run-card-detail', '查看详情');
    detailBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      if (currentId) actions.openSubmeeting(currentId);
    });
    head.append(iconEl, titleEl, badgeEl, toggleBtn, detailBtn);

    // 点标题 / 卡片空白进左列详情态（沿旧卡片单击语义）
    el.addEventListener('click', (event) => {
      if (currentId && (event.target === el || event.target.closest('.run-card-title'))) actions.openSubmeeting(currentId);
    });

    // —— 正文：参与行 + transcript（原地追加）+ 空态 + 尾条 + 结论 ——
    const body = ui.el('div', 'run-card-body');
    const rolesEl = ui.el('div', 'run-card-roles');
    const transcriptEl = ui.el('div', 'run-card-transcript');
    const emptyEl = ui.el('div', 'run-card-empty', '等待发言…');
    const tailEl = ui.el('div', 'run-tail submeeting-tail');
    const conclusionEl = ui.el('div', 'run-card-conclusion');
    body.append(rolesEl, transcriptEl, emptyEl, tailEl, conclusionEl);

    // —— 操作区：暂停/恢复 + 插话（持久输入框，会议节拍刷新不重建） ——
    const actionsEl = ui.el('div', 'run-card-actions');
    const pauseBtn = ui.createButton({
      label: '暂停讨论',
      iconName: 'pause',
      onClick: () => {
        if (!currentId) return;
        if (currentStatus === 'paused') actions.resumeMeeting(currentId);
        else actions.pauseMeeting(currentId);
      },
    });
    pauseBtn.el.classList.add('run-card-action');
    const speakBar = ui.el('div', 'run-card-speakbar');
    const input = ui.el('textarea', 'run-card-input');
    input.rows = 1;
    input.placeholder = '插话…（Enter 发送）';
    const speakBtn = ui.createButton({ label: '插话', kind: 'primary', onClick: () => sendSpeak() });
    speakBtn.el.classList.add('run-card-send');
    function sendSpeak() {
      const content = input.value.trim();
      if (!content || input.disabled || !currentId) return;
      input.value = '';
      actions.speakMeeting(currentId, content);
    }
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendSpeak();
      }
    });
    speakBar.append(input, speakBtn.el);
    actionsEl.append(pauseBtn.el, speakBar);
    el.append(head, body, actionsEl);

    let renderedIds = [];
    let scrollOnAppend = false;

    const update = (submeeting) => {
      const kind = submeeting.kind || 'submeeting';
      const status = statusMeta[submeeting.status] ? submeeting.status : 'open';
      currentId = submeeting.id;
      currentStatus = status;
      el.dataset.submeetingId = submeeting.id;
      el.dataset.kind = kind;
      el.dataset.status = status;
      el.dataset.itemId = submeeting.id;

      iconEl.innerHTML = '';
      iconEl.appendChild(ui.icon(kind === 'meeting' ? ui.icons.users : ui.icons.dot, 12));
      titleEl.textContent = submeeting.title || '会议';
      const meta = statusMeta[status];
      badgeEl.textContent = meta.text;
      badgeEl.className = `run-badge run-badge--${status} solo-badge solo-badge--${meta.kind}`;

      const entries = submeeting.transcript || [];
      // 前缀不变则只追加新发言（输入框与滚动状态保持）；否则整表重建
      const prefixOk = renderedIds.length <= entries.length && renderedIds.every((id, index) => entries[index].id === id);
      if (!prefixOk) {
        transcriptEl.innerHTML = '';
        renderedIds = [];
      }
      const fresh = entries.slice(renderedIds.length);
      fresh.forEach((entry) => {
        transcriptEl.appendChild(buildUtterance(entry));
        renderedIds.push(entry.id);
      });
      if (fresh.length) scrollOnAppend = true;
      transcriptEl.hidden = !entries.length;
      emptyEl.hidden = entries.length > 0;
      if (scrollOnAppend) {
        transcriptEl.scrollTop = transcriptEl.scrollHeight;
        scrollOnAppend = false;
      }

      // 参与角色 + 普通子会议尾条（最近一条发言摘要）
      rolesEl.textContent = `参与：${(submeeting.roles || []).join('、') || '—'}`;
      const last = entries[entries.length - 1];
      tailEl.hidden = kind === 'meeting' || !last;
      if (kind !== 'meeting' && last) tailEl.textContent = `尾条：${speakerName(last)}：${last.content}`;

      const showConclusion = status === 'ended' || !!submeeting.conclusion;
      conclusionEl.hidden = !showConclusion;
      conclusionEl.textContent = `结论：${submeeting.conclusion || '会议已结束'}`;

      const ended = status === 'ended';
      // 已结束收操作区（过程与结论仍可看）；暂停/恢复仅会议卡片带
      actionsEl.hidden = ended;
      pauseBtn.el.hidden = kind !== 'meeting';
      if (kind === 'meeting') {
        const paused = status === 'paused';
        pauseBtn.setLabel(paused ? '恢复讨论' : '暂停讨论');
        pauseBtn.setIcon(paused ? 'play' : 'pause');
        pauseBtn.setKind(paused ? 'primary' : 'default');
      }
      input.disabled = ended;
      speakBtn.setDisabled(ended);
    };

    return { el, update };
  };
})();
