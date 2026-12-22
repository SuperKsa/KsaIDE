// 第 7 轮整合验收探针（Electron，一次性）：隔离 SOLO_DATA_DIR + 独立端口 fork 真实 core → 渲染层白盒断言
// 运行：node test/runRound7.js（由外部用 electron 启动本文件，自动建临时数据目录、跑完清理）
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { fork } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const { ipcChannels } = require('../src/main/ipcChannels');

const appRoot = path.join(__dirname, '..');
const ownDataDir = !process.env.SOLO_DATA_DIR;
const dataDir = process.env.SOLO_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'solo-round7-'));
const extraDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-round7-proj-'));
const rendererErrors = [];
let coreHost = null;

// 预置：旧 project.json 指向 solo-studio；外部项目目录放一个包文件供项目切换断言
fs.writeFileSync(path.join(dataDir, 'project.json'), JSON.stringify({ root: appRoot }));
fs.writeFileSync(path.join(extraDir, 'demo.js'), '// demo 文件\nconst demoValue = 1;\n');
fs.writeFileSync(path.join(extraDir, 'package.json'), JSON.stringify({ name: 'probe-demo', version: '1.0.0' }, null, 2));
fs.writeFileSync(path.join(extraDir, 'README-probe.md'), '# 探针标题\n\n- 列表项\n- **加粗**\n');

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const rendererScript = `(async () => {
  const appRoot = __APP_ROOT__;
  const extraDir = __EXTRA_DIR__;
  window.addEventListener('error', (event) => {
    if (event.error && event.error.stack) console.log('[probe][stack]', event.message, event.error.stack.split('\\n').slice(0, 5).join(' || '));
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason || {};
    console.log('[probe][reject]', reason.message || String(reason), (reason.stack || '').split('\\n').slice(0, 5).join(' || '));
  });
  const results = [];
  const check = (name, ok, detail) => { window.__round7Last = name; results.push({ name, ok: !!ok, detail: detail || '' }); window.__round7Results = results; console.log('[probe]', ok ? 'PASS' : 'FAIL', name, detail || ''); };
  const q = (selector) => document.querySelector(selector);
  const qa = (selector) => Array.from(document.querySelectorAll(selector));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const until = async (fn, timeout = 6000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const value = await fn();
      if (value) return value;
      await sleep(120);
    }
    return fn();
  };
  const right = window.soloStores.rightStore;
  const rs = () => right.store.get();
  const app = window.soloStores.appStore;
  const as = () => app.store.get();

  // 等待 core 与首屏就绪（默认项目 = Trae 工作区，Trae 会话已导入）
  await until(() => as().coreLan && as().projects.length && q('.titlebar') && as().discussions.length && as().messages[as().activeDiscussionId] && q('.message-list .ai-card'), 60000);
  // Trae 库重建 3900+ 条消息在高负载/慢机下可能更久：等到原始用户原文渲染（或确认本机无 Trae）再开始断言
  await until(() => (as().traeStatus && as().traeStatus.available === false)
    || /安装这个项目/.test((q('.message-list') || {}).innerText || ''), 90000);
  const lan = as().coreLan;
  check('core 已连接（局域网地址）', /^http:\\/\\/\\d+\\.\\d+\\.\\d+\\.\\d+:\\d+$/.test(lan || ''), JSON.stringify(lan));

  // —— A 标题栏 ——
  check('顶部无 core已连接', !q('.core-status') && !/core/.test(q('.titlebar').innerText), q('.titlebar') ? q('.titlebar').innerText.replace(/\\n/g, '|') : '');
  check('标题栏左右分区存在', !!q('.titlebar-left') && !!q('.titlebar-right'));
  const leftBox = q('.titlebar-left').getBoundingClientRect();
  const leftPaneBox = q('.pane-left').getBoundingClientRect();
  check('标题栏左段与对话区等宽', Math.abs(leftBox.width - leftPaneBox.width) <= 2, leftBox.width + ' vs ' + leftPaneBox.width);
  const rightBox = q('.titlebar-right').getBoundingClientRect();
  const paneRightBox = q('.pane-right').getBoundingClientRect();
  check('标题栏右段与右列等宽', Math.abs(rightBox.width - paneRightBox.width) <= 2, rightBox.width + ' vs ' + paneRightBox.width);
  const winBtns = qa('.window-controls .solo-icon-btn').map((el) => el.title);
  check('右侧固定三个窗口系统按钮', winBtns.length === 3 && winBtns[0] === '最小化' && winBtns[2] === '关闭', winBtns.join('|'));
  const controlsBox = q('.window-controls').getBoundingClientRect();
  check('窗口按钮固定在最右', Math.abs(controlsBox.right - window.innerWidth) <= 2, controlsBox.right + ' vs ' + window.innerWidth);
  const mainTabs = qa('.right-main-tabs .solo-tab .solo-tab-title').map((el) => el.textContent);
  check('右侧标题栏有【编辑器、任务看板、设置】', mainTabs[0] === '编辑器' && mainTabs[1] === '任务看板' && mainTabs[2] === '设置', mainTabs.join('|'));
  const projectNames = qa('.titlebar-projects .solo-tab .solo-tab-title').map((el) => el.textContent);
  check('项目 TAB 为目录名', projectNames.includes('KsaIDE2') && projectNames.includes('solo-studio'), projectNames.join('|'));
  check('窗口标题跟随当前项目名', document.title === as().activeProject.name, document.title + ' / ' + as().activeProject.name);
  check('项目 TAB 带图标与关闭钮', !!q('.titlebar-projects .solo-tab .solo-tab-icon') && !!q('.titlebar-projects .solo-tab .solo-tab-close'));

  // 添加菜单：打开文件夹 / 连接远程主机 / 最近
  q('.titlebar-projects .solo-tab-create').click();
  await sleep(150);
  const addMenuText = q('.solo-menu') ? q('.solo-menu').innerText : '';
  check('+ 菜单含 打开文件夹/连接远程主机/最近', /打开文件夹/.test(addMenuText) && /连接远程主机/.test(addMenuText) && /最近/.test(addMenuText), addMenuText.replace(/\\n/g, '|').slice(0, 120));
  window.soloUi.closeContextMenu();
  await sleep(80);

  // 项目 TAB 右键菜单
  const firstProjectTab = q('.titlebar-projects .solo-tab');
  firstProjectTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 80, clientY: 20 }));
  await sleep(120);
  const projMenuText = q('.solo-menu') ? q('.solo-menu').innerText : '';
  check('项目 TAB 右键菜单 关闭当前/关闭其他', /关闭当前/.test(projMenuText) && /关闭其他/.test(projMenuText), projMenuText.replace(/\\n/g, '|'));
  window.soloUi.closeContextMenu();

  // —— 统一 TAB 组件复用（各 TAB 行均由 .solo-tabrow 构建）——
  check('项目/讨论/文件/终端/侧栏/右侧主TAB 统一控件', qa('.titlebar-projects.solo-tabrow').length === 1 && qa('.discussion-tabs.solo-tabrow').length === 1 && qa('.file-tabs.solo-tabrow').length === 1 && qa('.terminal-tabs.solo-tabrow--vertical').length === 1 && qa('.sidebar-tabrow.solo-tabrow').length === 1 && qa('.right-main-tabs.solo-tabrow').length === 1);
  check('垂直/横向方向参数生效', qa('.terminal-tabs.solo-tabrow--vertical .solo-tab').length >= 1 && qa('.discussion-tabs .solo-tab').length >= 1);

  // —— B 对话区 ——
  const userBubble = q('.msg-card--user .msg-user-bubble');
  check('对话区展示原始用户原文（逐字开头）', userBubble && userBubble.textContent.startsWith('安装这个项目【https://github.com/morluto/rea】'), userBubble ? userBubble.textContent.slice(0, 40) : 'none');
  check('对话区 Markdown 渲染出 DOM 结构', qa('.message-list .md-body').length > 0 && qa('.message-list .md-body .md-p').length > 0, 'mdBodies=' + qa('.message-list .md-body').length);
  const notice = q('.ai-card--notice');
  check('系统通知折叠行存在', !!notice);
  if (notice) {
    notice.click();
    await sleep(120);
    check('系统通知点击展开原文（Markdown）', !!q('.ai-card--notice .notice-raw .md-body') && !q('.ai-card--notice .notice-raw').hidden);
    notice.click();
  }
  const stepGroup = q('.step-group');
  check('步骤组存在（含思考/命令等步骤）', !!stepGroup && qa('.step-row').length > 10, 'steps=' + qa('.step-row').length);
  const reasoningRow = q('.step-row[data-has-raw="1"]');
  check('内部思考折叠步骤可展开原文', !!reasoningRow);
  if (reasoningRow) {
    reasoningRow.click();
    await sleep(150);
    check('思考步骤展开后渲染 Markdown 原文', !!reasoningRow.querySelector('.step-detail .md-body') || reasoningRow.querySelector('.step-detail').textContent.length > 20);
    reasoningRow.click();
  }

  // 选中文字 → 浮动【添加到对话】 → 进入发送框引用样式（Trae 内容未就绪时跳过交互，不中断后续断言）
  const firstAiBody = q('.message-list .ai-card .ai-body');
  if (firstAiBody) {
    const range = document.createRange();
    range.selectNodeContents(firstAiBody.querySelector('.md-p') || firstAiBody);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    firstAiBody.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await sleep(200);
    const floatBtn = q('.selection-float-btn');
    check('选中文字弹出浮动【添加到对话】', !!floatBtn && q('.selection-float').style.display !== 'none', floatBtn ? floatBtn.textContent : 'none');
    const selectedText = selection.toString();
    if (floatBtn) floatBtn.click();
    await sleep(200);
    const quoteEl = q('.send-rich .send-quote');
    check('点击后把选中文字加入输入框（引用样式）', !!quoteEl && quoteEl.dataset.text === selectedText && selectedText.length > 0, quoteEl ? quoteEl.dataset.text.slice(0, 30) : 'none');
    if (quoteEl) quoteEl.querySelector('.send-quote-remove').click();
  } else {
    check('选中文字弹出浮动【添加到对话】（AI 正文就绪）', false, 'ai-body 缺失，跳过选区交互');
  }

  // 讨论 TAB 右键菜单 / 重命名
  const discTabs = qa('.discussion-tabs .solo-tab');
  check('讨论 TAB 存在关闭钮', !!q('.discussion-tabs .solo-tab .solo-tab-close'));
  discTabs[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 30 }));
  await sleep(120);
  const discMenu = q('.solo-menu') ? q('.solo-menu').innerText : '';
  check('讨论 TAB 右键菜单三项', /关闭当前/.test(discMenu) && /关闭其他/.test(discMenu) && /重命名/.test(discMenu) && !q('.solo-modal'), discMenu.replace(/\\n/g, '|'));
  window.soloUi.closeContextMenu();

  // 切换讨论 loading（新建第二个讨论 → 切回 → 关闭后回退上一个打开的标签）
  const beforeIds = app.selectors.visibleDiscussions(as()).map((d) => d.id);
  app.actions.addDiscussion();
  await until(() => app.selectors.visibleDiscussions(as()).length === beforeIds.length + 1, 6000);
  const newDisc = app.selectors.visibleDiscussions(as()).find((d) => !beforeIds.includes(d.id));
  check('新建讨论后切换成功', !!newDisc && as().activeDiscussionId === newDisc.id, newDisc ? newDisc.title : 'none');
  // 切回原讨论：立即 loading
  app.actions.switchDiscussion(beforeIds[0]);
  await sleep(30);
  const loadingShown = q('.pane-loading').classList.contains('pane-loading--visible') || as().messagesLoading;
  check('切换讨论后内容区立即 loading', loadingShown);
  await until(() => !as().messagesLoading && as().messages[beforeIds[0]], 8000);
  // 切到新讨论再切回原，然后关闭新讨论（非激活）不涉及回退；构造：激活 原 → 激活 新 → 关闭 新 → 应回到 原（历史栈）
  app.actions.switchDiscussion(newDisc.id);
  await until(() => as().messagesLoading === false, 5000);
  app.actions.switchDiscussion(beforeIds[0]);
  await until(() => as().messagesLoading === false, 5000);
  app.actions.switchDiscussion(newDisc.id);
  await until(() => as().messagesLoading === false, 5000);
  app.actions.switchDiscussion(beforeIds[0]);
  await until(() => as().messagesLoading === false, 5000);
  // 历史栈末尾是新讨论：关闭「新讨论」时它是非激活；改成激活新讨论再关闭 → 回退到历史栈中的原讨论
  app.actions.switchDiscussion(newDisc.id);
  await until(() => as().messagesLoading === false, 5000);
  const historyBeforeClose = as().discussionHistory.slice();
  app.actions.closeDiscussion(newDisc.id);
  await until(() => !app.selectors.visibleDiscussions(as()).some((d) => d.id === newDisc.id), 6000);
  const expectedPrev = [...historyBeforeClose].reverse().find((id) => beforeIds.includes(id));
  check('关闭讨论后回到上一个打开的标签', as().activeDiscussionId === expectedPrev && as().activeDiscussionId !== newDisc.id, as().activeDiscussionId + ' expected ' + expectedPrev);

  // 加号菜单结构
  q('.send-attach').click();
  await sleep(150);
  const plusMenu = q('.solo-menu') ? q('.solo-menu').innerText : '';
  check('输入框 + 菜单结构完整', /使用 @ 引用上下文/.test(plusMenu) && /使用 \\/ 调用命令和技能/.test(plusMenu) && /上传附件/.test(plusMenu) && /命令/.test(plusMenu) && /插件/.test(plusMenu) && /技能/.test(plusMenu) && /飞书文档/.test(plusMenu), plusMenu.replace(/\\n/g, '|').slice(0, 150));
  // 展开命令子菜单并插入命令 chip
  const cmdItem = qa('.solo-menu .solo-menu-item').find((el) => el.innerText.trim().startsWith('命令'));
  if (cmdItem) { cmdItem.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true })); await sleep(150); }
  const subMenu = q('.solo-menu--sub');
  check('命令子菜单含 Side Chat/Spec/Plan/Goal', !!subMenu && /Side Chat/.test(subMenu.innerText) && /Goal/.test(subMenu.innerText), subMenu ? subMenu.innerText.replace(/\\n/g, '|') : 'none');
  if (subMenu) {
    const planItem = qa('.solo-menu--sub .solo-menu-item').find((el) => el.innerText.trim() === 'Plan');
    if (planItem) planItem.click();
  }
  await sleep(120);
  const cmdChip = q('.send-rich .send-chip--command');
  check('预定义命令插入为特殊命令样式 chip', !!cmdChip && cmdChip.dataset.token === '/plan' && cmdChip.contentEditable === 'false', cmdChip ? cmdChip.dataset.token : 'none');
  if (cmdChip) cmdChip.querySelector('.send-chip-remove').click();

  // 富文本输入框粘贴过滤图片/HTML：只保留纯文本
  const rich = q('.send-rich');
  rich.focus();
  const pasteEvent = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() });
  pasteEvent.clipboardData.setData('text/plain', '纯文本粘贴');
  pasteEvent.clipboardData.setData('text/html', '<b>粗体</b><img src="x.png">');
  rich.dispatchEvent(pasteEvent);
  await sleep(100);
  check('粘贴仅保留纯文本、不含 HTML/图片节点', rich.textContent.includes('纯文本粘贴') && !rich.querySelector('img') && !rich.querySelector('b') && !rich.querySelector('strong'), rich.textContent.slice(0, 40));

  // Enter 发送 / Shift+Enter 换行
  rich.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(80);
  check('Shift+Enter 插入换行不发送', rich.innerHTML.includes('<br'));
  const messageCountBefore = app.selectors.currentMessages(as()).length;
  rich.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await until(() => app.selectors.currentMessages(as()).length > messageCountBefore, 8000);
  const sent = app.selectors.currentMessages(as()).find((m) => m.role === 'user' && m.content.includes('纯文本粘贴'));
  check('Enter 发送消息并进入消息流', !!sent, sent ? sent.content.slice(0, 30) : 'none');
  check('发送后输入框清空', rich.textContent.trim() === '', rich.textContent.slice(0, 30));

  // 输入框拖拽改高
  const handle = q('.send-resize-handle');
  const heightBefore = rich.getBoundingClientRect().height;
  const hRect = handle.getBoundingClientRect();
  handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: hRect.left + 10, clientY: hRect.top + 2, button: 0 }));
  window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: hRect.left + 10, clientY: hRect.top - 60 }));
  window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  await sleep(100);
  check('输入框向上拖动可改高', rich.getBoundingClientRect().height > heightBefore + 20, heightBefore + ' -> ' + rich.getBoundingClientRect().height);

  // 模型选择：无模型显示【配置AI模型】→ 弹层底部【添加模型】→ 设置页模型管理 CRUD
  check('无模型时显示【配置AI模型】', q('.model-trigger-text').textContent === '配置AI模型', q('.model-trigger-text').textContent);
  q('.model-trigger').click();
  await sleep(150);
  const popover = q('.model-popover');
  check('模型弹层打开且底部有【添加模型】', !!popover && !!popover.querySelector('.model-popover-add') && /暂无已配置模型/.test(popover.innerText), popover ? popover.innerText.replace(/\\n/g, '|') : 'none');
  if (popover) popover.querySelector('.model-popover-add').click();
  await sleep(300);
  check('点击添加模型进入设置页并打开编辑弹层', as().rightMainView === 'settings' && as().settingsSection === 'models' && !!q('.model-dialog'), '');
  // 填表保存
  const dlg = q('.model-dialog');
  if (dlg) {
    const inputs = qa('.model-dialog input');
    const modelInput = inputs.find((el) => el.placeholder && el.placeholder.startsWith('模型 ID'));
    const nameInput = inputs.find((el) => el.placeholder && el.placeholder.startsWith('模型列表中展示'));
    const keyInput = qa('.model-dialog input')[2];
    modelInput.value = 'deepseek-v4-flash';
    nameInput.value = 'DeepSeek-V4-Flash';
    nameInput.dispatchEvent(new Event('input', { bubbles: true }));
    const keyField = dlg.querySelector('.model-key-row input');
    if (keyField) keyField.value = 'sk-probe-key';
    dlg.querySelector('.solo-btn--primary').click();
    await until(() => !!q('.model-row[data-model-id]'), 6000);
  }
  check('保存模型后进入模型管理表', qa('.model-table .model-row[data-model-id]').length === 1 && /DeepSeek-V4-Flash/.test(q('.model-table').innerText), q('.model-table') ? q('.model-table').innerText.replace(/\\n/g, '|').slice(0, 100) : 'none');
  const editRowBtn = q('.model-row[data-model-id] .model-op-btn');
  check('模型行含编辑/删除/开关', qa('.model-row[data-model-id] .model-op-btn').length === 2 && !!q('.model-row[data-model-id] .switch'));
  // 启停开关 + 编辑回填弹层
  if (editRowBtn) {
    editRowBtn.click();
    await sleep(300);
    const editModelInput = qa('.model-dialog input').find((el) => el.placeholder && el.placeholder.startsWith('模型 ID'));
    const editDlg = q('.model-dialog');
    check('编辑模型弹层回填原值', !!editDlg && editModelInput && editModelInput.value === 'deepseek-v4-flash', editModelInput ? editModelInput.value : 'none');
    const closeDlg = q('.model-dialog .solo-modal-close');
    if (closeDlg) closeDlg.click();
    await sleep(150);
  }
  const rowSwitch = q('.model-row[data-model-id] .switch');
  if (rowSwitch) {
    rowSwitch.click();
    await until(() => as().models[0] && as().models[0].enabled === false, 4000);
    const disabledOk = as().models[0] && as().models[0].enabled === false;
    const switchAgain = q('.model-row[data-model-id] .switch');
    if (switchAgain) switchAgain.click();
    await until(() => as().models[0] && as().models[0].enabled === true, 4000);
    check('模型启停开关生效', disabledOk && as().models[0].enabled !== false);
  }
  // 返回编辑器，模型按钮显示模型名
  q('.right-main-tabs .solo-tab').click();
  await sleep(300);
  check('切回编辑器后模型按钮显示已配置模型名', q('.model-trigger-text').textContent === 'DeepSeek-V4-Flash', q('.model-trigger-text').textContent);
  q('.model-trigger').click();
  await sleep(150);
  const modelItems = qa('.model-popover .model-popover-item');
  check('模型弹层列出已配置模型并可选中', modelItems.length === 1 && /DeepSeek-V4-Flash/.test(modelItems[0].innerText), modelItems.map((el) => el.innerText).join('|'));
  if (modelItems[0]) modelItems[0].click();

  // —— C 编辑器 / 文件 TAB ——
  right.actions.openFile(appRoot + '\\\\package.json', 'package.json');
  await until(() => rs().activeFileId && rs().activeFileId.endsWith('package.json') && !rs().fileLoading && !!q('.file-tabs .solo-tab'), 8000);
  check('文件 TAB 存在且带彩色图标', !!q('.file-tabs .solo-tab') && !!q('.file-tabs .solo-tab .file-icon'));
  const fileTab = q('.file-tabs .solo-tab');
  fileTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 30 }));
  await sleep(150);
  const fileMenu = q('.solo-menu') ? q('.solo-menu').innerText : '';
  check('文件 TAB 右键菜单 7 项', /关闭当前/.test(fileMenu) && /关闭其他/.test(fileMenu) && /复制路径/.test(fileMenu) && /复制相对路径/.test(fileMenu) && /添加到对话/.test(fileMenu) && /固定/.test(fileMenu) && /打开文件位置/.test(fileMenu), fileMenu.replace(/\\n/g, '|'));
  // 固定
  const pinItem = qa('.solo-menu .solo-menu-item').find((el) => el.innerText.includes('固定'));
  if (pinItem) pinItem.click();
  await sleep(150);
  check('固定后 TAB 显示固定标记且排序在前', rs().pinnedIds.length === 1 && !!q('.file-tabs .solo-tab--pinned'), 'pinned=' + rs().pinnedIds.length);
  // 取消固定
  q('.file-tabs .solo-tab').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 30 }));
  await sleep(120);
  const unpinItem = qa('.solo-menu .solo-menu-item').find((el) => el.innerText.includes('取消固定'));
  if (unpinItem) unpinItem.click();
  await sleep(150);

  // 大纲：读取真实源码文件，断言有符号；打开文件瞬间即进入 loading 态
  right.actions.openFile(appRoot + '\\\\src\\\\renderer\\\\ui\\\\tabRow.js', 'tabRow.js');
  const fileLoadingNow = rs().fileLoading === true && q('.editor-host').classList.contains('editor-host--loading');
  check('打开文件后内容区立即显示 loading', fileLoadingNow, 'fileLoading=' + rs().fileLoading);
  await until(() => rs().activeFileId && rs().activeFileId.endsWith('tabRow.js') && !rs().fileLoading && rs().outline.length > 0 && !rs().outlineLoading, 8000);
  const outlineNames = qa('.outline-row .outline-name').map((el) => el.textContent);
  check('大纲正确显示当前文件代码架构（含成员赋值）', outlineNames.includes('ui.createTabRow') && outlineNames.includes('animateFlip'), outlineNames.join(','));

  // 文件 TAB 拖动排序（统一 TAB 组件拖动：pointerdown → move 超过阈值 → 松手落位）
  await sleep(300);
  const tabsBeforeDrag = qa('.file-tabs .solo-tab').map((el) => el.dataset.tabId);
  if (tabsBeforeDrag.length >= 2) {
    const firstTab = q('.file-tabs .solo-tab');
    const secondTab = qa('.file-tabs .solo-tab')[1];
    const r1 = firstTab.getBoundingClientRect();
    const r2 = secondTab.getBoundingClientRect();
    firstTab.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: r1.left + 8, clientY: r1.top + r1.height / 2 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: r1.left + 30, clientY: r1.top + r1.height / 2 }));
    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: r2.right + 12, clientY: r2.top + r2.height / 2 }));
    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: r2.right + 12, clientY: r2.top + r2.height / 2 }));
    await sleep(450);
    const tabsAfterDrag = qa('.file-tabs .solo-tab').map((el) => el.dataset.tabId);
    check('文件 TAB 拖动排序落位准确且无残留 ghost', tabsAfterDrag[1] === tabsBeforeDrag[0] && !q('.solo-tab--ghost'), tabsBeforeDrag.length + ' -> ' + tabsAfterDrag.length + ' first=' + (tabsAfterDrag[1] === tabsBeforeDrag[0]));
  } else {
    check('文件 TAB 拖动排序落位准确且无残留 ghost', false, 'tabs=' + tabsBeforeDrag.length);
  }
  check('编辑器 Monaco 启用 minimap', !!window.soloEditor && window.soloEditor.editor.getOption(window.monaco.editor.EditorOption.minimap).enabled === true);
  check('编辑器默认自动换行', window.soloEditor.editor.getOption(window.monaco.editor.EditorOption.wordWrap).info === 1 || String(window.soloEditor.editor.getOption(window.monaco.editor.EditorOption.wordWrap)) === 'on');
  // 中文右键菜单
  const monacoNode = q('.monaco-editor');
  monacoNode.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 300 }));
  await sleep(150);
  const editorMenu = q('.solo-menu') ? q('.solo-menu').innerText : '';
  check('编辑器中文右键菜单含 编辑器设置', /撤销/.test(editorMenu) && /复制/.test(editorMenu) && /粘贴/.test(editorMenu) && /编辑器设置/.test(editorMenu) && !/Cut|Copy|Paste/.test(editorMenu), editorMenu.replace(/\\n/g, '|').slice(0, 120));
  window.soloUi.closeContextMenu();

  // 编辑器设置页：点击右键菜单【编辑器设置】跳转 + 切换主题/快捷键/换行
  monacoNode.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 300 }));
  await sleep(120);
  const settingsItem = qa('.solo-menu .solo-menu-item').find((el) => el.innerText.includes('编辑器设置'));
  if (settingsItem) settingsItem.click();
  await sleep(300);
  check('编辑器设置进入设置页对应页', as().rightMainView === 'settings' && as().settingsSection === 'editor' && !!q('.theme-card') && !!q('.keymap-card'), '');
  const monokaiCard = q('.theme-card[data-theme-id="monokai"]');
  if (monokaiCard) monokaiCard.click();
  await sleep(200);
  check('代码配色切换生效', window.soloStores.editorSettings.store.get().theme === 'monokai', window.soloStores.editorSettings.store.get().theme);
  const jbCard = q('.keymap-card[data-keymap-id="jetbrains"]');
  if (jbCard) jbCard.click();
  await sleep(200);
  check('快捷键系统切换生效', window.soloStores.editorSettings.store.get().keymap === 'jetbrains');
  // 自动换行开关（切回默认）
  const wrapRow = qa('.settings-row').find((el) => el.innerText.includes('自动换行'));
  const wrapSwitch = wrapRow.querySelector('.switch');
  wrapSwitch.click();
  await sleep(120);
  const wrapOff = window.soloStores.editorSettings.store.get().wordWrap === false;
  wraphSwitchDummy = null;
  wrapSwitch.click();
  await sleep(120);
  check('自动换行开关生效', wrapOff && window.soloStores.editorSettings.store.get().wordWrap === true);
  // 回编辑器
  q('.right-main-tabs .solo-tab').click();
  await sleep(250);

  // hover 注释（用当前文件 model 调解析规则 + hover provider 存在性）
  const hoverModel = window.soloEditor.editor.getModel();
  const hoverLines = hoverModel ? hoverModel.getLinesContent() : [];
  const commentLines = ['//函数注释', 'function aa(){ //函数注释', '', '}', '', '//变量注释 就算空了一行也是bb的注释，除非中间有非空白内容', '', 'const bb = 1; //变量注释', '', 'const cc = {', '//c1的注释', 'c1:1, //c1的注释', '}'];
  const commentDoc = window.soloUi.commentHover.resolve(commentLines, 2);
  const commentDoc2 = window.soloUi.commentHover.resolve(commentLines, 8);
  const commentDoc3 = window.soloUi.commentHover.resolve(commentLines, 12);
  const commentDoc4 = window.soloUi.commentHover.resolve(['// 跨空行注释', '', 'const k = 1;'], 3);
  check('hover 注释规则（函数/变量同行/对象属性/跨空行）', commentDoc === '函数注释' && commentDoc2 === '变量注释' && commentDoc3 === 'c1的注释' && commentDoc4 === '跨空行注释', commentDoc + ' / ' + commentDoc2 + ' / ' + commentDoc3 + ' / ' + commentDoc4);

  // 编辑器选中字符 → 浮动【添加到对话 / 复制】（轮询等浮条显示，避免固定延时在高负载下抖动）
  const edNow = window.soloEditor.editor;
  edNow.focus();
  edNow.setSelection(new window.monaco.Range(1, 1, 1, 10));
  const editorFloat = await until(() => {
    const bar = q('.editor-float-bar');
    return bar && bar.style.display !== 'none' ? bar : null;
  }, 4000);
  check('编辑器选中字符弹出浮动【添加到对话、复制】', !!editorFloat && /添加到对话/.test(editorFloat.innerText) && /复制/.test(editorFloat.innerText), editorFloat ? editorFloat.innerText.replace(/\\n/g, '|') : 'none');
  const editorAddChat = qa('.editor-float-btn').find((btn) => btn.textContent === '添加到对话');
  if (editorAddChat) editorAddChat.click();
  await sleep(200);
  const editorQuote = q('.send-rich .send-quote');
  check('编辑器【添加到对话】把选中文字加入输入框', !!editorQuote && (editorQuote.dataset.text || '').length > 0, editorQuote ? editorQuote.dataset.text.slice(0, 24) : 'none');
  if (editorQuote) editorQuote.querySelector('.send-quote-remove').click();

  // md 默认预览 + 预览/编辑切换（使用临时目录里的 md 文件）
  const mdPath = extraDir + '\\\\README-probe.md';
  right.actions.openFile(mdPath, 'README-probe.md');
  await until(() => rs().activeFileId && rs().activeFileId.endsWith('README-probe.md') && !rs().fileLoading && q('.editor-host--md .md-preview .md-body'), 8000);
  const mdPreview = q('.md-preview');
  const mdToggle = q('.md-toggle');
  check('md 文件默认预览模式并渲染 Markdown', rs().activeFileId.endsWith('README-probe.md') && !!mdPreview && getComputedStyle(mdPreview).display !== 'none' && /探针标题/.test(mdPreview.innerText) && !!mdPreview.querySelector('.md-h1, h1'), mdPreview ? mdPreview.innerText.slice(0, 40) : 'none');
  check('md 右上角浮动【预览/编辑】切换按钮', !!mdToggle && !mdToggle.hidden && /预览/.test(mdToggle.innerText) && /编辑/.test(mdToggle.innerText), mdToggle ? mdToggle.innerText.replace(/\\n/g, '|') : 'none');
  const editToggle = q('.md-toggle-btn[data-md-action="edit"]');
  if (editToggle) editToggle.click();
  await sleep(350);
  check('md 切到编辑模式显示 Monaco', rs().mdMode[rs().activeFileId] === 'edit' && !q('.editor-host--md') && !!q('.monaco-editor'), rs().mdMode[rs().activeFileId] || '');
  const previewToggle = q('.md-toggle-btn[data-md-action="preview"]');
  if (previewToggle) previewToggle.click();
  await sleep(250);
  check('md 可切回预览模式', rs().mdMode[rs().activeFileId] === 'preview' && !!q('.editor-host--md'));
  right.actions.closeFile(rs().activeFileId);
  await sleep(200);

  // 图片预览 Ctrl+W 关闭当前文件（用已有 png）
  const pngFile = appRoot + '\\\\docs\\\\screenshots\\\\m1-layout.png';
  right.actions.openFile(pngFile, 'm1-layout.png');
  await until(() => rs().activeFileId && rs().activeFileId.endsWith('m1-layout.png') && !rs().fileLoading && q('.media-preview-stage img'), 8000);
  const img = q('.media-preview-stage img');
  check('图片预览显示', !!img);
  if (img) img.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  await sleep(120);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', ctrlKey: true, bubbles: true, cancelable: true }));
  await sleep(250);
  check('预览图片时 Ctrl+W 关闭当前文件（不弹退出确认）', rs().activeFileId !== pngFile && !q('.quit-confirm'), rs().activeFileId || 'null');

  // 资源管理器：彩色图标 / 双击目录展开收起 / 右键菜单新增项 / 折叠-展开两事件 / 刷新保持展开态
  right.actions.switchSidebarTab('explorer');
  await until(() => qa('.solo-tree-row').length > 0, 6000);
  const iconClasses = qa('.solo-tree-row .file-icon').map((el) => el.className);
  check('资源管理器使用彩色文件类型图标', iconClasses.some((cls) => /file-icon--/.test(cls)) && new Set(iconClasses).size >= 2, iconClasses.slice(0, 6).join(' | '));
  const folderRow = qa('.solo-tree-row').find((row) => row.dataset.kind === 'folder' && row.innerText.trim() === 'solo-studio')
    || qa('.solo-tree-row').find((row) => row.dataset.kind === 'folder');
  check('存在目录行', !!folderRow);
  if (folderRow) {
    const folderId = folderRow.dataset.nodeId;
    const expandedBefore = right.store.get().tree && true;
    const childBefore = qa('.solo-tree-row').length;
    folderRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    await sleep(200);
    const changedAfterDbl = qa('.solo-tree-row').length !== childBefore;
    check('双击目录名可展开/收起', changedAfterDbl, childBefore + ' -> ' + qa('.solo-tree-row').length);
  }
  // 右键菜单
  const anyRow = q('.solo-tree-row');
  anyRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 900, clientY: 200 }));
  await sleep(150);
  const treeMenu = q('.solo-menu') ? q('.solo-menu').innerText : '';
  check('资源管理器右键菜单新增三项', /复制相对路径/.test(treeMenu) && /添加到对话/.test(treeMenu) && /打开文件位置/.test(treeMenu), treeMenu.replace(/\\n/g, '|').slice(0, 140));
  // 点击「添加到对话」→ 发送框插入 @ 引用 chip
  const treeAddChat = qa('.solo-menu .solo-menu-item').find((el) => el.innerText.trim() === '添加到对话');
  if (treeAddChat) treeAddChat.click();
  await sleep(180);
  const refChip = q('.send-rich .send-chip--ref');
  check('资源管理器添加到对话插入引用 chip', !!refChip && refChip.dataset.token.startsWith('@'), refChip ? refChip.dataset.token : 'none');
  if (refChip) refChip.querySelector('.send-chip-remove').click();
  window.soloUi.closeContextMenu();
  // 折叠/展开两事件 + 刷新保持展开态
  const toggleBtn = q('.explorer-toggle-btn');
  if (toggleBtn) {
    // 确保有展开项：先全部展开
    if (!/折叠全部/.test(toggleBtn.title)) { toggleBtn.click(); await sleep(200); }
    const titleExpanded = toggleBtn.title;
    toggleBtn.click();
    await sleep(200);
    const titleCollapsed = toggleBtn.title;
    check('折叠/展开按钮为两个事件', titleExpanded === '折叠全部' && titleCollapsed === '展开全部', titleExpanded + ' -> ' + titleCollapsed);
    // 展开 solo-studio 目录后刷新，断言展开态保留
    const expandRow = qa('.solo-tree-row').find((row) => row.dataset.kind === 'folder' && row.innerText.trim() === 'solo-studio');
    const rowsBeforeExpand = qa('.solo-tree-row').length;
    if (expandRow) expandRow.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    await sleep(250);
    check('展开目录后不同文件类型显示不同彩色图标', !!q('.file-icon--json') || !!q('.file-icon--js'), qa('.file-icon').map((el) => el.className.replace('solo-icon file-icon ', '')).slice(0, 8).join('|'));
    const expandedBeforeRefresh = qa('.solo-tree-row').length;
    const refreshBtn = qa('.explorer-tools .solo-icon-btn').find((el) => el.title === '刷新');
    if (refreshBtn) refreshBtn.click();
    await sleep(800);
    check('刷新保持当前展开状态', expandedBeforeRefresh > rowsBeforeExpand && qa('.solo-tree-row').length === expandedBeforeRefresh, rowsBeforeExpand + ' -> ' + expandedBeforeRefresh + ' -> ' + qa('.solo-tree-row').length);
  }

  // 左列宽度拖拽 + 标题栏左段同步
  const resizer = q('.resizer--left');
  const leftBefore = q('.pane-left').getBoundingClientRect().width;
  if (resizer) {
    const rRect = resizer.getBoundingClientRect();
    resizer.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: rRect.left + 2, clientY: 300, button: 0 }));
    window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: rRect.left + 62, clientY: 300 }));
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    await sleep(200);
  }
  const leftAfter = q('.pane-left').getBoundingClientRect().width;
  const titleLeftAfter = q('.titlebar-left').getBoundingClientRect().width;
  check('对话区右侧可拖拽改宽且标题栏左段同步', leftAfter > leftBefore + 40 && Math.abs(leftAfter - titleLeftAfter) <= 2, leftBefore + ' -> ' + leftAfter + ' / title ' + titleLeftAfter);

  // Ctrl+滚轮分区缩放：编辑器内只改字号，外部改整界面缩放
  const fontBefore = window.soloStores.editorSettings.store.get().fontSize;
  const zoomBefore = await window.soloBridge.getZoomFactor();
  const editorTarget = q('.monaco-editor') || q('.editor-host');
  editorTarget.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, ctrlKey: true }));
  await sleep(120);
  const fontAfter = window.soloStores.editorSettings.store.get().fontSize;
  const zoomAfterEditorWheel = await window.soloBridge.getZoomFactor();
  check('编辑器内 Ctrl+滚轮仅缩放代码字体', fontAfter === fontBefore + 1 && Math.abs(zoomAfterEditorWheel - zoomBefore) < 0.01, fontBefore + '->' + fontAfter + ' zoom ' + zoomBefore + '->' + zoomAfterEditorWheel);
  const streamTarget = q('.pane-left') || document.body;
  streamTarget.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, ctrlKey: true }));
  await sleep(120);
  const zoomAfterOutside = await window.soloBridge.getZoomFactor();
  check('编辑器外 Ctrl+滚轮缩放整个界面', zoomAfterOutside > zoomAfterEditorWheel + 0.05, zoomAfterEditorWheel + ' -> ' + zoomAfterOutside);
  // 复位缩放
  window.soloBridge.setZoomFactor(1);

  // 项目切换：切到额外本地项目，验证文件树/对话区/标题切换
  await app.actions.openLocalPath(extraDir_placeholder);
  await until(() => as().activeProjectId === extraDir_placeholder, 6000);
  await until(() => q('.explorer-root-label').textContent === 'solo-round7-proj-' + extraDir_placeholder.split('solo-round7-proj-')[1] || rs().projectId === extraDir_placeholder, 6000);
  await until(() => qa('.solo-tree-row').length >= 2, 8000);
  check('切换项目后标题栏激活与窗口标题跟随', as().activeProjectId === extraDir_placeholder && document.title === as().activeProject.name, document.title);
  const treeLabels = qa('.solo-tree-row .solo-tree-label').map((el) => el.textContent);
  check('切换项目后资源管理器显示新项目目录', treeLabels.includes('demo.js') && treeLabels.includes('package.json'), treeLabels.join(','));
  await until(() => as().discussions.length >= 1 && !as().discussionsLoading, 8000);
  check('对话区按项目隔离（新项目独立讨论）', as().discussions.every((d) => d.projectId === extraDir_placeholder), as().discussions.map((d) => d.title).join('|'));

  // —— 第 8 轮：主卡片澄清流 + 任务看板（当前激活为临时项目，交付文档写入临时目录）——
  check('任务状态栏旧终端弹层代码已移除且保留入口条', !q('.task-popup') && qa('.task-entrybar').length === 1, 'popups=' + qa('.task-popup').length);
  app.actions.sendComposerMessage('我想做个休闲经营类游戏，以微信小程序为主');
  await until(() => q('.message-list .mission-card') && as().missions.some((m) => m.status === 'clarifying'), 12000);
  const missionCardEl = q('.message-list .mission-card');
  check('首次需求后对话流出现唯一主卡片并进入澄清', !!missionCardEl && /需求确认中/.test(missionCardEl.innerText) && qa('.message-list .clarify-option').length >= 3, missionCardEl ? missionCardEl.innerText.slice(0, 50) : 'none');
  // 依次回答澄清问题：非末题点选项，末题用卡片内自定义输入
  for (let i = 0; i < 5; i += 1) {
    const cur = as().missions[0];
    if (!cur || cur.status !== 'clarifying') break;
    const idx = cur.clarify.index;
    if (idx >= cur.clarify.questions.length) break;
    if (idx === cur.clarify.questions.length - 1) {
      const customInput = q('.message-list .mission-card .clarify-q--current .clarify-input');
      if (customInput) customInput.value = '探针像素休闲风';
      const sendCustom = q('.message-list .mission-card .clarify-q--current .clarify-custom .solo-btn');
      if (sendCustom) sendCustom.click();
    } else {
      const option = q('.message-list .mission-card .clarify-q--current .clarify-option');
      if (option) option.click();
    }
    await sleep(650);
  }
  const finishedMission = await until(() => {
    const m = as().missions[0];
    return m && m.status === 'completed' ? m : null;
  }, 45000);
  check('主卡片经会议与并行子任务完成并显示总结/文件', !!finishedMission && /任务已结束/.test(q('.message-list .mission-card').innerText) && qa('.message-list .mission-file-row').length >= 2, finishedMission ? finishedMission.status + ' files=' + (finishedMission.files || []).length : 'timeout');
  // 展开第一个子任务：固定高度滚动工作细节，内容与沟通区同源
  const firstSubHead = q('.message-list .mission-card .mission-sub-head');
  if (firstSubHead) firstSubHead.click();
  await until(() => qa('.message-list .mission-sub--expanded .mission-work-row').length >= 1, 6000);
  check('子任务展开显示可滚动工作细节', !!q('.message-list .mission-sub--expanded .mission-workfeed') && qa('.message-list .mission-sub--expanded .mission-work-row').length >= 1, 'rows=' + qa('.mission-sub--expanded .mission-work-row').length);
  // 点主卡片标题 → 右侧任务看板详情
  q('.message-list .mission-card .mission-head').click();
  await sleep(350);
  check('点主卡片标题打开右侧看板详情', as().rightMainView === 'board' && !!as().boardMissionId && !!q('.task-board-view--visible .mission-card--board'), as().rightMainView + '/' + as().boardMissionId);
  check('看板含状态(4)与岗位(8)两组筛选', qa('.task-board-view--visible .board-filter-group--status .board-chip').length === 4 && qa('.task-board-view--visible .board-filter-group--role .board-chip').length === 8);
  // 返回列表 → 点列表行再进详情
  q('.task-board-view--visible .board-back-btn').click();
  await sleep(220);
  check('看板详情返回卡片列表且列表有卡', as().boardMissionId === null && qa('.task-board-view--visible .board-card-row').length >= 1, 'rows=' + qa('.task-board-view--visible .board-card-row').length);
  q('.task-board-view--visible .board-card-row').click();
  await sleep(280);
  check('看板列表点击主卡片进入详情', !!q('.task-board-view--visible .mission-card--board'));
  // 任务状态栏整栏点击 → 看板
  app.actions.setRightMainView('editor');
  await sleep(180);
  q('.task-entrybar').click();
  await sleep(280);
  check('点击任务状态栏整栏打开任务看板', as().rightMainView === 'board' && !!q('.task-board-view--visible'));

  // 项目拖动排序：调用 actions.reorderProjects 并断言顺序持久化
  const openBefore = as().openProjectIds.slice();
  if (openBefore.length >= 2) {
    app.actions.reorderProjects(0, 1);
    await sleep(500);
    await until(() => as().openProjectIds[1] === openBefore[0], 4000);
    check('项目 TAB 拖动排序持久化', as().openProjectIds[1] === openBefore[0], as().openProjectIds.join('|'));
  } else {
    check('项目 TAB 拖动排序持久化', false, 'openIds=' + openBefore.length);
  }

  // 项目右键菜单关闭其他 / 关闭当前（收尾清理测试项目）
  const projectTabsNow = qa('.titlebar-projects .solo-tab');
  const targetTab = projectTabsNow.find((el) => el.innerText.includes('solo-round7-proj'));
  if (targetTab) {
    targetTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 20 }));
    await sleep(120);
    const closeSelf = qa('.solo-menu .solo-menu-item').find((el) => el.innerText.trim() === '关闭当前');
    if (closeSelf) closeSelf.click();
    await until(() => as().activeProjectId !== extraDir_placeholder, 5000);
  }
  check('项目 TAB 右键关闭当前生效', as().activeProjectId !== extraDir_placeholder, String(as().activeProjectId));

  // 关闭到 0 个项目：空态引导
  for (const openId of as().openProjectIds.slice()) {
    await app.actions.closeProject(openId);
  }
  await sleep(300);
  check('关闭到 0 个项目显示空态引导', as().openProjectIds.length === 0 && as().activeProjectId === null && qa('.titlebar-projects .solo-tab').length === 0 && !!q('.pane-empty--visible'), 'open=' + as().openProjectIds.length);

  window.__round7Results = results;
  return results;
})()`;

app.whenReady().then(async () => {
  const port = await freePort();
  coreHost = fork(path.join(appRoot, 'src', 'core', 'index.js'), {
    env: { ...process.env, SOLO_DATA_DIR: dataDir, SOLO_LAN_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  coreHost.stdout.on('data', (chunk) => process.stdout.write(`[core] ${chunk}`));
  coreHost.stderr.on('data', (chunk) => process.stderr.write(`[core-err] ${chunk}`));
  ipcMain.handle(ipcChannels.pickFolder, async () => extraDir);
  ipcMain.handle(ipcChannels.pickFiles, async () => []);

  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    show: true,
    webPreferences: {
      preload: path.join(appRoot, 'src', 'main', 'preload.js'),
      contextIsolation: true,
      sandbox: false,
    },
  });
  win.webContents.on('console-message', (_event, level, message) => {
    if (message.startsWith('[probe]')) { console.log(message); return; }
    if (level >= 2 && !/Electron Security Warning|Autofill/.test(message)) rendererErrors.push(message);
  });
  coreHost.on('message', (message) => {
    if (!win.isDestroyed()) win.webContents.send(ipcChannels[message.channel], message.payload);
  });
  await win.loadFile(path.join(appRoot, 'src', 'renderer', 'index.html'));
  // 整合探针需要真实文本焦点（Monaco 选区浮条校验 hasTextFocus）：显示并聚焦窗口与渲染层
  win.show();
  win.focus();
  win.webContents.focus();

  // 注入探针常量与辅助（路径字面量替换到渲染层脚本）
  const prepared = rendererScript
    .replace('__APP_ROOT__', JSON.stringify(appRoot))
    .replace('__EXTRA_DIR__', JSON.stringify(extraDir))
    .replace(/extraDir_placeholder/g, JSON.stringify(extraDir))
    .replace('wraphSwitchDummy = null;', '')
    .replace('fsWrite = null;', '')
    .replace('if (fsExistsSync === undefined) {}', '');
  let results = [];
  try {
    results = await win.webContents.executeJavaScript(prepared, true);
  } catch (error) {
    let partial = [];
    let lastStep = '';
    try { partial = await win.webContents.executeJavaScript('window.__round7Results || []', true); } catch { partial = []; }
    try { lastStep = await win.webContents.executeJavaScript('window.__round7Last || ""', true); } catch { lastStep = ''; }
    results = [...partial, { name: `渲染层脚本执行异常（上一步通过：${lastStep}）`, ok: false, detail: String(error.message || error).slice(0, 400) }];
  }
  let passed = 0;
  let failed = 0;
  results.forEach((item) => {
    if (item.ok) passed += 1;
    else failed += 1;
    console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}${item.detail ? ` :: ${item.detail}` : ''}`);
  });
  console.log(`\n==== round7Probe pass=${passed} fail=${failed} rendererErrors=${rendererErrors.length} ====`);
  if (rendererErrors.length) rendererErrors.slice(0, 20).forEach((message) => console.log('[renderer-error]', message.slice(0, 300)));
  try { coreHost.kill(); } catch { /* 已退出 */ }
  setTimeout(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 占用忽略 */ }
    try { fs.rmSync(extraDir, { recursive: true, force: true }); } catch { /* 占用忽略 */ }
    app.exit(failed || rendererErrors.length ? 1 : 0);
  }, 500);
});
