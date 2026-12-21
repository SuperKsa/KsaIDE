// 子会议详情态（左列内预览区，带返回）：讨论过程全程可见 + 插话框（输入即 speak）+ 收敛
// 对应原话"点击子会议后在左侧预览区可以看到讨论过程，子会议也可以让用户插话"
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const timeText = (ts) => new Date(ts).toTimeString().slice(0, 5);
  const statusMeta = {
    open: { text: '进行中', kind: 'info' },
    paused: { text: '已暂停', kind: 'warn' },
    ended: { text: '已结束', kind: 'ok' },
  };
  const roleLabel = (entry) => (entry.role === 'user' ? '我' : entry.role === 'director' ? '产品总监' : entry.speaker || 'Agent');
  const roleBadge = (entry) => {
    if (entry.role === 'director') return { text: '总监', kind: 'ok' };
    if (entry.role === 'agent') return { text: entry.speaker || 'agent', kind: 'info' };
    return null;
  };

  views.createSubmeetingDetail = ({ store, actions, selectors }) => {
    const el = ui.el('div', 'discussion-detail');

    const header = ui.el('div', 'detail-header');
    const backBtn = ui.createButton({ label: '返回', title: '返回消息流', onClick: actions.closeSubmeeting });
    const titleEl = ui.el('span', 'detail-title');
    const badgeEl = ui.el('span', 'solo-badge solo-badge--info', '进行中');
    const concludeBtn = ui.createButton({
      label: '收敛',
      title: '产出结论并结束子会议',
      onClick: () => {
        const area = ui.el('textarea', 'msg-edit-input');
        area.rows = 4;
        area.placeholder = '收敛结论…';
        const modal = ui.createModal({
          title: '子会议收敛',
          content: area,
          actions: [{ label: '收敛', kind: 'primary', onClick: () => actions.concludeSubmeeting(area.value) }],
        });
        modal.open();
      },
    });
    header.append(backBtn.el, titleEl, badgeEl, concludeBtn.el);

    const transcript = ui.el('div', 'detail-transcript');

    const input = ui.el('textarea', 'detail-input');
    input.rows = 2;
    input.placeholder = '插话…（Enter 发送，Shift+Enter 换行）';
    const speakBtn = ui.createButton({
      label: '插话',
      kind: 'primary',
      onClick: () => {
        actions.speakSubmeeting(input.value);
        input.value = '';
      },
    });
    // 输入即 speak：Enter 直接投递给子会议
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        speakBtn.el.click();
      }
    });

    const footer = ui.el('div', 'detail-footer');
    footer.append(input, speakBtn.el);
    el.append(header, transcript, footer);

    store.subscribe((state) => {
      const submeeting = selectors.activeSubmeeting(state);
      el.classList.toggle('discussion-detail--visible', !!submeeting);
      if (!submeeting) return;

      const ended = submeeting.status === 'ended';
      const meta = statusMeta[submeeting.status] || statusMeta.open;
      titleEl.textContent = `${submeeting.kind === 'meeting' ? '会议' : '子会议'}：${submeeting.title}`;
      badgeEl.textContent = meta.text;
      badgeEl.className = `solo-badge solo-badge--${meta.kind}`;
      concludeBtn.setDisabled(ended);

      transcript.innerHTML = '';
      const entries = submeeting.transcript || [];
      if (!entries.length) transcript.appendChild(ui.el('div', 'detail-empty', '暂无讨论过程，插话开始'));
      entries.forEach((entry) => {
        const line = ui.el('div', 'detail-line');
        const lineHead = ui.el('div', 'detail-line-head');
        lineHead.appendChild(ui.el('span', 'detail-line-role', roleLabel(entry)));
        const badge = roleBadge(entry);
        if (badge) lineHead.appendChild(ui.el('span', `solo-badge solo-badge--${badge.kind}`, badge.text));
        lineHead.appendChild(ui.el('span', 'detail-line-time', timeText(entry.ts)));
        line.appendChild(lineHead);
        line.appendChild(ui.el('div', 'detail-line-body', entry.content));
        transcript.appendChild(line);
      });
      transcript.scrollTop = transcript.scrollHeight; // 过程追加时停在最新一条

      input.disabled = ended;
      speakBtn.setDisabled(ended);
      input.placeholder = ended ? '子会议已结束' : '插话…（Enter 发送，Shift+Enter 换行）';
    });

    return { el };
  };
})();
