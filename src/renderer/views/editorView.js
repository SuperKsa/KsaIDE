// 编辑区视图：Monaco 本地自托管接入（vs/loader.js 已由 index.html 预载）
// 按扩展名定语言、暗色主题贴合右列深色编辑区、Ctrl+S 保存、脏态回写 store 驱动 TAB 圆点
// 精修：媒体文件显示 .media-preview（不走 Monaco）、无打开文件显示 .editor-empty、
//       大纲点击 reveal 到行、时间线还原仅替换模型内容（标脏不落盘）、hover provider 按大纲+doc 出文档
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

  // hover provider 覆盖 languageByExt 全部语言 + 纯文本（去重表）
  const hoverLanguages = [...new Set([...Object.values(languageByExt), 'plaintext'])];

  // 从大纲符号与光标位置构造 markdown 悬停：词法 word 精确匹配优先，其次取包含该行且列范围有效的最内层符号
  const buildHover = (items, model, position) => {
    const word = model.getWordAtPosition(position);
    const wordText = word ? word.text : '';
    const line = position.lineNumber;
    const column = position.column;
    const inSpan = (item) => {
      const endLine = item.endLine || item.line;
      if (line < item.line || line > endLine) return false;
      if (line === item.line && item.column && column < item.column && wordText !== item.name) return false;
      return true;
    };
    const spanOf = (item) => (item.endLine || item.line) - item.line;
    const hit =
      (wordText && items.find((item) => item.name === wordText)) ||
      items.filter(inSpan).sort((a, b) => spanOf(a) - spanOf(b))[0];
    if (!hit) return null;
    const lines = [`**${hit.kind || 'symbol'}** \`${hit.name}\``];
    if (hit.detail) lines.push(`\n\`\`\`\n${hit.detail}\n\`\`\``);
    if (hit.doc) lines.push(`\n${hit.doc}`);
    return { contents: [{ value: lines.join('\n') }] };
  };

  views.createEditorView = ({ store, actions, mount }) => {
    const models = new Map(); // 路径 → Monaco 模型（模型对象是视图私有缓存，不进 store）
    const originals = new Map(); // 路径 → 最近一次拉取/保存的原文，脏态 = 当前值 !== 原文
    const modelPaths = new Map(); // 模型 → 绝对路径（hover 反查路径，避开 Uri.fsPath 的归一化差异）
    const outlineCache = new Map(); // 路径 → { version, items }，hover 按 path+版本缓存大纲
    let currentPath = null;
    let lastRestoreTs = 0;
    let lastRevealTs = 0;
    let hoverRegistered = false;

    const mediaPreview = views.createMediaPreview({ mount });
    const emptyEl = ui.el('div', 'editor-empty');
    emptyEl.append(ui.el('span', 'editor-empty-title', '没有打开的文件'), ui.el('span', 'editor-empty-hint', '在右侧资源管理器中选择文件开始编辑'));
    mount.appendChild(emptyEl);
    // Monaco 独立宿主：Monaco 会把 monaco-editor 类加在宿主元素自身，独立一层才能在媒体/空态时整块隐藏
    const monacoHost = ui.el('div', 'monaco-host');
    mount.appendChild(monacoHost);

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

      const editor = monaco.editor.create(monacoHost, {
        theme: 'soloDark',
        fontSize: 12,
        minimap: { enabled: false },
        automaticLayout: true,
        scrollBeyondLastLine: false,
        renderLineHighlight: 'line',
        padding: { top: 4, bottom: 4 },
        tabSize: 4,
      });
      window.soloEditor = { editor, monaco }; // 验收钩子：探针/外部脚本取编辑器与 monaco 本体

      // hover provider：调 /api/file/outline 取符号 + doc，命中返回 markdown，找不到返回 null
      if (!hoverRegistered) {
        hoverRegistered = true;
        monaco.languages.registerHoverProvider(hoverLanguages, {
          provideHover: (model, position) => {
            const path = modelPaths.get(model);
            if (!path) return null;
            const cached = outlineCache.get(path);
            const load =
              cached && cached.version === model.getVersionId()
                ? Promise.resolve(cached.items)
                : fetch(`${store.get().lan}/api/file/outline?path=${encodeURIComponent(path)}`)
                    .then((response) => response.json())
                    .then((data) => {
                      const items = data.items || [];
                      outlineCache.set(path, { version: model.getVersionId(), items });
                      return items;
                    })
                    .catch(() => []);
            return load.then((items) => buildHover(items, model, position));
          },
        });
      }

      // Ctrl/Cmd+S → POST /api/file
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        if (currentPath && !window.soloStores.rightStore.mediaKind(currentPath)) actions.saveFile(currentPath, editor.getValue());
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
        editor.setModel(model);
      };

      store.subscribe((state) => {
        // 关闭的 TAB 释放模型与原文缓存（重开时重新拉取磁盘内容）
        for (const [path, model] of models) {
          if (state.openFiles.some((file) => file.id === path)) continue;
          if (editor.getModel() === model) editor.setModel(null);
          model.dispose();
          models.delete(path);
          modelPaths.delete(model);
          originals.delete(path);
        }

        const path = state.activeFileId;
        const mediaKind = path ? window.soloStores.rightStore.mediaKind(path) : null;
        mount.classList.toggle('editor-host--empty', !path);
        mount.classList.toggle('editor-host--media', !!mediaKind);

        if (!path) {
          currentPath = null;
          mediaPreview.clear();
          editor.setModel(null);
        } else if (mediaKind) {
          // 媒体预览期间仅用 CSS 隐藏 Monaco（Monaco setModel(null) 会清空宿主 DOM，切回文本时不必重建）
          currentPath = path;
          mediaPreview.show(path, state.lan);
        } else {
          mediaPreview.clear();
          const switched = path !== currentPath;
          currentPath = path;
          // 切换 TAB 或内容刚拉回（模型尚未建）都走 showPath；建模成功后再聚焦
          if (switched || !models.has(path)) {
            showPath(state, path);
            if (models.has(path)) editor.focus();
          }
        }

        // 保存成功后 fileContents 前移、且已不脏 → 原文基准更新为已保存内容
        if (currentPath && !mediaKind && !state.dirtyIds.includes(currentPath) && models.has(currentPath)) {
          const saved = state.fileContents[currentPath];
          if (saved !== undefined) originals.set(currentPath, saved);
        }

        // 时间线还原点：仅替换当前模型内容（不落盘），脏态由 onDidChangeContent 自然标出
        const restore = state.restoreRequest;
        if (restore && restore.ts !== lastRestoreTs && restore.path === currentPath && models.has(currentPath)) {
          lastRestoreTs = restore.ts;
          models.get(currentPath).setValue(restore.content);
        }

        // 大纲点击：reveal 到对应行并聚焦（ts 变化才执行，避免重复触发）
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
