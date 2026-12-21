// 第 6 轮精修验收探针（合并原 tmp-rightProbe 29 项 + tmp-leftProbe 39 项 = 68 项）
// 顺序：右列精修（布局方位/拖拽/侧栏 TAB/大纲/时间线还原/hover/媒体预览/关闭动作）→
//       左列精修（Trae 消息流/会议卡片实时过程/步骤行/发送框/全界面字号 12px/Ctrl+W/退出确认）
// 运行：SOLO_DATA_DIR=<临时目录> npx electron test/refineProbe.js（退出码 0=全部通过；产出 docs/screenshots/refine-*.png）
const { app, BrowserWindow, ipcMain } = require('electron');
const { fork } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { ipcChannels } = require('../src/main/ipcChannels');

const shotDir = path.join(__dirname, '..', 'docs', 'screenshots');
// 数据目录：优先外层 SOLO_DATA_DIR（mktemp 隔离）；未提供则自建临时目录并在结束时清理
const ownDataDir = !process.env.SOLO_DATA_DIR;
const dataDir = process.env.SOLO_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'solo-refine-'));
const consoleIssues = [];
let coreHost = null;
let shotPoller = null;

// —— 右列精修探针脚本（渲染层内执行） ——
const rightScript = `(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
  const q = (selector) => document.querySelector(selector);
  const qa = (selector) => Array.from(document.querySelectorAll(selector));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (fn, timeout = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const value = await fn();
      if (value) return value;
      await sleep(150);
    }
    return fn();
  };
  const shoot = async (name) => {
    window.__pendingShot = name;
    await until(() => window.__pendingShot === null, 5000);
  };
  const rect = (selector) => q(selector).getBoundingClientRect();
  const right = window.soloStores.rightStore;
  const actions = right.actions;
  const state = () => right.store.get();

  // 0) 等 core 与右列就绪，尺寸复位默认值
  await until(() => state().lan && q('.right-sidebar') && q('.monaco-editor .view-lines'), 15000);
  const lan = state().lan;
  check('core 已连接', !!lan, lan || '');
  check('window.soloEditor 钩子存在', !!(window.soloEditor && window.soloEditor.editor && window.soloEditor.monaco));
  check('Monaco 挂载（.editor-host 内）', qa('.editor-host .monaco-editor').length > 0,
    'nodes=' + qa('.editor-host .monaco-editor').length + ' hostChildren=' + Array.from(q('.editor-host').children).map((c) => c.className.slice(0, 60)).join(' | '));
  actions.resizeSidebar(248);
  actions.resizeTerminal(230);
  await sleep(250);
  check('默认侧栏宽度 248', Math.abs(rect('.right-sidebar').width - 248) <= 1, String(rect('.right-sidebar').width));
  check('默认终端高度 230', Math.abs(rect('.terminal-section').height - 230) <= 1, String(rect('.terminal-section').height));

  // 1) 布局方位：侧栏在编辑器右、终端 TAB 在内容右、文件 TAB 栏无 git 按钮
  const editorRect = rect('.editor-column');
  const sideRect = rect('.right-sidebar');
  check('.right-sidebar 在编辑器右侧', sideRect.left >= editorRect.right - 1, 'editor.right=' + Math.round(editorRect.right) + ' sidebar.left=' + Math.round(sideRect.left));
  const contentRect = rect('.terminal-content');
  const tabsRect = rect('.terminal-tabs');
  check('.terminal-tabs 在 .terminal-content 右侧', tabsRect.left >= contentRect.right - 1, 'content.right=' + Math.round(contentRect.right) + ' tabs.left=' + Math.round(tabsRect.left));
  check('文件 TAB 栏无 git 图标按钮', qa('.file-tabbar .solo-icon-btn').length === 0);

  // 2) 拖拽：真实 MouseEvent 触发 resizer 监听
  const drag = (selector, dx, dy) => {
    const el = q(selector);
    const r = el.getBoundingClientRect();
    const x = r.left + Math.max(1, r.width / 2);
    const y = r.top + Math.max(1, r.height / 2);
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
    window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x + dx, clientY: y + dy }));
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x + dx, clientY: y + dy }));
  };
  const w0 = rect('.right-sidebar').width;
  drag('.resizer--sidebar', -60, 0); // 向左拖 → 侧栏变宽
  await sleep(200);
  const w1 = rect('.right-sidebar').width;
  check('拖 .resizer--sidebar 侧栏变宽', w1 > w0 + 40 && state().sidebarWidth > 248, 'before=' + w0 + ' after=' + w1 + ' store=' + state().sidebarWidth);
  const h0 = rect('.terminal-section').height;
  drag('.resizer--terminal', 0, -50); // 向上拖 → 终端变高
  await sleep(200);
  const h1 = rect('.terminal-section').height;
  check('拖 .resizer--terminal 终端变高', h1 > h0 + 30 && state().terminalHeight > 230, 'before=' + h0 + ' after=' + h1 + ' store=' + state().terminalHeight);
  // 拖拽后尺寸截图（用动作把尺寸定格在变化明显的状态）
  actions.resizeSidebar(300);
  actions.resizeTerminal(190);
  await sleep(300);
  await shoot('refine-right-resized');
  actions.resizeSidebar(248);
  actions.resizeTerminal(230);
  await sleep(250);

  // 3) 侧栏 TAB：资源管理器 ⇄ 源代码管理
  const scmTab = q('.sidebar-tab[data-sidebar-tab="scm"]');
  const explorerTab = q('.sidebar-tab[data-sidebar-tab="explorer"]');
  scmTab.click();
  await sleep(200);
  const scmShown = getComputedStyle(q('.source-control-view')).display !== 'none';
  const explorerHidden = getComputedStyle(q('.explorer-view')).display === 'none';
  check('点源代码管理 → .source-control-view 显示、.explorer-view 隐藏', scmShown && explorerHidden && state().sidebarTab === 'scm', 'scm=' + scmShown + ' explorerHidden=' + explorerHidden);
  await until(() => q('.git-branch') && /分支|未连接/.test(q('.git-branch').textContent), 6000);
  check('源代码管理分支显示', /分支/.test(q('.git-branch').textContent), q('.git-branch').textContent);
  await sleep(350);
  await shoot('refine-right-scm');
  explorerTab.click();
  await sleep(200);
  const restoredExplorer = getComputedStyle(q('.explorer-view')).display !== 'none' && getComputedStyle(q('.source-control-view')).display === 'none';
  check('点回资源管理器恢复', restoredExplorer && state().sidebarTab === 'explorer', 'explorer=' + getComputedStyle(q('.explorer-view')).display);

  // 4) 大纲：打开 sendBox.js → 行 ≥3 → 点击跳行
  const root = state().tree[0].id;
  const openPath = (rel) => actions.openFile(root + '/' + rel);
  await openPath('src/renderer/views/sendBox.js');
  const outlineRows = await until(() => {
    const rows = qa('.outline-row');
    return rows.length >= 3 ? rows : null;
  }, 10000);
  check('大纲行 ≥3', !!outlineRows, outlineRows ? '行数=' + outlineRows.length : '超时，当前行数=' + qa('.outline-row').length);
  const targetRow = (outlineRows && outlineRows.find((row) => Number(row.dataset.line) > 2)) || (outlineRows && outlineRows[0]);
  const targetLine = targetRow ? Number(targetRow.dataset.line) : 0;
  if (targetRow) targetRow.click();
  const revealed = await until(() => {
    const pos = window.soloEditor.editor.getPosition();
    return pos && pos.lineNumber === targetLine;
  }, 5000);
  check('点击大纲行编辑器跳到该行', !!revealed, 'target=' + targetLine + ' pos=' + (window.soloEditor.editor.getPosition() || {}).lineNumber);
  const outlineFile = q('.sidebar-panel[data-panel="outline"] .sidebar-panel-file');
  check('大纲标题右侧显示当前文件名', !!outlineFile && /sendBox\\.js/.test(outlineFile.textContent), outlineFile ? outlineFile.textContent : '');
  await sleep(350);
  await shoot('refine-right-explorer');

  // 5) hover provider：定位到首个大纲符号名上触发 showHover
  const symbol = state().outline[0];
  if (symbol) {
    const editor = window.soloEditor.editor;
    editor.focus();
    editor.setPosition({ lineNumber: symbol.line, column: symbol.column || 1 });
    editor.revealLineInCenter(symbol.line);
    editor.trigger('probe', 'editor.action.showHover', {});
    const hoverEl = await until(() => {
      const el = q('.monaco-hover');
      return el && el.textContent.trim().length ? el : null;
    }, 6000);
    const hoverText = hoverEl ? hoverEl.textContent : '';
    check('hover 文档含符号名/注释', !!hoverEl && hoverText.includes(symbol.name), symbol.name + ' → ' + hoverText.slice(0, 70));
  } else {
    check('hover 文档含符号名/注释', false, '大纲为空');
  }

  // 6) 时间线：临时文件造 2 条 AI 快照 → 点旧快照仅改模型 → Ctrl+S 才落盘
  const tmpPath = root + '/refine-right-tmp.txt';
  const v1 = 'version-one 第一版内容\\n';
  const v2 = 'version-two 第二版内容\\n';
  const postJson = (url, body) => fetch(lan + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  await postJson('/api/file', { path: tmpPath, content: v1, source: 'ai' });
  await postJson('/api/file', { path: tmpPath, content: v2, source: 'ai' });
  await openPath('refine-right-tmp.txt');
  const timelineRows = await until(() => {
    const rows = qa('.timeline-row');
    return rows.length >= 2 ? rows : null;
  }, 10000);
  check('时间线列表 ≥2 行', !!timelineRows, timelineRows ? '行数=' + timelineRows.length + ' :: ' + timelineRows.map((r) => r.textContent).join(' | ') : '超时，当前行数=' + qa('.timeline-row').length);
  check('时间线 source 徽标（AI 修改）', !!timelineRows && timelineRows[0].textContent.includes('AI 修改'), timelineRows ? timelineRows[0].textContent : '');
  const diskRead = async () => (await fetch(lan + '/api/file?path=' + encodeURIComponent(tmpPath)).then((r) => r.json())).content;
  const editorValue = () => window.soloEditor.editor.getValue();
  await until(() => editorValue().includes('version-two'), 6000);
  const oldRow = timelineRows && timelineRows[timelineRows.length - 1];
  if (oldRow) oldRow.click();
  const restored = await until(() => editorValue() === v1, 6000);
  check('点旧快照 → 编辑器值变为旧内容', !!restored, JSON.stringify(editorValue().slice(0, 40)));
  const diskBefore = await diskRead();
  check('还原只改模型不落盘（磁盘仍为 v2）', diskBefore === v2, JSON.stringify(diskBefore.slice(0, 40)));
  const dirtyShown = await until(() => {
    const tab = q('.file-tabs .solo-tab--active .solo-tab-title');
    return tab && tab.textContent.includes('●');
  }, 4000);
  check('还原后 TAB 标脏', !!dirtyShown);
  await sleep(350);
  await shoot('refine-right-timeline');
  // Ctrl+S 保存后磁盘才变
  const area = q('.monaco-editor .inputarea') || q('.monaco-editor textarea');
  window.soloEditor.editor.focus();
  if (area) area.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', keyCode: 83, ctrlKey: true, bubbles: true, cancelable: true }));
  const savedDisk = await until(async () => ((await diskRead()) === v1 ? v1 : null), 8000);
  check('Ctrl+S 后磁盘才变为旧内容', !!savedDisk, JSON.stringify((await diskRead()).slice(0, 40)));
  const grewTimeline = await until(() => qa('.timeline-row').length >= 3, 6000);
  check('保存后时间线自动刷新（≥3 行）', !!grewTimeline, '行数=' + qa('.timeline-row').length);
  // 先切走再删临时文件（避免删除后仍有在途 outline 请求打到已删文件产生 404 噪音）
  actions.switchFile(state().openFiles[0].id);
  await sleep(250);
  await actions.removeFile(tmpPath);

  // 7) 媒体预览：打开 png → .media-preview img，Monaco 隐藏
  await openPath('build/icons/icon-128.png');
  const mediaImg = await until(() => {
    const img = q('.media-preview img');
    return img && img.getAttribute('src').includes('/api/file/raw') && img.complete && img.naturalWidth > 0 ? img : null;
  }, 10000);
  const monacoNodes = qa('.editor-host .monaco-editor');
  const monacoHostEl = q('.monaco-host');
  const monacoHidden = !!monacoHostEl && getComputedStyle(monacoHostEl).display === 'none' && monacoNodes.every((el) => el.getClientRects().length === 0);
  const mediaClass = q('.editor-host') && q('.editor-host').classList.contains('editor-host--media');
  check('打开 png → .media-preview img 加载且 Monaco 隐藏', !!mediaImg && !!mediaClass && monacoNodes.length > 0 && monacoHidden,
    (mediaImg ? 'w=' + mediaImg.naturalWidth : '超时') + ' mediaClass=' + mediaClass + ' monaco节点=' + monacoNodes.length +
    ' hostDisplay=' + (monacoHostEl ? getComputedStyle(monacoHostEl).display : 'none') + ' 绘制矩形=' + monacoNodes.map((el) => el.getClientRects().length).join(','));
  await sleep(450);
  await shoot('refine-right-media');

  // 8) 从媒体切回文本 + Ctrl+W 依赖的关闭动作（关闭到 0 显示空态 / 重开恢复 / 关闭当前终端）
  await openPath('src/renderer/views/sendBox.js');
  await until(() => qa('.outline-row').length >= 3, 6000);
  const backToText = await until(() => {
    const monaco = q('.editor-host .monaco-editor');
    return monaco && getComputedStyle(monaco).display !== 'none' && window.soloEditor.editor.getValue().includes('soloUi');
  }, 6000);
  check('媒体后切回文本 Monaco 恢复显示', !!backToText, 'nodes=' + qa('.editor-host .monaco-editor').length);
  let guard = 0;
  while (state().openFiles.length && guard < 12) {
    actions.closeActiveFile();
    guard += 1;
    await sleep(80);
  }
  const emptyShown = await until(() => q('.editor-host--empty') && getComputedStyle(q('.editor-empty')).display !== 'none', 4000);
  check('closeActiveFile 关到 0 → .editor-empty', state().openFiles.length === 0 && state().activeFileId === null && !!emptyShown, 'openFiles=' + state().openFiles.length + ' active=' + state().activeFileId);
  await openPath('package.json');
  const reopened = await until(() => {
    const monaco = q('.editor-host .monaco-editor');
    const lines = q('.monaco-editor .view-lines');
    return monaco && getComputedStyle(monaco).display !== 'none' && lines && lines.textContent.includes('solo-studio');
  }, 8000);
  check('空态后重新打开文件 Monaco 恢复', !!reopened, 'nodes=' + qa('.editor-host .monaco-editor').length + ' hostChildren=' + Array.from(q('.editor-host').children).map((c) => c.className.slice(0, 40)).join(' | '));
  const termCount = state().terminals.length;
  await actions.createTerminal();
  await until(() => state().terminals.length === termCount + 1, 6000);
  await actions.closeActiveTerminal();
  const closedTerm = await until(() => state().terminals.length === termCount, 6000);
  check('closeActiveTerminal 关闭当前终端', !!closedTerm, termCount + ' → ' + state().terminals.length);

  return results;
})()`;

// —— 左列精修探针脚本（渲染层内执行） ——
const leftScript = `(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail: detail || '' });
  const q = (selector) => document.querySelector(selector);
  const qa = (selector) => Array.from(document.querySelectorAll(selector));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (fn, timeout = 8000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const value = await fn();
      if (value) return value;
      await sleep(120);
    }
    return fn();
  };
  const shoot = async (name) => {
    console.log('[left] SHOT_REQUEST ' + name);
    window.__pendingShot = name;
    await until(() => window.__pendingShot === null, 5000);
    console.log('[left] SHOT_DONE ' + name);
  };
  const { store, actions, selectors } = window.soloStores.appStore;
  const right = window.soloStores.rightStore;
  const lan = await until(() => store.get().coreLan);
  const api = async (p, body) => {
    const res = await fetch(lan + p, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json() };
  };
  const peek = (p) => fetch(lan + p).then((r) => r.json());
  const ctrlW = (target) => {
    const ev = new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true });
    (target || document.activeElement || document.body).dispatchEvent(ev);
  };
  const btnIn = (scopeSel, text) => qa(scopeSel + ' .solo-btn').find((b) => b.textContent.includes(text) && !b.hidden);

  // —— 0. 首帧：讨论/消息/发送框就绪 + 旧会话活动消息 muted 活动行 ——
  await until(() => store.get().activeDiscussionId && store.get().discussions.length, 6000);
  const sendInput = q('.send-input');
  check('发送框 placeholder 复刻 Trae', !!sendInput && sendInput.placeholder.includes('@ 添加上下文'), sendInput ? sendInput.placeholder : '缺失');
  const activityRow = await until(() => q('.activity-card .activity-row'), 6000);
  check('旧会话活动消息以 muted 活动行展示', !!activityRow, activityRow ? activityRow.textContent.slice(0, 48) : '超时');

  // —— 1. 发消息「我们开个会讨论一下登录模块」：用户气泡 + 总监回复 + 会议卡片 + 实时 transcript ——
  const sessions = await peek('/api/sessions');
  for (const item of sessions.filter((s) => s.status === 'running')) await api('/api/sessions/' + item.id + '/pause', {});
  await until(() => {
    const s = selectors.mainSession(store.get());
    return !s || s.status !== 'running';
  }, 4000);
  const sendBaseline = Date.now() - 500;
  sendInput.value = '我们开个会讨论一下登录模块';
  q('.send-btn').click();
  const userMsg = await until(() => selectors.currentMessages(store.get())
    .find((m) => m.role === 'user' && m.content.includes('我们开个会') && m.ts >= sendBaseline), 5000);
  check('发送框发送用户消息进当前讨论', !!userMsg, userMsg ? userMsg.id : '超时');
  const userBubble = await until(() => q('.msg-card--user .msg-user-bubble'), 4000);
  const bubbleRect = userBubble ? userBubble.getBoundingClientRect() : null;
  const listRect = q('.message-list').getBoundingClientRect();
  check('用户消息右对齐气泡 .msg-user-bubble', !!userBubble && userBubble.textContent.includes('我们开个会')
    && bubbleRect.right > listRect.left + listRect.width * 0.6, bubbleRect ? 'right=' + Math.round(bubbleRect.right) + ' listRight=' + Math.round(listRect.right) : '超时');
  check('悬停操作含撤回/编辑重发', !!q('.msg-user-actions') && q('.msg-user-actions').textContent.includes('撤回') && q('.msg-user-actions').textContent.includes('编辑重发'));
  const directorMsg = await until(() => selectors.currentMessages(store.get())
    .find((m) => m.role === 'director' && m.ts >= sendBaseline && m.content.includes('收到，召集会议讨论')), 6000);
  const aiCard = await until(() => {
    const cards = qa('.ai-card');
    return cards.find((c) => c.textContent.includes('产品总监')) || null;
  }, 4000);
  check('总监回复以 AI 块 .ai-card/.ai-head 展示', !!directorMsg && !!aiCard && !!aiCard.querySelector('.ai-head .ai-name') && aiCard.querySelector('.ai-name').textContent.includes('产品总监'),
    aiCard ? aiCard.querySelector('.ai-body').textContent.slice(0, 32) : '超时');

  const meetingCard = await until(() => q('.run-card[data-kind="meeting"]'), 6000);
  check('会议卡片 .run-card[data-kind="meeting"] 出现', !!meetingCard, meetingCard ? 'id=' + meetingCard.dataset.submeetingId : '超时');
  if (!meetingCard) return results;
  const meetingId = meetingCard.dataset.submeetingId;
  const cardSel = '.run-card[data-submeeting-id="' + meetingId + '"]';
  const uttCount = () => qa(cardSel + ' .run-utterance').length;
  const grown = await until(() => uttCount() >= 2, 6000);
  check('会议卡片 transcript 实时增长 ≥2 条', !!grown, '数量=' + uttCount());
  check('会议卡片含暂停按钮 + 插话框 + 查看详情入口', !!btnIn(cardSel + ' .run-card-actions', '暂停讨论')
    && !!q(cardSel + ' .run-card-input') && !!q(cardSel + ' .run-card-detail'), 'utt=' + uttCount());
  await sleep(120);
  await shoot('refine-chat-meeting');

  // —— 2. 暂停讨论：徽标已暂停 且 1.5s 内 transcript 数量不变 ——
  const pauseBtn = btnIn(cardSel + ' .run-card-actions', '暂停讨论');
  pauseBtn.click();
  const pausedOk = await until(() => {
    const card = q(cardSel);
    return card && card.dataset.status === 'paused' && card.querySelector('.run-badge').textContent === '已暂停';
  }, 4000);
  check('点「暂停讨论」→ 状态徽标已暂停', !!pausedOk, pausedOk ? q(cardSel + ' .run-badge').textContent : '超时');
  const pausedCount = uttCount();
  await sleep(1600);
  check('暂停后 1.5s transcript 不再增长', uttCount() === pausedCount, pausedCount + ' -> ' + uttCount());

  // —— 3. 插话：.run-card-input 输入 + 点「插话」→ transcript 出现用户发言且输入清空 ——
  const speakInput = q(cardSel + ' .run-card-input');
  speakInput.value = '我插一句：登录要支持扫码';
  const speakerBtn = q(cardSel + ' .run-card-actions .run-card-send');
  speakerBtn.click();
  const userUtter = await until(() => qa(cardSel + ' .run-utterance--user').find((n) => n.textContent.includes('扫码')), 4000);
  check('插话后 transcript 出现用户发言（高亮）', !!userUtter, userUtter ? userUtter.querySelector('.run-speaker').textContent : '超时');
  check('插话发送后输入框清空', speakInput.value === '');

  // —— 4. 恢复讨论：继续增长直至结论出现 ——
  const resumeBtn = await until(() => btnIn(cardSel + ' .run-card-actions', '恢复讨论'), 3000);
  check('暂停态出现「恢复讨论」按钮', !!resumeBtn);
  resumeBtn.click();
  const resumedOk = await until(() => {
    const card = q(cardSel);
    return card && card.dataset.status === 'open' && card.querySelector('.run-badge').textContent === '讨论中';
  }, 4000);
  check('点「恢复讨论」→ 状态回讨论中', !!resumedOk);
  const beforeResume = uttCount();
  const grewAfter = await until(() => uttCount() > beforeResume, 5000);
  check('恢复后 transcript 继续增长', !!grewAfter, beforeResume + ' -> ' + uttCount());
  const conclusionEl = await until(() => {
    const card = q(cardSel);
    const el = card && card.querySelector('.run-card-conclusion');
    return card && card.dataset.status === 'ended' && el && !el.hidden ? el : null;
  }, 12000);
  check('会议收敛 → .run-card-conclusion 结论出现', !!conclusionEl, conclusionEl ? conclusionEl.textContent.slice(0, 44) : '超时');

  // 查看详情入口 → 左列详情态 → 返回
  q(cardSel + ' .run-card-detail').click();
  const detailShown = await until(() => q('.discussion-detail').classList.contains('discussion-detail--visible'), 3000);
  check('点「查看详情」进入左列详情态', !!detailShown && q('.detail-title').textContent.includes('会议'), q('.detail-title') ? q('.detail-title').textContent : '');
  const backBtn = btnIn('.detail-header', '返回');
  if (backBtn) backBtn.click();
  await until(() => !q('.discussion-detail').classList.contains('discussion-detail--visible'), 3000);

  // —— 5. 团队执行：curl 造任务+子任务+agent → actions.startTeam() → .step-row ≥3 且类型可见 ——
  let roster = await peek('/api/agents');
  while (roster.length < 2) {
    await api('/api/agents', { name: 'left-probe-' + (roster.length + 1), role: 'coder' });
    roster = await peek('/api/agents');
  }
  actions.loadCore();
  await until(() => store.get().agents.length === roster.length, 6000);
  const task = (await api('/api/tasks', { title: '左列探针团队执行' })).data;
  const taskSession = (await peek('/api/sessions')).find((s) => s.taskId === task.id);
  await api('/api/subtasks', { sessionId: taskSession.id, title: '左列探针子任务' });
  store.set({ activeTaskId: task.id });
  await until(() => (store.get().subtasks[task.id] || []).length >= 1, 5000);
  actions.startTeam();
  const stepRows = () => qa('.step-row');
  const stepKinds = () => Array.from(new Set(stepRows().map((r) => r.dataset.stepKind)));
  const stepsSeen = await until(() => (stepRows().length >= 3 ? stepRows().length : null), 12000);
  check('团队执行 → 对话流 .step-row ≥3 条', !!stepsSeen && stepRows().length >= 3, '数量=' + stepRows().length + ' kinds=' + stepKinds().join('/'));
  const kindsRich = await until(() => ['think', 'search', 'edit', 'command', 'verify'].every((k) => stepKinds().includes(k)), 15000);
  check('步骤类型可见（think/search/edit/command/verify）', !!kindsRich, stepKinds().join('/'));
  check('连续步骤折叠组头「已执行 N 个步骤」', !!q('.step-group-head') && q('.step-group-title').textContent.includes('已执行'),
    q('.step-group-title') ? q('.step-group-title').textContent : '缺失');
  // 等步骤全部落定（团队单元完成）再点开 detail，避免刷新替换节点
  await until(() => {
    const team = store.get().teamState;
    return team && team.state && team.state !== 'running';
  }, 15000);
  await sleep(400);
  const firstRow = q('.step-row');
  firstRow.click();
  const expandedOk = await until(() => {
    const rows = qa('.step-row');
    const target = rows.find((r) => r.classList.contains('step-row--expanded'));
    if (!target) return null;
    const detail = target.querySelector('.step-detail');
    return getComputedStyle(detail).display !== 'none' && detail.textContent.trim().length > 0 ? detail : null;
  }, 2000);
  check('点击步骤行展开完整 detail', !!expandedOk, expandedOk ? expandedOk.textContent.slice(0, 40) : '超时');
  // 步骤组折叠/展开
  q('.step-group-head').click();
  const groupCollapsed = await until(() => !!q('.step-group--collapsed'), 2000);
  check('点击组头折叠连续步骤', !!groupCollapsed);
  q('.step-group-head').click();
  await until(() => !q('.step-group--collapsed'), 2000);

  // —— 6. 截图：对话区整体（收起会议卡片正文让用户气泡/AI 块/步骤/会议卡片同屏） ——
  const meetingToggle = q(cardSel + ' .run-card-toggle');
  if (meetingToggle && !q(cardSel).classList.contains('run-card--collapsed')) meetingToggle.click();
  await sleep(150);
  const listEl = q('.message-list');
  listEl.scrollTop = listEl.scrollHeight;
  await sleep(250);
  await shoot('refine-chat-stream');
  check('对话流三类块同屏存在（气泡/AI/步骤/会议卡片）', !!q('.msg-user-bubble') && !!q('.ai-card') && qa('.step-row').length >= 3 && !!q('.run-card'),
    'steps=' + qa('.step-row').length);

  // —— 7. 发送框：单行 none-wrap 无竖排 + 发送⇄停止切换 ——
  const footer = q('.send-footer');
  const footerKids = Array.from(footer.querySelectorAll('*')).filter((el) => getComputedStyle(el).display !== 'none' && !el.closest('svg'));
  const tallKids = footerKids.filter((el) => (el.offsetHeight || 0) > 30);
  check('发送框底栏单行（flex-wrap nowrap 且高度 ≤36）', getComputedStyle(footer).flexWrap === 'nowrap' && footer.offsetHeight <= 36,
    'height=' + footer.offsetHeight + ' wrap=' + getComputedStyle(footer).flexWrap);
  const maxKidH = footerKids.reduce((max, el) => Math.max(max, el.offsetHeight || 0), 0);
  check('底栏无竖排/折行子元素（无 .send-state、无高控件）', tallKids.length === 0 && qa('.send-state').length === 0,
    'tall=' + tallKids.length + ' state=' + qa('.send-state').length + ' maxH=' + maxKidH + ' kids=' + footerKids.length);
  const controls = qa('.send-footer .send-attach, .send-footer .send-approve, .send-footer .send-field, .send-footer .send-add-agent, .send-footer .send-btn');
  check('底栏控件齐备（+ / 自动审批 / Agent / 模型 / 发送）', controls.length >= 5, '数量=' + controls.length);

  let session = selectors.mainSession(store.get());
  if (!session || session.status !== 'running') {
    if (session && session.status === 'paused') await api('/api/sessions/' + session.id + '/resume', {});
    else if (session && session.status === 'pending') await api('/api/sessions/' + session.id + '/start', {});
    await until(() => {
      const s = selectors.mainSession(store.get());
      return s && s.status === 'running';
    }, 4000);
  }
  const sendBtn = q('.send-btn');
  const stopShown = await until(() => sendBtn.dataset.state === 'stop' && sendBtn.classList.contains('send-btn--running'), 4000);
  check('running → 发送按钮切停止态（红色）', !!stopShown, 'state=' + sendBtn.dataset.state + ' title=' + sendBtn.title);
  sendInput.value = '草稿不应被停止动作消费';
  await sleep(120);
  await shoot('refine-chat-sendbox-stop');
  sendBtn.click();
  const sendShown = await until(() => sendBtn.dataset.state === 'send' && !sendBtn.classList.contains('send-btn--running'), 5000);
  check('点停止 → 按钮恢复发送态', !!sendShown, 'state=' + sendBtn.dataset.state);
  check('停止动作不消费输入内容', sendInput.value === '草稿不应被停止动作消费', sendInput.value);
  sendInput.value = '';
  await sleep(150);
  await shoot('refine-chat-sendbox');

  // —— 8. 全界面最小字号 12px：遍历可见元素 computed fontSize ——
  const offenders = [];
  const svgTags = new Set(['svg', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'text', 'defs', 'g', 'stop', 'lineargradient']);
  for (const el of Array.from(document.querySelectorAll('*'))) {
    const tag = el.tagName.toLowerCase();
    if (svgTags.has(tag)) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    const size = parseFloat(style.fontSize);
    if (size < 12) {
      const name = typeof el.className === 'string' && el.className ? el.className.split(' ')[0] : tag;
      offenders.push(name + ':' + size);
    }
  }
  check('全界面可见元素 computed fontSize ≥12px', offenders.length === 0,
    offenders.length ? '违规 ' + offenders.length + '：' + Array.from(new Set(offenders)).slice(0, 10).join(' | ') : '遍历通过');

  // —— 9. Ctrl+W：编辑器 / 终端 / 退出确认 ——
  const filesReady = await until(() => right.store.get().openFiles.length >= 1, 8000);
  check('右列编辑器就绪（openFiles ≥1）', !!filesReady, 'files=' + right.store.get().openFiles.length);
  const editorTa = q('.editor-host textarea') || q('.editor-host .monaco-editor');
  if (editorTa && editorTa.tagName !== 'TEXTAREA') editorTa.setAttribute('tabindex', '-1');
  if (editorTa) editorTa.focus();
  const focusEditor = !!document.activeElement && !!document.activeElement.closest('.editor-host');
  const filesBefore = right.store.get().openFiles.length;
  ctrlW(document.activeElement);
  const fileClosed = await until(() => right.store.get().openFiles.length === filesBefore - 1, 4000);
  check('Ctrl+W 焦点在编辑器 → openFiles 减少 1', !!fileClosed && focusEditor,
    'before=' + filesBefore + ' after=' + right.store.get().openFiles.length + ' focus=' + focusEditor);

  if (right.store.get().terminals.length < 2) {
    await right.actions.createTerminal();
    await until(() => right.store.get().terminals.length >= 2, 5000);
  }
  await sleep(250);
  const termTa = q('.terminal-section .xterm-helper-textarea') || q('.terminal-section textarea');
  if (termTa) termTa.focus();
  let focusTerminal = !!document.activeElement && !!document.activeElement.closest('.terminal-section');
  if (!focusTerminal) {
    const section = q('.terminal-section');
    section.setAttribute('tabindex', '-1');
    section.focus();
    focusTerminal = !!document.activeElement && !!document.activeElement.closest('.terminal-section');
  }
  const termsBefore = right.store.get().terminals.length;
  ctrlW(document.activeElement);
  const termClosed = await until(() => right.store.get().terminals.length === termsBefore - 1, 6000);
  check('Ctrl+W 焦点在终端 → terminals 减少 1', !!termClosed && focusTerminal,
    'before=' + termsBefore + ' after=' + right.store.get().terminals.length + ' focus=' + focusTerminal);

  // 无焦点（聊天区发送框）：Ctrl+W → 退出确认模态
  q('.send-input').focus();
  ctrlW(document.activeElement);
  const quitModal = await until(() => q('.quit-confirm .solo-modal'), 3000);
  const quitText = quitModal ? quitModal.textContent : '';
  check('Ctrl+W 无焦点区 → 退出确认 .solo-modal 出现', !!quitModal && quitText.includes('退出 SoloStudio')
    && qa('.quit-confirm .solo-modal-footer .solo-btn').map((b) => b.textContent).join('/').includes('退出'), quitText.slice(0, 90));
  await sleep(150);
  await shoot('refine-chat-quit-confirm');
  ctrlW(document.activeElement);
  await sleep(250);
  check('退出确认防重复（仅 1 个 .quit-confirm）', qa('.quit-confirm').length === 1, '数量=' + qa('.quit-confirm').length);
  const cancelBtn = qa('.quit-confirm .solo-modal-footer .solo-btn').find((b) => b.textContent.includes('取消'));
  if (cancelBtn) cancelBtn.click();
  const quitClosed = await until(() => !q('.quit-confirm'), 2000);
  check('点「取消」关闭退出确认', !!quitClosed);

  // —— 10. 标题栏关闭按钮 → 主进程拦截 → 同一退出确认弹窗（点取消验证） ——
  q('.window-controls .window-btn--close').click();
  const titleModal = await until(() => q('.quit-confirm .solo-modal'), 3000);
  check('标题栏关闭按钮 → 出现同一退出确认弹窗', !!titleModal && titleModal.textContent.includes('退出 SoloStudio') && qa('.quit-confirm').length === 1,
    titleModal ? titleModal.querySelector('.solo-modal-title').textContent : '超时');
  const titleCancel = qa('.quit-confirm .solo-modal-footer .solo-btn').find((b) => b.textContent.includes('取消'));
  if (titleCancel) titleCancel.click();
  const titleClosed = await until(() => !q('.quit-confirm'), 2000);
  check('标题栏关闭确认点取消后关闭', !!titleClosed);

  return results;
})()`;

function finish(code) {
  if (shotPoller) clearInterval(shotPoller);
  if (coreHost) coreHost.kill();
  try {
    fs.rmSync(path.join(__dirname, '..', 'refine-right-tmp.txt'), { force: true }); // 探针临时文件兜底清理
  } catch (_error) {}
  if (ownDataDir) {
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch (_error) {}
  }
  app.exit(code);
}

app.whenReady().then(() => {
  fs.mkdirSync(shotDir, { recursive: true });
  process.env.SOLO_DATA_DIR = dataDir; // core 子进程继承，隔离 data/store.json

  // 与 main 相同方式拉起真实 core；消息缓存后补发（消除 renderer 就绪前的竞态）
  const delivered = new Map();
  let win = null;
  let allowClose = false;
  coreHost = fork(path.join(__dirname, '..', 'src', 'core', 'index.js'), {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    env: { ...process.env, SOLO_DATA_DIR: dataDir },
  });
  coreHost.on('message', (message) => {
    delivered.set(message.channel, message.payload);
    if (win && !win.isDestroyed()) win.webContents.send(ipcChannels[message.channel], message.payload);
  });
  ipcMain.on(ipcChannels.rendererReady, () => {
    for (const [channel, payload] of delivered) win.webContents.send(ipcChannels[channel], payload);
  });
  // 镜像 main 的关闭拦截与强制关闭通道（左列退出确认链路用）
  ipcMain.on(ipcChannels.windowClose, () => {
    if (win && !win.isDestroyed()) win.close();
  });
  ipcMain.on(ipcChannels.windowForceClose, () => {
    allowClose = true;
    if (win && !win.isDestroyed()) win.close();
  });

  win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'main', 'preload.js'),
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  win.on('close', (event) => {
    if (allowClose) return;
    event.preventDefault();
    win.webContents.send(ipcChannels.quitRequested);
  });
  win.setAlwaysOnTop(true);
  win.focus();
  win.webContents.on('console-message', (_event, level, message) => {
    const isError = typeof level === 'string' ? level === 'error' : level >= 3;
    if (isError) consoleIssues.push(message);
    if (message.includes('[left]')) console.log(`[renderer] ${message}`);
  });

  // 页面侧只写 window.__pendingShot，主进程轮询代拍；落盘后才清标志（shoot 才能等真正完成）
  let capturing = false;
  shotPoller = setInterval(() => {
    if (capturing || !win || win.isDestroyed()) return;
    win.webContents
      .executeJavaScript('window.__pendingShot || null')
      .then((name) => {
        if (!name) return null;
        capturing = true;
        return win.webContents
          // 先逼渲染层画满两帧再截：被遮挡/刚改 DOM 时 compositor 会给旧帧或等新帧
          .executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))')
          .then(() => win.webContents.capturePage())
          .then((image) => {
            const png = image.toPNG();
            const file = path.join(shotDir, `${name}.png`);
            fs.writeFileSync(file, png);
            console.log(`[refine] 截图已保存 ${file} 字节=${png.length}`);
            return win.webContents.executeJavaScript('window.__pendingShot = null; true');
          })
          .catch((error) => {
            console.log(`[refine] 截图失败 ${name}: ${error && error.message}`);
            return win.webContents.executeJavaScript('window.__pendingShot = null; true'); // 失败也放行，避免卡死探针
          })
          .finally(() => {
            capturing = false;
          });
      })
      .catch(() => {});
  }, 100);

  const runSection = (title, script) =>
    win.webContents.executeJavaScript(script).then((results) => {
      results.forEach((item) => console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}  ${item.detail}`));
      const failed = results.filter((item) => !item.ok);
      console.log(`${title} 小节：${results.length - failed.length}/${results.length} 通过`);
      return results;
    });

  win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      // 先右列（默认文件已自动打开、终端 TAB 就绪）再左列（消息流/会议/步骤/退出确认），两段共用同一 ready core
      runSection('RIGHT', rightScript)
        .then((rightResults) => runSection('LEFT', leftScript).then((leftResults) => rightResults.concat(leftResults)))
        .then((results) => {
          const failed = results.filter((item) => !item.ok);
          console.log(`渲染层 console 错误 ${consoleIssues.length} 条`);
          consoleIssues.slice(0, 10).forEach((message) => console.log(`[console.error] ${message}`));
          console.log(`REFINE 探针完成：${results.length - failed.length}/${results.length} 通过${consoleIssues.length ? '，存在渲染层 console 错误' : ''}`);
          const code = failed.length || consoleIssues.length ? 1 : 0;
          setTimeout(() => finish(code), 700);
        })
        .catch((error) => {
          console.error('探针执行异常：', error && error.stack ? error.stack : error);
          setTimeout(() => finish(1), 700);
        });
    }, 1500);
  });

  win.on('closed', () => finish(0));
});
