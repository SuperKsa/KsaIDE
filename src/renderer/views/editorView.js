// 编辑区视图：Monaco 本地自托管接入（vs/loader.js 已由 index.html 预载）
// 本轮：minimap、默认自动换行、4 套代码配色、快捷键系统、中文右键菜单（含【编辑器设置】）、
//       选中浮动【添加到对话/复制】、hover 注释（commentHover 规则）、md 默认预览 + 右上角【预览/编辑】切换、
//       媒体预览（焦点可回编辑器宿主，Ctrl+W 仍可关闭当前文件）、打开/切换即时 loading
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const languageByExt = {
    js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
    ts: 'typescript', tsx: 'typescript', json: 'json', css: 'css', scss: 'scss', less: 'less',
    html: 'html', htm: 'html', md: 'markdown', py: 'python', sh: 'shell', bash: 'shell',
    bat: 'bat', cmd: 'bat', ps1: 'powershell', yml: 'yaml', yaml: 'yaml', xml: 'xml',
    sql: 'sql', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', java: 'java', go: 'go', rs: 'rust',
    php: 'php', rb: 'ruby', ini: 'ini', toml: 'ini', vue: 'html',
  };
  const languageFor = (path) => {
    const name = path.split(/[\\/]/).pop();
    const dot = name.lastIndexOf('.');
    if (dot < 0) return 'plaintext';
    return languageByExt[name.slice(dot + 1).toLowerCase()] || 'plaintext';
  };
  const hoverLanguages = [...new Set([...Object.values(languageByExt), 'plaintext'])];

  // 4 套自研代码配色（settingsPanel 与这里共用 id）
  const themes = {
    soloDark: {
      base: 'vs-dark', inherit: true, rules: [],
      colors: {
        'editor.background': '#1e1e1e', 'editor.foreground': '#d4d4d4', 'editor.lineHighlightBackground': '#2a2d2e',
        'editorLineNumber.foreground': '#6e7681', 'editorLineNumber.activeForeground': '#c6c6c6',
        'editor.selectionBackground': '#264f78', 'editorCursor.foreground': '#aeafad', 'editorIndentGuide.background1': '#333333',
        'minimap.background': '#1e1e1e',
      },
    },
    soloHighContrast: {
      base: 'vs-dark', inherit: true,
      rules: [{ token: 'comment', foreground: '9aa0a6' }, { token: 'keyword', foreground: 'ffd166' }],
      colors: {
        'editor.background': '#0b0b0c', 'editor.foreground': '#f5f5f5', 'editor.lineHighlightBackground': '#1a1a1d',
        'editorLineNumber.foreground': '#8a8a90', 'editorLineNumber.activeForeground': '#ffffff',
        'editor.selectionBackground': '#2a5d9c', 'editorCursor.foreground': '#ffffff', 'editorIndentGuide.background1': '#3a3a40',
        'minimap.background': '#0b0b0c',
      },
    },
    monokai: {
      base: 'vs-dark', inherit: true,
      rules: [
        { token: 'comment', foreground: '88846f' }, { token: 'keyword', foreground: 'f92672' },
        { token: 'string', foreground: 'e6db74' }, { token: 'number', foreground: 'ae81ff' },
      ],
      colors: {
        'editor.background': '#272822', 'editor.foreground': '#f8f8f2', 'editor.lineHighlightBackground': '#3e3d32',
        'editorLineNumber.foreground': '#90908a', 'editorLineNumber.activeForeground': '#f8f8f2',
        'editor.selectionBackground': '#49483e', 'editorCursor.foreground': '#f8f8f0', 'editorIndentGuide.background1': '#464741',
        'minimap.background': '#272822',
      },
    },
    soloLight: {
      base: 'vs', inherit: true, rules: [],
      colors: {
        'editor.background': '#ffffff', 'editor.foreground': '#1f2328', 'editor.lineHighlightBackground': '#f3f4f6',
        'editorLineNumber.foreground': '#8c959f', 'editorLineNumber.activeForeground': '#1f2328',
        'editor.selectionBackground': '#b6d7ff', 'editorCursor.foreground': '#1f2328', 'editorIndentGuide.background1': '#d0d7de',
        'minimap.background': '#ffffff',
      },
    },
  };
  const themeBg = (id) => (themes[id] ? themes[id].colors['editor.background'] : '#1e1e1e');

  views.createEditorView = ({ store, actions, mount }) => {
    const appActions = window.soloStores.appStore.actions;
    const editorStore = window.soloStores.editorSettings;
    const mediaKindFn = window.soloStores.rightStore.mediaKind;

    const models = new Map(); // 路径 → Monaco 模型
    const originals = new Map(); // 路径 → 最近一次拉取/保存的原文
    const modelPaths = new Map(); // 模型 → 路径
    let currentPath = null;
    let lastRestoreTs = 0;
    let lastRevealTs = 0;
    let keymapDisposables = [];
    let monacoReady = false;

    const mediaPreview = views.createMediaPreview({
      mount,
      onSettled: (path) => actions.finishFileLoading(path),
    });
    const mdPreview = views.createMarkdownPreview({ mount });

    const emptyEl = ui.el('div', 'editor-empty');
    emptyEl.append(ui.el('span', 'editor-empty-title', '没有打开的文件'), ui.el('span', 'editor-empty-hint', '在右侧资源管理器中选择文件开始编辑'));
    mount.appendChild(emptyEl);

    const monacoHost = ui.el('div', 'monaco-host');
    mount.appendChild(monacoHost);

    const loadingEl = ui.el('div', 'editor-loading');
    loadingEl.append(ui.el('span', 'loading-spinner'), ui.el('span', 'loading-text', '正在打开文件…'));
    mount.appendChild(loadingEl);

    // md 右上角浮动【预览/编辑】切换按钮
    const mdToggle = ui.el('div', 'md-toggle');
    const previewBtn = ui.el('button', 'md-toggle-btn', '预览');
    const editBtn = ui.el('button', 'md-toggle-btn', '编辑');
    previewBtn.dataset.mdAction = 'preview';
    editBtn.dataset.mdAction = 'edit';
    previewBtn.addEventListener('click', () => {
      const path = store.get().activeFileId;
      if (path) actions.setMdMode(path, 'preview');
    });
    editBtn.addEventListener('click', () => {
      const path = store.get().activeFileId;
      if (path) actions.setMdMode(path, 'edit');
    });
    mdToggle.append(previewBtn, editBtn);
    mdToggle.hidden = true;
    mount.appendChild(mdToggle);

    // 编辑器内选区浮动按钮【添加到对话 / 复制】
    const floatBar = ui.el('div', 'editor-float-bar');
    const addChatBtn = ui.el('button', 'editor-float-btn', '添加到对话');
    const copyBtn = ui.el('button', 'editor-float-btn', '复制');
    floatBar.append(addChatBtn, copyBtn);
    floatBar.style.display = 'none';
    mount.appendChild(floatBar);

    const vsBase = new URL('../../node_modules/monaco-editor/min/vs', location.href).href;
    require.config({ paths: { vs: vsBase } });
    require(['vs/editor/editor.main'], () => {
      const monaco = window.monaco;
      monacoReady = true;

      Object.entries(themes).forEach(([id, def]) => monaco.editor.defineTheme(id, def));

      const editor = monaco.editor.create(monacoHost, {
        theme: editorStore.store.get().theme,
        fontSize: editorStore.store.get().fontSize,
        minimap: { enabled: true, showSlider: 'always', renderCharacters: false, maxColumn: 80 },
        wordWrap: editorStore.store.get().wordWrap ? 'on' : 'off',
        automaticLayout: true,
        scrollBeyondLastLine: false,
        renderLineHighlight: 'line',
        padding: { top: 4, bottom: 4 },
        tabSize: 4,
        contextmenu: false, // 使用自绘中文右键菜单
        fixedOverflowWidgets: true,
      });
      window.soloEditor = { editor, monaco };

      // —— 快捷键系统：按设置附加可释放的按键动作 ——
      const applyKeymap = (scheme) => {
        keymapDisposables.forEach((disposable) => disposable.dispose());
        keymapDisposables = [];
        const bindings = scheme === 'jetbrains'
          ? [
            [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyD, 'editor.action.copyLinesDownAction', '复制当前行'],
            [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, 'editor.action.deleteLines', '删除当前行'],
            [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyL, 'editor.action.formatDocument', '格式化文档'],
          ]
          : [
            [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyD, 'editor.action.copyLinesDownAction', '复制当前行'],
            [monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyK, 'editor.action.deleteLines', '删除当前行'],
            [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF, 'editor.action.formatDocument', '格式化文档'],
          ];
        bindings.forEach(([keybinding, command, label]) => {
          keymapDisposables.push(editor.addAction({
            id: `solo.keymap.${scheme}.${command}`,
            label,
            keybindings: [keybinding],
            run: () => editor.trigger('keymap', command, null),
          }));
        });
      };

      const applyEditorSettings = (settings) => {
        monaco.editor.setTheme(settings.theme);
        mount.style.setProperty('--editor-bg', themeBg(settings.theme));
        editor.updateOptions({
          fontSize: settings.fontSize,
          wordWrap: settings.wordWrap ? 'on' : 'off',
        });
        applyKeymap(settings.keymap);
      };
      applyEditorSettings(editorStore.store.get());
      editorStore.store.subscribe((settings) => applyEditorSettings(settings));

      // hover 注释：按 commentHover 规则取同一行右侧注释或向前最近注释
      monaco.languages.registerHoverProvider(hoverLanguages, {
        provideHover: (model, position) => {
          const word = model.getWordAtPosition(position);
          if (!word) return null;
          const doc = ui.commentHover.resolve(model.getLinesContent(), position.lineNumber);
          if (!doc) return null;
          return {
            contents: [{ value: doc }],
            range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
          };
        },
      });

      // Ctrl/Cmd+S → POST /api/file
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        if (currentPath && !mediaKindFn(currentPath)) actions.saveFile(currentPath, editor.getValue());
      });

      // 关闭未保存文件的「保存并关闭」取这里的最新缓冲（媒体预览没有文本缓冲，返回 null）
      actions.bindEditorBuffer(() => (currentPath && !mediaKindFn(currentPath) ? editor.getValue() : null));

      // —— 中文右键菜单（替代 Monaco 默认英文菜单）——
      monacoHost.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        const selection = editor.getSelection();
        const model = editor.getModel();
        const selectedText = model && selection ? model.getValueInRange(selection) : '';
        const hasSelection = !!(selection && !selection.isEmpty());
        const pasteAtSelection = (text) => {
          if (!text) return;
          editor.executeEdits('solo-paste', [{ range: selection || new monaco.Range(1, 1, 1, 1), text, forceMoveMarkers: true }]);
          editor.focus();
        };
        ui.showContextMenu({
          x: event.clientX,
          y: event.clientY,
          items: [
            { label: '撤销', shortcut: 'Ctrl+Z', onClick: () => editor.trigger('menu', 'undo', null) },
            { label: '重做', shortcut: 'Ctrl+Y', onClick: () => editor.trigger('menu', 'redo', null) },
            { separator: true },
            {
              label: '剪切',
              shortcut: 'Ctrl+X',
              disabled: !hasSelection,
              onClick: () => { window.soloBridge.clipboardWrite(selectedText); editor.executeEdits('solo-cut', [{ range: selection, text: '' }]); },
            },
            {
              label: '复制',
              shortcut: 'Ctrl+C',
              disabled: !hasSelection,
              onClick: () => window.soloBridge.clipboardWrite(selectedText),
            },
            {
              label: '粘贴',
              shortcut: 'Ctrl+V',
              onClick: () => Promise.resolve(window.soloBridge.clipboardRead()).then(pasteAtSelection),
            },
            { label: '全选', shortcut: 'Ctrl+A', onClick: () => editor.trigger('menu', 'editor.action.selectAll', null) },
            { separator: true },
            { label: '查找', shortcut: 'Ctrl+F', onClick: () => editor.trigger('menu', 'actions.find', null) },
            { separator: true },
            {
              label: '自动换行',
              checked: editorStore.store.get().wordWrap,
              onClick: () => editorStore.actions.toggleWordWrap(),
            },
            { label: '编辑器设置', icon: ui.icons.settings, onClick: () => appActions.openSettings('editor') },
          ],
        });
      });

      // —— 选区浮动按钮：仅在编辑器内选中非空字符时出现在选区旁 ——
      let floatTimer = null;
      const hideFloat = () => { floatBar.style.display = 'none'; };
      const updateFloat = () => {
        const selection = editor.getSelection();
        const model = editor.getModel();
        if (!selection || !model || selection.isEmpty() || !editor.hasTextFocus()) { hideFloat(); return; }
        const selectedText = model.getValueInRange(selection);
        if (!selectedText.trim()) { hideFloat(); return; }
        const end = selection.getEndPosition();
        const coords = editor.getScrolledVisiblePosition(end);
        if (!coords) { hideFloat(); return; }
        const hostRect = monacoHost.getBoundingClientRect();
        floatBar.style.display = 'flex';
        const barRect = floatBar.getBoundingClientRect();
        let left = hostRect.left + coords.left;
        left = Math.max(6, Math.min(left, window.innerWidth - barRect.width - 6));
        let top = hostRect.top + coords.top + coords.height + 6;
        if (top + barRect.height > window.innerHeight - 6) top = Math.max(6, hostRect.top + coords.top - barRect.height - 6);
        floatBar.style.left = `${left}px`;
        floatBar.style.top = `${top}px`;
      };
      const scheduleFloat = () => {
        clearTimeout(floatTimer);
        floatTimer = setTimeout(updateFloat, 30);
      };
      editor.onDidChangeCursorSelection(scheduleFloat);
      editor.onDidScrollChange(hideFloat);
      editor.onDidBlurEditorWidget(() => setTimeout(() => { if (!floatBar.matches(':hover')) updateFloat(); }, 120));

      floatBar.addEventListener('mousedown', (event) => event.preventDefault()); // 保持选区
      addChatBtn.addEventListener('click', () => {
        const path = store.get().activeFileId;
        const selection = editor.getSelection();
        const model = editor.getModel();
        if (!path || !selection || !model) return;
        const text = model.getValueInRange(selection);
        if (!text.trim()) return;
        const range = `${selection.startLineNumber}-${selection.endLineNumber}`;
        appActions.addToComposer('quote', { text, source: `${path.split(/[\\/]/).pop()}:${range}` });
        hideFloat();
      });
      copyBtn.addEventListener('click', () => {
        const selection = editor.getSelection();
        const model = editor.getModel();
        if (!selection || !model) return;
        window.soloBridge.clipboardWrite(model.getValueInRange(selection));
        hideFloat();
      });

      const showPath = (state, path) => {
        let model = models.get(path);
        if (!model) {
          const content = state.fileContents[path];
          if (content === undefined) return; // 内容还没拉回来，等下一次 store 通知
          model = monaco.editor.createModel(content, languageFor(path), monaco.Uri.file(path));
          originals.set(path, content);
          modelPaths.set(model, path);
          model.onDidChangeContent(() => actions.markDirty(path, model.getValue() !== originals.get(path)));
          models.set(path, model);
        }
        if (editor.getModel() !== model) editor.setModel(model);
      };

      store.subscribe((state) => {
        // 关闭的 TAB 释放模型与原文缓存
        for (const [path, model] of models) {
          if (state.openFiles.some((file) => file.id === path)) continue;
          if (editor.getModel() === model) editor.setModel(null);
          model.dispose();
          models.delete(path);
          modelPaths.delete(model);
          originals.delete(path);
        }

        const path = state.activeFileId;
        const isMd = !!path && /\.md$/i.test(path);
        const mdMode = isMd ? (state.mdMode[path] || 'preview') : null;
        const showMdPreview = isMd && mdMode === 'preview';
        const mediaKind = path ? mediaKindFn(path) : null;

        mount.classList.toggle('editor-host--empty', !path);
        mount.classList.toggle('editor-host--media', !!mediaKind && !showMdPreview);
        mount.classList.toggle('editor-host--md', showMdPreview);
        mount.classList.toggle('editor-host--loading', !!path && !!state.fileLoading);
        mdToggle.hidden = !isMd;
        if (isMd) {
          previewBtn.classList.toggle('md-toggle-btn--active', mdMode === 'preview');
          editBtn.classList.toggle('md-toggle-btn--active', mdMode === 'edit');
        } else {
          hideFloat();
        }

        if (!path) {
          currentPath = null;
          mediaPreview.clear();
          mdPreview.clear();
          editor.setModel(null);
        } else if (mediaKind) {
          currentPath = path;
          mdPreview.clear();
          hideFloat();
          mediaPreview.show(path, state.lan);
        } else if (showMdPreview) {
          currentPath = path;
          mediaPreview.clear();
          hideFloat();
          const content = state.fileContents[path];
          if (content !== undefined) mdPreview.show(path, content);
          else mdPreview.clear();
        } else {
          mediaPreview.clear();
          mdPreview.clear();
          const switched = path !== currentPath;
          currentPath = path;
          if (switched || !models.has(path)) {
            showPath(state, path);
            if (models.has(path) && mdMode !== 'preview') editor.focus();
          }
        }

        // 保存成功后原文基准更新为已保存内容
        if (currentPath && !mediaKind && !showMdPreview && !state.dirtyIds.includes(currentPath) && models.has(currentPath)) {
          const saved = state.fileContents[currentPath];
          if (saved !== undefined) originals.set(currentPath, saved);
        }

        // 时间线还原点：仅替换当前模型内容（不落盘），脏态自然标出
        const restore = state.restoreRequest;
        if (restore && restore.ts !== lastRestoreTs && restore.path === currentPath && models.has(currentPath)) {
          lastRestoreTs = restore.ts;
          models.get(currentPath).setValue(restore.content);
        }

        // 大纲点击：reveal 到对应行并聚焦
        const reveal = state.revealRequest;
        if (reveal && reveal.ts !== lastRevealTs && currentPath && !mediaKind && models.has(currentPath)) {
          lastRevealTs = reveal.ts;
          editor.setPosition({ lineNumber: reveal.line, column: reveal.column || 1 });
          editor.revealLineInCenter(reveal.line);
          editor.focus();
        }
      });
    });
  };
})();
