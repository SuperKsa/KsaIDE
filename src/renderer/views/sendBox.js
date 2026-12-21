// 发送框：发送 ⇄ 停止按主会话状态真实切换（running→POST pause / paused→POST resume），
// 底栏三紧凑控件：【自动批准 toggle 接 /api/approvals/auto】【Agent 选择接 /api/agents 真名单
// + 末尾「+」新建 Agent】【模型选择保留 mock 两档】（真模型属后续里程碑）
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  // core 未上线时的占位选项（首帧 / 无 core 探针），上线后整体换为 /api/agents 真名单
  const mockAgentOptions = [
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

  const fillOptions = (select, options) => {
    select.innerHTML = '';
    options.forEach((option) => {
      const node = ui.el('option', '', option.label);
      node.value = option.id;
      select.appendChild(node);
    });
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

    // 自动批准 toggle：小圆点指示开关态，点击即 POST /api/approvals/auto（core 持久化）
    const approveBtn = ui.el('button', 'send-approve');
    approveBtn.append(ui.el('span', 'send-approve-dot'), ui.el('span', 'send-approve-label', '自动批准'));
    approveBtn.addEventListener('click', actions.toggleAutoApprove);

    const agentSelect = buildSelect('send-select', mockAgentOptions, actions.selectAgent);
    const modelSelect = buildSelect('send-select', modelOptions, actions.selectModel);

    // 新建 Agent 最小入口：Agent 下拉末尾「+」→ 模态建 {name, role}，创建后自动选中
    const addAgentBtn = ui.el('button', 'send-add-agent', '+');
    addAgentBtn.title = '新建 Agent';
    addAgentBtn.addEventListener('click', () => {
      const nameInput = ui.el('input', 'msg-edit-input');
      nameInput.placeholder = '名称（如 frontend-1）';
      const roleInput = ui.el('input', 'msg-edit-input');
      roleInput.value = 'coder';
      roleInput.placeholder = '角色（如 coder / reviewer）';
      const form = ui.el('div', 'agent-form');
      form.append(nameInput, roleInput);
      const modal = ui.createModal({
        title: '新建 Agent',
        content: form,
        actions: [
          {
            label: '创建',
            kind: 'primary',
            // 角色留空按 coder 入册（POST /api/agents 必填 name+role）
            onClick: () => actions.createAgent(nameInput.value.trim(), roleInput.value.trim() || 'coder'),
          },
        ],
      });
      modal.open();
      nameInput.focus();
    });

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

    leftGroup.append(stateText, approveBtn, agentSelect, addAgentBtn);
    rightGroup.append(modelSelect, sendBtn.el);
    footer.append(leftGroup, rightGroup);
    el.append(input, footer);

    let agentOptionIds = ''; // 真名单指纹：变化才重建 option（避免每帧重排下拉）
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

      // Agent 选项：core 上线后接 /api/agents 真名单（含新建的），未上线保留占位
      const options = state.coreLoaded
        ? state.agents.map((agent) => ({ id: agent.id, label: `Agent · ${agent.name}(${agent.role})` }))
        : mockAgentOptions;
      const optionIds = options.map((option) => option.id).join('|');
      if (optionIds !== agentOptionIds) {
        agentOptionIds = optionIds;
        fillOptions(agentSelect, options);
      }
      // 真名单里没有当前选中项（加载 / 新建后）→ 落到首个 agent
      if (state.coreLoaded && state.agents.length && !state.agents.some((agent) => agent.id === state.selectedAgent)) {
        actions.selectAgent(state.agents[0].id);
      }
      agentSelect.value = state.selectedAgent;
      modelSelect.value = state.selectedModel;
    });

    return { el };
  };
})();
