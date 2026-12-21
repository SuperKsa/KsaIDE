// 发送框（按 Trae 发送框重排）：圆角外框容器 = 上输入区 + 下单行底栏（nowrap 永不换行/竖排）
// 左组：+ 附件占位 / 自动审批胶囊 / Agent 下拉（真名单 + 新建）；右组：模型下拉（mock 两档 + Max 徽标）/ 发送·停止按钮
// 发送 ⇄ 停止按主会话状态真实切换（running→POST pause / paused→POST resume），保留既有 actions 回调名
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  // core 未上线时的占位选项（首帧 / 无 core 探针），上线后整体换为 /api/agents 真名单
  const mockAgentOptions = [
    { id: 'coder', label: 'Agent · coder' },
    { id: 'reviewer', label: 'Agent · reviewer' },
  ];
  const modelOptions = [
    { id: 'mock-fast', label: 'DeepSeek-V4.1-Flash' },
    { id: 'mock-max', label: 'DeepSeek-V4.1-Max' },
  ];
  const arrowUpSvg =
    '<svg viewBox="0 0 12 12" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10V2.2M2.4 5.8L6 2.2l3.6 3.6"/></svg>';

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
    input.placeholder = '@ 添加上下文，/ 使用命令和技能';

    const footer = ui.el('div', 'send-footer');
    const leftGroup = ui.el('div', 'send-footer-left');
    const rightGroup = ui.el('div', 'send-footer-right');

    // 左 1：+ 附件占位（对齐 Trae 截图，点击聚焦输入）
    const attachBtn = ui.el('button', 'send-attach');
    attachBtn.title = '添加附件';
    attachBtn.appendChild(ui.icon(ui.icons.plus, 12));
    attachBtn.addEventListener('click', () => input.focus());

    // 左 2：自动审批胶囊（小圆点指示开关态，点击即 POST /api/approvals/auto）
    const approveBtn = ui.el('button', 'send-approve');
    approveBtn.title = '自动批准开关';
    approveBtn.append(ui.el('span', 'send-approve-dot'), ui.el('span', 'send-approve-label', '自动审批'));
    approveBtn.appendChild(ui.icon(ui.icons.chevronDown, 9));
    approveBtn.addEventListener('click', actions.toggleAutoApprove);

    // 左 3：Agent 下拉（按钮式胶囊）+ 新建入口
    const agentField = ui.el('div', 'send-field send-field--agent');
    const agentIcon = ui.el('span', 'send-field-icon');
    agentIcon.appendChild(ui.icon(ui.icons.users, 11));
    const agentSelect = buildSelect('send-select send-agent-select', mockAgentOptions, actions.selectAgent);
    const agentChevron = ui.el('span', 'send-field-chevron');
    agentChevron.appendChild(ui.icon(ui.icons.chevronDown, 9));
    agentField.append(agentIcon, agentSelect, agentChevron);

    // 新建 Agent 最小入口：+ → 模态建 {name, role}，创建后自动选中
    const addAgentBtn = ui.el('button', 'send-add-agent');
    addAgentBtn.title = '新建 Agent';
    addAgentBtn.appendChild(ui.icon(ui.icons.plus, 11));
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

    // 右 1：模型下拉（mock 两档 + Max 小徽标，样式贴 Trae 发送框）
    const modelField = ui.el('div', 'send-field send-field--model');
    const modelSelect = buildSelect('send-select send-model-select', modelOptions, actions.selectModel);
    const modelBadge = ui.el('span', 'send-model-badge', 'Max');
    const modelChevron = ui.el('span', 'send-field-chevron');
    modelChevron.appendChild(ui.icon(ui.icons.chevronDown, 9));
    modelField.append(modelSelect, modelBadge, modelChevron);

    // 右 2：发送 / 停止（绿色方形圆角上箭头；running 时红色方块停止）
    const sendBtn = ui.el('button', 'send-btn');
    sendBtn.dataset.state = 'send';
    const sendIcon = ui.el('span', 'send-btn-icon');
    sendIcon.innerHTML = arrowUpSvg;
    sendBtn.appendChild(sendIcon);
    sendBtn.addEventListener('click', () => {
      const session = selectors.mainSession(store.get());
      const running = !!session && session.status === 'running';
      actions.toggleSend(input.value);
      if (!running) input.value = ''; // 停止动作不消费输入内容
    });

    leftGroup.append(attachBtn, approveBtn, agentField, addAgentBtn);
    rightGroup.append(modelField, sendBtn);
    footer.append(leftGroup, rightGroup);
    el.append(input, footer);

    const applySendState = (running) => {
      sendBtn.dataset.state = running ? 'stop' : 'send';
      sendBtn.classList.toggle('send-btn--running', running);
      sendBtn.title = running ? '停止（暂停讨论）' : '发送';
      sendBtn.setAttribute('aria-label', running ? '停止' : '发送');
      sendIcon.innerHTML = running ? ui.icons.stop : arrowUpSvg;
    };

    let agentOptionIds = ''; // 真名单指纹：变化才重建 option（避免每帧重排下拉）
    store.subscribe((state) => {
      const session = selectors.mainSession(state);
      applySendState(!!session && session.status === 'running');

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
