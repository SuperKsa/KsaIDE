// 讨论消息活动流：消息与子会议卡片按时间合流渲染（§6.1 动作行 + 内容块 + 弱边框分隔）
// - agent/director 消息带角色徽标（总监 / agent 名），会话活动条目 badge=core
// - 用户消息右键菜单：撤回 / 编辑重发；撤回后占位"该消息已撤回"并可重编辑
// - 子会议卡片（标题+结论+状态徽标）内嵌过程尾条，点击进入左列详情态
// - M5：审批请求合流进活动流——kind+摘要+【批准】【拒绝】，已决显示结果徽标（批准绿/拒绝红）
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const statusBadges = { open: { text: '进行中', kind: 'info' }, ended: { text: '已结束', kind: 'ok' } };
  // 审批状态徽标：待审批 warn、批准绿（ok）、拒绝红（danger）
  const approvalBadges = {
    pending: { text: '待审批', kind: 'warn' },
    approved: { text: '已批准', kind: 'ok' },
    denied: { text: '已拒绝', kind: 'danger' },
  };
  const timeText = (ts) => new Date(ts).toTimeString().slice(0, 5);

  // 消息头信息：标题 + 角色徽标；会话活动条目按 core 约定拆成 动作行 + 正文
  const messageHead = (message) => {
    if (message.speaker === 'core') {
      const [head, ...rest] = message.content.split(' · ');
      return { title: head, badge: { text: 'core', kind: 'info' }, activityBody: rest.join(' · ') };
    }
    if (message.role === 'director') return { title: '产品总监', badge: { text: '总监', kind: 'ok' } };
    if (message.role === 'agent') return { title: message.speaker || 'Agent', badge: { text: message.speaker || 'agent', kind: 'info' } };
    return { title: '我', badge: null };
  };

  views.createDiscussionStream = ({ store, actions, selectors }) => {
    const el = ui.el('div', 'stream-wrap');
    const emptyHint = ui.el('div', 'stream-empty', '暂无讨论，点击 + 新建');
    const list = ui.createList({
      className: 'message-list',
      onToggle: actions.toggleMessage,
      onSelect: (id) => {
        if (id.startsWith('submeeting')) actions.openSubmeeting(id);
        else actions.selectMessage(id);
      },
    });
    el.append(list.el, emptyHint);

    // 右键菜单（与文件树同款 .solo-menu）：仅用户消息弹出
    let menuEl = null;
    const closeMenu = () => {
      if (menuEl) {
        menuEl.remove();
        menuEl = null;
      }
    };
    document.addEventListener('click', closeMenu);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeMenu();
    });

    // 编辑重发 / 撤回后重编辑：模态改内容，确认即 POST reEdit（原件撤回、内容重发为新消息）
    const openEditModal = (message) => {
      const input = ui.el('textarea', 'msg-edit-input');
      input.rows = 4;
      input.value = message.content;
      const modal = ui.createModal({
        title: message.status === 'withdrawn' ? '重编辑重发' : '编辑重发',
        content: input,
        actions: [{ label: '重发', kind: 'primary', onClick: () => actions.reEditMessage(message.id, input.value) }],
      });
      modal.open();
    };

    const showMenu = (event, message) => {
      closeMenu();
      const entries = [];
      if (message.status === 'sent') entries.push({ label: '撤回', danger: true, run: () => actions.withdrawMessage(message.id) });
      entries.push({ label: '编辑重发', run: () => openEditModal(message) });
      const menu = ui.el('div', 'solo-menu');
      entries.forEach((entry) => {
        const itemEl = ui.el('div', `solo-menu-item${entry.danger ? ' solo-menu-item--danger' : ''}`, entry.label);
        itemEl.addEventListener('click', () => {
          closeMenu();
          entry.run();
        });
        menu.appendChild(itemEl);
      });
      menu.style.left = `${event.clientX}px`;
      menu.style.top = `${event.clientY}px`;
      document.body.appendChild(menu);
      menuEl = menu;
      const rect = menu.getBoundingClientRect();
      if (rect.right > window.innerWidth - 4) menu.style.left = `${window.innerWidth - rect.width - 4}px`;
      if (rect.bottom > window.innerHeight - 4) menu.style.top = `${window.innerHeight - rect.height - 4}px`;
    };

    let currentItems = [];
    let lastDiscussionId = null; // 切换讨论后贴底看最新，未切换时保留原滚动位置
    list.el.addEventListener('contextmenu', (event) => {
      const card = event.target.closest('.solo-card');
      if (!card) return;
      const index = Array.from(list.el.querySelectorAll('.solo-card')).indexOf(card);
      const item = currentItems[index];
      if (!item || item.payloadKind !== 'message' || item.payload.role !== 'user') return;
      event.preventDefault();
      showMenu(event, item.payload);
    });

    // 消息正文：撤回占位 + 重编辑入口，其余按角色渲染（director 多行结构化分配）
    const buildMessageBody = (message, head) => {
      const kind = message.speaker === 'core' ? 'activity' : message.role === 'user' ? 'user' : 'agent';
      const bodyEl = ui.el('div', `msg-body msg-body--${kind}`);
      if (message.status === 'withdrawn') {
        bodyEl.classList.add('msg-body--withdrawn');
        bodyEl.appendChild(ui.el('span', 'msg-withdrawn-text', '该消息已撤回'));
        const redoBtn = ui.el('button', 'msg-reditact', '重编辑');
        redoBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          openEditModal(message);
        });
        bodyEl.appendChild(redoBtn);
        return bodyEl;
      }
      bodyEl.textContent = head.activityBody !== undefined ? head.activityBody : message.content;
      return bodyEl;
    };

    // 子会议卡片正文：结论 + 参与角色 + 过程尾条（详情态看全程）+ 进入提示
    const buildSubmeetingBody = (submeeting) => {
      const bodyEl = ui.el('div', 'msg-body msg-body--submeeting');
      bodyEl.appendChild(ui.el('div', 'submeeting-conclusion', submeeting.conclusion ? `结论：${submeeting.conclusion}` : '结论：尚未收敛'));
      bodyEl.appendChild(ui.el('div', 'submeeting-roles', `参与：${(submeeting.roles || []).join('、') || '—'}`));
      const transcript = submeeting.transcript || [];
      if (transcript.length) {
        const last = transcript[transcript.length - 1];
        const who = last.role === 'user' ? '我' : last.role === 'director' ? '产品总监' : last.speaker || 'Agent';
        bodyEl.appendChild(ui.el('div', 'submeeting-tail', `尾条：${who}：${last.content}`));
      }
      bodyEl.appendChild(ui.el('div', 'submeeting-hint', '点击进入讨论过程，可插话'));
      return bodyEl;
    };

    // 审批卡片正文：kind + payload 摘要 + 待决时【批准】【拒绝】（点击即 POST decide）
    const buildApprovalBody = (approval) => {
      const bodyEl = ui.el('div', 'msg-body msg-body--approval');
      const summary = Object.entries(approval.payload || {})
        .map(([key, value]) => `${key}=${value}`)
        .join(' · ');
      bodyEl.appendChild(ui.el('div', 'approval-summary', `${approval.kind}：${summary || '—'}`));
      if (approval.status === 'pending') {
        const bar = ui.el('div', 'approval-actions');
        const approveBtn = ui.createButton({
          label: '批准',
          kind: 'primary',
          onClick: (event) => {
            event.stopPropagation(); // 只裁决，不触发卡片选中
            actions.decideApproval(approval.id, true);
          },
        });
        const denyBtn = ui.createButton({
          label: '拒绝',
          kind: 'danger',
          onClick: (event) => {
            event.stopPropagation();
            actions.decideApproval(approval.id, false);
          },
        });
        bar.append(approveBtn.el, denyBtn.el);
        bodyEl.appendChild(bar);
      }
      return bodyEl;
    };

    store.subscribe((state) => {
      const messages = selectors.currentMessages(state);
      const submeetings = selectors.currentSubmeetings(state);
      const stream = [
        ...messages.map((message) => ({ ts: message.ts, payloadKind: 'message', payload: message })),
        ...submeetings.map((submeeting) => ({ ts: submeeting.createdAt, payloadKind: 'submeeting', payload: submeeting })),
        ...state.approvals.map((approval) => ({ ts: approval.ts, payloadKind: 'approval', payload: approval })),
      ].sort((a, b) => a.ts - b.ts); // 消息 / 子会议 / 审批卡片按时间合流

      currentItems = stream.map((entry) => {
        if (entry.payloadKind === 'approval') {
          const approval = entry.payload;
          return {
            payloadKind: 'approval',
            payload: approval,
            id: approval.id,
            title: `审批 · ${approval.kind}`,
            badge: approvalBadges[approval.status],
            metaText: timeText(approval.ts),
            collapsed: state.collapsedMessageIds.includes(approval.id),
            selected: state.selectedMessageId === approval.id,
            body: () => buildApprovalBody(approval),
          };
        }
        if (entry.payloadKind === 'submeeting') {
          const submeeting = entry.payload;
          return {
            payloadKind: 'submeeting',
            payload: submeeting,
            id: submeeting.id,
            title: `子会议：${submeeting.title}`,
            badge: statusBadges[submeeting.status],
            metaText: timeText(submeeting.createdAt),
            collapsed: state.collapsedMessageIds.includes(submeeting.id),
            selected: state.selectedMessageId === submeeting.id,
            body: () => buildSubmeetingBody(submeeting),
          };
        }
        const message = entry.payload;
        const head = messageHead(message);
        const withdrawn = message.status === 'withdrawn';
        return {
          payloadKind: 'message',
          payload: message,
          id: message.id,
          title: head.title,
          badge: withdrawn ? { text: '已撤回', kind: 'warn' } : head.badge,
          metaText: timeText(message.ts),
          collapsed: state.collapsedMessageIds.includes(message.id),
          selected: state.selectedMessageId === message.id,
          body: () => buildMessageBody(message, head),
        };
      });

      // 重渲染保持滚动位置：切换讨论（或贴底）→ 贴新底，否则停在原处
      // 挂 rAF 是因为详情态让位/复位发生在本订阅之后，等样式落定再算高度
      const viewport = list.el;
      const switched = state.activeDiscussionId !== lastDiscussionId;
      lastDiscussionId = state.activeDiscussionId;
      const atBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 24;
      const keepScroll = viewport.scrollTop;
      list.setItems(currentItems);
      // 卡片挂数据 id（探针与右键菜单按实体定位，不依赖 DOM 顺序）
      Array.from(viewport.querySelectorAll('.solo-card')).forEach((card, index) => {
        card.dataset.itemId = currentItems[index].id;
      });
      requestAnimationFrame(() => {
        viewport.scrollTop = switched || atBottom ? viewport.scrollHeight : keepScroll;
      });

      const empty = currentItems.length === 0;
      el.classList.toggle('stream-wrap--empty', empty);
      emptyHint.textContent = state.discussions.length ? '暂无消息，发送第一条' : '暂无讨论，点击 + 新建';
    });

    return { el };
  };
})();
