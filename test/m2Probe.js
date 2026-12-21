// M2 验收探针：以真实 preload 加载渲染层，断言 store 订阅与 DOM 同步——
// REST 快照入库 → 状态行/上弹面板重渲染；coreEvent → 按钮态与活动流条目重渲染
// 第 6 轮精修适配：发送按钮改为图标按钮 .send-btn[data-state]（无 .send-state），底栏控件改为 .send-approve / .send-select
// 运行：npx electron test/m2Probe.js（不拉起 core-host，退出码 0=全部通过）
const { app, BrowserWindow } = require('electron');
const path = require('node:path');

// 探针脚本在渲染层内执行：逐项 check 并返回 [{name, ok}]
const probeScript = `(async () => {
  const results = [];
  const check = (name, ok) => results.push({ name, ok: !!ok });
  const q = (selector) => document.querySelector(selector);
  const qa = (selector) => Array.from(document.querySelectorAll(selector));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const { store, actions, selectors } = window.soloStores.appStore;
  const leftText = () => q('.task-status-row .solo-statusbar-left').textContent;
  const segs = () => qa('.task-status-row .solo-statusbar-seg');
  const sendBtn = () => q('.send-btn');
  const sendIsStop = () => !!sendBtn() && sendBtn().dataset.state === 'stop' && sendBtn().classList.contains('send-btn--running');
  const sendIsSend = () => !!sendBtn() && sendBtn().dataset.state === 'send' && sendBtn().getAttribute('aria-label') === '发送';

  // 1) 首帧：订阅即渲染，无 core 数据时状态行归零
  check('首帧状态行 0/0', leftText().includes('任务 0/0'));
  check('首帧发送态就绪', sendIsSend() && !q('.send-state'));

  // 2) REST 快照入库（loadCore 落库入口）→ 状态行/分段/上弹面板同步
  actions.applySnapshot({
    tasks: [{ id: 't1', title: '探针任务', status: 'running', priority: 'normal', pinned: false, createdAt: 1, updatedAt: 9, progress: { completed: 3, total: 5 } }],
    agents: [
      { id: 'a1', name: '架构师', role: 'reviewer', status: 'idle', avatar: '' },
      { id: 'a2', name: '开发', role: 'coder', status: 'running', avatar: '' },
    ],
    sessions: [{ id: 's1', taskId: 't1', status: 'running', goal: '探针会话', model: 'default', sandbox: 'local', createdAt: 1 }],
  });
  check('状态行 3/5 且当前任务来自快照', leftText().includes('任务 3/5') && leftText().includes('探针任务'));
  check('团队段=agents 真数 2', segs()[0].textContent === '团队2');
  check('产出物/终端段=0（端点未开）', segs()[1].textContent === '产出物0' && segs()[2].textContent === '终端0');
  check('mainSession 选择器选中 s1', selectors.mainSession(store.get()).id === 's1');
  check('running→按钮停止态', sendIsStop() && sendBtn().title.includes('停止') && !q('.send-state'));

  segs()[0].click();
  check('上弹面板打开', q('.task-popup').classList.contains('task-popup--visible'));
  check('团队面板 2 行', qa('.task-popup-panel--active .task-popup-row').length === 2);
  segs()[0].click();
  check('再点收起', !q('.task-popup').classList.contains('task-popup--visible'));

  // 3) 事件→重渲染：sessionStateChanged（不带 lan，拉取路径自动跳过，合并立即生效）
  // M4 起会话活动条目由 core 落 discussionHub 消息流（断言迁至 test/m4Probe.js，带真 core）
  actions.handleCoreEvent({
    event: 'sessionStateChanged',
    data: { id: 's1', taskId: 't1', status: 'paused', goal: '探针会话', model: 'default', sandbox: 'local', createdAt: 1 },
    lan: null,
  });
  await sleep(30);
  check('paused→按钮发送态', sendIsSend() && selectors.mainSession(store.get()).status === 'paused' && !q('.send-state'));

  actions.handleCoreEvent({
    event: 'sessionStateChanged',
    data: { id: 's1', taskId: 't1', status: 'running', goal: '探针会话', model: 'default', sandbox: 'local', createdAt: 1 },
    lan: null,
  });
  await sleep(30);
  check('再启动→按钮恢复停止态', sendIsStop() && sendBtn().title.includes('停止'));

  // 4) 发送框底栏三控件
  check('自动批准初始关', !q('.send-approve').classList.contains('send-approve--on'));
  q('.send-approve').click();
  check('自动批准点击开+store 同步', q('.send-approve').classList.contains('send-approve--on') && store.get().autoApprove === true);
  const selects = qa('.send-select');
  selects[0].value = 'reviewer';
  selects[0].dispatchEvent(new Event('change'));
  check('Agent 选择同步 store', store.get().selectedAgent === 'reviewer' && selects[0].value === 'reviewer');
  selects[1].value = 'mock-max';
  selects[1].dispatchEvent(new Event('change'));
  check('模型选择同步 store', store.get().selectedModel === 'mock-max' && selects[1].value === 'mock-max');

  // 5) store→DOM：直接 set 驱动订阅者重渲染
  store.set({ popupTab: 'artifacts' });
  check('store.set 驱动上弹 DOM', q('.task-popup').classList.contains('task-popup--visible')
    && q('.task-popup-panel--active .solo-panel-title').textContent.includes('产出物'));
  store.set({ popupTab: null });
  check('store.set 收起上弹', !q('.task-popup').classList.contains('task-popup--visible'));

  // 讨论 TAB 切换 / 消息卡片收起展开 / 用户消息撤回重编辑：M4 起讨论与消息接 core 真数据，
  // 无 core 环境下无卡片可断言，相关用例整体迁至 test/m4Probe.js（fork 真 core）

  return results;
})()`;

app.whenReady().then(() => {
  const consoleIssues = [];
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false, // 探针不需要展示窗口
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'main', 'preload.js'),
      contextIsolation: true,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  win.webContents.on('console-message', (_event, level, message) => {
    const isError = typeof level === 'string' ? level === 'error' : level >= 3;
    if (isError) consoleIssues.push(message);
  });
  win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      win.webContents
        .executeJavaScript(probeScript)
        .then((results) => {
          results.forEach((item) => console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}`));
          const failed = results.filter((item) => !item.ok);
          console.log(`渲染层 console 错误 ${consoleIssues.length} 条`);
          consoleIssues.slice(0, 10).forEach((message) => console.log(`[console.error] ${message}`));
          console.log(`探针完成：${results.length - failed.length}/${results.length} 通过`);
          app.exit(failed.length || consoleIssues.length ? 1 : 0);
        })
        .catch((error) => {
          console.error('探针执行异常：', error);
          app.exit(1);
        });
    }, 600);
  });
});
