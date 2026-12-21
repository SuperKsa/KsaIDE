// 设置视图（右侧顶部【设置】TAB）：左导航（模型 / 编辑器设置）+ 内容页
// 模型页：只管理用户自定义模型（添加/编辑/删除/启停/连通性测试），复用编辑模型弹层
// 编辑器设置页：代码配色（4 套主题）/ 快捷键系统（VS Code / JetBrains）/ 自动换行 / 编辑器字号
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const providers = [
    { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
    { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
    { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1' },
    { id: 'qwen', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
    { id: 'custom', label: '自定义', baseUrl: '' },
  ];
  const providerLabel = (id) => (providers.find((item) => item.id === id) || { label: id }).label;

  const themes = [
    { id: 'soloDark', name: '暗色（默认）', desc: '#1e1e1e 编辑区 · 贴合整体暗色界面', swatches: ['#1e1e1e', '#d4d4d4', '#2fbf6f', '#79b8ff'] },
    { id: 'soloHighContrast', name: '高对比暗色', desc: '纯黑底 + 高亮前景，暗光环境更清晰', swatches: ['#0b0b0c', '#f5f5f5', '#4ade80', '#ffd166'] },
    { id: 'monokai', name: 'Monokai', desc: '经典深灰底 + 粉紫黄配色', swatches: ['#272822', '#f8f8f2', '#a6e22e', '#f92672'] },
    { id: 'soloLight', name: '亮色', desc: '浅色底 + 深色文字', swatches: ['#ffffff', '#1f2328', '#1a7f37', '#0969da'] },
  ];
  const keymaps = [
    { id: 'vscode', name: 'VS Code 风格', desc: 'Ctrl+D 复制行 · Ctrl+Shift+K 删除行 · Shift+Alt+F 格式化' },
    { id: 'jetbrains', name: 'JetBrains 风格', desc: 'Ctrl+D 复制当前行 · Ctrl+Y 删除行 · Ctrl+Alt+L 格式化' },
  ];

  views.createSettingsPanel = ({ store, actions, selectors }) => {
    const el = ui.el('section', 'settings-view');
    const navEl = ui.el('nav', 'settings-nav');
    const navTabs = ui.createTabRow({
      direction: 'vertical',
      className: 'settings-nav-tabs',
      variant: 'nav',
      onSelect: (id) => actions.setSettingsSection(id),
    });
    navEl.appendChild(navTabs.el);

    const contentEl = ui.el('div', 'settings-content');
    const modelsPage = ui.el('div', 'settings-page settings-page--models');
    const editorPage = ui.el('div', 'settings-page settings-page--editor');
    contentEl.append(modelsPage, editorPage);
    el.append(navEl, contentEl);

    // —— 模型弹层（添加 / 编辑）——
    let dialogEl = null;
    const closeModelDialog = () => {
      if (dialogEl) {
        dialogEl.remove();
        dialogEl = null;
      }
    };
    const openModelDialog = (model) => {
      closeModelDialog();
      const editing = !!model;
      const overlay = ui.el('div', 'solo-modal-overlay model-dialog-overlay');
      const box = ui.el('div', 'solo-modal model-dialog');
      box.style.width = '540px';
      const header = ui.el('div', 'solo-modal-header');
      header.appendChild(ui.el('span', 'solo-modal-title', editing ? '编辑模型' : '添加模型'));
      const closeBtn = ui.el('button', 'solo-modal-close');
      closeBtn.appendChild(ui.icon(ui.icons.close, 10));
      closeBtn.addEventListener('click', closeModelDialog);
      header.appendChild(closeBtn);

      const body = ui.el('div', 'solo-modal-body model-form');
      const field = (label, required, control, hint) => {
        const wrap = ui.el('div', 'model-field');
        const labelEl = ui.el('div', 'model-label');
        if (required) labelEl.appendChild(ui.el('span', 'model-required', '* '));
        labelEl.appendChild(ui.el('span', '', label));
        wrap.appendChild(labelEl);
        wrap.appendChild(control);
        if (hint) wrap.appendChild(ui.el('div', 'model-hint', hint));
        return wrap;
      };
      const input = (placeholder, value, type) => {
        const node = ui.el('input', 'menu-prompt-input');
        node.type = type || 'text';
        node.placeholder = placeholder || '';
        if (value !== undefined && value !== null) node.value = value;
        return node;
      };

      const providerSelect = ui.el('select', 'menu-prompt-input model-select');
      providers.forEach((item) => {
        const option = ui.el('option', '', item.label);
        option.value = item.id;
        providerSelect.appendChild(option);
      });
      providerSelect.value = editing ? model.provider : 'deepseek';
      const baseUrlInput = input('自定义服务商 Base URL，例如 https://example.com/v1', editing ? model.baseUrl : '');
      const baseUrlRow = field('Base URL', false, baseUrlInput, '仅「自定义服务商」需要填写');
      const syncProvider = () => {
        baseUrlRow.hidden = providerSelect.value !== 'custom';
        if (!editing && providerSelect.value !== 'custom') baseUrlInput.value = (providers.find((item) => item.id === providerSelect.value) || {}).baseUrl || '';
      };
      providerSelect.addEventListener('change', syncProvider);

      const apiKeyInput = input('服务商 API Key', editing ? model.apiKey : '', 'password');
      const keyRow = ui.el('div', 'model-key-row');
      const toggleKeyBtn = ui.el('button', 'model-key-toggle', '显示');
      toggleKeyBtn.type = 'button';
      toggleKeyBtn.addEventListener('click', () => {
        const hidden = apiKeyInput.type === 'password';
        apiKeyInput.type = hidden ? 'text' : 'password';
        toggleKeyBtn.textContent = hidden ? '隐藏' : '显示';
      });
      keyRow.append(apiKeyInput, toggleKeyBtn);

      const modelIdInput = input('模型 ID，如 deepseek-v4-flash', editing ? model.model : '');
      const displayNameInput = input('模型列表中展示的名称，未设置时默认显示模型 ID', editing ? model.displayName : '');
      displayNameInput.maxLength = 64;
      const nameCounter = ui.el('div', 'model-counter', `${displayNameInput.value.length}/64`);
      displayNameInput.addEventListener('input', () => { nameCounter.textContent = `${displayNameInput.value.length}/64`; });

      const contextInput = input('输入上限，留空使用默认值', editing ? model.contextInput : '');
      const contextOutput = input('输出上限，留空使用默认值', editing ? model.contextOutput : '');
      const quickTokens = (inputEl, values) => {
        const row = ui.el('div', 'model-quick-row');
        values.forEach((value) => {
          const btn = ui.el('button', 'model-quick', value);
          btn.type = 'button';
          btn.addEventListener('click', () => { inputEl.value = value; });
          row.appendChild(btn);
        });
        return row;
      };

      const thinkingParamInput = input('参数名，例如 reasoning_effort', editing ? model.thinkingParam : '');
      const thinkingValues = editing && Array.isArray(model.thinkingValues) ? [...model.thinkingValues] : [];
      const thinkingTags = ui.el('div', 'model-tags');
      const thinkingInput = input('输入可选值，如 low、high，回车添加', '');
      const renderThinkingTags = () => {
        thinkingTags.replaceChildren();
        if (!thinkingValues.length) thinkingTags.appendChild(ui.el('span', 'model-tags-empty', '默认 / 关闭'));
        thinkingValues.forEach((value, index) => {
          const tag = ui.el('span', 'model-tag');
          tag.appendChild(ui.el('span', '', value));
          const remove = ui.el('button', 'model-tag-remove', '×');
          remove.type = 'button';
          remove.addEventListener('click', () => {
            thinkingValues.splice(index, 1);
            renderThinkingTags();
          });
          tag.appendChild(remove);
          thinkingTags.appendChild(tag);
        });
      };
      thinkingInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const value = thinkingInput.value.trim();
        if (!value) return;
        if (!thinkingValues.includes(value)) thinkingValues.push(value);
        thinkingInput.value = '';
        renderThinkingTags();
      });
      renderThinkingTags();

      const temperatureInput = input('留空使用最佳配置，或输入 0～2 之间的数值', editing ? model.temperature : '');
      const topPInput = input('留空使用最佳配置，或输入 0～1 之间的数值', editing ? model.topP : '');

      const advanced = ui.el('details', 'model-advanced');
      advanced.open = editing;
      const summary = ui.el('summary', 'model-advanced-summary', '高级配置');
      advanced.appendChild(summary);
      const advancedBody = ui.el('div', 'model-advanced-body');
      const windowRow = ui.el('div', 'model-window-grid');
      const inputCol = ui.el('div', 'model-col');
      inputCol.append(ui.el('div', 'model-hint', '输入'), contextInput, quickTokens(contextInput, ['128k', '256k', '512k', '1M']));
      const outputCol = ui.el('div', 'model-col');
      outputCol.append(ui.el('div', 'model-hint', '输出'), contextOutput, quickTokens(contextOutput, ['4k', '16k', '32k', '128k']));
      windowRow.append(inputCol, outputCol);
      advancedBody.append(
        field('上下文窗口（Token）', false, windowRow),
        field('思考模式', false, ui.el('div', 'model-thinking', (() => {
          const wrap = ui.el('div', 'model-thinking-wrap');
          wrap.append(thinkingParamInput, thinkingTags, thinkingInput);
          return wrap;
        })()), '按模型 API 文档填写思考强度参数名，下方填写模型支持的强度值，按回车添加。'),
        field('Temperature', false, temperatureInput),
        field('Top P', false, topPInput)
      );
      advanced.appendChild(advancedBody);

      const statusEl = ui.el('div', 'model-status');
      body.append(
        field('服务商', true, providerSelect), baseUrlRow,
        field('API 密钥', false, keyRow),
        field('模型', true, modelIdInput),
        field('模型展示名称', false, displayNameInput, '在模型列表中展示的名称，未设置时默认显示模型 ID'),
        ui.el('div', 'model-counter-wrap', nameCounter),
        advanced
      );

      const footer = ui.el('div', 'solo-modal-footer model-dialog-footer');
      const testBtn = ui.createButton({
        label: '连通性测试',
        onClick: () => {
          statusEl.textContent = '';
          statusEl.className = 'model-status';
          if (!editing) {
            statusEl.textContent = '请先保存模型，再进行连通性测试';
            return;
          }
          statusEl.textContent = '测试中…';
          actions.testModel(model.id)
            .then((result) => {
              statusEl.textContent = `${result.ok ? '连接成功' : '连接失败'} · ${result.message}${result.ms ? `（${result.ms}ms）` : ''}`;
              statusEl.className = `model-status ${result.ok ? 'model-status--ok' : 'model-status--fail'}`;
            })
            .catch((error) => {
              statusEl.textContent = error.message || '测试失败';
              statusEl.className = 'model-status model-status--fail';
            });
        },
      });
      const resetBtn = ui.createButton({
        label: '重置',
        onClick: () => {
          providerSelect.value = editing ? model.provider : 'deepseek';
          baseUrlInput.value = editing ? model.baseUrl : '';
          apiKeyInput.value = editing ? model.apiKey : '';
          modelIdInput.value = editing ? model.model : '';
          displayNameInput.value = editing ? model.displayName : '';
          nameCounter.textContent = `${displayNameInput.value.length}/64`;
          contextInput.value = editing ? model.contextInput : '';
          contextOutput.value = editing ? model.contextOutput : '';
          thinkingParamInput.value = editing ? model.thinkingParam : '';
          thinkingValues.length = 0;
          if (editing && Array.isArray(model.thinkingValues)) thinkingValues.push(...model.thinkingValues);
          renderThinkingTags();
          temperatureInput.value = editing ? model.temperature : '';
          topPInput.value = editing ? model.topP : '';
          statusEl.textContent = '';
          statusEl.className = 'model-status';
          syncProvider();
        },
      });
      const saveBtn = ui.createButton({
        label: '保存模型',
        kind: 'primary',
        onClick: () => {
          const payload = {
            id: editing ? model.id : undefined,
            provider: providerSelect.value,
            baseUrl: baseUrlInput.value.trim(),
            apiKey: apiKeyInput.value.trim(),
            model: modelIdInput.value.trim(),
            displayName: displayNameInput.value.trim() || modelIdInput.value.trim(),
            contextInput: contextInput.value.trim(),
            contextOutput: contextOutput.value.trim(),
            thinkingParam: thinkingParamInput.value.trim(),
            thinkingValues: [...thinkingValues],
            temperature: temperatureInput.value.trim(),
            topP: topPInput.value.trim(),
          };
          if (!payload.model) {
            statusEl.textContent = '请填写模型 ID';
            statusEl.className = 'model-status model-status--fail';
            modelIdInput.focus();
            return;
          }
          statusEl.textContent = '保存中…';
          statusEl.className = 'model-status';
          actions.saveModel(payload)
            .then(() => {
              // 只关保存发起时的那张弹层：保存回执期间若又打开了编辑弹层，不能误关新弹层
              overlay.remove();
              if (dialogEl === overlay) dialogEl = null;
            })
            .catch((error) => {
              statusEl.textContent = error.message || '保存失败';
              statusEl.className = 'model-status model-status--fail';
            });
        },
      });
      const spacer = ui.el('div', 'model-footer-spacer');
      footer.append(testBtn.el, statusEl, spacer, resetBtn.el, saveBtn.el);
      box.append(header, body, footer);
      overlay.appendChild(box);
      document.body.appendChild(overlay);
      dialogEl = overlay;
      syncProvider();
      modelIdInput.focus();
    };

    // —— 模型页渲染 ——
    const renderModelsPage = (state) => {
      modelsPage.replaceChildren();
      const head = ui.el('div', 'settings-head');
      head.appendChild(ui.el('h2', 'settings-title', '模型'));
      const manageRow = ui.el('div', 'settings-subhead');
      manageRow.appendChild(ui.el('div', 'settings-subtitle', '模型管理'));
      const addBtn = ui.createButton({
        label: '添加模型',
        iconName: 'plus',
        onClick: () => openModelDialog(null),
      });
      manageRow.appendChild(addBtn.el);
      head.append(manageRow, ui.el('div', 'settings-desc', '配置 API key 添加更多可用模型；发送框只显示这里启用的模型。'));
      modelsPage.appendChild(head);

      const table = ui.el('div', 'model-table');
      const headerRow = ui.el('div', 'model-row model-row--head');
      headerRow.append(ui.el('span', 'model-col-name', '模型'), ui.el('span', 'model-col-provider', '服务商'), ui.el('span', 'model-col-ops', '操作'));
      table.appendChild(headerRow);
      const groupRow = ui.el('div', 'model-group-row');
      groupRow.append(ui.el('span', 'model-group-chevron', '▾'), ui.el('span', '', '自定义'));
      table.appendChild(groupRow);

      if (!state.models.length) {
        table.appendChild(ui.el('div', 'model-empty', '暂无自定义模型：点击「添加模型」配置服务商与 API Key。'));
      }
      state.models.forEach((model) => {
        const row = ui.el('div', 'model-row');
        row.dataset.modelId = model.id;
        const nameCell = ui.el('div', 'model-col-name');
        nameCell.append(ui.el('span', 'model-name', model.displayName || model.model), ui.el('span', 'model-id', model.model));
        const providerCell = ui.el('span', 'model-col-provider', providerLabel(model.provider));
        const ops = ui.el('div', 'model-col-ops');
        const editBtn = ui.el('button', 'model-op-btn');
        editBtn.title = '编辑模型';
        editBtn.appendChild(ui.icon(ui.icons.edit, 11));
        editBtn.addEventListener('click', () => openModelDialog(model));
        const delBtn = ui.el('button', 'model-op-btn model-op-btn--danger');
        delBtn.title = '删除模型';
        delBtn.appendChild(ui.icon(ui.icons.close, 10));
        delBtn.addEventListener('click', () => {
          const modal = ui.createModal({
            title: '删除模型',
            content: `确认删除模型「${model.displayName || model.model}」？`,
            actions: [{ label: '删除', kind: 'danger', onClick: () => actions.deleteModel(model.id).catch((error) => console.error(error)) }],
          });
          modal.open();
        });
        const toggle = ui.el('button', `switch${model.enabled !== false ? ' switch--on' : ''}`);
        toggle.title = model.enabled !== false ? '点击禁用' : '点击启用';
        toggle.addEventListener('click', () => actions.toggleModel(model.id).catch((error) => console.error(error)));
        ops.append(editBtn, delBtn, toggle);
        row.append(nameCell, providerCell, ops);
        table.appendChild(row);
      });
      modelsPage.appendChild(table);
    };

    // —— 编辑器设置页渲染 ——
    const renderEditorPage = () => {
      const settings = window.soloStores.editorSettings;
      const current = settings.store.get();
      editorPage.replaceChildren();
      const head = ui.el('div', 'settings-head');
      head.appendChild(ui.el('h2', 'settings-title', '编辑器设置'));
      head.appendChild(ui.el('div', 'settings-desc', '代码配色、快捷键系统、换行与字号修改后立即生效并持久化。'));
      editorPage.appendChild(head);

      const section = (title, desc) => {
        const wrap = ui.el('div', 'settings-section');
        wrap.appendChild(ui.el('div', 'settings-section-title', title));
        if (desc) wrap.appendChild(ui.el('div', 'settings-section-desc', desc));
        return wrap;
      };

      const themeSection = section('代码配色', '选择编辑器语法高亮与背景配色');
      const themeGrid = ui.el('div', 'theme-grid');
      themes.forEach((theme) => {
        const cardEl = ui.el('button', `theme-card${current.theme === theme.id ? ' theme-card--active' : ''}`);
        cardEl.type = 'button';
        cardEl.dataset.themeId = theme.id;
        const swatches = ui.el('div', 'theme-swatches');
        theme.swatches.forEach((color) => {
          const dot = ui.el('span', 'theme-swatch');
          dot.style.background = color;
          swatches.appendChild(dot);
        });
        cardEl.append(swatches, ui.el('div', 'theme-name', theme.name), ui.el('div', 'theme-desc', theme.desc));
        cardEl.addEventListener('click', () => settings.actions.setTheme(theme.id));
        themeGrid.appendChild(cardEl);
      });
      themeSection.appendChild(themeGrid);
      editorPage.appendChild(themeSection);

      const keymapSection = section('快捷键系统', '切换编辑器内按键映射风格');
      const keymapList = ui.el('div', 'keymap-list');
      keymaps.forEach((item) => {
        const row = ui.el('button', `keymap-card${current.keymap === item.id ? ' keymap-card--active' : ''}`);
        row.type = 'button';
        row.dataset.keymapId = item.id;
        const radio = ui.el('span', `radio-dot${current.keymap === item.id ? ' radio-dot--on' : ''}`);
        const info = ui.el('span', 'keymap-info');
        info.append(ui.el('span', 'keymap-name', item.name), ui.el('span', 'keymap-desc', item.desc));
        row.append(radio, info);
        row.addEventListener('click', () => settings.actions.setKeymap(item.id));
        keymapList.appendChild(row);
      });
      keymapSection.appendChild(keymapList);
      editorPage.appendChild(keymapSection);

      const behaviorSection = section('编辑行为');
      const wrapRow = ui.el('div', 'settings-row');
      wrapRow.append(ui.el('span', 'settings-row-label', '自动换行'), ui.el('span', 'settings-row-hint', '长行自动折行显示（默认开启）'));
      const wrapToggle = ui.el('button', `switch${current.wordWrap ? ' switch--on' : ''}`);
      wrapToggle.title = current.wordWrap ? '点击关闭自动换行' : '点击开启自动换行';
      wrapToggle.addEventListener('click', () => settings.actions.toggleWordWrap());
      wrapRow.appendChild(wrapToggle);
      behaviorSection.appendChild(wrapRow);

      const sizeRow = ui.el('div', 'settings-row');
      sizeRow.append(ui.el('span', 'settings-row-label', '编辑器字号'), ui.el('span', 'settings-row-hint', 'Ctrl+滚轮在编辑器内缩放同一设置'));
      const sizeCtrl = ui.el('div', 'size-ctrl');
      const minusBtn = ui.el('button', 'size-btn', '−');
      minusBtn.type = 'button';
      minusBtn.addEventListener('click', () => settings.actions.adjustFontSize(-1));
      const sizeValue = ui.el('span', 'size-value', `${current.fontSize}px`);
      const plusBtn = ui.el('button', 'size-btn', '+');
      plusBtn.type = 'button';
      plusBtn.addEventListener('click', () => settings.actions.adjustFontSize(1));
      sizeCtrl.append(minusBtn, sizeValue, plusBtn);
      sizeRow.appendChild(sizeCtrl);
      behaviorSection.appendChild(sizeRow);
      editorPage.appendChild(behaviorSection);
    };

    let prev = {};
    let prevDict = {};
    store.subscribe((state) => {
      const navSig = `${state.settingsSection}#${state.rightMainView}`;
      if (navSig !== prevDict.navSig) {
        prevDict.navSig = navSig;
        navTabs.setTabs([
          { id: 'models', title: '模型', icon: ui.icon(ui.icons.sparkle, 12) },
          { id: 'editor', title: '编辑器设置', icon: ui.icon(ui.icons.editor, 12) },
        ], state.settingsSection);
      }
      const visible = state.rightMainView === 'settings';
      modelsPage.classList.toggle('settings-page--hidden', !visible || state.settingsSection !== 'models');
      editorPage.classList.toggle('settings-page--hidden', !visible || state.settingsSection !== 'editor');
      if (state.models !== prev.models || state.settingsSection !== prev.settingsSection) renderModelsPage(state);
      if (state.settingsModelDialogTick !== prev.settingsModelDialogTick && state.settingsModelDialogTick > 0) openModelDialog(null);
      prev = state;
    });
    window.soloStores.editorSettings.store.subscribe(() => renderEditorPage());

    return { el };
  };
})();
