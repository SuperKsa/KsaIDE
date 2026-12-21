// M5-ui 验收探针：fork 真实 core → 以真实 preload 起渲染层 → 团队执行 / 上弹三 TAB / 审批卡片白盒断言
// 覆盖：子任务事件回流入 store、上弹三 TAB 真数、【启动团队执行】按钮态流转（启动→暂停→恢复→停止）、
//       多 agent 并行进度与挂起冻结、任务级联 stopped、completed 重复 runTeam 409（REST+UI 两条）、
//       审批卡片批准/拒绝徽标、自动批准 toggle 真请求、新建 Agent 入口、终端行跳转高亮、渲染层 console 错误
// 第 6 轮精修适配：审批卡片定位 .approval-card（原通用 .solo-card）；上弹三 TAB/团队动作/发送框底栏控件类保持不变
// 运行：npx electron test/m5Probe.js（退出码 0=全部通过；产出 docs/screenshots/m5-*.png 六张）
const { app, BrowserWindow, ipcMain } = require('electron');
const { fork } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { ipcChannels } = require('../src/main/ipcChannels');

const shotDir = path.join(__dirname, '..', 'docs', 'screenshots');
const consoleIssues = [];
let coreHost = null;
let shotPoller = null;

// 探针在渲染层内执行：until 轮询 + 真实 REST/交互 + 断言；截图经 window.__pendingShot 交主进程代拍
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
    console.log('[m5] SHOT_REQUEST ' + name + ' t=' + Date.now());
    window.__pendingShot = name;
    await until(() => window.__pendingShot === null, 4000);
    console.log('[m5] SHOT_DONE ' + name + ' t=' + Date.now());
  };
  // 消息流保持原位滚动（产品行为），截图前手动贴底让新卡片进画面；卡片重渲染会把 scrollTop 清零，每次都要滚
  const scrollStreamBottom = () => {
    const list = q('.message-list');
    if (list) list.scrollTop = list.scrollHeight;
  };

  const { store, actions, selectors } = window.soloStores.appStore;
  const lan = await until(() => store.get().coreLan);
  // 一次性证据调用：请求与响应原文进日志（联调证据即此输出）
  const api = async (p, body) => {
    const res = await fetch(lan + p, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    console.log('[m5] ' + (body ? 'POST ' : 'GET ') + p + ' -> ' + JSON.stringify(data).slice(0, 400) + ' [' + res.status + ']');
    return { status: res.status, data };
  };
  // 轮询用：不刷日志
  const peek = (p) => fetch(lan + p).then((r) => r.json());

  // —— 0. 团队主档：不足 3 人补齐（干净库下 Round A 已建 3 人，这里零新增） ——
  let roster = await peek('/api/agents');
  const seedSpecs = [
    { name: 'm5-frontend', role: 'coder' },
    { name: 'm5-backend', role: 'coder' },
    { name: 'm5-tester', role: 'tester' },
  ];
  for (const spec of seedSpecs) {
    if (roster.length >= 3) break;
    await api('/api/agents', spec);
    roster = await peek('/api/agents');
  }
  check('团队主档真名单 ≥3', roster.length >= 3, '人数=' + roster.length + '：' + roster.map((a) => a.name).join('/'));
  // 直发 REST 的 POST /api/agents 无事件回流，主动全量回读一次让 store 主档与真名单对齐
  actions.loadCore();
  const agentsSynced = await until(() => store.get().agents.length === roster.length, 6000);
  check('store 主档与 /api/agents 对齐', !!agentsSynced, 'store=' + store.get().agents.length + ' REST=' + roster.length);

  // —— 1. 建任务 + 9 子任务（REST 原文即证据；plan 来源=事件回填的子任务 map） ——
  const task = (await api('/api/tasks', { title: 'M5-ui team task' })).data;
  const session = (await peek('/api/sessions')).find((s) => s.taskId === task.id);
  for (let i = 1; i <= 9; i += 1) {
    await api('/api/subtasks', { sessionId: session.id, title: 'm5 subtask ' + i });
  }
  store.set({ activeTaskId: task.id }); // 状态行切到本任务
  const planReady = await until(() => (store.get().subtasks[task.id] || []).length >= 9);
  check('子任务事件回流入 store（plan 来源）', !!planReady, '数量=' + (store.get().subtasks[task.id] || []).length);

  // —— 2. 打开上弹【团队】TAB：行数=主档真数，行含 名+角色+进度条 ——
  const segs = () => qa('.task-status-row .solo-statusbar-seg');
  segs()[0].click();
  const popupOpen = await until(() => q('.task-popup').classList.contains('task-popup--visible'));
  check('上弹面板打开·团队 TAB', !!popupOpen);
  const teamRows = () => qa('.team-rows .task-popup-row');
  const rowReady = await until(() => teamRows().length >= roster.length);
  check('团队 TAB 行数=主档真数', !!rowReady && teamRows().length === roster.length, '行数=' + teamRows().length + ' 期望=' + roster.length);
  const rowTexts = teamRows().map((n) => n.textContent);
  check(
    '行含 agent 名+角色+进度条',
    rowTexts.length === roster.length && rowTexts.every((text, i) => text.includes(roster[i].name)) && qa('.team-rows .team-bar').length === roster.length
      && segs()[0].textContent === '团队' + roster.length,
    rowTexts[0] || ''
  );

  const btn = (label) => qa('.team-actions .solo-btn').find((b) => b.textContent.includes(label) && !b.hidden);
  const visibleBtns = () => qa('.team-actions .solo-btn').filter((b) => !b.hidden).map((b) => b.textContent);
  check('启动前按钮=启动团队执行', !!btn('启动团队执行'), visibleBtns().join('/'));
  check('启动按钮可用（成员+子任务齐备）', !!btn('启动团队执行') && btn('启动团队执行').disabled === false);

  // —— 3. UI 点【启动团队执行】→ 并行执行 + 进度推进 ——
  btn('启动团队执行').click();
  const runningState = await until(() => {
    const t = store.get().teamState;
    return t && t.taskId === task.id && t.state === 'running';
  }, 6000);
  check('点击启动→teamState running', !!runningState, runningState ? '' : JSON.stringify(store.get().teamState));
  const execBtns = await until(() => {
    const v = visibleBtns();
    return v.includes('紧急暂停') && v.includes('停止') && !v.includes('启动团队执行') ? v : null;
  });
  check('执行中按钮=紧急暂停/停止', !!execBtns, execBtns ? execBtns.join('/') : visibleBtns().join('/'));
  const runningUnits = () => (store.get().teamState ? store.get().teamState.agents.filter((a) => a.status === 'running') : []);
  const expected = Math.min(roster.length, 9);
  const parallel = await until(() => runningUnits().length === expected && runningUnits().length >= 2, 4000);
  check('多 agent 并行 running', !!parallel, 'running=' + runningUnits().length + ' 期望=' + expected + (expected === 3 ? '（3 agent 并行）' : ''));
  const widths = () => qa('.team-rows .team-bar-fill').map((n) => parseInt(n.style.width, 10) || 0);
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const w1 = widths();
  await sleep(600);
  const w2 = widths();
  check('进度条持续推进', sum(w2) > sum(w1), w1.join('/') + ' -> ' + w2.join('/'));
  await shoot('m5-team-running');

  // —— 4. 【紧急暂停】：全挂起 + 进度冻结 ——
  btn('紧急暂停').click();
  const pausedState = await until(() => {
    const t = store.get().teamState;
    return t && t.state === 'paused';
  }, 4000);
  check('紧急暂停→全挂起', !!pausedState && runningUnits().length === 0,
    pausedState ? store.get().teamState.agents.map((a) => a.status).join(',') : '超时');
  const pauseBtns = await until(() => {
    const v = visibleBtns();
    return v.includes('恢复执行') && v.includes('停止') ? v : null;
  });
  check('挂起按钮=恢复执行/停止', !!pauseBtns, pauseBtns ? pauseBtns.join('/') : visibleBtns().join('/'));
  const frozen1 = widths();
  await sleep(800);
  const frozen2 = widths();
  check('挂起进度冻结', frozen1.join() === frozen2.join(), frozen1.join('/') + ' == ' + frozen2.join('/'));
  await shoot('m5-team-paused');

  // —— 5. 恢复 → 停止：任务级联 stopped（PM 拍板） ——
  btn('恢复执行').click();
  const resumed = await until(() => {
    const t = store.get().teamState;
    return t && t.state === 'running';
  }, 4000);
  check('恢复执行→继续 running', !!resumed);
  btn('停止').click();
  const stoppedState = await until(() => {
    const t = store.get().teamState;
    return t && t.state === 'stopped';
  }, 4000);
  check('停止→团队收口 stopped', !!stoppedState);
  const tasksAfter = await api('/api/tasks');
  const taskAfter = tasksAfter.data.find((t) => t.id === task.id);
  check('级联：任务 status=stopped', !!taskAfter && taskAfter.status === 'stopped',
    'status=' + (taskAfter && taskAfter.status) + ' progress=' + JSON.stringify(taskAfter && taskAfter.progress));
  const backToStart = await until(() => !!btn('启动团队执行'), 3000);
  check('收口后按钮回到启动团队执行', !!backToStart, visibleBtns().join('/'));

  // —— 6. 产出物 TAB：REST 登记 → 计数与列表真数 ——
  await api('/api/artifacts', { taskId: task.id, kind: 'report', title: 'M5-ui report' });
  await api('/api/artifacts', { taskId: task.id, kind: 'file', path: 'docs/m5ui.md' });
  const artCount = (await peek('/api/artifacts?taskId=' + task.id)).length;
  segs()[1].click();
  const artActive = await until(() => {
    const p = q('.task-popup-panel--active .solo-panel-title');
    return p && p.textContent.includes('产出物');
  });
  check('产出物 TAB 打开', !!artActive);
  const artReady = await until(() => qa('.artifact-rows .task-popup-row').length >= artCount && artCount >= 2);
  check('产出物列表真数+标题+kind+路径', !!artReady && qa('.artifact-rows .task-popup-row').length === artCount,
    qa('.artifact-rows .task-popup-row').map((n) => n.textContent).join(' | ').slice(0, 200));
  check('产出物段计数=REST 真数', segs()[1].textContent === '产出物' + artCount, segs()[1].textContent);
  await shoot('m5-artifacts-tab');

  // —— 7. 终端 TAB：计数真数 + 点行跳转高亮 ——
  const terminals = await peek('/api/terminals');
  segs()[2].click();
  const termActive = await until(() => {
    const p = q('.task-popup-panel--active .solo-panel-title');
    return p && p.textContent.includes('终端');
  });
  check('终端 TAB 打开', !!termActive);
  const termReady = await until(() => qa('.terminal-rows .task-popup-row').length === terminals.length && terminals.length > 0);
  check('终端列表=GET /api/terminals 真数', !!termReady, '行数=' + qa('.terminal-rows .task-popup-row').length + ' REST=' + terminals.length);
  check('终端段计数=REST 真数', segs()[2].textContent === '终端' + terminals.length, segs()[2].textContent);
  await shoot('m5-terminals-tab');
  q('.terminal-rows .task-popup-row').click();
  const jumped = await until(() => !q('.task-popup').classList.contains('task-popup--visible') && !!q('.terminal-section--flash'));
  check('点终端行→收起面板+终端区高亮', !!jumped);
  check('点终端行→切换右列终端', window.soloStores.rightStore.store.get().activeTerminalId === terminals[0].id,
    window.soloStores.rightStore.store.get().activeTerminalId);

  // —— 8. 审批卡片：REST 造 request → 消息流卡片 → UI 批准/拒绝 ——
  await api('/api/approvals/auto', { enabled: false }); // 归一：先走人工审批链路
  const approval = (await api('/api/approvals', { kind: 'fileWrite', payload: { path: 'm5ui/target.js' } })).data;
  const card = await until(() => qa('.message-list .approval-card').find((c) => c.dataset.itemId === approval.id), 6000);
  check('审批卡片进消息活动流', !!card, approval.id);
  if (card) {
    const cardBtns = () => Array.from(card.querySelectorAll('.approval-actions .solo-btn'));
    const approveBtn = cardBtns().find((b) => b.textContent.includes('批准'));
    const denyBtn = cardBtns().find((b) => b.textContent.includes('拒绝'));
    check('卡片含批准/拒绝按钮+kind 摘要', !!approveBtn && !!denyBtn && card.textContent.includes('fileWrite'),
      card.textContent.slice(0, 90));
    scrollStreamBottom();
    await shoot('m5-approval-card'); // 待决态：按钮可见
    approveBtn.click();
    const decided = await until(() => {
      const c = qa('.message-list .approval-card').find((x) => x.dataset.itemId === approval.id);
      const badge = c && Array.from(c.querySelectorAll('.solo-badge')).find((x) => x.textContent === '已批准');
      return badge ? { c, badge } : null;
    }, 6000);
    check('批准后结果徽标 已批准', !!decided, decided ? decided.badge.className : '超时');
    check('批准徽标为绿色 ok 类', !!decided && decided.badge.classList.contains('solo-badge--ok'));
    await sleep(300); // 裁决事件与 POST 回执各触发一次回读，等在途回读全部落定再拍
    scrollStreamBottom();
    await shoot('m5-approval-decided');
  } else {
    check('卡片含批准/拒绝按钮+kind 摘要', false, '卡片未出现');
    check('批准后结果徽标 已批准', false, '跳过');
    check('批准徽标为绿色 ok 类', false, '跳过');
  }
  const approval2 = (await api('/api/approvals', { kind: 'link', payload: { url: 'http://example.com' } })).data;
  const card2 = await until(() => qa('.message-list .approval-card').find((c) => c.dataset.itemId === approval2.id), 6000);
  if (card2) {
    const deny = Array.from(card2.querySelectorAll('.approval-actions .solo-btn')).find((b) => b.textContent.includes('拒绝'));
    deny.click();
    const denied = await until(() => {
      const c = qa('.message-list .approval-card').find((x) => x.dataset.itemId === approval2.id);
      return c && Array.from(c.querySelectorAll('.solo-badge')).some((x) => x.textContent === '已拒绝');
    }, 6000);
    check('拒绝后结果徽标 已拒绝（红）', !!denied);
  } else {
    check('拒绝后结果徽标 已拒绝（红）', false, '卡片未出现');
  }

  // —— 9. 自动批准 toggle：点击 → GET /api/approvals/auto 真变化 ——
  const readAuto = async () => (await peek('/api/approvals/auto')).enabled;
  // 归一：REST 侧改过开关时 renderer 无事件可跟，先靠一次回执把本地态拉齐
  if (store.get().autoApprove !== (await readAuto())) q('.send-approve').click();
  await until(async () => store.get().autoApprove === (await readAuto()), 4000);
  const beforeAuto = await readAuto();
  q('.send-approve').click();
  const autoFlipped = await until(async () => (await readAuto()) !== beforeAuto, 4000);
  check('自动批准 toggle 发真请求', !!autoFlipped, 'before=' + beforeAuto + ' after=' + !beforeAuto);
  check('toggle 后 store 同步', store.get().autoApprove === !beforeAuto, 'autoApprove=' + store.get().autoApprove);

  // —— 10. 新建 Agent：下拉尾「+」→ 模态 {name, role} → 入册并选中 ——
  const beforeAgents = (await peek('/api/agents')).length;
  q('.send-add-agent').click();
  const agentModal = await until(() => q('.solo-modal .agent-form'));
  check('新建 Agent 模态弹出', !!agentModal);
  if (agentModal) {
    const inputs = qa('.solo-modal .agent-form .msg-edit-input');
    inputs[0].value = 'm5-probe-agent';
    inputs[1].value = 'tester';
    qa('.solo-modal-footer .solo-btn').find((b) => b.textContent.includes('创建')).click();
    const created = await until(async () => {
      const list = await peek('/api/agents');
      return list.some((a) => a.name === 'm5-probe-agent') ? list : null;
    }, 6000);
    check('新建 Agent 入册 +1', !!created && created.length === beforeAgents + 1,
      'before=' + beforeAgents + ' after=' + (created && created.length));
    const agentSelect = qa('.send-footer .send-select')[0];
    // 断言以「选中态」为准：store.json 跨跑可能残留同名旧 Agent，仅等 option 出现会误判为已选中
    const selectedLabel = () => (agentSelect.options[agentSelect.selectedIndex] || {}).label || '';
    const selectedShown = await until(() => selectedLabel().includes('m5-probe-agent'), 6000);
    check('下拉出现新 Agent 并被选中', !!selectedShown,
      'selIdx=' + agentSelect.selectedIndex + ' storeSel=' + store.get().selectedAgent + ' label=' + selectedLabel());
  } else {
    check('新建 Agent 入册 +1', false, '模态未弹出');
    check('下拉出现新 Agent 并被选中', false, '跳过');
  }

  // —— 11. completed 任务重复 runTeam → 409（REST + UI 两条） ——
  const task2 = (await api('/api/tasks', { title: 'M5-ui done task' })).data;
  const session2 = (await peek('/api/sessions')).find((s) => s.taskId === task2.id);
  const sub2 = (await api('/api/subtasks', { sessionId: session2.id, title: 'm5 done subtask' })).data;
  const roster2 = await peek('/api/agents');
  const plan2 = [{ agentId: roster2[0].id, subtaskIds: [sub2.id] }];
  const firstRun = await api('/api/tasks/' + task2.id + '/runTeam', { plan: plan2 });
  check('单子任务 runTeam 202', firstRun.status === 202, 'status=' + firstRun.status);
  const done = await until(async () => {
    const t = (await peek('/api/tasks')).find((x) => x.id === task2.id);
    return t && t.status === 'completed' ? t : null;
  }, 15000);
  check('任务跑到 completed', !!done, done ? done.status + ' ' + JSON.stringify(done.progress) : '超时');
  const again = await api('/api/tasks/' + task2.id + '/runTeam', { plan: plan2 });
  check('completed 重复 runTeam → 409', again.status === 409, 'status=' + again.status);
  check('409 文案明确', (again.data.error || '').includes('禁止重复启动团队执行'), again.data.error || '');
  // UI 侧同验：切到 completed 任务点【启动团队执行】→ 面板带出 409 文案
  store.set({ activeTaskId: task2.id, teamError: '' });
  if (!q('.task-popup').classList.contains('task-popup--visible')) segs()[0].click();
  const start2 = await until(() => btn('启动团队执行'));
  check('completed 任务 UI 启动按钮可用', !!start2 && start2.disabled === false);
  if (start2) {
    start2.click();
    const errShown = await until(() => (store.get().teamError || '').includes('禁止重复启动团队执行'), 4000);
    check('UI 启动 completed 任务→面板 409 文案', !!errShown, store.get().teamError);
    const errText = q('.team-error') ? q('.team-error').textContent : '';
    check('409 文案渲染进面板', errText.includes('禁止重复启动团队执行'), errText);
  } else {
    check('UI 启动 completed 任务→面板 409 文案', false, '按钮不可用');
    check('409 文案渲染进面板', false, '跳过');
  }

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
    if (message.includes('[m5]')) console.log(`[renderer] ${message}`);
  });

  // 页面侧只写 window.__pendingShot，主进程轮询代拍；落盘后才清标志；capturing 串行闸
  let capturing = false;
  shotPoller = setInterval(() => {
    if (capturing || !win || win.isDestroyed()) return;
    win.webContents
      .executeJavaScript('window.__pendingShot || null')
      .then((name) => {
        if (!name) return null;
        capturing = true;
        console.log(`[m5] CAPTURE_START ${name} t=${Date.now()}`);
        return win.webContents
          // 截帧前贴底消息流：裁决后的二次回读会重建卡片并把 scrollTop 清零，捕获瞬间再滚一次才稳定
          .executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => { const l = document.querySelector(".message-list"); if (l) l.scrollTop = l.scrollHeight; r(true); })))')
          .then(() => win.webContents.capturePage())
          .then((image) => {
            const png = image.toPNG();
            const file = path.join(shotDir, `${name}.png`);
            fs.writeFileSync(file, png);
            console.log(`[m5] 截图已保存 ${file} 字节=${png.length} t=${Date.now()}`);
            return win.webContents.executeJavaScript('window.__pendingShot = null; true');
          })
          .catch((error) => {
            console.log(`[m5] 截图失败 ${name}: ${error && error.message}`);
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
          console.log(`M5-ui 探针完成：${results.length - failed.length}/${results.length} 通过${consoleIssues.length ? '，但存在渲染层 console 错误' : ''}`);
          // 渲染层 console 错误同样判失败（与“日志无 ERROR”验收一致）
          const code = failed.length || consoleIssues.length ? 1 : 0;
          // 截图落盘有 100ms 轮询延迟，留一拍再退出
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
