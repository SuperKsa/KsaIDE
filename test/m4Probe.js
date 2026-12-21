// M4 验收探针：fork 真实 core → 以真实 preload 起渲染层 → 讨论室全流程白盒断言
// 覆盖：讨论 TAB 真实数据/新建/切换/重命名、发送→总监自动分配、子会议卡片→详情态→插话→收敛、
//       撤回占位、编辑重发、会话活动条目迁移、发送⇄停止语义、渲染层 console 错误
// 第 6 轮精修适配：消息流新 DOM（.msg-user-bubble / .ai-card / .activity-row / .run-card / .approval-card / .step-row）
//       发送框为图标按钮 .send-btn[data-state]（无 .send-state，无按钮文字）
// 运行：npx electron test/m4Probe.js（退出码 0=全部通过；产出 docs/screenshots/m4-*.png 三张）
const { app, BrowserWindow, ipcMain } = require('electron');
const { fork } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { ipcChannels } = require('../src/main/ipcChannels');

const shotDir = path.join(__dirname, '..', 'docs', 'screenshots');
const consoleIssues = [];
let coreHost = null;
let shotPoller = null;

// 探针在渲染层内执行：until 轮询 + 真实交互 + 断言；截图经 window.__pendingShot 交主进程代拍
const probeScript = `(async () => {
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
    console.log('[m4] SHOT_REQUEST ' + name + ' t=' + Date.now());
    window.__pendingShot = name;
    await until(() => window.__pendingShot === null, 4000);
    console.log('[m4] SHOT_DONE ' + name + ' t=' + Date.now());
  };

  const { store, actions, selectors } = window.soloStores.appStore;
  const lan = await until(() => store.get().coreLan);
  const api = (p, body) => fetch(lan + p, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }).then((r) => r.json());
  const tabTitles = () => qa('.discussion-tabs .solo-tab .solo-tab-title').map((n) => n.textContent);
  // 旧会话活动条目（speaker==='core' 无 meta）以 muted .activity-row 展示，动作标题取 .activity-title
  const activityTitles = () => qa('.message-list .activity-row .activity-title').map((n) => n.textContent);
  // 按实体 id 定位卡片（discussionStream / meetingCard 给每张卡挂了 data-item-id），重跑不串数据
  const cardById = (id) => qa('.message-list .solo-card').find((c) => c.dataset.itemId === id);
  const sendBtn = () => q('.send-btn');
  const detailVisible = () => q('.discussion-detail').classList.contains('discussion-detail--visible');
  const detailBtn = (text) => qa('.detail-header .solo-btn').find((b) => b.textContent.includes(text));
  const modalBtn = (text) => qa('.solo-modal-footer .solo-btn').find((b) => b.textContent.includes(text));

  // 1) 讨论 TAB：真实数据来自 /api/discussions
  const tabs = await until(() => {
    const list = qa('.discussion-tabs .solo-tab');
    return list.length ? list : null;
  });
  check('讨论 TAB 真实数据', !!tabs, tabs ? '数量=' + tabs.length + '：' + tabTitles().join(' / ') : '超时');

  // 2) 新建讨论：+ 钮 → TAB +1 且成为当前讨论
  const beforeCount = qa('.discussion-tabs .solo-tab').length;
  q('.discussion-tabs .solo-tab-create').click();
  const newTab = await until(() => qa('.discussion-tabs .solo-tab').length === beforeCount + 1);
  check('新建讨论 TAB +1', !!newTab, 'before=' + beforeCount);
  const createdActive = await until(() => {
    const active = q('.discussion-tabs .solo-tab--active .solo-tab-title');
    return active && active.textContent.startsWith('新讨论') ? active.textContent : null;
  });
  check('新建讨论即当前讨论', !!createdActive, createdActive || '超时');

  // 3) 切换到默认讨论（tab0）→ 对新建的 tab1 双击重命名 → 切回默认讨论继续
  qa('.discussion-tabs .solo-tab')[0].click();
  await sleep(150);
  check('讨论 TAB 切换', qa('.discussion-tabs .solo-tab')[0].classList.contains('solo-tab--active'));
  qa('.discussion-tabs .solo-tab')[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  const renameInput = await until(() => q('.solo-modal input'));
  check('双击 TAB 弹重命名', !!renameInput);
  if (renameInput) {
    renameInput.value = 'M4 探针 · 新讨论';
    const okBtn = modalBtn('确定');
    if (okBtn) okBtn.click();
    const renamed = await until(() => tabTitles().includes('M4 探针 · 新讨论'));
    check('重命名生效', !!renamed, tabTitles().join(' / '));
  } else {
    check('重命名生效', false, '重命名框未弹出');
  }
  qa('.discussion-tabs .solo-tab')[0].click(); // 切回默认讨论：活动条目与总监响应都落它
  await sleep(150);

  // 4) 会话状态推进 → 活动条目落讨论消息流（M2ui 本地占位迁 core 的验证）
  let session = selectors.mainSession(store.get());
  if (!session || ['stopped', 'failed', 'completed'].includes(session.status)) {
    const task = selectors.activeTask(store.get());
    session = await api('/api/sessions', { taskId: task.id, goal: 'M4 探针会话' });
  }
  let expectedActivity = '';
  if (session.status === 'running') {
    await api('/api/sessions/' + session.id + '/pause', {}); // 带空 body 才走 POST（不带会被发成 GET→405）
    expectedActivity = '会话已暂停';
  } else if (session.status === 'paused') {
    await api('/api/sessions/' + session.id + '/resume', {});
    expectedActivity = '会话已启动';
  } else {
    await api('/api/sessions/' + session.id + '/start', {});
    expectedActivity = '会话已启动';
  }
  const activityShown = await until(() => activityTitles().includes(expectedActivity), 6000);
  check('会话活动条目落讨论流', !!activityShown, expectedActivity + ' || activities=' + activityTitles().join('|'));
  // 等 store 真正反映本次状态迁移（活动卡可能由上一轮的旧条目提前满足断言，不能作为同步依据）
  const targetStatus = expectedActivity === '会话已暂停' ? 'paused' : 'running';
  await until(() => {
    const s = selectors.mainSession(store.get());
    return s && s.status === targetStatus;
  }, 4000);

  // 5) 发送框：发送进当前讨论。
  //    共享端口下并行验收会随时 start/resume 会话（toggleSend 一见 running 就走停止语义），
  //    故每次尝试前把 running 会话压回 paused，最多重试 3 次
  const sendBaseline = Date.now() - 1000;
  const sendInput = q('.send-input');
  let sentMsg = null;
  let clickSession = null;
  let clickLan = null;
  let clickDisc = null;
  for (let attempt = 0; attempt < 3 && !sentMsg; attempt += 1) {
    const list = await api('/api/sessions');
    for (const item of list.filter((s) => s.status === 'running')) await api('/api/sessions/' + item.id + '/pause', {});
    await until(() => {
      const s = selectors.mainSession(store.get());
      return !s || s.status !== 'running';
    }, 4000);
    clickSession = selectors.mainSession(store.get());
    clickLan = store.get().coreLan;
    clickDisc = store.get().activeDiscussionId;
    // 第 6 轮精修：directorPolicy 会议关键词优先且含「会议」，消息文案避开「会议/子会议」字样，
    // 仍以「需求」类消息验证总监【理解确认】/【子会议分配】→ kind:'submeeting' 的原 M4 语义
    sendInput.value = '探针需求：验证总监自动分配角色席位';
    sendBtn().click(); // 精修发送框：图标按钮 .send-btn（非 running 时走发送）
    sentMsg = await until(() => selectors.currentMessages(store.get())
      .find((m) => m.role === 'user' && m.content.includes('探针需求') && m.ts >= sendBaseline), 4000);
  }
  check('发送框消息进当前讨论', !!sentMsg, sentMsg ? sentMsg.id : '超时');
  if (!sentMsg) {
    // 失败自诊断：区分“没发出去（停止分支/POST 失败）”与“发了但事件没回流”
    const remote = await api('/api/discussions/' + store.get().activeDiscussionId + '/messages?limit=100');
    const remoteHit = (remote.items || []).find((m) => m.content.includes('探针需求') && m.ts >= sendBaseline);
    const s = selectors.mainSession(store.get());
    check('发送失败自诊断', false, 'click: session=' + (clickSession && clickSession.status) + ' lan=' + clickLan
      + ' disc=' + clickDisc + ' | after: store=' + selectors.currentMessages(store.get()).length
      + ' remote=' + (remoteHit ? remoteHit.id : '无') + ' session=' + (s && s.status));
    return results;
  }
  const sentCard = await until(() => (sentMsg ? cardById(sentMsg.id) : null));
  check('消息渲染进活动流', !!sentCard && !!sentCard.querySelector('.msg-user-bubble'));

  // 6) 产品总监规则响应：理解确认 + 子会议分配自动出现（本轮发送之后的回复）
  const directorMsg = await until(() => selectors.currentMessages(store.get())
    .find((m) => m.role === 'director' && m.ts >= sendBaseline && m.content.includes('【子会议分配】')), 6000);
  check('director 自动分配回复出现', !!directorMsg, directorMsg ? directorMsg.id : '超时');
  const directorCard = await until(() => (directorMsg ? cardById(directorMsg.id) : null));
  // 精修后总监回复为 .ai-card（data-role=director），角色名在 .ai-head .ai-name，正文 .ai-body 保留【段】结构化排版
  check('director 消息角色标识 产品总监', !!directorCard && directorCard.classList.contains('ai-card')
    && directorCard.dataset.role === 'director'
    && !!directorCard.querySelector('.ai-head .ai-name')
    && directorCard.querySelector('.ai-name').textContent.includes('产品总监')
    && directorCard.querySelector('.ai-body').textContent.includes('【子会议分配】'),
    directorCard && directorCard.querySelector('.ai-name') ? directorCard.querySelector('.ai-name').textContent : '超时');
  const subMeeting = await until(() => selectors.currentSubmeetings(store.get()).find((s) => s.createdAt >= sendBaseline), 6000);
  const subCard = await until(() => (subMeeting ? cardById(subMeeting.id) : null));
  // 精修后子会议/会议卡片统一为 .run-card[data-submeeting-id][data-kind]，头含 .run-card-title 与状态徽标 .run-badge.solo-badge
  check('子会议卡片（标题+状态徽标）', !!subCard && subCard.classList.contains('run-card')
    && subCard.dataset.kind === 'submeeting'
    && !!subCard.querySelector('.run-card-title') && subCard.querySelector('.run-card-title').textContent.includes('子会议')
    && !!subCard.querySelector('.run-badge.solo-badge'), subMeeting ? subMeeting.title : '超时');
  if (!subCard) return results; // 流程断点：已记录失败项，直接交卷（避免空引用吞掉结果）

  // 7) 发送⇄停止语义不变：发送后会话 running → 图标按钮切停止态（data-state=stop，红色方块）
  const stopShown = await until(() => sendBtn().dataset.state === 'stop' && sendBtn().classList.contains('send-btn--running'), 6000);
  check('发送后 running→停止态', !!stopShown, 'state=' + sendBtn().dataset.state);

  // 截图 B：消息流含 director 分配 + 子会议卡片
  await sleep(300);
  const streamList = q('.message-list');
  if (streamList) streamList.scrollTop = streamList.scrollHeight;
  await sleep(150);
  await shoot('m4-director-stream');

  // 8) 点击子会议卡片 → 左列详情态（带返回）
  subCard.click();
  const detailShown = await until(detailVisible);
  check('点击子会议进入详情态', !!detailShown);
  if (!detailShown) return results;
  const detailTitle = q('.detail-title') ? q('.detail-title').textContent : '';
  check('详情态返回按钮+标题', !!detailBtn('返回') && detailTitle.includes('子会议'), detailTitle);

  // 9) 详情态插话：输入即 speak（Enter）→ transcript 出现；第二条 agent 发言经 REST
  const detailInput = q('.detail-input');
  detailInput.value = '探针插话：先验证撤回链路';
  detailInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
  const lineShown = await until(() => qa('.detail-line-body').some((n) => n.textContent.includes('探针插话')));
  check('详情态插话（输入即 speak）', !!lineShown);
  const subId = store.get().activeSubmeetingId;
  await api('/api/submeetings/' + subId + '/speak', { role: 'agent', speaker: '架构师', content: '探针 agent 发言：上下文只带最近 N 条' });
  actions.openSubmeeting(subId); // 插话无独立事件（规格事件表），刷新详情回读 REST 真值
  const agentLine = await until(() => qa('.detail-line-body').some((n) => n.textContent.includes('探针 agent 发言')));
  check('子会议过程含 agent 发言', !!agentLine);

  // 截图 C：子会议详情态（过程 + 插话框）
  await sleep(250);
  await shoot('m4-submeeting-detail');

  // 10) 收敛：详情态【收敛】模态 → 状态徽标已结束 + 插话框禁用 + 列表卡片同步结论
  const concludeTrigger = detailBtn('收敛');
  if (concludeTrigger) concludeTrigger.click();
  const concludeArea = await until(() => q('.solo-modal textarea'));
  check('收敛模态弹出', !!concludeArea);
  if (concludeArea) {
    concludeArea.value = '探针结论：子会议全流程通过';
    const concludeOk = modalBtn('收敛');
    if (concludeOk) concludeOk.click();
    const endedShown = await until(() => {
      const badge = q('.detail-header .solo-badge');
      return badge && badge.textContent === '已结束' ? badge : null;
    }, 6000);
    check('收敛后状态徽标 已结束', !!endedShown, endedShown ? endedShown.textContent : '超时');
    check('收敛后插话框禁用', q('.detail-input').disabled === true);
    const conclusionShown = await until(() => {
      const card = cardById(subMeeting.id);
      return card && card.textContent.includes('探针结论') ? card : null;
    }, 6000);
    check('子会议卡片同步结论', !!conclusionShown);
  } else {
    check('收敛后状态徽标 已结束', false, '收敛模态未弹出');
    check('收敛后插话框禁用', false, '跳过');
    check('子会议卡片同步结论', false, '跳过');
  }

  // 11) 返回消息流
  const backTrigger = detailBtn('返回');
  if (backTrigger) backTrigger.click();
  const backShown = await until(() => !detailVisible());
  check('返回消息流', !!backShown && !q('.stream-wrap').classList.contains('stream-wrap--hidden'));

  // 12) 用户消息右键菜单：撤回 / 编辑重发（定位本轮发送的那条）
  const userCard = await until(() => cardById(sentMsg.id));
  check('用户消息卡片可定位', !!userCard);
  if (!userCard) return results;
  userCard.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 320, clientY: 260 }));
  const menuItems = await until(() => {
    const items = qa('.solo-menu .solo-menu-item');
    return items.length ? items : null;
  });
  const menuLabels = menuItems ? menuItems.map((i) => i.textContent) : [];
  check('用户消息右键菜单', !!menuItems, menuLabels.join('/'));
  check('菜单含 撤回 与 编辑重发', menuLabels.includes('撤回') && menuLabels.includes('编辑重发'), menuLabels.join('/'));

  // 13) 撤回 → 本条转“已撤回”占位
  if (menuItems) menuItems.find((i) => i.textContent === '撤回').click();
  const withdrawnCard = await until(() => {
    const card = cardById(sentMsg.id);
    return card && card.textContent.includes('已撤回') ? card : null;
  }, 6000);
  check('撤回后已撤回徽标占位', !!withdrawnCard);
  const withdrawnBody = await until(() => {
    const card = cardById(sentMsg.id);
    return card && card.querySelector('.msg-withdrawn-text') ? card : null;
  }, 6000);
  check('撤回占位文案', !!withdrawnBody);

  // 14) 撤回后重编辑重发：占位里的【重编辑】→ 模态改内容 → 新消息出现，原件保持已撤回
  if (withdrawnBody) withdrawnBody.querySelector('.msg-reditact').click();
  const editArea = await until(() => q('.solo-modal textarea'));
  check('重编辑模态弹出', !!editArea);
  if (editArea) {
    editArea.value = '重编辑后的探针需求：撤回重编辑链路';
    const redoBtn = modalBtn('重发');
    if (redoBtn) redoBtn.click();
    const redone = await until(() => {
      const m = selectors.currentMessages(store.get()).find((x) => x.reEditOf === sentMsg.id);
      return m && cardById(m.id) ? m : null;
    }, 6000);
    check('重编辑重发新消息出现', !!redone, redone ? redone.id : '超时');
    const original = selectors.currentMessages(store.get()).find((x) => x.id === sentMsg.id);
    check('原件保持已撤回', !!original && original.status === 'withdrawn');
  } else {
    check('重编辑重发新消息出现', false, '重编辑模态未弹出');
    check('原件保持已撤回', false, '跳过');
  }

  // 截图 A：讨论 TAB 多讨论切换（切到第二个 TAB，展示切换与空态）
  qa('.discussion-tabs .solo-tab')[1].click();
  await sleep(300);
  await shoot('m4-discussion-tabs');

  return results;
})()`;

function finish(code) {
  if (shotPoller) clearInterval(shotPoller);
  if (coreHost) coreHost.kill();
  app.exit(code);
}

app.whenReady().then(() => {
  fs.mkdirSync(shotDir, { recursive: true });

  // 与 main 相同方式拉起真实 core；消息缓存后补发（消除 renderer 就绪前的竞态）
  const delivered = new Map();
  let win = null;
  coreHost = fork(path.join(__dirname, '..', 'src', 'core', 'index.js'), {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  });
  coreHost.on('message', (message) => {
    delivered.set(message.channel, message.payload);
    if (win && !win.isDestroyed()) win.webContents.send(ipcChannels[message.channel], message.payload);
  });
  ipcMain.on(ipcChannels.rendererReady, () => {
    for (const [channel, payload] of delivered) win.webContents.send(ipcChannels[channel], payload);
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
  // 截图取证：置顶聚焦，避免被遮挡时 Chromium 跳过绘制（M1 已踩过的坑）
  win.setAlwaysOnTop(true);
  win.focus();
  win.webContents.on('console-message', (_event, level, message) => {
    const isError = typeof level === 'string' ? level === 'error' : level >= 3;
    if (isError) consoleIssues.push(message);
    if (message.includes('[m4]')) console.log(`[renderer] ${message}`);
  });

  // 页面侧只写 window.__pendingShot，主进程轮询代拍；落盘后才清标志（shoot 才能等真正完成）；
  // capturing 串行闸：同一时刻只允许一张在拍，防止慢捕获被下一拍覆盖成更晚的状态
  let capturing = false;
  shotPoller = setInterval(() => {
    if (capturing || !win || win.isDestroyed()) return;
    win.webContents
      .executeJavaScript('window.__pendingShot || null')
      .then((name) => {
        if (!name) return null;
        capturing = true;
        console.log(`[m4] CAPTURE_START ${name} t=${Date.now()}`);
        return win.webContents
          // 先逼渲染层画满两帧再截：被遮挡/刚改 DOM 时 compositor 会给旧帧或等新帧（M1 踩过的坑）
          .executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))')
          .then(() => win.webContents.capturePage())
          .then((image) => {
            const png = image.toPNG();
            const file = path.join(shotDir, `${name}.png`);
            fs.writeFileSync(file, png);
            console.log(`[m4] 截图已保存 ${file} 字节=${png.length} t=${Date.now()}`);
            return win.webContents.executeJavaScript('window.__pendingShot = null; true');
          })
          .catch((error) => {
            console.log(`[m4] 截图失败 ${name}: ${error && error.message}`);
            return win.webContents.executeJavaScript('window.__pendingShot = null; true'); // 失败也放行，避免卡死探针
          })
          .finally(() => {
            capturing = false;
          });
      })
      .catch(() => {});
  }, 100);

  win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  win.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      win.webContents
        .executeJavaScript(probeScript)
        .then((results) => {
          results.forEach((item) => console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}  ${item.detail}`));
          const failed = results.filter((item) => !item.ok);
          console.log(`渲染层 console 错误 ${consoleIssues.length} 条`);
          consoleIssues.slice(0, 10).forEach((message) => console.log(`[console.error] ${message}`));
          console.log(`M4 探针完成：${results.length - failed.length}/${results.length} 通过${consoleIssues.length ? '，但存在渲染层 console 错误' : ''}`);
          // 渲染层 console 错误同样判失败（与“日志无 ERROR”验收一致）
          const code = failed.length || consoleIssues.length ? 1 : 0;
          // 截图落盘有 200ms 轮询延迟，留一拍再退出
          setTimeout(() => finish(code), 600);
        })
        .catch((error) => {
          console.error('探针执行异常：', error && error.stack ? error.stack : error);
          setTimeout(() => finish(1), 600);
        });
    }, 1500);
  });

  win.on('closed', () => finish(0));
});
