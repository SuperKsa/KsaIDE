// 主卡片/任务看板 UI 整合探针（真实 AI 全链路）：内置模拟 OpenAI 兼容服务，驱动 UI 完成澄清 → 会议 → 执行 → 复核交付
// 运行前需先 npm run build；使用临时数据目录与临时项目，不改动 data/ 与项目源码
const { app, BrowserWindow, ipcMain } = require('electron');
const { fork } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');

const appRoot = path.resolve(__dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-ui-probe-'));
const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-ui-proj-'));
app.setPath('userData', path.join(dataDir, 'userdata'));
fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'ui-demo', version: '1.0.0' }, null, 2));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

// —— 模拟 OpenAI 兼容模型服务：按系统提示词阶段返回结构化 JSON / finish 工具调用 ——
const understandingJson = {
  title: '开发一款休闲经营类小程序游戏',
  intent: 'game',
  understanding: { lines: ['你的需求是做一款休闲经营类小程序游戏，核心是「轻松经营 + 多端可玩」。', '我先拆成游戏类型、目标平台、画风场景三个关键点逐项确认，确认后安排岗位开会并并行开发。'] },
  questions: [
    { id: 'q-game-type', q: '是想做什么游戏呢？', hint: '你可以说像英雄联盟、王者荣耀那样的对战游戏', options: [{ label: '推荐：休闲经营（大富翁/模拟城市方向）', reply: '休闲经营类游戏：大富翁、模拟城市、俄罗斯方块' }, { label: '第一人称射击 如：CS、吃鸡、三角洲', reply: '第一人称射击游戏：CS、吃鸡、三角洲' }] },
    { id: 'q-platform', q: '主要支持哪些平台呢？', hint: '', options: [{ label: '推荐：电脑、APP、小程序、H5均可玩', reply: '电脑、APP、小程序、H5 全平台可玩' }, { label: '仅小程序（微信/抖音等）', reply: '仅小程序平台' }] },
    { id: 'q-art', q: '画风、场景有哪些要求呢？', hint: '你可以在下面选择，或回复我提供更多描述', options: [{ label: '写实3A画质', reply: '写实 3A 画质' }, { label: '休闲卡通', reply: '休闲卡通画风' }] },
  ],
  docMarkdown: '# 需求理解文档\n\n## 一、用户原始需求\n\n我想做个休闲经营类小程序游戏，玩法轻松一点，最好微信上能直接玩。\n\n## 二、总监理解\n\n轻松经营 + 多端可玩，而非重度 3A 或竞技体验。\n',
};
const meetingJson = {
  title: '需求确认会议 · 休闲经营小游戏',
  utterances: [
    { speaker: '产品总监', content: '先明确范围：首版做一条轻松经营核心循环。' },
    { speaker: '架构师', content: '前端与数据分层，便于后续扩展多端。' },
    { speaker: 'UI 设计师', content: '界面采用休闲卡通风格，操作路径不超过 3 步。' },
  ],
  conclusion: '需求确认完成：立项休闲经营类小程序游戏，按岗位并行开发。',
  roles: [{ code: 'frontend', label: '前端' }, { code: 'design', label: '设计' }],
  docMarkdown: '# 需求确认会议纪要\n\n## 会议结论\n\n需求确认完成：立项休闲经营类小程序游戏，按岗位并行开发。\n',
};
const planJson = {
  plan: {
    title: '执行安排',
    overview: '先统一方案与设计稿，再并行开发前端玩法，最后验证交付。',
    stages: [
      { name: '第一阶段：需求与方案', items: [{ role: '总监 - 1', text: '统一专业词汇、基础架构与开发顺序。' }, { role: '设计 - 1', text: '输出主界面与核心玩法界面设计稿。' }] },
      { name: '第二阶段：并行开发', items: [{ role: '前端 - 1', text: '实现游戏前端框架与核心玩法循环。' }] },
    ],
  },
  rolesLine: '前端、设计',
  subtasks: [
    { role: 'frontend', roleLabel: '前端', badge: '前端 - 1', title: '游戏前端框架与核心玩法开发', detail: '搭建渲染与场景管理，实现核心玩法循环与交互反馈。', steps: [{ kind: 'edit', title: '玩法开发', detail: '实现掷骰、移动与收益结算' }] },
    { role: 'design', roleLabel: '设计', badge: '设计 - 1', title: '游戏界面与场景标准化设计稿', detail: '输出主界面、核心玩法界面与组件规范。', steps: [{ kind: 'edit', title: '绘制设计稿', detail: '输出主界面设计稿' }] },
  ],
};
// 总监理解实时更新：把已确认问答吸收进理解并更新标题
const buildRefreshData = (body) => {
  const userMsg = (body.messages || []).find((item) => item.role === 'user')?.content || '';
  const answers = [...userMsg.matchAll(/A：(.+)/g)].map((match) => match[1].trim()).filter((item) => item && !item.includes('（待确认）'));
  const lines = ['你的需求是做一款休闲经营类小程序游戏，核心是轻松经营。'];
  if (answers.length) lines.push(`已确认：${answers.slice(0, 3).join('；')}`);
  lines.push('接下来安排岗位并行开发并验证交付。');
  return {
    title: answers.length ? '休闲经营类小程序游戏（需求确认中）' : '开发一款休闲经营类小程序游戏',
    understanding: { lines },
    docMarkdown: `# 需求理解文档\n\n## 当前理解\n\n${lines.map((line) => `- ${line}`).join('\n')}\n`,
  };
};
const reviewJson = {
  reviewer: '总监复核：已逐项复核各岗位执行结果，交付验证通过。',
  delivery: {
    finalDeliverables: [{ path: 'index.html', summary: '可直接打开游玩的贪吃蛇网页小游戏' }],
    completed: ['需求澄清与确认：游戏类型 / 平台 / 画风逐项确认', '需求确认会议并沉淀会议纪要', '前端核心玩法与设计稿已交付'],
    remaining: ['补充边界用例与端到端测试验收'],
    usage: ['打开任务看板查看各岗位执行步骤与产出物'],
  },
  followUps: ['接入真实模型推理与流式输出', '补充边界用例与端到端测试验收', '打包 Windows 安装包并在干净环境验证'],
  summaryMarkdown: '## 任务总结：休闲经营小游戏\n\n已完成需求确认、会议纪要与岗位开发。\n',
};
const frontendSteps = Array.from({ length: 16 }, (_, index) => ({
  kind: index % 3 === 0 ? 'edit' : index % 3 === 1 ? 'verify' : 'think',
  title: `前端执行步骤 ${index + 1}`,
  detail: `完成前端改造与验证项 ${index + 1}`,
}));
const designSteps = [
  { kind: 'think', title: '整理信息架构', detail: '主界面 / 经营界面 / 弹窗' },
  { kind: 'edit', title: '输出设计稿', detail: '休闲经营主界面与核心玩法界面' },
  { kind: 'edit', title: '补充组件状态', detail: '按钮、卡片、弹窗状态' },
  { kind: 'verify', title: '交互走查', detail: '关键路径不超过 3 次点击' },
];

function decide(body) {
  const system = (body.messages || []).find((item) => item.role === 'system')?.content || '';
  if (system.includes('阶段一')) return { type: 'json', data: understandingJson };
  if (system.includes('实时更新')) return { type: 'json', data: buildRefreshData(body) };
  if (system.includes('阶段三')) return { type: 'json', data: meetingJson };
  if (system.includes('阶段四')) return { type: 'json', data: planJson };
  if (system.includes('阶段五')) return { type: 'json', data: reviewJson };
  if (system.includes('岗位子任务执行提示词')) {
    const user = (body.messages || []).find((item) => item.role === 'user')?.content || '';
    const isDesign = user.includes('你的岗位：设计');
    const toolCount = (body.messages || []).filter((item) => item.role === 'tool').length;
    // 前端先真实写入 index.html，作为最终交付成果；再 finish 提交结构化结果
    if (!isDesign && toolCount === 0) {
      return {
        type: 'tool',
        name: 'write_file',
        args: {
          path: 'index.html',
          content: '<!doctype html>\n<html lang="zh-CN">\n<head><meta charset="utf-8" /><title>贪吃蛇</title></head>\n<body>\n<canvas id="game"></canvas>\n<script>console.log("snake");</script>\n</body>\n</html>\n',
        },
      };
    }
    return {
      type: 'tool',
      name: 'finish',
      args: {
        summary: isDesign ? '已完成游戏界面与组件设计稿。' : '已完成游戏前端框架与核心玩法循环。',
        status: 'done',
        changedFiles: isDesign ? [] : ['index.html'],
        steps: isDesign ? designSteps : frontendSteps,
        documents: [],
        usage: isDesign ? ['对照设计稿走查界面'] : ['运行前端页面自测核心玩法'],
        remaining: [],
        notes: '',
      },
    };
  }
  return { type: 'text', content: 'ok' };
}

function sendSse(response, payloads, usage) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  payloads.forEach((payload) => response.write(`data: ${JSON.stringify(payload)}\n\n`));
  if (usage) response.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
  response.write('data: [DONE]\n\n');
  response.end();
}

const mockServer = http.createServer((request, response) => {
  let raw = '';
  request.on('data', (chunk) => { raw += chunk; });
  request.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { /* 空体 */ }
    const action = decide(body);
    const usage = { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 };
    if (body.stream === true) {
      if (action.type === 'tool') {
        const argsText = JSON.stringify(action.args);
        const middle = Math.floor(argsText.length / 2);
        sendSse(response, [
          { choices: [{ delta: { role: 'assistant', tool_calls: [{ index: 0, id: `call_ui_${Date.now()}`, type: 'function', function: { name: action.name, arguments: '' } }] }, finish_reason: null }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: argsText.slice(0, middle) } }] }, finish_reason: null }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: argsText.slice(middle) } }] }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ], usage);
      } else {
        const content = JSON.stringify(action.data);
        const middle = Math.floor(content.length / 2);
        sendSse(response, [
          { choices: [{ delta: { content: content.slice(0, middle) }, finish_reason: null }] },
          { choices: [{ delta: { content: content.slice(middle) }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] },
        ], usage);
      }
      return;
    }
    response.writeHead(200, { 'Content-Type': 'application/json' });
    if (action.type === 'tool') {
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'call_ns', type: 'function', function: { name: action.name, arguments: JSON.stringify(action.args) } }] }, finish_reason: 'tool_calls' }], usage }));
    } else {
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(action.data) }, finish_reason: 'stop' }], usage }));
    }
  });
});

app.commandLine.appendSwitch('no-proxy-server');

app.whenReady().then(async () => {
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;
  const port = await freePort();
  const results = [];
  const rendererErrors = [];
  let coreHost = null;
  let win = null;
  const check = (name, ok, detail = '') => {
    results.push({ name, ok: !!ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} [ui] ${name}${detail ? ` :: ${detail}` : ''}`);
  };

  try {
    coreHost = fork(path.join(appRoot, 'src', 'core', 'index.js'), {
      env: { ...process.env, SOLO_DATA_DIR: dataDir, SOLO_LAN_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    coreHost.stdout.on('data', () => {});
    coreHost.stderr.on('data', (chunk) => process.stderr.write(chunk));
    const pendingCore = [];
    let localAddress = '';
    let rendererReady = false;
    coreHost.on('message', (message) => {
      if (message && message.channel === 'coreReady' && message.payload && message.payload.local) localAddress = message.payload.local;
      pendingCore.push(message);
      if (win && rendererReady) win.webContents.send('solo/coreReady', message.payload);
    });
    const coreStart = Date.now();
    while (!localAddress && Date.now() - coreStart < 15000) await sleep(100);
    if (!localAddress) throw new Error('core 未在 15s 内就绪');

    const api = async (method, url, body) => {
      const response = await fetch(`${localAddress}${url}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await response.json();
      return { status: response.status, data };
    };
    const waitValue = async (probe, timeout = 20000) => {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        try {
          const value = await probe();
          if (value) return value;
        } catch { /* 重试 */ }
        await sleep(120);
      }
      return null;
    };

    win = new BrowserWindow({
      width: 1400, height: 900, show: false,
      webPreferences: { preload: path.join(appRoot, 'out', 'preload', 'index.js'), contextIsolation: true, sandbox: false },
    });
    ipcMain.on('solo/rendererReady', () => {
      rendererReady = true;
      pendingCore.forEach((message) => win.webContents.send('solo/coreReady', message.payload));
    });
    win.webContents.on('console-message', (_event, level, message) => {
      const text = String(message || '');
      if (level >= 2 && !text.includes('Electron Security Warning')) rendererErrors.push(text);
    });
    await win.loadFile(path.join(appRoot, 'out', 'renderer', 'index.html'));

    const opened = await api('POST', '/api/projects/openLocal', { folder: projectDir });
    check('临时项目打开成功', opened && opened.data.activeId === path.resolve(projectDir), String(opened.data && opened.data.activeId));
    const saved = await api('POST', '/api/models', {
      provider: 'custom', baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: 'sk-ui', model: 'mock-ui', displayName: 'Mock UI 模型',
    });
    await api('POST', `/api/models/${saved.data.id}/select`, {});
    const discussions = await api('GET', `/api/discussions?projectId=${opened.data.activeId}`);
    const discussion = discussions.data[0];
    await api('POST', `/api/discussions/${discussion.id}/messages`, {
      role: 'user', content: '我想做个休闲经营类小程序游戏，玩法轻松一点，最好微信上能直接玩。', modelId: saved.data.id,
    });
    const readyMission = await waitValue(async () => {
      const list = await api('GET', `/api/missions?projectId=${opened.data.activeId}`);
      const item = list.data[0];
      return item && item.clarify && item.clarify.questions.length === 3 && item.understanding && item.understanding.lines.length >= 2 ? item : null;
    }, 15000);
    check('模拟模型完成需求理解并生成 3 个澄清问题', !!readyMission && readyMission.title === '开发一款休闲经营类小程序游戏', readyMission && readyMission.title);

    const script = `(async () => {
      const out = [];
      const check = (name, ok, detail = '') => out.push({ name, ok: !!ok, detail });
      const q = (sel) => document.querySelector(sel);
      const qa = (sel) => Array.from(document.querySelectorAll(sel));
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (fn, timeout = 12000) => {
        const start = Date.now();
        while (Date.now() - start < timeout) {
          try { const value = fn(); if (value) return value; } catch { /* retry */ }
          await sleep(80);
        }
        return null;
      };
      const visible = (el) => !!el && el.offsetParent !== null;
      const follows = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));

      await until(() => q('.titlebar') && qa('.titlebar-projects .solo-tab').length > 0 && q('.message-list .task-card[data-card-level="main"]'), 15000);

      const mainTabs = qa('.right-main-tabs .solo-tab .solo-tab-title').map((el) => el.textContent.trim());
      check('右侧顶部 TAB 为 编辑器/任务看板/设置', mainTabs.join('|') === '编辑器|任务看板|设置', mainTabs.join('|'));
      check('顶部无 core已连接状态', !q('.core-status') && !/core已连接/.test(q('.titlebar').innerText || ''));
      check('左侧沟通区显示用户需求气泡', !!q('.message-list .msg-card--user') && /休闲经营/.test(q('.message-list .msg-card--user').innerText));

      // 发送按钮：未工作时必须是【发送】态（旧实现误绑残留 running 会话会一直显示停止）
      const sendBtn = q('.send-btn');
      check('未工作时发送按钮为【发送】态', !!sendBtn && sendBtn.dataset.state === 'send', sendBtn && sendBtn.dataset.state);

      const mainCard = () => q('.message-list .task-card[data-card-level="main"]');
      let card = mainCard();
      check('左侧主卡片存在（公共 TaskCard 组件）', !!card, card ? card.dataset.cardId : 'none');
      check('收到消息先输出总监理解文字', /总监理解/.test(card.innerText) && /轻松经营/.test(card.innerText));
      check('总监理解无单独边框与背景（小标题+文字）',
        getComputedStyle(q('.message-list .task-understanding')).borderTopWidth === '0px'
        && getComputedStyle(q('.message-list .task-understanding')).backgroundColor === 'rgba(0, 0, 0, 0)');
      check('文档不再挂在总监理解下面，而是归入产出物', !q('.message-list .task-doc-row') && !!q('.message-list .task-artifacts') && /需求理解\\.md/.test(q('.message-list .task-artifacts').innerText));

      // 单个待答问题，不再有翻页与已答回显
      check('只展示当前待答问题（单题、无翻页）', qa('.message-list .clarify-q').length === 1 && !!q('.message-list .clarify-q[data-qid="q-game-type"]') && !q('.message-list .clarify-pager'), 'q=' + qa('.message-list .clarify-q').length);
      q('.message-list .clarify-q[data-qid="q-game-type"] .clarify-option').click();
      await until(() => q('.message-list .clarify-q[data-qid="q-platform"]') && q('.message-list .task-card-title').textContent.includes('需求确认中') && /大富翁/.test(q('.message-list .task-understanding').innerText), 8000);
      check('回答后提问卡片消失并推进到下一题', !q('.message-list .clarify-q[data-qid="q-game-type"]') && !!q('.message-list .clarify-q[data-qid="q-platform"]'));
      check('回答后总监理解实时丰富且标题同步更新', /大富翁/.test(q('.message-list .task-understanding').innerText) && /需求确认中/.test(q('.message-list .task-card-title').textContent), q('.message-list .task-card-title').textContent);

      await sleep(60);
      q('.message-list .clarify-q[data-qid="q-platform"] .clarify-option').click();
      await until(() => q('.message-list .clarify-q[data-qid="q-art"]') && /全平台/.test(q('.message-list .task-understanding').innerText), 8000);
      check('多选题逐题推进，已答题目不再显示', !q('.message-list .clarify-q[data-qid="q-platform"]') && !!q('.message-list .clarify-q[data-qid="q-art"]'));

      const q3 = q('.message-list .clarify-q[data-qid="q-art"]');
      const customInput = q3.querySelector('.clarify-input');
      customInput.value = '像素复古也可，先做卡通';
      customInput.dispatchEvent(new Event('input', { bubbles: true }));
      q3.querySelector('.clarify-custom .solo-btn').click();
      const stopSeen = await until(() => q('.send-btn') && q('.send-btn').dataset.state === 'stop', 10000);
      check('AI 工作期间发送按钮切换为【停止】态', !!stopSeen, q('.send-btn') && q('.send-btn').dataset.state);
      await until(() => mainCard() && mainCard().querySelector('.task-final') && /已完成/.test(q('.message-list .task-card-status').textContent || ''), 25000);
      check('任务完成后发送按钮恢复【发送】态', q('.send-btn') && q('.send-btn').dataset.state === 'send', q('.send-btn') && q('.send-btn').dataset.state);

      card = mainCard();
      check('全部问题确认后自动走完会议/开发/复核并进入完成态', !!card && /已完成/.test(q('.message-list .task-card-status').textContent || '') && /像素复古也可/.test(card.innerText));
      check('不再显示【任务已结束】字样', !/任务已结束/.test(card.innerText) && !card.querySelector('.task-done-head'));
      check('流程结束后不再显示提问卡片', !card.querySelector('.clarify-q'));

      // 会议结论：独立字段且可点击查看讨论过程
      const meetingField = card.querySelector('.task-meeting-field');
      check('【会议结论】作为单独字段展示并可点击', !!meetingField && /【会议结论】/.test(meetingField.innerText) && /需求确认完成/.test(meetingField.innerText) && /查看讨论过程/.test(meetingField.innerText));
      check('计划标题已改为【执行安排】', /执行安排/.test(card.innerText) && !/后续计划安排/.test(card.innerText));
      check('执行安排按阶段与岗位展示', /第一阶段/.test(card.innerText) && /【总监 - 1】/.test(card.innerText) && /【前端 - 1】/.test(card.innerText));
      const csPlan = getComputedStyle(card.querySelector('.task-plan'));
      check('执行安排无盒框与背景（纯文字分区）', csPlan.borderLeftWidth === '0px' && csPlan.borderRightWidth === '0px' && csPlan.backgroundColor === 'rgba(0, 0, 0, 0)', csPlan.borderLeftWidth);

      // 子任务：分割线行、无间距、无外框
      const subRows = qa('.message-list .task-subtasks .task-card--sub');
      check('主卡片与子卡片复用同一公共组件（分割线列表）', subRows.length >= 2 && qa('.message-list .task-subtasks .task-detail-panel').length === 0, 'subs=' + subRows.length);
      const subWrap = q('.message-list .task-subtasks');
      const subGap = getComputedStyle(subWrap).rowGap;
      const cs0 = getComputedStyle(subRows[0]);
      check('子任务区域无行间距与外框（仅细分割线）', (subGap === 'normal' || subGap === '0px') && cs0.borderBottomWidth !== '0px' && getComputedStyle(subRows[subRows.length - 1]).borderBottomWidth === '0px' && getComputedStyle(subWrap).borderLeftWidth === '0px', 'gap=' + subGap);
      check('子任务列表无受阻字样', !/受阻/.test(card.innerText));

      // 最终交付 vs 产出物
      const finalBlock = card.querySelector('.task-final');
      const artifactsBlock = card.querySelector('.task-artifacts');
      const finalText = finalBlock ? finalBlock.innerText : '';
      check('最终交付单独成区并给出可打开的成果文件', !!finalBlock && /最终交付/.test(finalText) && /index\\.html/.test(finalText) && /贪吃蛇网页小游戏/.test(finalText), finalText.replace(/\\n/g, ' ').slice(0, 80));
      const expandToggle = artifactsBlock ? artifactsBlock.querySelector('.task-artifacts-toggle') : null;
      if (expandToggle) { expandToggle.click(); await sleep(100); }
      const outputsText = artifactsBlock ? artifactsBlock.innerText : '';
      check('产出物包含文档与全部输出文件（不再混入最终交付区）', !!artifactsBlock && /产出物/.test(outputsText) && /需求理解\\.md/.test(outputsText) && /会议纪要\\.md/.test(outputsText) && /index\\.html/.test(outputsText));
      check('最终交付位于产出物之前，二者分区清晰', follows(finalBlock, artifactsBlock));
      const statsText = artifactsBlock && artifactsBlock.querySelector('.task-artifact-stats') ? artifactsBlock.querySelector('.task-artifact-stats').innerText : '';
      check('产出物标题右侧展示文件变更统计', /个文件/.test(statsText) && /\\+[0-9]+/.test(statsText), statsText.replace(/\\n/g, ' '));

      const remainingBlock = card.querySelector('.task-remaining');
      const followBlock = card.querySelector('.task-followups');
      check('剩余未执行放在产出物之后', !!remainingBlock && /剩余未执行/.test(remainingBlock.innerText) && /补充边界用例/.test(remainingBlock.innerText) && follows(artifactsBlock, remainingBlock));
      check('后续计划位于卡片最后（剩余未执行之后）', !!followBlock && /后续计划/.test(followBlock.innerText) && follows(remainingBlock, followBlock));
      const durationCount = (card.innerText.match(/耗时/g) || []).length;
      check('耗时/消耗只在底部结束信息展示一次', durationCount === 1 && !card.querySelector('.mission-stats'));
      check('总监复核结论展示', !!card.querySelector('.task-reviewer') && /通过/.test(card.querySelector('.task-reviewer').innerText));

      // 后续计划：默认勾选、取消变灰、底部补充、拖动占位+ghost+动画
      const followItems = qa('.message-list .task-followup');
      check('后续计划默认勾选', followItems.length >= 3 && qa('.message-list .task-followup--unchecked').length === 0, 'n=' + followItems.length);
      followItems[0].querySelector('.task-followup-check').click();
      await sleep(60);
      check('取消勾选后计划文字变灰', followItems[0].classList.contains('task-followup--unchecked') && /☐/.test(followItems[0].innerText));

      const followInput = q('.message-list .task-followup-input');
      followInput.value = '补充：接入真实接口后回归';
      followInput.dispatchEvent(new Event('input', { bubbles: true }));
      q('.message-list .task-followup-add .solo-btn').click();
      await sleep(60);
      check('底部可补充后续计划', qa('.message-list .task-followup').length === followItems.length + 1 && /可拖动调整执行顺序/.test(card.innerText));

      const dragItems = qa('.message-list .task-followup');
      dragItems[0].scrollIntoView({ block: 'center' });
      await sleep(60);
      const firstText = dragItems[0].querySelector('.task-followup-text').textContent;
      const rect0 = dragItems[0].getBoundingClientRect();
      const rect1 = dragItems[1].getBoundingClientRect();
      dragItems[0].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientY: rect0.top + rect0.height / 2 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientY: rect0.top + rect0.height / 2 + 8 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientY: rect1.top + rect1.height / 2 + 2 }));
      await sleep(80);
      const hadGhost = !!q('.task-followup--ghost');
      const hadPlaceholder = !!q('.task-followup--placeholder');
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      await sleep(140);
      const afterDrag = qa('.message-list .task-followup');
      check('拖动有 ghost 跟手、placeholder 占位与落位重排', hadGhost && hadPlaceholder && afterDrag[0].querySelector('.task-followup-text').textContent !== firstText && !q('.task-followup--ghost') && !q('.task-followup--placeholder'));

      // 后续计划取消按钮：点击后整块消失
      const cancelBtn = q('.message-list .task-followups-cancel');
      check('后续计划带【取消】按钮', !!cancelBtn);
      cancelBtn.click();
      await sleep(240);
      check('点击取消后后续计划清空并消失', !q('.message-list .task-followups') && !/后续计划/.test(card.innerText));

      // 左侧主卡片不内联展开执行详情
      check('左侧主卡片不内联展示步骤详情', !card.querySelector('.task-detail-panel .step-row'));

      // 点击会议结论 → 右侧看板打开会议讨论过程（群聊式）
      q('.message-list .task-meeting-field').click();
      await until(() => q('.task-board-view--visible .board-detail-host .meeting-detail .meeting-msg'), 6000);
      const chatMsgs = qa('.board-detail-host .meeting-msg');
      const chatText = chatMsgs.map((el) => el.innerText).join('\\n');
      check('点击会议结论打开会议讨论过程（群聊式子任务详情）', chatMsgs.length >= 3 && /产品总监/.test(chatText) && /架构师/.test(chatText) && /UI 设计师/.test(chatText), 'msgs=' + chatMsgs.length);
      check('会议详情展示会议结论与返回按钮', /需求确认完成/.test((q('.board-detail-host .meeting-detail-conclusion') || {}).innerText || '') && !!q('.task-board-top .board-back-btn'));
      q('.task-board-top .board-back-btn').click();
      await sleep(200);

      // 点击子任务行 → 右侧任务看板打开子任务详情（完整执行步骤）
      qa('.message-list .task-subtasks .task-card--sub')[0].querySelector('.task-card-head').click();
      await until(() => q('.task-board-view--visible .board-detail-host .task-card--detail'), 6000);
      const subDetail = q('.board-detail-host .task-card--detail');
      const subSteps = subDetail ? subDetail.querySelectorAll('.task-detail-panel--full .step-row').length : 0;
      check('点击子任务在主卡片外打开右侧看板子任务详情', !!subDetail && /前端 - 1/.test(subDetail.innerText) && subDetail.dataset.cardLevel === 'sub');
      check('子任务详情展示完整执行步骤（非标题+介绍）', subSteps >= 15 && !!q('.board-detail-host .task-detail-panel--full .task-steps-scroll .step-row'), 'steps=' + subSteps);
      check('任务详情隐藏筛选条件且【返回看板】在标题栏右侧', !visible(q('.task-board-filters')) && !!q('.task-board-top .board-back-btn') && /返回看板/.test(q('.task-board-top .board-back-btn').innerText));

      q('.task-board-top .board-back-btn').click();
      await sleep(180);
      const rows = qa('.task-board-view .board-card-row');
      check('返回看板显示筛选条件与主卡片列表（来自会话）', visible(q('.task-board-filters')) && rows.length >= 1 && rows.every((row) => /来自会话/.test(row.innerText) && row.querySelector('.board-card-session-name').textContent.trim().length > 0), 'rows=' + rows.length);

      // 看板列表点击主卡片进入主卡片详情
      rows[0].click();
      await sleep(200);
      const boardMain = q('.board-detail-host .task-card[data-card-level="main"]');
      check('看板主卡片详情复用公共 TaskCard 并展示子任务与交付', !!boardMain && qa('.board-detail-host .task-subtasks .task-card--sub').length >= 2 && !!q('.board-detail-host .task-final') && !visible(q('.task-board-filters')));

      q('.board-detail-host .task-subtasks .task-card--sub .task-card-head').click();
      await sleep(200);
      check('看板主卡片详情可继续进入子任务详情', !!q('.board-detail-host .task-card--detail') && !!q('.board-detail-parent'));
      q('.task-board-top .board-back-btn').click();
      await sleep(180);

      // 切回编辑器，点击产出物中的需求理解文档 → 右侧编辑器 Markdown 预览
      qa('.right-main-tabs .solo-tab')[0].click();
      await sleep(180);
      check('右侧 TAB 可切回编辑器视图', !q('.task-board-view--visible'));
      const toggle = q('.message-list .task-artifacts-toggle');
      if (toggle) { toggle.click(); await sleep(80); }
      const docRow = qa('.message-list .task-output-row').find((row) => /需求理解\\.md/.test(row.innerText));
      check('产出物列表可找到需求理解文档', !!docRow);
      if (docRow) docRow.click();
      await until(() => q('.editor-host--md .md-preview') && /需求理解文档/.test(q('.md-preview').innerText || ''), 8000);
      check('产出物文档在右侧编辑器打开真实 Markdown 预览', !!q('.editor-host--md .md-preview') && /需求理解文档/.test(q('.md-preview').innerText || '') && qa('.file-tabs .solo-tab').some((tab) => /需求理解\\.md/.test(tab.innerText)));

      // 点击主卡片标题区域 → 右侧任务看板直接打开该主卡片详情
      q('.message-list .task-card[data-card-level="main"] .mission-head').click();
      await until(() => q('.task-board-view--visible .board-detail-host .task-card[data-card-level="main"]'), 5000);
      check('点击主卡片标题区域直接打开右侧看板主卡片详情', !!q('.task-board-view--visible .board-detail-host .task-card[data-card-level="main"]') && !visible(q('.task-board-filters')));

      // 新建讨论（新对话）：沟通区必须立即清空，不得残留其它会话的消息与主卡片；切回后恢复
      const tabCountBefore = qa('.discussion-tabs .solo-tab').length;
      q('.discussion-tabs .solo-tab-create').click();
      await until(() => qa('.discussion-tabs .solo-tab').length === tabCountBefore + 1 && !!q('.message-list') && q('.message-list').children.length === 0, 8000);
      await sleep(200);
      check('新建对话后沟通区不残留旧消息与主卡片', qa('.message-list .task-card').length === 0 && qa('.message-list .msg-card').length === 0 && q('.message-list').children.length === 0,
        'tasks=' + qa('.message-list .task-card').length + ' msgs=' + qa('.message-list .msg-card').length + ' children=' + q('.message-list').children.length);
      check('新建对话显示空态引导', /开始你的第一个任务/.test((q('.stream-empty') || {}).innerText || ''));
      qa('.discussion-tabs .solo-tab')[0].click();
      await until(() => q('.message-list .task-card[data-card-level="main"]'), 8000);
      check('切回原对话后主卡片与消息恢复', !!q('.message-list .task-card[data-card-level="main"]') && qa('.message-list .msg-card').length >= 1);

      return out;
    })()`;

    const uiResults = await win.webContents.executeJavaScript(script);
    uiResults.forEach((item) => check(item.name, item.ok, item.detail));
    const finalMission = await api('GET', `/api/missions/${readyMission.id}`);
    check('清除后续计划已持久化（后端 followUps 为空）', !!finalMission.data && Array.isArray(finalMission.data.followUps) && finalMission.data.followUps.length === 0);
    check('后端交付区分最终交付与产出物', !!finalMission.data.delivery
      && finalMission.data.delivery.finalDeliverables.some((item) => item.path === 'index.html')
      && finalMission.data.delivery.artifacts.some((item) => /需求理解\.md$/.test(item.path)), JSON.stringify((finalMission.data.delivery || {}).finalDeliverables));
    check('renderer 无运行时错误', rendererErrors.length === 0, rendererErrors.slice(0, 2).join(' | '));
  } catch (error) {
    check('探针执行异常', false, error.message);
  }

  const failed = results.filter((item) => !item.ok);
  console.log(`==== staticUiProbe 汇总: pass=${results.length - failed.length} fail=${failed.length} ====`);
  if (coreHost) coreHost.kill();
  mockServer.close();
  if (win && !win.isDestroyed()) win.destroy();
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ }
  try { fs.rmSync(projectDir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ }
  app.exit(failed.length ? 1 : 0);
});
