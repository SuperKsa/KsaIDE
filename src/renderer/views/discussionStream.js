// 讨论消息活动流（Trae 风格）：消息 / 步骤组 / 审批 / 会议卡片按时间合流，高密度暗色
// - 用户消息：右对齐气泡 .msg-user-bubble（悬停操作 + 右键菜单：撤回 / 编辑重发；撤回占位可重编辑）
// - AI / 总监 / agent：左对齐 .ai-block（.ai-head 角色图标+角色名+时间，.ai-body 正文）
// - 执行步骤（speaker==='core' 且 meta.stepKind）：.step-row[data-step-kind] + 连续步骤折叠分组
// - 旧会话活动消息（core 无 meta）：muted 活动行 .activity-row
// - 审批卡片 .approval-card；子会议 / 会议卡片走 views.createMeetingCard（.run-card）
// - 卡片按实体 id 复用并原地更新：会议节拍刷新不丢输入焦点；切换讨论贴底、阅读中保持位置
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const stepIconByKind = { think: 'sparkle', search: 'search', edit: 'edit', command: 'terminal', verify: 'check' };
  const stepLabelByKind = { think: '思考', search: '检索', edit: '编辑', command: '命令', verify: '自检' };
  const approvalBadges = {
    pending: { text: '待审批', kind: 'warn' },
    approved: { text: '已批准', kind: 'ok' },
    denied: { text: '已拒绝', kind: 'danger' },
  };
  const timeText = (ts) => new Date(ts).toTimeString().slice(0, 5);
  // 步骤消息判定：agentRuntime 落盘的 core 消息带 meta.stepKind
  const isStepMessage = (message) => message.speaker === 'core' && !!(message.meta && message.meta.stepKind);

  views.createDiscussionStream = ({ store, actions, selectors }) => {
    const el = ui.el('div', 'stream-wrap');
    const emptyHint = ui.el('div', 'stream-empty', '暂无讨论，点击 + 新建');
    const listEl = ui.el('div', 'solo-list message-list');
    el.append(listEl, emptyHint);

    // 步骤分组折叠态：按组首消息 id 记忆（重渲染后保留）
    const collapsedGroups = new Set();
    // 卡片注册表：key → { kind, el, payload, widget?, fingerprint? }
    const cards = new Map();
    let lastDiscussionId = null;

    // —— 右键菜单（与文件树同款 .solo-menu）：仅用户消息弹出 ——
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

    listEl.addEventListener('contextmenu', (event) => {
      const card = event.target.closest('.msg-card--user');
      if (!card) return;
      const entry = cards.get(card.dataset.itemId);
      if (!entry || entry.kind !== 'message' || entry.payload.role !== 'user') return;
      if (entry.payload.meta && entry.payload.meta.imported) return; // 外部会话数据导入的消息不提供撤回/重编辑
      event.preventDefault();
      showMenu(event, entry.payload);
    });

    // 步骤相关交互（事件委托）：组头折叠整组；步骤行展开完整 detail
    listEl.addEventListener('click', (event) => {
      const groupHead = event.target.closest('.step-group-head');
      if (groupHead) {
        const groupEl = groupHead.closest('.step-group');
        const key = groupEl.dataset.groupKey;
        const next = !collapsedGroups.has(key);
        if (next) collapsedGroups.add(key);
        else collapsedGroups.delete(key);
        groupEl.classList.toggle('step-group--collapsed', next);
        const chevronEl = groupHead.querySelector('.step-group-chevron');
        chevronEl.innerHTML = '';
        chevronEl.appendChild(ui.icon(next ? ui.icons.chevronRight : ui.icons.chevronDown, 10));
        return;
      }
      const row = event.target.closest('.step-row');
      if (row) {
        const expanded = row.classList.toggle('step-row--expanded');
        row.dataset.expanded = expanded ? '1' : '0';
      }
    });

    // —— 各类型卡片构建 ——
    const buildUserCard = (message) => {
      const card = ui.el('div', 'solo-card msg-card msg-card--user');
      card.dataset.itemId = message.id;
      card.dataset.role = 'user';
      const wrap = ui.el('div', 'msg-user');
      const bubble = ui.el('div', 'msg-user-bubble msg-body');
      if (message.status === 'withdrawn') {
        bubble.classList.add('msg-body--withdrawn');
        bubble.appendChild(ui.el('span', 'msg-withdrawn-text', '该消息已撤回'));
        const redoBtn = ui.el('button', 'msg-reditact', '重编辑');
        redoBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          openEditModal(message);
        });
        bubble.appendChild(redoBtn);
        wrap.appendChild(bubble);
      } else {
        bubble.textContent = message.content;
        // 外部会话数据导入的消息只读展示：不挂撤回/编辑重发操作
        if (!(message.meta && message.meta.imported)) {
          const ops = ui.el('div', 'msg-user-actions');
          const withdrawBtn = ui.el('button', 'msg-op', '撤回');
          withdrawBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            actions.withdrawMessage(message.id);
          });
          const editBtn = ui.el('button', 'msg-op', '编辑重发');
          editBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            openEditModal(message);
          });
          ops.append(withdrawBtn, editBtn);
          wrap.append(ops);
        }
        wrap.append(bubble);
      }
      card.appendChild(wrap);
      return card;
    };

    // AI / 总监 ：左对齐无大卡片边框；director 结构化分配逐行排版（【段】加粗）
    const buildAiCard = (message) => {
      const isDirector = message.role === 'director';
      const card = ui.el('div', 'solo-card ai-card');
      card.dataset.itemId = message.id;
      card.dataset.role = message.role || 'agent';
      const head = ui.el('div', 'ai-head');
      const avatar = ui.el('span', `ai-avatar ai-avatar--${isDirector ? 'director' : 'agent'}`);
      avatar.appendChild(ui.icon(isDirector ? ui.icons.sparkle : ui.icons.terminal, 10));
      head.append(avatar, ui.el('span', 'ai-name', isDirector ? '产品总监' : message.speaker || 'TRAE'));
      head.appendChild(ui.el('span', 'ai-time', timeText(message.ts)));
      const body = ui.el('div', 'ai-body');
      if (isDirector) {
        String(message.content || '').split('\n').forEach((line) => {
          body.appendChild(ui.el('div', /^【.+】/.test(line) ? 'ai-seg-title' : 'ai-seg-line', line || ' '));
        });
      } else {
        body.textContent = message.content;
      }
      card.append(head, body);
      return card;
    };

    // 旧会话活动消息（core 无 meta）：muted 活动行，拆「动作 · 详情」
    const buildActivityCard = (message) => {
      const card = ui.el('div', 'solo-card activity-card');
      card.dataset.itemId = message.id;
      const [head, ...rest] = String(message.content || '').split(' · ');
      const row = ui.el('div', 'activity-row');
      row.append(
        ui.el('span', 'activity-dot'),
        ui.el('span', 'activity-title', head),
        ui.el('span', 'activity-detail', rest.join(' · ')),
        ui.el('span', 'activity-time', timeText(message.ts))
      );
      card.appendChild(row);
      return card;
    };

    // 连续步骤折叠组：组头「已执行 N 个步骤」+ 每条 .step-row[data-step-kind]
    const buildStepGroup = (block) => {
      const groupEl = ui.el('div', 'step-group');
      groupEl.dataset.groupKey = block.key;
      const collapsed = collapsedGroups.has(block.key);
      groupEl.classList.toggle('step-group--collapsed', collapsed);
      const head = ui.el('button', 'step-group-head');
      const chevronEl = ui.el('span', 'step-group-chevron');
      chevronEl.appendChild(ui.icon(collapsed ? ui.icons.chevronRight : ui.icons.chevronDown, 10));
      head.append(
        ui.icon(ui.icons.sparkle, 11),
        ui.el('span', 'step-group-title', `已执行 ${block.messages.length} 个步骤`),
        chevronEl
      );
      const body = ui.el('div', 'step-group-body');
      block.messages.forEach((message) => {
        const kind = message.meta.stepKind;
        const [title, ...rest] = String(message.content || '').split(' · ');
        const detail = rest.join(' · ');
        const row = ui.el('div', `step-row step-row--${kind}`);
        row.dataset.stepKind = kind;
        row.dataset.stepId = message.id;
        row.dataset.expanded = '0';
        row.title = `${stepLabelByKind[kind] || kind}：${title}（点击展开 detail）`;
        const iconWrap = ui.el('span', 'step-icon');
        iconWrap.appendChild(ui.icon(ui.icons[stepIconByKind[kind] || 'dot'], 12));
        const main = ui.el('div', 'step-main');
        const line = ui.el('div', 'step-line');
        line.append(ui.el('span', 'step-title', title), ui.el('span', 'step-detail-summary', detail));
        main.append(line, ui.el('div', 'step-detail', detail || title));
        const dot = ui.el('span', 'step-status-dot');
        dot.title = message.meta.status === 'done' ? '已完成' : '执行中';
        row.append(iconWrap, main, dot);
        body.appendChild(row);
      });
      groupEl.append(head, body);
      return groupEl;
    };

    // 审批卡片：kind + payload 摘要 + 待决时【批准】【拒绝】
    const buildApprovalCard = (approval) => {
      const badge = approvalBadges[approval.status] || approvalBadges.pending;
      const card = ui.el('div', 'solo-card approval-card');
      card.dataset.itemId = approval.id;
      const head = ui.el('div', 'approval-head');
      const iconWrap = ui.el('span', 'approval-icon');
      iconWrap.appendChild(ui.icon(ui.icons.check, 11));
      head.append(
        iconWrap,
        ui.el('span', 'approval-title', `审批 · ${approval.kind}`),
        ui.el('span', `solo-badge solo-badge--${badge.kind}`, badge.text),
        ui.el('span', 'approval-time', timeText(approval.ts))
      );
      const body = ui.el('div', 'approval-body msg-body--approval');
      const summary = Object.entries(approval.payload || {})
        .map(([key, value]) => `${key}=${value}`)
        .join(' · ');
      body.appendChild(ui.el('div', 'approval-summary', summary || '—'));
      if (approval.status === 'pending') {
        const bar = ui.el('div', 'approval-actions');
        const approveBtn = ui.createButton({
          label: '批准',
          kind: 'primary',
          onClick: (event) => {
            event.stopPropagation();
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
        body.appendChild(bar);
      }
      card.append(head, body);
      return card;
    };

    // 单块与注册表对齐：未变复用；变化则更新（子会议原地 update、其余替换节点）
    const reconcileBlock = (block) => {
      const key = block.key;
      let entry = cards.get(key);
      if (block.type === 'steps') {
        const fingerprint = block.messages.map((m) => `${m.id}:${m.content}`).join('|');
        if (!entry || entry.kind !== 'steps') {
          entry = { kind: 'steps', key, el: buildStepGroup(block), fingerprint };
          cards.set(key, entry);
        } else if (entry.fingerprint !== fingerprint) {
          const nextEl = buildStepGroup(block);
          entry.el.className = nextEl.className;
          entry.el.innerHTML = '';
          while (nextEl.firstChild) entry.el.appendChild(nextEl.firstChild);
          entry.fingerprint = fingerprint;
        }
        return entry;
      }
      if (block.type === 'submeeting') {
        if (!entry || entry.kind !== 'submeeting') {
          const widget = views.createMeetingCard({ actions });
          entry = { kind: 'submeeting', key, el: widget.el, widget };
          cards.set(key, entry);
        }
        entry.widget.update(block.payload);
        return entry;
      }
      const payload = block.payload;
      const fingerprint =
        block.type === 'approval'
          ? JSON.stringify([payload.status, payload.kind, payload.payload])
          : JSON.stringify([payload.role, payload.speaker, payload.content, payload.status, payload.meta && payload.meta.stepKind]);
      if (entry && entry.kind === block.type && entry.fingerprint === fingerprint) return entry;
      let nextEl;
      if (block.type === 'approval') nextEl = buildApprovalCard(payload);
      else if (payload.role === 'user') nextEl = buildUserCard(payload);
      else if (payload.speaker === 'core') nextEl = buildActivityCard(payload);
      else nextEl = buildAiCard(payload);
      if (entry) entry.el.replaceWith(nextEl);
      entry = { kind: block.type, key, el: nextEl, payload, fingerprint };
      cards.set(key, entry);
      return entry;
    };

    store.subscribe((state) => {
      const messages = selectors.currentMessages(state);
      const submeetings = selectors.currentSubmeetings(state);
      const stream = [
        ...messages.map((message) => ({ ts: message.ts, kind: 'message', payload: message })),
        ...submeetings.map((submeeting) => ({ ts: submeeting.createdAt, kind: 'submeeting', payload: submeeting })),
        ...state.approvals.map((approval) => ({ ts: approval.ts, kind: 'approval', payload: approval })),
      ].sort((a, b) => a.ts - b.ts);

      // 连续步骤消息合并成组，其余各成一条
      const blocks = [];
      stream.forEach((item) => {
        const stepLike = item.kind === 'message' && isStepMessage(item.payload);
        const lastBlock = blocks[blocks.length - 1];
        if (stepLike && lastBlock && lastBlock.type === 'steps') {
          lastBlock.messages.push(item.payload);
        } else if (stepLike) {
          blocks.push({ type: 'steps', key: item.payload.id, messages: [item.payload] });
        } else {
          blocks.push({ type: item.kind, key: item.payload.id, payload: item.payload });
        }
      });

      // 滚动位置在 DOM 更新前采样：切换讨论 / 贴底 → 跟新底，否则保持阅读位置
      const switched = state.activeDiscussionId !== lastDiscussionId;
      lastDiscussionId = state.activeDiscussionId;
      const atBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 32;
      const keepScroll = listEl.scrollTop;

      const desired = blocks.map((block) => reconcileBlock(block));
      const desiredKeys = new Set(desired.map((entry) => entry.key));
      cards.forEach((entry, key) => {
        if (desiredKeys.has(key)) return;
        if (entry.el && entry.el.parentNode) entry.el.remove();
        cards.delete(key);
      });
      desired.forEach((entry, index) => {
        const current = listEl.children[index];
        if (current !== entry.el) listEl.insertBefore(entry.el, current || null);
      });
      while (listEl.children.length > desired.length) listEl.lastElementChild.remove();

      requestAnimationFrame(() => {
        listEl.scrollTop = switched || atBottom ? listEl.scrollHeight : keepScroll;
      });

      const empty = desired.length === 0;
      el.classList.toggle('stream-wrap--empty', empty);
      emptyHint.textContent = state.discussions.length ? '暂无消息，发送第一条' : '暂无讨论，点击 + 新建';
    });

    return { el };
  };
})();
