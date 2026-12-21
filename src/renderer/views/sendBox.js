// 发送框：发送 ⇄ 停止按主会话状态真实切换（running→POST pause / paused→POST resume），
// 底栏三紧凑控件：【自动批准 toggle】【Agent 选择】【模型选择】（mock 选项，M5 接真实配置）
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const agentOptions = [
    { id: 'coder', label: 'Agent · coder' },
    { id: 'reviewer', label: 'Agent · reviewer' },
  ];
  const modelOptions = [
    { id: 'mock-fast', label: 'mock-fast' },
    { id: 'mock-max', label: 'mock-max' },
  ];

  const buildSelect = (className, options, onSelect) => {
    const select = ui.el('select', className);
    options.forEach((option) => {
      const node = ui.el('option', '', option.label);
      node.value = option.id;
      select.appendChild(node);
    });
    select.addEventListener('change', () => onSelect(select.value));
    return select;
  };

  views.createSendBox = ({ store, actions, selectors }) => {
    const el = ui.el('div', 'send-box');

    const input = ui.el('textarea', 'send-input');
    input.rows = 2;
    input.placeholder = '输入消息…';

    const footer = ui.el('div', 'send-footer');
    const leftGroup = ui.el('div', 'send-footer-left');
    const rightGroup = ui.el('div', 'send-footer-right');
    const stateText = ui.el('span', 'send-state', '就绪');

    // 自动批准 toggle：小圆点指示开关态
    const approveBtn = ui.el('button', 'send-approve');
    approveBtn.append(ui.el('span', 'send-approve-dot'), ui.el('span', 'send-approve-label', '自动批准'));
    approveBtn.addEventListener('click', actions.toggleAutoApprove);

    const agentSelect = buildSelect('send-select', agentOptions, actions.selectAgent);
    const modelSelect = buildSelect('send-select', modelOptions, actions.selectModel);

    const sendBtn = ui.createButton({
      label: '发送',
      iconName: 'send',
      kind: 'primary',
      onClick: () => {
        const session = selectors.mainSession(store.get());
        const running = !!session && session.status === 'running';
        actions.toggleSend(input.value);
        if (!running) input.value = ''; // 停止动作不消费输入内容
      },
    });

    leftGroup.append(stateText, approveBtn, agentSelect);
    rightGroup.append(modelSelect, sendBtn.el);
    footer.append(leftGroup, rightGroup);
    el.append(input, footer);

    store.subscribe((state) => {
      const session = selectors.mainSession(state);
      const running = !!session && session.status === 'running';

      if (running) {
        sendBtn.setLabel('停止');
        sendBtn.setIcon('stop');
        sendBtn.setKind('danger');
        stateText.textContent = '讨论中…';
        stateText.className = 'send-state send-state--running';
      } else {
        sendBtn.setLabel('发送');
        sendBtn.setIcon('send');
        sendBtn.setKind('primary');
        stateText.textContent = session && session.status === 'paused' ? '已暂停' : '就绪';
        stateText.className = 'send-state';
      }

      approveBtn.classList.toggle('send-approve--on', state.autoApprove);
      agentSelect.value = state.selectedAgent;
      modelSelect.value = state.selectedModel;
    });

    return { el };
  };
})();
