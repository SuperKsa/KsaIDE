// 讨论消息活动流（Trae 风格）：消息 / 步骤组 / 审批 / 会议卡片按时间合流，高密度暗色
// - 用户消息：右对齐气泡（导入消息不提供撤回/编辑重发）
// - AI / 总监：Markdown 渲染（ui.markdown，不解析原始 HTML）
// - 系统通知 / 内部思考：折叠占位，点击展开原文（同样 Markdown 渲染）
// - 执行步骤：连续步骤折叠分组；带 rawText 的步骤展开时懒渲染原文
// - 选中文字：浮动【添加到对话】按钮，点击进入发送框引用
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
  const isStepMessage = (message) => message.speaker === 'core' && !!(message.meta && message.meta.stepKind);

  views.createDiscussionStream = ({ store, actions, selectors }) => {
    const el = ui.el('div', 'stream-wrap');
    // 空态引导：无消息时按「无项目 / 无 Trae 环境 / 普通空讨论」给不同说明
    const emptyEl = ui.el('div', 'stream-empty');
    const emptyTitleEl = ui.el('div', 'stream-empty-title');
    const emptyHintEl = ui.el('div', 'stream-empty-hint');
    const traeRetryBtn = ui.createButton({ label: '重新检测 Trae', onClick: () => actions.refreshTraeStatus() });
    emptyEl.append(emptyTitleEl, emptyHintEl, traeRetryBtn.el);
    const listEl = ui.el('div', 'solo-list message-list');
    el.append(listEl, emptyEl);

    const collapsedGroups = new Set();
    const cards = new Map();
    const rawStore = new Map(); // messageId → 折叠原文（步骤/系统通知展开时懒渲染）
    let lastDiscussionId = null;

    // —— 右键菜单：用户消息（导入消息只读）——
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

    const showMessageMenu = (event, message) => {
      const entries = [];
      if (message.status === 'sent') entries.push({ label: '撤回', danger: true, onClick: () => actions.withdrawMessage(message.id) });
      entries.push({ label: '编辑重发', onClick: () => openEditModal(message) });
      ui.showContextMenu({ x: event.clientX, y: event.clientY, items: entries });
    };

    listEl.addEventListener('contextmenu', (event) => {
      const card = event.target.closest('.msg-card--user');
      if (!card) return;
      const entry = cards.get(card.dataset.itemId);
      if (!entry || entry.kind !== 'message' || entry.payload.role !== 'user') return;
      if (entry.payload.meta && entry.payload.meta.imported) return; // 外部会话数据导入的消息不提供撤回/重编辑
      event.preventDefault();
      showMessageMenu(event, entry.payload);
    });

    // —— 步骤组交互：组头折叠整组；步骤行展开完整 detail（带 rawText 的懒渲染）——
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
        if (expanded && row.dataset.hasRaw === '1' && row.dataset.rendered !== '1') {
          const detail = row.querySelector('.step-detail');
          if (detail) detail.replaceChildren(ui.markdown.render(rawStore.get(row.dataset.stepId) || ''));
          row.dataset.rendered = '1';
        }
      }
    });

    // —— 选中文字浮动按钮【添加到对话】——
    const floatEl = ui.el('div', 'selection-float');
    const floatBtn = ui.el('button', 'selection-float-btn', '添加到对话');
    floatEl.appendChild(floatBtn);
    floatEl.style.display = 'none';
    document.body.appendChild(floatEl);
    let floatPayload = '';

    const hideFloat = () => {
      floatEl.style.display = 'none';
      floatPayload = '';
    };
    const showFloatForSelection = () => {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount) { hideFloat(); return; }
      const text = selection.toString();
      if (!text.trim()) { hideFloat(); return; }
      const range = selection.getRangeAt(0);
      const anchor = range.commonAncestorContainer;
      const anchorEl = anchor.nodeType === 1 ? anchor : anchor.parentElement;
      if (!anchorEl || !listEl.contains(anchorEl)) { hideFloat(); return; }
      const rect = range.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) { hideFloat(); return; }
      floatPayload = text;
      floatEl.style.display = 'flex';
      const floatRect = floatEl.getBoundingClientRect();
      let left = rect.left + rect.width / 2 - floatRect.width / 2;
      left = Math.max(6, Math.min(left, window.innerWidth - floatRect.width - 6));
      let top = rect.bottom + 6;
      if (top + floatRect.height > window.innerHeight - 6) top = Math.max(6, rect.top - floatRect.height - 6);
      floatEl.style.left = `${left}px`;
      floatEl.style.top = `${top}px`;
    };
    listEl.addEventListener('mouseup', () => setTimeout(showFloatForSelection, 0));
    listEl.addEventListener('scroll', hideFloat);
    document.addEventListener('mousedown', (event) => {
      if (!floatEl.contains(event.target)) hideFloat();
    });
    floatBtn.addEventListener('mousedown', (event) => event.preventDefault()); // 保持选区不丢
    floatBtn.addEventListener('click', () => {
      if (floatPayload.trim()) actions.addToComposer('quote', { text: floatPayload, source: '对话' });
      hideFloat();
      const selection = window.getSelection();
      if (selection) selection.removeAllRanges();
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

    // 系统通知行：折叠占位，点击展开自动注入的原文（Markdown 渲染）
    const buildNoticeCard = (message) => {
      const card = ui.el('div', 'solo-card ai-card ai-card--notice');
      card.dataset.itemId = message.id;
      const head = ui.el('div', 'notice-head');
      head.append(
        ui.icon(ui.icons.clock, 11),
        ui.el('span', 'notice-title', '系统通知'),
        ui.el('span', 'ai-time', timeText(message.ts))
      );
      const body = ui.el('div', 'notice-body');
      body.appendChild(ui.el('div', 'notice-summary', message.content));
      const rawEl = ui.el('div', 'notice-raw');
      rawEl.hidden = true;
      body.appendChild(rawEl);
      card.append(head, body);
      let rendered = false;
      let expanded = false;
      card.addEventListener('click', (event) => {
        if (event.target.closest('a')) return;
        expanded = !expanded;
        card.classList.toggle('ai-card--expanded', expanded);
        if (expanded && !rendered) {
          rawEl.replaceChildren(ui.markdown.render(message.meta.rawText || ''));
          rendered = true;
        }
        rawEl.hidden = !expanded;
      });
      return card;
    };

    // AI / 总监：Markdown 渲染
    const buildAiCard = (message) => {
      if (message.meta && message.meta.kind === 'systemReminder') return buildNoticeCard(message);
      const isDirector = message.role === 'director';
      const card = ui.el('div', 'solo-card ai-card');
      card.dataset.itemId = message.id;
      card.dataset.role = message.role || 'agent';
      const head = ui.el('div', 'ai-head');
      const avatar = ui.el('span', `ai-avatar ai-avatar--${isDirector ? 'director' : 'agent'}`);
      avatar.appendChild(ui.icon(isDirector ? ui.icons.sparkle : ui.icons.terminal, 10));
      head.append(avatar, ui.el('span', 'ai-name', isDirector ? '产品总监' : message.speaker || 'TRAE'));
      head.appendChild(ui.el('span', 'ai-time', timeText(message.ts)));
      const body = ui.el('div', 'ai-body md-host');
      body.appendChild(ui.markdown.render(message.content || ''));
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
        const hasRaw = typeof message.meta.rawText === 'string' && message.meta.rawText.length > 0;
        if (hasRaw) rawStore.set(message.id, message.meta.rawText);
        const row = ui.el('div', `step-row step-row--${kind}`);
        row.dataset.stepKind = kind;
        row.dataset.stepId = message.id;
        row.dataset.expanded = '0';
        row.dataset.hasRaw = hasRaw ? '1' : '0';
        row.title = `${stepLabelByKind[kind] || kind}：${title}（点击展开 detail）`;
        const iconWrap = ui.el('span', 'step-icon');
        iconWrap.appendChild(ui.icon(ui.icons[stepIconByKind[kind] || 'dot'], 12));
        const main = ui.el('div', 'step-main');
        const line = ui.el('div', 'step-line');
        line.append(ui.el('span', 'step-title', title), ui.el('span', 'step-detail-summary', detail));
        const detailEl = ui.el('div', 'step-detail');
        if (!hasRaw) detailEl.textContent = detail || title;
        main.append(line, detailEl);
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
        const fingerprint = block.messages.map((m) => `${m.id}:${m.content.length}`).join('|');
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
      if (block.type === 'mission') {
        // 主卡片：widget 持久复用，每次流刷新都 update（内部节点增量更新，保输入/展开态）
        if (!entry || entry.kind !== 'mission') {
          const widget = views.createMissionCard({ store, actions, selectors });
          entry = { kind: 'mission', key, el: widget.el, widget };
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
      else if (payload.meta && payload.meta.kind === 'systemReminder') nextEl = buildAiCard(payload);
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
      // 主卡片只进当前讨论的流；anchorTs 让它排在最近一条相关用户指令之后（新指令到达即重锚到最新对话下）
      const missions = state.missions.filter((mission) => mission.discussionId === state.activeDiscussionId);
      const stream = [
        ...messages.map((message) => ({ ts: message.ts, kind: 'message', payload: message })),
        ...submeetings.map((submeeting) => ({ ts: submeeting.createdAt, kind: 'submeeting', payload: submeeting })),
        ...state.approvals.map((approval) => ({ ts: approval.ts, kind: 'approval', payload: approval })),
        ...missions.map((mission) => ({ ts: mission.anchorTs || mission.updatedAt, kind: 'mission', payload: mission })),
      ].sort((a, b) => a.ts - b.ts);

      // 连续步骤消息合并成组（与主列原文文本块交替），其余各成一条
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
        rawStore.delete(key);
      });
      desired.forEach((entry, index) => {
        const current = listEl.children[index];
        if (current !== entry.el) listEl.insertBefore(entry.el, current || null);
      });
      while (listEl.children.length > desired.length) listEl.lastElementChild.remove();

      requestAnimationFrame(() => {
        listEl.scrollTop = switched || atBottom ? listEl.scrollHeight : keepScroll;
      });

      const empty = desired.length === 0 && !state.messagesLoading && !state.discussionsLoading;
      el.classList.toggle('stream-wrap--empty', empty);
      const noTrae = !!(state.traeStatus && state.traeStatus.available === false);
      if (!state.activeProjectId) {
        emptyTitleEl.textContent = '未打开项目';
        emptyHintEl.textContent = '点击标题栏左上角 + 打开文件夹或连接远程主机';
        traeRetryBtn.el.hidden = true;
      } else if (noTrae) {
        emptyTitleEl.textContent = '未检测到 Trae 环境';
        emptyHintEl.textContent = '本机没有可读取的 Trae 数据库，暂时无法导入 Trae 会话。安装并启动 Trae CN 后点【重新检测】，或直接在下方发送第一条消息。';
        traeRetryBtn.el.hidden = false;
      } else {
        emptyTitleEl.textContent = '暂无消息';
        emptyHintEl.textContent = '在下方输入框发送第一条消息开始讨论';
        traeRetryBtn.el.hidden = true;
      }
    });

    return { el };
  };
})();
