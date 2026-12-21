// 发送框（富文本 contenteditable）：仅支持纯文本 + 预定义命令样式 chip + 引用内容样式 chip，不支持图片/HTML（粘贴过滤）
// 顶部拖拽条改高；Enter 发送 / Shift+Enter 换行；左下角 + 菜单（@上下文 / 命令技能 / 上传附件 / 命令▸ / 插件▸ / 技能▸ / 飞书文档▸）
// 模型选择：只显示已配置模型；无模型显示【配置AI模型】；弹层底部【添加模型】跳设置-模型页并打开新增弹层
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  // Agent 下拉只列 core 里的真实 Agent；没有时给禁用占位，不再用 mock 名称冒充
  const agentOptionOf = (agent) => ({ id: agent.id, label: `Agent · ${agent.name}(${agent.role})` });
  const commandItems = [
    { token: '/side-chat', label: 'Side Chat' },
    { token: '/spec', label: 'Spec' },
    { token: '/plan', label: 'Plan' },
    { token: '/goal', label: 'Goal' },
  ];
  const providerLabels = { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', qwen: '通义千问', zhipu: '智谱 GLM', custom: '自定义' };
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

  const fileName = (target) => String(target || '').split(/[\\/]/).pop();

  views.createSendBox = ({ store, actions, selectors }) => {
    const el = ui.el('div', 'send-box');

    // 顶部拖拽条：向上拖动改高（localStorage 记忆）
    const resizeHandle = ui.el('div', 'send-resize-handle');
    resizeHandle.title = '向上拖动调整输入框高度';

    const rich = ui.el('div', 'send-rich');
    rich.contentEditable = 'true';
    rich.spellcheck = false;
    rich.dataset.placeholder = '@ 添加上下文，/ 使用命令和技能';
    rich.dataset.role = 'send-input';
    let richHeight = Number(localStorage.getItem('solo.sendHeight')) || 46;
    rich.style.height = `${richHeight}px`;

    const footer = ui.el('div', 'send-footer');
    const leftGroup = ui.el('div', 'send-footer-left');
    const rightGroup = ui.el('div', 'send-footer-right');

    // —— 光标/选区工具 ——
    const ensureSelectionInRich = () => {
      const selection = window.getSelection();
      if (!selection) return null;
      if (selection.rangeCount) {
        const range = selection.getRangeAt(0);
        if (rich.contains(range.commonAncestorContainer)) return range;
      }
      const range = document.createRange();
      range.selectNodeContents(rich);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      return range;
    };

    const placeCaret = (node, after) => {
      const range = document.createRange();
      if (after) range.setStartAfter(node);
      else range.setStartBefore(node);
      range.collapse(true);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    };

    const appendAtCaret = (node, trailingBr) => {
      const range = ensureSelectionInRich();
      if (range) {
        range.deleteContents();
        range.insertNode(node);
        if (trailingBr) {
          const br = document.createElement('br');
          node.parentNode.insertBefore(br, node.nextSibling);
          placeCaret(br, true);
          return;
        }
        placeCaret(node, true);
        return;
      }
      rich.appendChild(node);
      if (trailingBr) rich.appendChild(document.createElement('br'));
    };

    // 纯文本插入（换行转 <br>）
    const insertPlainText = (text) => {
      const lines = String(text).split('\n');
      lines.forEach((line, index) => {
        if (index > 0) insertLineBreak();
        if (line) insertTextAtCaret(line);
      });
    };
    const insertTextAtCaret = (text) => {
      const range = ensureSelectionInRich();
      if (!range) return;
      range.deleteContents();
      const node = document.createTextNode(text);
      range.insertNode(node);
      placeCaret(node, true);
    };
    const insertLineBreak = () => {
      const range = ensureSelectionInRich();
      if (!range) return;
      range.deleteContents();
      const br = document.createElement('br');
      range.insertNode(br);
      placeCaret(br, true);
    };

    // 可删除的原子 chip（命令 / 文件引用 / 附件）
    const makeRemovableChip = (className, text) => {
      const chip = ui.el('span', `send-chip ${className}`);
      chip.contentEditable = 'false';
      chip.appendChild(ui.el('span', 'send-chip-text', text));
      const removeBtn = ui.el('button', 'send-chip-remove', '×');
      removeBtn.type = 'button';
      removeBtn.addEventListener('mousedown', (event) => event.preventDefault());
      removeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        chip.remove();
      });
      chip.appendChild(removeBtn);
      return chip;
    };

    const insertCommandChip = (token, label) => {
      const chip = makeRemovableChip('send-chip--command', label || token);
      chip.dataset.kind = 'command';
      chip.dataset.token = token;
      appendAtCaret(chip, true);
      rich.focus();
    };

    const insertRefChip = (token, label) => {
      const chip = makeRemovableChip('send-chip--ref', label || token);
      chip.dataset.kind = 'ref';
      chip.dataset.token = token;
      appendAtCaret(chip, true);
      rich.focus();
    };

    const insertAttachmentChip = (name) => {
      const chip = makeRemovableChip('send-chip--attachment', `附件：${name}`);
      chip.dataset.kind = 'attachment';
      chip.dataset.token = `[附件] ${name}`;
      appendAtCaret(chip, true);
      rich.focus();
    };

    // 引用样式块：展示来源 + 摘要 + 删除钮；序列化为 "> 行"
    const insertQuote = (text, source = '选中内容') => {
      const quote = ui.el('div', 'send-quote');
      quote.contentEditable = 'false';
      quote.dataset.kind = 'quote';
      quote.dataset.text = text;
      const head = ui.el('div', 'send-quote-head');
      head.appendChild(ui.el('span', 'send-quote-label', `引用 · ${source}`));
      const removeBtn = ui.el('button', 'send-quote-remove', '×');
      removeBtn.type = 'button';
      removeBtn.addEventListener('mousedown', (event) => event.preventDefault());
      removeBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        quote.remove();
      });
      head.appendChild(removeBtn);
      const preview = text.length > 220 ? `${text.slice(0, 220)}…` : text;
      quote.append(head, ui.el('div', 'send-quote-text', preview));
      // 引用块插到光标所在块之后或末尾；随后补换行便于继续输入
      const selection = window.getSelection();
      const inRich = selection && selection.rangeCount && rich.contains(selection.getRangeAt(0).commonAncestorContainer);
      if (inRich) {
        const range = selection.getRangeAt(0);
        let block = range.startContainer;
        while (block && block !== rich && !(block.parentNode === rich)) block = block.parentNode;
        if (block && block !== rich && block.classList && block.classList.contains('send-quote')) rich.insertBefore(quote, block.nextSibling);
        else rich.appendChild(quote);
      } else rich.appendChild(quote);
      const br = document.createElement('br');
      rich.insertBefore(br, quote.nextSibling);
      placeCaret(br, true);
      rich.focus();
    };

    // 序列化输入内容为纯文本（引用 → "> 行"，chip → 原始 token）
    const serialize = () => {
      let out = '';
      const walk = (parent) => {
        Array.from(parent.childNodes).forEach((node) => {
          if (node.nodeType === 3) { out += node.textContent; return; }
          if (node.nodeType !== 1) return;
          if (node.tagName === 'BR') { out += '\n'; return; }
          if (node.classList.contains('send-quote')) {
            const raw = node.dataset.text || '';
            out += `${raw.split('\n').map((line) => `> ${line}`).join('\n')}\n`;
            return;
          }
          if (node.classList.contains('send-chip')) {
            out += node.dataset.token || node.textContent;
            return;
          }
          if (node.tagName === 'DIV' || node.tagName === 'P') {
            if (out && !out.endsWith('\n')) out += '\n';
            walk(node);
            return;
          }
          walk(node);
        });
      };
      walk(rich);
      return out.replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    };

    const clearInput = () => {
      rich.replaceChildren();
      rich.dataset.empty = '1';
    };

    // —— 输入事件：Enter 发送 / Shift+Enter 换行 / 粘贴过滤 / 阻止 HTML 与图片 ——
    rich.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      if (event.isComposing || event.keyCode === 229) return; // 输入法组合态不发送
      if (event.shiftKey) {
        event.preventDefault();
        insertLineBreak();
        return;
      }
      event.preventDefault();
      submit();
    });
    rich.addEventListener('paste', (event) => {
      event.preventDefault();
      const text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
      if (text) insertPlainText(text);
    });
    rich.addEventListener('drop', (event) => event.preventDefault());
    rich.addEventListener('input', () => {
      rich.dataset.empty = serialize() ? '0' : '1';
    });

    const submit = () => {
      const content = serialize();
      if (!content) return;
      actions.sendComposerMessage(content);
      clearInput();
    };

    // —— 顶部拖拽改高 ——
    resizeHandle.addEventListener('mousedown', (downEvent) => {
      if (downEvent.button !== 0) return;
      downEvent.preventDefault();
      const startY = downEvent.clientY;
      const startHeight = richHeight;
      resizeHandle.classList.add('send-resize-handle--active');
      const onMove = (moveEvent) => {
        const limitMax = Math.round(window.innerHeight * 0.45);
        const next = Math.min(limitMax, Math.max(46, startHeight + (startY - moveEvent.clientY)));
        richHeight = next;
        rich.style.height = `${next}px`;
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        resizeHandle.classList.remove('send-resize-handle--active');
        localStorage.setItem('solo.sendHeight', String(richHeight));
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    // —— 左下角 + 菜单（结构与截图一致）——
    const attachBtn = ui.el('button', 'send-attach');
    attachBtn.title = '更多';
    attachBtn.appendChild(ui.icon(ui.icons.plus, 12));
    const commandSubmenu = () => commandItems.map((item) => ({
      label: item.label,
      onClick: () => insertCommandChip(item.token, item.label),
    }));
    attachBtn.addEventListener('click', () => {
      const rect = attachBtn.getBoundingClientRect();
      const right = window.soloStores.rightStore;
      const openFiles = right ? right.store.get().openFiles : [];
      const refItems = openFiles.length
        ? openFiles.map((file) => ({
          label: file.title,
          onClick: () => insertRefChip(`@${right.actions.relativePath(file.id)}`, `@${right.actions.relativePath(file.id)}`),
        }))
        : [{ label: '暂无打开的文件', disabled: true }];
      refItems.push({ separator: true });
      refItems.push({ label: '项目根目录', onClick: () => insertRefChip('@.', '@.') });
      ui.showContextMenu({
        x: rect.left,
        y: rect.top - 4,
        items: [
          { label: '使用 @ 引用上下文', icon: ui.icons.at, submenu: refItems },
          { label: '使用 / 调用命令和技能', icon: ui.icons.command, submenu: commandSubmenu() },
          {
            label: '上传附件',
            icon: ui.icons.upload,
            onClick: () => {
              Promise.resolve(window.soloBridge.pickFiles()).then((files) => {
                (files || []).forEach((file) => insertAttachmentChip(fileName(file)));
              });
            },
          },
          { separator: true },
          { label: '命令', icon: ui.icons.command, submenu: commandSubmenu() },
          { label: '插件', icon: ui.icons.plugin, submenu: [{ label: '暂无已安装插件', disabled: true }] },
          { label: '技能', icon: ui.icons.sparkle, submenu: [{ label: '暂无可用技能', disabled: true }] },
          { label: '飞书文档', icon: ui.icons.doc, submenu: [{ label: '未连接飞书文档', disabled: true }] },
        ],
      });
    });

    // —— 自动审批胶囊 ——
    const approveBtn = ui.el('button', 'send-approve');
    approveBtn.title = '自动批准开关';
    approveBtn.append(ui.el('span', 'send-approve-dot'), ui.el('span', 'send-approve-label', '自动审批'));
    approveBtn.appendChild(ui.icon(ui.icons.chevronDown, 9));
    approveBtn.addEventListener('click', actions.toggleAutoApprove);

    // —— Agent 下拉 + 新建 ——
    const agentField = ui.el('div', 'send-field send-field--agent');
    const agentIcon = ui.el('span', 'send-field-icon');
    agentIcon.appendChild(ui.icon(ui.icons.users, 11));
    const agentSelect = buildSelect('send-select send-agent-select', [], actions.selectAgent);
    const agentChevron = ui.el('span', 'send-field-chevron');
    agentChevron.appendChild(ui.icon(ui.icons.chevronDown, 9));
    agentField.append(agentIcon, agentSelect, agentChevron);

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
        actions: [{
          label: '创建',
          kind: 'primary',
          onClick: () => actions.createAgent(nameInput.value.trim(), roleInput.value.trim() || 'coder'),
        }],
      });
      modal.open();
      nameInput.focus();
    });

    // —— 模型选择：无模型显示【配置AI模型】；点击弹层列表 + 底部【添加模型】——
    const modelField = ui.el('div', 'send-field send-field--model');
    const modelTrigger = ui.el('button', 'model-trigger');
    modelTrigger.type = 'button';
    const modelTriggerText = ui.el('span', 'model-trigger-text', '配置AI模型');
    modelTrigger.append(modelTriggerText, ui.icon(ui.icons.chevronDown, 9));
    modelField.appendChild(modelTrigger);

    let popoverEl = null;
    const closeModelPopover = () => {
      if (popoverEl) {
        popoverEl.remove();
        popoverEl = null;
      }
      document.removeEventListener('mousedown', onPopoverOutside, true);
      document.removeEventListener('keydown', onPopoverKey, true);
    };
    const onPopoverOutside = (event) => {
      if (popoverEl && !popoverEl.contains(event.target) && !modelTrigger.contains(event.target)) closeModelPopover();
    };
    const onPopoverKey = (event) => {
      if (event.key === 'Escape') closeModelPopover();
    };
    const openModelPopover = () => {
      if (popoverEl) { closeModelPopover(); return; }
      const state = store.get();
      const enabled = selectors.enabledModels(state);
      const pop = ui.el('div', 'model-popover');
      const list = ui.el('div', 'model-popover-list');
      if (!enabled.length) {
        list.appendChild(ui.el('div', 'model-popover-empty', '暂无已配置模型'));
      }
      enabled.forEach((model) => {
        const item = ui.el('button', 'model-popover-item');
        item.type = 'button';
        const info = ui.el('span', 'model-popover-info');
        info.append(ui.el('span', 'model-popover-name', model.displayName || model.model), ui.el('span', 'model-popover-provider', providerLabels[model.provider] || model.provider));
        item.appendChild(info);
        if (model.id === state.selectedModel) item.appendChild(ui.icon(ui.icons.check, 11));
        item.addEventListener('click', () => {
          actions.selectModel(model.id);
          closeModelPopover();
        });
        list.appendChild(item);
      });
      const footerBtn = ui.el('button', 'model-popover-add');
      footerBtn.type = 'button';
      footerBtn.append(ui.icon(ui.icons.plus, 11), ui.el('span', '', '添加模型'));
      footerBtn.addEventListener('click', () => {
        closeModelPopover();
        actions.openSettings('models', { addModel: true });
      });
      pop.append(list, ui.el('div', 'model-popover-sep'), footerBtn);
      document.body.appendChild(pop);
      const rect = modelTrigger.getBoundingClientRect();
      const popRect = pop.getBoundingClientRect();
      let left = rect.right - popRect.width;
      left = Math.max(6, Math.min(left, window.innerWidth - popRect.width - 6));
      let top = rect.top - popRect.height - 6;
      if (top < 6) top = Math.min(window.innerHeight - popRect.height - 6, rect.bottom + 6);
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
      popoverEl = pop;
      setTimeout(() => {
        document.addEventListener('mousedown', onPopoverOutside, true);
        document.addEventListener('keydown', onPopoverKey, true);
      }, 0);
    };
    modelTrigger.addEventListener('click', openModelPopover);

    // —— 发送 / 停止 ——
    const sendBtn = ui.el('button', 'send-btn');
    sendBtn.dataset.state = 'send';
    const sendIcon = ui.el('span', 'send-btn-icon');
    sendIcon.innerHTML = arrowUpSvg;
    sendBtn.appendChild(sendIcon);
    sendBtn.addEventListener('click', () => {
      const session = selectors.mainSession(store.get());
      const running = !!session && session.status === 'running';
      if (running) {
        actions.toggleSend(''); // 停止：不消费输入内容
        return;
      }
      submit();
    });

    leftGroup.append(attachBtn, approveBtn, agentField, addAgentBtn);
    rightGroup.append(modelField, sendBtn);
    footer.append(leftGroup, rightGroup);
    el.append(resizeHandle, rich, footer);

    const applySendState = (running) => {
      sendBtn.dataset.state = running ? 'stop' : 'send';
      sendBtn.classList.toggle('send-btn--running', running);
      sendBtn.title = running ? '停止（暂停讨论）' : '发送';
      sendBtn.setAttribute('aria-label', running ? '停止' : '发送');
      sendIcon.innerHTML = running ? ui.icons.stop : arrowUpSvg;
    };

    let agentOptionIds = '';
    let consumedComposerIds = new Set();
    store.subscribe((state) => {
      const session = selectors.mainSession(state);
      applySendState(!!session && session.status === 'running');

      approveBtn.classList.toggle('send-approve--on', state.autoApprove);

      const options = state.agents.map(agentOptionOf);
      // 无 Agent 时只放一个禁用占位（连接中 / 暂无），不伪造 Agent 名称
      const display = options.length
        ? options
        : [{
          id: '',
          label: state.coreStatus === 'ready' ? '暂无 Agent' : (state.coreStatus === 'timeout' ? '内核未就绪' : '正在连接内核…'),
        }];
      // 键带 label：占位文案随连接状态变化时也要重填
      const optionIds = display.map((option) => `${option.id}:${option.label}`).join('|');
      if (optionIds !== agentOptionIds) {
        agentOptionIds = optionIds;
        fillOptions(agentSelect, display);
      }
      agentSelect.disabled = !options.length;
      if (options.length && !options.some((agent) => agent.id === state.selectedAgent)) {
        actions.selectAgent(options[0].id);
      }
      if (options.some((agent) => agent.id === state.selectedAgent)) agentSelect.value = state.selectedAgent;

      // 模型按钮：有选中模型显示模型名，否则显示【配置AI模型】
      const selectedModel = selectors.selectedModelInfo(state);
      modelTriggerText.textContent = selectedModel ? selectedModel.displayName : '配置AI模型';
      modelTrigger.classList.toggle('model-trigger--unset', !selectedModel);

      // 外部插入队列（选中文字/文件引用/命令）→ 插入输入框并出队
      if (state.composerQueue.length) {
        const pending = state.composerQueue.filter((item) => !consumedComposerIds.has(item.id));
        if (pending.length) {
          pending.forEach((item) => {
            consumedComposerIds.add(item.id);
            if (item.kind === 'quote') insertQuote(String(item.payload.text || ''), item.payload.source || '选中内容');
            else if (item.kind === 'command') insertCommandChip(item.payload.token, item.payload.label);
            else if (item.kind === 'pathRef' || item.kind === 'fileRef') {
              const right = window.soloStores.rightStore;
              const token = item.payload.path ? `@${right.actions.relativePath(item.payload.path)}` : `@${item.payload.token || ''}`;
              insertRefChip(token, token);
            } else if (item.kind === 'attachment') insertAttachmentChip(fileName(item.payload.path || item.payload.name));
          });
          actions.consumeComposer(pending.map((item) => item.id));
          rich.focus();
        }
      }
    });

    return { el };
  };
})();
