<script setup>
// 编辑区：Monaco 本地自托管（AMD vs/loader.js 已由 index.html 预载）+ md 预览 / 媒体预览 + 选区浮动按钮
// minimap / 自动换行 / 4 套配色 / 快捷键系统 / 中文右键菜单 / hover 注释 / 大纲跳转 / 时间线还原
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { useRightStore, mediaKind } from '@/stores/rightStore.js';
import { useEditorSettingsStore } from '@/stores/editorSettingsStore.js';
import { showContextMenu } from '@/services/contextMenu.js';
import { resolve as resolveComment } from '@/lib/commentHover.js';
import MediaPreview from './MediaPreview.vue';
import MarkdownPreview from './MarkdownPreview.vue';

const appStore = useAppStore();
const rightStore = useRightStore();
const editorSettings = useEditorSettingsStore();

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

const hostEl = ref(null);
const monacoHostEl = ref(null);
const floatEl = ref(null);
const float = reactive({ visible: false, left: 0, top: 0 });

const models = new Map();
const originals = new Map();
const modelPaths = new Map();
let currentPath = null;
let lastRestoreTs = 0;
let lastRevealTs = 0;
let keymapDisposables = [];
let monacoReady = false;
let monaco = null;
let editor = null;
let floatTimer = null;

// —— 视图状态计算 ——
const activePath = computed(() => rightStore.activeFileId);
const activeContent = computed(() => (activePath.value ? rightStore.fileContents[activePath.value] : undefined));
const isMd = computed(() => !!activePath.value && /\.md$/i.test(activePath.value));
const mdMode = computed(() => (isMd.value ? (rightStore.mdMode[activePath.value] || 'preview') : null));
const showMdPreview = computed(() => isMd.value && mdMode.value === 'preview');
const activeMediaKind = computed(() => (activePath.value ? mediaKind(activePath.value) : null));
const hostClasses = computed(() => ({
  'editor-host--empty': !activePath.value,
  'editor-host--media': !!activeMediaKind.value && !showMdPreview.value,
  'editor-host--md': showMdPreview.value,
  'editor-host--loading': !!activePath.value && !!rightStore.fileLoading,
}));

const setMdMode = (mode) => {
  if (activePath.value) rightStore.setMdMode(activePath.value, mode);
};

// —— 右键菜单（中文，含编辑器设置）——
const onEditorContextMenu = (event) => {
  if (!monacoReady || !editor) return;
  const selection = editor.getSelection();
  const model = editor.getModel();
  const selectedText = model && selection ? model.getValueInRange(selection) : '';
  const hasSelection = !!(selection && !selection.isEmpty());
  const pasteAtSelection = (text) => {
    if (!text) return;
    editor.executeEdits('solo-paste', [{ range: selection || new monaco.Range(1, 1, 1, 1), text, forceMoveMarkers: true }]);
    editor.focus();
  };
  showContextMenu({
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
      { label: '复制', shortcut: 'Ctrl+C', disabled: !hasSelection, onClick: () => window.soloBridge.clipboardWrite(selectedText) },
      { label: '粘贴', shortcut: 'Ctrl+V', onClick: () => Promise.resolve(window.soloBridge.clipboardRead()).then(pasteAtSelection) },
      { label: '全选', shortcut: 'Ctrl+A', onClick: () => editor.trigger('menu', 'editor.action.selectAll', null) },
      { separator: true },
      { label: '查找', shortcut: 'Ctrl+F', onClick: () => editor.trigger('menu', 'actions.find', null) },
      { separator: true },
      { label: '自动换行', checked: editorSettings.wordWrap, onClick: () => editorSettings.toggleWordWrap() },
      { label: '编辑器设置', icon: 'settings', onClick: () => appStore.openSettings('editor') },
    ],
  });
};

// —— 选区浮动按钮【添加到对话 / 复制】——
const hideFloat = () => {
  float.visible = false;
};
const updateFloat = async () => {
  if (!editor) return;
  const selection = editor.getSelection();
  const model = editor.getModel();
  if (!selection || !model || selection.isEmpty() || !editor.hasTextFocus()) { hideFloat(); return; }
  const selectedText = model.getValueInRange(selection);
  if (!selectedText.trim()) { hideFloat(); return; }
  const end = selection.getEndPosition();
  const coords = editor.getScrolledVisiblePosition(end);
  if (!coords) { hideFloat(); return; }
  float.visible = true;
  await nextTick();
  const bar = floatEl.value;
  if (!bar || !hostEl.value) return;
  const hostRect = monacoHostEl.value.getBoundingClientRect();
  const barRect = bar.getBoundingClientRect();
  let left = hostRect.left + coords.left;
  left = Math.max(6, Math.min(left, window.innerWidth - barRect.width - 6));
  let top = hostRect.top + coords.top + coords.height + 6;
  if (top + barRect.height > window.innerHeight - 6) top = Math.max(6, hostRect.top + coords.top - barRect.height - 6);
  float.left = left;
  float.top = top;
};
const scheduleFloat = () => {
  clearTimeout(floatTimer);
  floatTimer = setTimeout(updateFloat, 30);
};
const addSelectionToChat = () => {
  if (!editor) return;
  const path = rightStore.activeFileId;
  const selection = editor.getSelection();
  const model = editor.getModel();
  if (!path || !selection || !model) return;
  const text = model.getValueInRange(selection);
  if (!text.trim()) return;
  const range = `${selection.startLineNumber}-${selection.endLineNumber}`;
  appStore.addToComposer('quote', { text, source: `${path.split(/[\\/]/).pop()}:${range}` });
  hideFloat();
};
const copySelection = () => {
  if (!editor) return;
  const selection = editor.getSelection();
  const model = editor.getModel();
  if (!selection || !model) return;
  window.soloBridge.clipboardWrite(model.getValueInRange(selection));
  hideFloat();
};

// —— 模型内容同步 ——
const showPath = (path) => {
  let model = models.get(path);
  if (!model) {
    const content = rightStore.fileContents[path];
    if (content === undefined) return; // 内容还没拉回来，等下一次 store 通知
    model = monaco.editor.createModel(content, languageFor(path), monaco.Uri.file(path));
    originals.set(path, content);
    modelPaths.set(model, path);
    model.onDidChangeContent(() => rightStore.markDirty(path, model.getValue() !== originals.get(path)));
    models.set(path, model);
  }
  if (editor.getModel() !== model) editor.setModel(model);
};

const syncState = () => {
  if (!monacoReady || !editor) return;
  const openFiles = rightStore.openFiles;
  const dirtyIds = rightStore.dirtyIds;
  const fileContents = rightStore.fileContents;
  const mdModeMap = rightStore.mdMode;
  // 关闭的 TAB 释放模型与原文缓存
  for (const [path, model] of models) {
    if (openFiles.some((file) => file.id === path)) continue;
    if (editor.getModel() === model) editor.setModel(null);
    model.dispose();
    models.delete(path);
    modelPaths.delete(model);
    originals.delete(path);
  }
  const path = rightStore.activeFileId;
  const isMdFile = !!path && /\.md$/i.test(path);
  const fileMdMode = isMdFile ? (mdModeMap[path] || 'preview') : null;
  const inMdPreview = isMdFile && fileMdMode === 'preview';
  const mk = path ? mediaKind(path) : null;

  if (!path) {
    currentPath = null;
    editor.setModel(null);
  } else if (mk) {
    currentPath = path;
    hideFloat();
  } else if (inMdPreview) {
    currentPath = path;
    hideFloat();
  } else {
    const switched = path !== currentPath;
    currentPath = path;
    if (switched || !models.has(path)) {
      showPath(path);
      if (models.has(path) && fileMdMode !== 'preview') editor.focus();
    }
  }

  // 保存成功后原文基准更新为已保存内容
  if (currentPath && !mk && !inMdPreview && !dirtyIds.includes(currentPath) && models.has(currentPath)) {
    const saved = fileContents[currentPath];
    if (saved !== undefined) originals.set(currentPath, saved);
  }
  // 时间线还原点：仅替换当前模型内容（不落盘），脏态自然标出
  const restore = rightStore.restoreRequest;
  if (restore && restore.ts !== lastRestoreTs && restore.path === currentPath && models.has(currentPath)) {
    lastRestoreTs = restore.ts;
    models.get(currentPath).setValue(restore.content);
  }
  // 大纲点击：reveal 到对应行并聚焦
  const reveal = rightStore.revealRequest;
  if (reveal && reveal.ts !== lastRevealTs && currentPath && !mk && models.has(currentPath)) {
    lastRevealTs = reveal.ts;
    editor.setPosition({ lineNumber: reveal.line, column: reveal.column || 1 });
    editor.revealLineInCenter(reveal.line);
    editor.focus();
  }
};

// —— 设置应用（主题 / 字号 / 换行 / 快捷键）——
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

const applyEditorSettings = () => {
  if (!monacoReady || !editor) return;
  monaco.editor.setTheme(editorSettings.theme);
  if (hostEl.value) hostEl.value.style.setProperty('--editor-bg', themeBg(editorSettings.theme));
  editor.updateOptions({
    fontSize: editorSettings.fontSize,
    wordWrap: editorSettings.wordWrap ? 'on' : 'off',
  });
  applyKeymap(editorSettings.keymap);
};

const initMonaco = () => {
  monaco = window.monaco;
  monacoReady = true;

  Object.entries(themes).forEach(([id, def]) => monaco.editor.defineTheme(id, def));
  editor = monaco.editor.create(monacoHostEl.value, {
    theme: editorSettings.theme,
    fontSize: editorSettings.fontSize,
    minimap: { enabled: true, showSlider: 'always', renderCharacters: false, maxColumn: 80 },
    wordWrap: editorSettings.wordWrap ? 'on' : 'off',
    automaticLayout: true,
    scrollBeyondLastLine: false,
    renderLineHighlight: 'line',
    padding: { top: 4, bottom: 4 },
    tabSize: 4,
    contextmenu: false, // 使用自绘中文右键菜单
    fixedOverflowWidgets: true,
  });
  window.soloEditor = { editor, monaco };
  applyEditorSettings();

  // hover 注释：按 commentHover 规则取同一行右侧注释或向前最近注释
  monaco.languages.registerHoverProvider(hoverLanguages, {
    provideHover: (model, position) => {
      const word = model.getWordAtPosition(position);
      if (!word) return null;
      const doc = resolveComment(model.getLinesContent(), position.lineNumber);
      if (!doc) return null;
      return {
        contents: [{ value: doc }],
        range: new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn),
      };
    },
  });

  // Ctrl/Cmd+S → POST /api/file
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
    if (currentPath && !mediaKind(currentPath)) rightStore.saveFile(currentPath, editor.getValue());
  });

  // 关闭未保存文件的「保存并关闭」取这里的最新缓冲（媒体预览返回 null）
  rightStore.bindEditorBuffer(() => (currentPath && !mediaKind(currentPath) ? editor.getValue() : null));

  // 选区浮动按钮监听
  editor.onDidChangeCursorSelection(scheduleFloat);
  editor.onDidScrollChange(hideFloat);
  editor.onDidBlurEditorWidget(() => setTimeout(() => {
    if (!floatEl.value || !floatEl.value.matches(':hover')) updateFloat();
  }, 120));

  syncState();
};

watch(
  () => [rightStore.openFiles, rightStore.activeFileId, rightStore.dirtyIds, rightStore.fileContents, rightStore.mdMode, rightStore.restoreRequest, rightStore.revealRequest],
  syncState,
  { immediate: true }
);
watch(
  () => [editorSettings.theme, editorSettings.keymap, editorSettings.wordWrap, editorSettings.fontSize],
  () => applyEditorSettings()
);

onMounted(() => {
  // Monaco AMD 分发目录：dev 由 Vite 中间件托管，构建态拷贝到 out/renderer/monaco-vs
  const vsBase = new URL('./monaco-vs', location.href).href;
  window.require.config({ paths: { vs: vsBase } });
  window.require(['vs/editor/editor.main'], initMonaco);
});

onBeforeUnmount(() => {
  clearTimeout(floatTimer);
  if (editor) editor.dispose();
  models.forEach((model) => { if (!model.isDisposed()) model.dispose(); });
});
</script>

<template>
  <div ref="hostEl" class="editor-host" :class="hostClasses">
    <div class="editor-empty">
      <span class="editor-empty-title">没有打开的文件</span>
      <span class="editor-empty-hint">在右侧资源管理器中选择文件开始编辑</span>
    </div>
    <div ref="monacoHostEl" class="monaco-host" @contextmenu.prevent="onEditorContextMenu"></div>
    <div class="editor-loading">
      <span class="loading-spinner"></span>
      <span class="loading-text">正在打开文件…</span>
    </div>
    <div class="md-toggle" :hidden="!isMd">
      <button
        type="button"
        class="md-toggle-btn"
        data-md-action="preview"
        :class="{ 'md-toggle-btn--active': mdMode === 'preview' }"
        @click="setMdMode('preview')"
      >预览</button>
      <button
        type="button"
        class="md-toggle-btn"
        data-md-action="edit"
        :class="{ 'md-toggle-btn--active': mdMode === 'edit' }"
        @click="setMdMode('edit')"
      >编辑</button>
    </div>
    <div
      v-show="float.visible"
      ref="floatEl"
      class="editor-float-bar"
      :style="{ left: `${float.left}px`, top: `${float.top}px` }"
    >
      <button type="button" class="editor-float-btn" @mousedown.prevent @click="addSelectionToChat">添加到对话</button>
      <button type="button" class="editor-float-btn" @mousedown.prevent @click="copySelection">复制</button>
    </div>
    <MediaPreview v-if="activeMediaKind && !showMdPreview" :path="activePath" :lan="rightStore.lan" />
    <MarkdownPreview v-if="showMdPreview" :path="activePath" :content="activeContent || ''" />
  </div>
</template>
