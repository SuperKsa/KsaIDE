// M2 验收探针：以真实 preload 加载渲染层，断言 store 订阅与 DOM 同步——
// REST 快照入库 → 状态行/上弹面板重渲染；coreEvent → 按钮态与活动流条目重渲染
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
  const cardTitles = () => qa('.message-list .solo-card-title').map((node) => node.textContent);
  const cardBodies = () => qa('.message-list .msg-body').map((node) => node.textContent);
  const sendBtn = () => qa('.send-footer .solo-btn')[0];

  // 1) 首帧：订阅即渲染，无 core 数据时状态行归零
  check('首帧状态行 0/0', leftText().includes('任务 0/0'));
  check('首帧发送态就绪', q('.send-state').textContent === '就绪');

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
  check('running→按钮停止态', sendBtn().textContent.includes('停止') && q('.send-state').textContent.includes('讨论中'));

  segs()[0].click();
  check('上弹面板打开', q('.task-popup').classList.contains('task-popup--visible'));
  check('团队面板 2 行', qa('.task-popup-panel--active .task-popup-row').length === 2);
  segs()[0].click();
  check('再点收起', !q('.task-popup').classList.contains('task-popup--visible'));

  // 3) 事件→重渲染：sessionStateChanged（不带 lan，拉取路径自动跳过，合并与活动流立即生效）
  actions.handleCoreEvent({
    event: 'sessionStateChanged',
    data: { id: 's1', taskId: 't1', status: 'paused', goal: '探针会话', model: 'default', sandbox: 'local', createdAt: 1 },
    lan: null,
  });
  await sleep(30);
  check('paused→按钮发送态+已暂停', sendBtn().textContent.includes('发送') && q('.send-state').textContent === '已暂停');
  check('活动流条目：会话已暂停', cardTitles().includes('会话已暂停'));

  actions.handleCoreEvent({
    event: 'sessionStateChanged',
    data: { id: 's1', taskId: 't1', status: 'running', goal: '探针会话', model: 'default', sandbox: 'local', createdAt: 1 },
    lan: null,
  });
  await sleep(30);
  check('再启动→按钮恢复停止态', sendBtn().textContent.includes('停止') && q('.send-state').textContent.includes('讨论中'));
  check('活动流条目：会话已启动', cardTitles().includes('会话已启动'));

  // 4) 发送消息：先经事件暂停，再发消息 → 本地 discussion 追加（resume 因无 core 地址跳过）
  actions.handleCoreEvent({
    event: 'sessionStateChanged',
    data: { id: 's1', taskId: 't1', status: 'paused', goal: '探针会话', model: 'default', sandbox: 'local', createdAt: 1 },
    lan: null,
  });
  await sleep(30);
  actions.toggleSend('探针消息');
  check('用户消息本地追加', cardBodies().some((text) => text.includes('探针消息')));

  // 5) 发送框底栏三控件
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

  // 6) store→DOM：直接 set 驱动订阅者重渲染
  store.set({ popupTab: 'artifacts' });
  check('store.set 驱动上弹 DOM', q('.task-popup').classList.contains('task-popup--visible')
    && q('.task-popup-panel--active .solo-panel-title').textContent.includes('产出物'));
  store.set({ popupTab: null });
  check('store.set 收起上弹', !q('.task-popup').classList.contains('task-popup--visible'));

  // 7) 讨论标题 TAB：切换本地讨论视图（数据结构留 M4；TAB 每次重渲染后需重查节点）
  qa('.discussion-tabs .solo-tab')[1].click();
  check('讨论 TAB 切换', qa('.discussion-tabs .solo-tab')[1].classList.contains('solo-tab--active')
    && !cardBodies().some((text) => text.includes('探针消息')));
  qa('.discussion-tabs .solo-tab')[0].click();
  check('切回主讨论消息仍在', cardBodies().some((text) => text.includes('探针消息')));

  // 8) 消息卡片图标收起/展开（沿用 M1 控件）
  const card = q('.message-list .solo-card');
  card.querySelector('.solo-card-toggle').click();
  check('卡片收起', q('.message-list .solo-card').classList.contains('solo-card--collapsed'));
  q('.message-list .solo-card .solo-card-toggle').click();
  check('卡片展开', !q('.message-list .solo-card').classList.contains('solo-card--collapsed'));

  return results;
})()`;

app.whenReady().then(() => {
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
  win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      win.webContents
        .executeJavaScript(probeScript)
        .then((results) => {
          results.forEach((item) => console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}`));
          const failed = results.filter((item) => !item.ok);
          console.log(`探针完成：${results.length - failed.length}/${results.length} 通过`);
          app.exit(failed.length ? 1 : 0);
        })
        .catch((error) => {
          console.error('探针执行异常：', error);
          app.exit(1);
        });
    }, 600);
  });
});
