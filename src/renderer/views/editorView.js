// 编辑区视图：Monaco 本地自托管接入（vs/loader.js 已由 index.html 预载）
// 按扩展名定语言、暗色主题贴合右列深色编辑区、Ctrl+S 保存、脏态回写 store 驱动 TAB 圆点
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  // 扩展名 → Monaco 语言 id（表驱动，未命中按纯文本）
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

  views.createEditorView = ({ store, actions, mount }) => {
    const models = new Map(); // 路径 → Monaco 模型（模型对象是视图私有缓存，不进 store）
    const originals = new Map(); // 路径 → 最近一次拉取/保存的原文，脏态 = 当前值 !== 原文
    let currentPath = null;

    const vsBase = new URL('../../node_modules/monaco-editor/min/vs', location.href).href;
    require.config({ paths: { vs: vsBase } });
    require(['vs/editor/editor.main'], () => {
      const monaco = window.monaco;

      // 暗色主题：基底 vs-dark，配色对齐右列深色编辑区与终端 #252526 质感
      monaco.editor.defineTheme('soloDark', {
        base: 'vs-dark',
        inherit: true,
        rules: [],
        colors: {
          'editor.background': '#1e1e1e',
          'editor.foreground': '#d4d4d4',
          'editor.lineHighlightBackground': '#2a2d2e',
          'editorLineNumber.foreground': '#6e7681',
          'editorLineNumber.activeForeground': '#c6c6c6',
          'editor.selectionBackground': '#264f78',
          'editorCursor.foreground': '#aeafad',
          'editorIndentGuide.background1': '#333333',
        },
      });

      const editor = monaco.editor.create(mount, {
        theme: 'soloDark',
        fontSize: 12,
        minimap: { enabled: false },
        automaticLayout: true,
        scrollBeyondLastLine: false,
        renderLineHighlight: 'line',
        padding: { top: 4, bottom: 4 },
        tabSize: 4,
      });

      // Ctrl/Cmd+S → POST /api/file
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        if (currentPath) actions.saveFile(currentPath, editor.getValue());
      });

      const showPath = (state, path) => {
        let model = models.get(path);
        if (!model) {
          const content = state.fileContents[path];
          if (content === undefined) return; // 内容还没拉回来，等下一次 store 通知
          model = monaco.editor.createModel(content, languageFor(path), monaco.Uri.file(path));
          originals.set(path, content);
          model.onDidChangeContent(() => actions.markDirty(path, model.getValue() !== originals.get(path)));
          models.set(path, model);
        }
        editor.setModel(model);
      };

      store.subscribe((state) => {
        // 关闭的 TAB 释放模型与原文缓存（重开时重新拉取磁盘内容）
        for (const [path, model] of models) {
          if (state.openFiles.some((file) => file.id === path)) continue;
          model.dispose();
          models.delete(path);
          originals.delete(path);
        }

        const switched = state.activeFileId !== currentPath;
        if (switched) {
          currentPath = state.activeFileId;
          if (!currentPath) editor.setModel(null);
        }
        // 切换 TAB 或内容刚拉回（模型尚未建）都走 showPath；建模成功后再聚焦
        if (currentPath && (switched || !models.has(currentPath))) {
          showPath(state, currentPath);
          if (models.has(currentPath)) editor.focus();
        }

        // 保存成功后 fileContents 前移、且已不脏 → 原文基准更新为已保存内容
        if (currentPath && !state.dirtyIds.includes(currentPath) && models.has(currentPath)) {
          const saved = state.fileContents[currentPath];
          if (saved !== undefined) originals.set(currentPath, saved);
        }
      });
    });
  };
})();
