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

// —— 模拟 OpenAI 兼容模型服务：按系统提示词阶段返回 Markdown 协议结果 / finish 工具调用 ——
const understandingMarkdown = `## 标题
开发一款休闲经营类小程序游戏

## 理解
- 你的需求是做一款休闲经营类小程序游戏，核心是「轻松经营 + 多端可玩」。
- 我先拆成游戏类型、目标平台、画风场景三个关键点逐项确认，确认后安排岗位开会并并行开发。

## 问题
### q-game-type｜是想做什么游戏呢？
提示：你可以说像英雄联盟、王者荣耀那样的对战游戏
- 推荐：休闲经营（大富翁/模拟城市方向） => 休闲经营类游戏：大富翁、模拟城市、俄罗斯方块
- 第一人称射击 如：CS、吃鸡、三角洲 => 第一人称射击游戏：CS、吃鸡、三角洲

### q-platform｜主要支持哪些平台呢？
- 推荐：电脑、APP、小程序、H5均可玩 => 电脑、APP、小程序、H5 全平台可玩
- 仅小程序（微信/抖音等） => 仅小程序平台

### q-art｜画风、场景有哪些要求呢？
提示：你可以在下面选择，或回复我提供更多描述
- 写实3A画质 => 写实 3A 画质
- 休闲卡通 => 休闲卡通画风

## 文档
# 需求理解文档

## 一、用户原始需求

我想做个休闲经营类小程序游戏，玩法轻松一点，最好微信上能直接玩。

## 二、总监理解

轻松经营 + 多端可玩，而非重度 3A 或竞技体验。
`;
const meetingConclusion = '需求确认完成：立项休闲经营类小程序游戏，按岗位并行开发。';
const meetingFramingMarkdown = `## 会议标题
需求确认会议 · 休闲经营小游戏

## 参会岗位
- frontend：前端｜评估前端玩法实现与多端适配风险
- design：设计｜评估界面结构与休闲卡通视觉方向

## 会议议题
确认首版范围、技术方向与验收标准
`;
const planMarkdown = `## 概述
先统一方案与设计稿，再并行开发前端玩法，最后验证交付。

## 工作安排
### pi-1
岗位：frontend
标题：游戏前端框架与核心玩法开发
说明：搭建渲染与场景管理，实现核心玩法循环与交互反馈。
前置：无

### pi-2
岗位：design
标题：游戏界面与场景标准化设计稿
说明：输出主界面、核心玩法界面与组件规范。
前置：无

## 岗位草稿
### 草稿 1
岗位：frontend
岗位名：前端
徽标：前端 - 1
标题：游戏前端框架与核心玩法开发
说明：搭建渲染与场景管理，实现核心玩法循环与交互反馈。
步骤：
- edit｜玩法开发｜实现掷骰、移动与收益结算

### 草稿 2
岗位：design
岗位名：设计
徽标：设计 - 1
标题：游戏界面与场景标准化设计稿
说明：输出主界面、核心玩法界面与组件规范。
步骤：
- edit｜绘制设计稿｜输出主界面设计稿
`;
// 总监理解实时更新：把已确认问答吸收进理解并更新标题（Markdown 协议）
const buildRefreshMarkdown = (body) => {
  const userMsg = (body.messages || []).find((item) => item.role === 'user')?.content || '';
  const answers = [...userMsg.matchAll(/A：(.+)/g)].map((match) => match[1].trim()).filter((item) => item && !item.includes('（待确认）'));
  const lines = ['你的需求是做一款休闲经营类小程序游戏，核心是轻松经营。'];
  if (answers.length) lines.push(`已确认：${answers.slice(0, 3).join('；')}`);
  lines.push('接下来安排岗位并行开发并验证交付。');
  const title = answers.length ? '休闲经营类小程序游戏（需求确认中）' : '开发一款休闲经营类小程序游戏';
  const bodyLines = lines.map((line) => `- ${line}`).join('\n');
  return `## 标题\n${title}\n\n## 理解\n${bodyLines}\n\n## 文档\n# 需求理解文档\n\n## 当前理解\n\n${bodyLines}\n`;
};
const reviewMarkdown = `## 复核结论
已逐项复核各岗位执行结果，交付验证通过。

## 最终交付
- index.html｜可直接打开游玩的贪吃蛇网页小游戏

## 已完成
- 需求澄清与确认：游戏类型 / 平台 / 画风逐项确认
- 需求确认会议并沉淀会议纪要
- 前端核心玩法与设计稿已交付

## 剩余未执行
- 补充边界用例与端到端测试验收

## 使用与验证
- 打开任务看板查看各岗位执行步骤与产出物

## 后续建议
- 接入真实模型推理与流式输出
- 补充边界用例与端到端测试验收
- 打包 Windows 安装包并在干净环境验证

## 任务总结
## 任务总结：休闲经营小游戏

已完成需求确认、会议纪要与岗位开发。
`;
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
  if (system.includes('对话判断') || system.includes('意图判断')) {
    return { type: 'text', content: '## 判断\n新任务\n## 回复\n收到，我先理解一下需求。\n## 理解\n- 理解用户提出的任务。\n' };
  }
  if (system.includes('子沟通区·岗位对话')) {
    return { type: 'text', content: '## 回复\n收到，我会在实现中把按钮做成绿色，并保持交互清晰。\n' };
  }
  if (system.includes('会议后续回复')) {
    return { type: 'text', content: '## 回复\n收到，我负责对接并把你的补充同步给相关岗位。\n## 会议结论\n需求确认完成：立项休闲经营类小程序游戏，补充会议续聊要求。\n' };
  }
  if (system.includes('会议开场')) {
    return { type: 'text', content: '## 开场\n本次会议基于用户提出的休闲经营类小程序游戏需求展开：玩法轻松，优先支持微信小程序直接游玩。请前端与设计岗位围绕实现方案、卡通画风与验证方式依次发表意见。\n' };
  }
  if (system.includes('对话回复重写')) {
    return { type: 'text', content: '## 回复\n（重新生成）已收到你的需求，我会继续跟进。\n' };
  }
  if (system.includes('实时更新')) return { type: 'text', content: buildRefreshMarkdown(body) };
  if (system.includes('阶段一：需求理解')) return { type: 'text', content: understandingMarkdown };
  if (system.includes('会议结论汇总')) {
    return { type: 'text', content: `## 会议结论\n${meetingConclusion}\n\n## 共识与待办\n- 前端负责休闲经营核心循环与多端适配\n- 设计按休闲卡通风格输出界面规范\n` };
  }
  if (system.includes('岗位参会发言')) {
    const user = (body.messages || []).find((item) => item.role === 'user')?.content || '';
    const seat = /岗位：([^\n（(]+)/.exec(user)?.[1]?.trim() || '岗位';
    return { type: 'text', content: `## 发言\n- ${seat}确认首版范围清晰，可以按当前方向推进。\n- ${seat}会重点关注实现与验收风险。\n` };
  }
  if (system.includes('阶段三')) return { type: 'text', content: meetingFramingMarkdown };
  if (system.includes('阶段四')) return { type: 'text', content: planMarkdown };
  if (system.includes('阶段五')) return { type: 'text', content: reviewMarkdown };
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
    const system = (body.messages || []).find((item) => item.role === 'system')?.content || '';
    const usage = { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 };
    const respond = () => {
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
          const content = action.type === 'text' ? (action.content || '') : JSON.stringify(action.data);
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
        const content = action.type === 'text' ? (action.content || '') : JSON.stringify(action.data);
        response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage }));
      }
    };
    // 会议阶段放慢响应，便于 UI 探针观察会议进行中的主卡片入口、实时最新消息与讨论过程
    const delay = /会议开场|岗位参会发言/.test(system) ? 900 : /阶段三|会议结论汇总/.test(system) ? 400 : 0;
    if (delay) setTimeout(respond, delay);
    else respond();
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
    // 本探针验证全链路执行，审批切到完全模式（三档菜单与手动/自动分流由 ideSkillProbe/approval 断言覆盖）
    await api('POST', '/api/approvals/mode', { mode: 'full' });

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
      window.__probeOut = out;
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
      check('左侧沟通区显示用户需求气泡', !!q('.message-list .chat-msg--user') && /休闲经营/.test(q('.message-list .chat-msg--user').innerText));
      const userMsgEl = q('.message-list .chat-msg--user');
      const userFoot = userMsgEl && userMsgEl.querySelector('.chat-msg-foot');
      const userBubble = userMsgEl && userMsgEl.querySelector('.chat-bubble');
      const listWidth = (q('.message-list') || { getBoundingClientRect: () => ({ width: 0 }) }).getBoundingClientRect().width;
      check('主沟通区消息时间与按钮跟随消息方向排列在气泡下方', !!userFoot && !!userBubble
        && !!userFoot.querySelector('.chat-msg-time') && !!userFoot.querySelector('[data-action="copy"]')
        && getComputedStyle(userMsgEl).alignItems === 'flex-end'
        && userFoot.getBoundingClientRect().right <= userBubble.getBoundingClientRect().right + 2
        && userFoot.getBoundingClientRect().width < listWidth - 40, 'footW=' + Math.round(userFoot ? userFoot.getBoundingClientRect().width : 0) + ' listW=' + Math.round(listWidth));

      // 发送按钮：未工作时必须是【发送】态（旧实现误绑残留 running 会话会一直显示停止）
      const sendBtn = q('.send-btn');
      check('未工作时发送按钮为【发送】态', !!sendBtn && sendBtn.dataset.state === 'send', sendBtn && sendBtn.dataset.state);

      // 三档审批菜单：按钮在门禁区上弹，不遮挡按钮；包含手动/自动/完全三档
      const approveBtn = q('.send-approve');
      approveBtn.click();
      await sleep(100);
      const approveItems = qa('.solo-menu .solo-menu-item').map((el) => el.innerText.replace(/\\s+/g, ' ').trim());
      const approveMenuRect = (q('.solo-menu') || { getBoundingClientRect: () => ({ bottom: 0 }) }).getBoundingClientRect();
      const approveBtnRect = approveBtn.getBoundingClientRect();
      check('审批菜单为手动/自动/完全三档', approveItems.length === 3 && /手动审批/.test(approveItems[0]) && /自动审批/.test(approveItems[1]) && /完全自动/.test(approveItems[2]), approveItems.join('|'));
      check('审批菜单在按钮上方弹出且不遮挡按钮', approveMenuRect.bottom <= approveBtnRect.top + 2, 'menuBottom=' + Math.round(approveMenuRect.bottom) + ' btnTop=' + Math.round(approveBtnRect.top));
      qa('.solo-menu .solo-menu-item')[2].click();
      await sleep(120);
      check('审批模式菜单选择后按钮文案同步', /完全自动/.test((q('.send-approve') || {}).innerText || ''), (q('.send-approve') || {}).innerText);

      // 审批确认浮层：手动模式下待确认动作展示「允许/拒绝」，允许后消失
      const coreLan = window.soloApp.stores.appStore.store.get().coreLan;
      const postCore = async (url, body) => (await fetch(coreLan + url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
      await postCore('/api/approvals/mode', { mode: 'manual' });
      const createdApproval = await postCore('/api/approvals', { kind: 'edit', payload: { title: '探针写入演示', summary: '写入 3 行' } });
      const approvalCard = await until(() => q('.approval-card'), 5000);
      check('待确认工具动作在审批浮层展示', !!approvalCard && /探针写入演示/.test(approvalCard.innerText), approvalCard ? approvalCard.innerText.slice(0, 40) : 'none');
      const allowBtn = approvalCard ? qa('.approval-card .solo-btn').find((el) => /允许/.test(el.innerText)) : null;
      if (allowBtn) allowBtn.click();
      const cardGone = await until(() => !q('.approval-card'), 5000);
      check('点击允许后审批通过并从浮层消失', !!cardGone && createdApproval && createdApproval.status === 'pending',
        'cardGone=' + !!cardGone + ' allow=' + !!allowBtn + ' status=' + (createdApproval && createdApproval.status) + ' card=' + ((q('.approval-card') || {}).innerText || ''));
      await postCore('/api/approvals/mode', { mode: 'full' });

      // 左下角 + 菜单：移除飞书文档，菜单不盖住 + 按钮
      q('.send-attach').click();
      await sleep(100);
      const plusMenuRect = (q('.solo-menu') || { getBoundingClientRect: () => ({ bottom: 0 }) }).getBoundingClientRect();
      const attachRect = q('.send-attach').getBoundingClientRect();
      const plusMenuText = (q('.solo-menu') || {}).innerText || '';
      const plusItems = qa('.solo-menu .solo-menu-item').map((el) => el.innerText.trim());
      check('添加菜单不遮挡 + 按钮且移除飞书文档', plusMenuRect.bottom <= attachRect.top + 2 && !/飞书文档/.test(plusMenuText) && plusItems.some((t) => /上传附件/.test(t)), plusItems.join('|'));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(80);

      const mainCard = () => q('.message-list .task-card[data-card-level="main"]');
      let card = mainCard();
      check('左侧主卡片存在（公共 TaskCard 组件）', !!card, card ? card.dataset.cardId : 'none');
      const understandingBlock0 = q('.message-list .task-understanding');
      check('收到消息先输出理解复述文字（无总监理解标题）', !!understandingBlock0 && /轻松经营/.test(understandingBlock0.innerText) && !/总监理解/.test(understandingBlock0.innerText));
      check('理解复述点击正文编辑且重新生成为图标按钮', !!q('.message-list .task-understanding-line--editable') && !!q('.message-list .task-understanding-regenerate .solo-icon') && !q('.message-list .task-understanding-edit'));
      check('理解复述无单独边框与背景（文字流）',
        getComputedStyle(understandingBlock0).borderTopWidth === '0px'
        && getComputedStyle(understandingBlock0).backgroundColor === 'rgba(0, 0, 0, 0)');
      // 编辑理解复述：点击正文就地切换编辑框，保存后卡片文本随 store 回流更新
      q('.message-list .task-understanding-line--editable').click();
      await sleep(80);
      const understandingInput = q('.message-list .task-understanding-input');
      check('点击理解正文出现多行输入框', !!understandingInput);
      understandingInput.value = '探针改写后的理解：轻松经营 + 多端可玩，先做微信小程序。';
      understandingInput.dispatchEvent(new Event('input', { bubbles: true }));
      q('.message-list .task-understanding-save').click();
      await until(() => /探针改写后的理解/.test((q('.message-list .task-understanding') || {}).innerText || ''), 6000);
      check('保存理解后卡片展示新文本并退出编辑态', /探针改写后的理解/.test(q('.message-list .task-understanding').innerText) && !q('.message-list .task-understanding-input'));
      // 产出物默认单行汇总折叠，点击展开后才显示文件列表
      check('文档不挂在理解区，产出物默认单行汇总折叠', !q('.message-list .task-doc-row') && !!q('.message-list .task-artifacts')
        && !q('.message-list .task-output-row') && !!q('.message-list .task-artifacts-toggle'));
      q('.message-list .task-artifacts-toggle').click();
      await sleep(100);
      check('点击产出物汇总展开文件列表', qa('.message-list .task-output-row').length >= 1 && /需求计划\\.md/.test(q('.message-list .task-artifacts').innerText));
      q('.message-list .task-artifacts-toggle').click();
      await sleep(80);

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
      const customInput = q3.querySelector('.qa-input');
      check('澄清补充输入使用公共 QaInput（无发送按钮，Enter 发送）', !!customInput && !q3.querySelector('.clarify-custom .solo-btn') && /Enter/.test(customInput.placeholder || ''), customInput ? customInput.placeholder : 'none');
      customInput.value = '像素复古也可，先做卡通';
      customInput.dispatchEvent(new Event('input', { bubbles: true }));
      customInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      const stopSeen = await until(() => q('.send-btn') && q('.send-btn').dataset.state === 'stop', 10000);
      check('AI 工作期间发送按钮切换为【停止】态', !!stopSeen, q('.send-btn') && q('.send-btn').dataset.state);

      // 会议启动后：主卡片立即出现可点击的会议入口并实时显示最新发言，可点击查看实时讨论过程
      const liveMeetingEntry = await until(() => {
        const el = mainCard() && mainCard().querySelector('.task-meeting-field');
        return el && /会议讨论/.test(el.innerText) && /产品总监：/.test(el.innerText) && /本次会议/.test(el.innerText) ? el : null;
      }, 15000);
      check('会议启动后主卡片显示可点击的会议入口与实时最新消息', !!liveMeetingEntry, liveMeetingEntry ? liveMeetingEntry.innerText.slice(0, 70) : 'none');
      if (liveMeetingEntry) liveMeetingEntry.click();
      await until(() => q('.task-board-view--visible .board-detail-host [data-meeting-chat] .chat-msg'), 8000);
      const liveMeetingRows = qa('.board-detail-host [data-meeting-chat] .chat-msg');
      const liveOpening = liveMeetingRows[0];
      check('会议进行中可点击查看讨论过程且产品总监先开场介绍背景', liveMeetingRows.length >= 1 && !!liveOpening
        && /产品总监/.test(liveOpening.innerText) && /本次会议/.test(liveOpening.innerText), liveOpening ? liveOpening.innerText.slice(0, 70) : 'none');
      check('会议消息样式为岗位名胶囊+内容、时间按钮跟随排列在气泡下方', !!liveOpening
        && !!liveOpening.querySelector('.chat-speaker-pill') && /产品总监/.test(liveOpening.querySelector('.chat-speaker-pill').innerText)
        && !!liveOpening.querySelector('.chat-bubble .chat-content')
        && !!liveOpening.querySelector('.chat-msg-foot .chat-msg-time')
        && !!liveOpening.querySelector('.chat-msg-foot [data-action="copy"]'), liveOpening ? liveOpening.innerText.slice(0, 50) : 'none');
      const liveFoot = liveOpening && liveOpening.querySelector('.chat-msg-foot');
      const liveBubble = liveOpening && liveOpening.querySelector('.chat-bubble');
      check('会议消息时间按钮不占整行且跟随气泡左侧', !!liveFoot && !!liveBubble
        && liveFoot.getBoundingClientRect().left <= liveBubble.getBoundingClientRect().left + 2
        && liveFoot.getBoundingClientRect().width < liveBubble.getBoundingClientRect().width + 160, liveFoot ? Math.round(liveFoot.getBoundingClientRect().width) : 0);
      if (q('.task-board-top .board-back-btn')) q('.task-board-top .board-back-btn').click();
      await sleep(180);

      // 会议与计划草稿完成后停在“待确认安排”，出现确认按钮，确认前不执行/交付
      const confirmBtn = await until(() => q('.message-list .work-plan-confirm'), 25000);
      check('工作安排生成后出现确认按钮并停在待确认态', !!confirmBtn
        && /待确认安排/.test((mainCard().querySelector('.task-card-status') || {}).textContent || ''),
      (mainCard().querySelector('.task-card-status') || {}).textContent);
      check('确认前不出现最终交付区且发送按钮为发送态', !mainCard().querySelector('.task-final')
        && q('.send-btn') && q('.send-btn').dataset.state === 'send', q('.send-btn') && q('.send-btn').dataset.state);

      // 工作安排编辑能力：战略决策视图——直接展示 + 点击就地编辑，无下拉与细节展开框
      const planBlock = mainCard().querySelector('.task-plan');
      check('工作安排按计划项渲染（两项，含岗位标签）', !!planBlock && /工作安排/.test(planBlock.innerText)
        && qa('.message-list .work-plan-item').length === 2
        && /前端/.test(planBlock.innerText) && /设计/.test(planBlock.innerText));
      check('工作安排不提供岗位切换与前置依赖切换', qa('.message-list .work-plan-role').length === 2
        && qa('.message-list .work-plan-role-trigger').length === 0
        && qa('.message-list .work-plan-dep-trigger').length === 0
        && qa('.message-list .work-plan-pop').length === 0);
      const planDetailEl = q('.message-list .work-plan-detail-text');
      check('岗位说明左对齐显示', !!planDetailEl && getComputedStyle(planDetailEl).textAlign === 'left'
        && planDetailEl.getBoundingClientRect().left <= planBlock.getBoundingClientRect().left + 12, planDetailEl ? getComputedStyle(planDetailEl).textAlign : 'none');
      check('计划项标题与说明直接展示，无【细节】按钮', qa('.message-list .work-plan-title').length === 2
        && qa('.message-list .work-plan-detail-trigger').length === 2
        && !q('.message-list .work-plan-expand') && !q('.message-list .work-plan-detail'));
      check('工作安排项提供拖拽柄', qa('.message-list .work-plan-drag').length === 2);
      check('确认按钮并入标题行且文案简洁', !!q('.message-list .work-plan-confirm')
        && /确认并开始/.test(q('.message-list .work-plan-confirm').innerText)
        && !!q('.message-list .work-plan-head .work-plan-confirm'));
      check('工作安排无冗长引导文案', !/可先拖动排序/.test(mainCard().innerText) && !/确认后按依赖顺序执行/.test(mainCard().innerText));

      // 捕获计划保存请求体，验证岗位/依赖/就地编辑/拖拽真实上送
      const origFetch = window.fetch.bind(window);
      const planPayloads = [];
      window.fetch = (input, init) => {
        if (init && init.method === 'PUT' && String(input).includes('/plan')) {
          try { planPayloads.push(JSON.parse(init.body || '{}')); } catch (e) { /* 忽略非 JSON */ }
        }
        return origFetch(input, init);
      };

      // 点击标题就地编辑（不弹额外面板）
      qa('.message-list .work-plan-title-trigger')[1].click();
      await sleep(120);
      const titleInput = q('.message-list .work-plan-inline-input.work-plan-title-input');
      check('点击标题就地编辑（非展开框）', !!titleInput && !q('.message-list .work-plan-detail'));
      titleInput.value = '游戏界面与场景设计稿（已确认）';
      titleInput.dispatchEvent(new Event('input', { bubbles: true }));
      titleInput.dispatchEvent(new Event('blur'));
      await sleep(420);
      check('标题就地修改并保存', planPayloads.some((p) => p.items && p.items[1] && p.items[1].title === '游戏界面与场景设计稿（已确认）'));

      // 点击说明就地编辑
      qa('.message-list .work-plan-detail-trigger')[1].click();
      await sleep(120);
      const detailInput = q('.message-list .work-plan-inline-input.work-plan-detail-input');
      check('点击说明就地编辑', !!detailInput);
      detailInput.value = '输出主界面、核心玩法界面与组件规范（已确认）';
      detailInput.dispatchEvent(new Event('input', { bubbles: true }));
      detailInput.dispatchEvent(new Event('blur'));
      await sleep(420);
      check('说明就地修改并保存', planPayloads.some((p) => p.items && p.items[1] && /已确认/.test(p.items[1].detail)));

      // 拖拽柄调整顺序：ghost/placeholder + 落位重排 + 保存请求
      const planNodes = qa('.message-list .work-plan-item');
      planNodes[0].scrollIntoView({ block: 'center' });
      await sleep(60);
      const planFirstTitle = planNodes[0].querySelector('.work-plan-title').textContent;
      const pr0 = planNodes[0].getBoundingClientRect();
      const pr1 = planNodes[1].getBoundingClientRect();
      const handle0 = planNodes[0].querySelector('.work-plan-drag');
      handle0.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: pr0.left + 8, clientY: pr0.top + pr0.height / 2 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: pr0.left + 8, clientY: pr0.top + pr0.height / 2 + 8 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: pr0.left + 8, clientY: pr1.top + pr1.height / 2 + 4 }));
      await sleep(90);
      const planHadGhost = !!q('.work-plan-item--ghost');
      const planHadPlaceholder = !!q('.work-plan-item--placeholder');
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      await sleep(520);
      const planAfterDrag = qa('.message-list .work-plan-item');
      check('工作安排拖拽有 ghost/placeholder 并重排保存', planHadGhost && planHadPlaceholder
        && planAfterDrag[0].querySelector('.work-plan-title').textContent !== planFirstTitle
        && planPayloads.some((p) => p.items && p.items[0] && p.items[0].title !== planFirstTitle));
      window.fetch = origFetch;

      // 确认后才进入岗位执行与复核交付（一次点击生效）
      q('.message-list .work-plan-confirm').click();
      await until(() => mainCard() && mainCard().querySelector('.task-final') && /已完成/.test(q('.message-list .task-card-status').textContent || ''), 35000);
      check('任务完成后发送按钮恢复【发送】态', q('.send-btn') && q('.send-btn').dataset.state === 'send', q('.send-btn') && q('.send-btn').dataset.state);

      card = mainCard();
      check('确认工作安排后走完岗位执行/复核并进入完成态', !!card && /已完成/.test(q('.message-list .task-card-status').textContent || '') && /像素复古也可/.test(card.innerText));
      check('不再显示【任务已结束】字样', !/任务已结束/.test(card.innerText) && !card.querySelector('.task-done-head'));
      check('流程结束后不再显示提问卡片', !card.querySelector('.clarify-q'));

      // 会议结论：一行轻量文本，整行可点进讨论过程，不再用盒子与独立按钮行
      const meetingField = card.querySelector('.task-meeting-field');
      check('会议结论以单行轻量文本展示且整行可点击', !!meetingField && meetingField.tagName === 'BUTTON'
        && /会议结论/.test(meetingField.innerText) && /需求确认完成/.test(meetingField.innerText)
        && !/查看讨论过程/.test(meetingField.innerText)
        && getComputedStyle(meetingField).backgroundColor === 'rgba(0, 0, 0, 0)',
      meetingField && meetingField.innerText.slice(0, 60));
      check('完成态保留工作安排标题与岗位计划项', /工作安排/.test(card.innerText) && !/执行安排/.test(card.querySelector('.task-plan').innerText)
        && qa('.message-list .work-plan-item').length === 2
        && /前端/.test(card.querySelector('.task-plan').innerText) && /设计/.test(card.querySelector('.task-plan').innerText));
      const csPlan = getComputedStyle(card.querySelector('.task-plan'));
      check('工作安排无重盒框与背景（纯文字分区）', csPlan.borderLeftWidth === '0px' && csPlan.borderRightWidth === '0px' && csPlan.backgroundColor === 'rgba(0, 0, 0, 0)', csPlan.borderLeftWidth);

      // 已确认的工作安排直接承载岗位状态与时间，不再重复一份子任务列表
      const donePlanRows = qa('.message-list .work-plan-item');
      check('确认后岗位状态并入工作安排，不再重复子任务列表', donePlanRows.length === 2
        && qa('.message-list .task-subtasks .task-card--sub').length === 0
        && donePlanRows.every((row) => /已完成/.test(row.innerText) && /\\d{2}:\\d{2}/.test(row.innerText))
        && qa('.message-list .task-detail-panel').length === 0, 'rows=' + donePlanRows.length);
      check('已确认工作安排项展示岗位最新动作', qa('.message-list .work-plan-action-line').length === 2
        && qa('.message-list .work-plan-action-line').every((el) => el.innerText.trim().length > 0), qa('.message-list .work-plan-action-line').map((el) => el.innerText).join('|'));
      check('工作安排行保持文字分区（无外框）', getComputedStyle(donePlanRows[0]).borderLeftColor === 'rgba(0, 0, 0, 0)'
        && getComputedStyle(donePlanRows[0]).borderRightColor === 'rgba(0, 0, 0, 0)');
      check('子任务列表无受阻字样', !/受阻/.test(card.innerText));
      const msgListEl = q('.message-list');
      check('消息流自动跟随最新内容滚动到底部', msgListEl.scrollHeight <= msgListEl.clientHeight + 4
        || (msgListEl.scrollHeight - msgListEl.scrollTop - msgListEl.clientHeight) < 90,
      'top=' + Math.round(msgListEl.scrollTop) + ' max=' + Math.round(msgListEl.scrollHeight - msgListEl.clientHeight));

      // 最终交付 vs 产出物
      const finalBlock = card.querySelector('.task-final');
      const artifactsBlock = card.querySelector('.task-artifacts');
      const finalText = finalBlock ? finalBlock.innerText : '';
      check('最终交付单独成区并给出可打开的成果文件', !!finalBlock && /最终交付/.test(finalText) && /index\\.html/.test(finalText) && /贪吃蛇网页小游戏/.test(finalText), finalText.slice(0, 80));
      check('产出物默认折叠为单行汇总', !!artifactsBlock && !!artifactsBlock.querySelector('.task-artifacts-toggle') && !artifactsBlock.querySelector('.task-output-row'));
      const expandToggle = artifactsBlock ? artifactsBlock.querySelector('.task-artifacts-toggle') : null;
      if (expandToggle) { expandToggle.click(); await sleep(100); }
      const outputsText = artifactsBlock ? artifactsBlock.innerText : '';
      check('产出物包含文档与全部输出文件（不再混入最终交付区）', !!artifactsBlock && /产出物/.test(outputsText) && /需求计划\\.md/.test(outputsText) && /任务总结\\.md/.test(outputsText) && /index\\.html/.test(outputsText), outputsText.slice(0, 120));
      check('最终交付位于产出物之前，二者分区清晰', follows(finalBlock, artifactsBlock));
      const statsText = artifactsBlock && artifactsBlock.querySelector('.task-artifact-stats') ? artifactsBlock.querySelector('.task-artifact-stats').innerText : '';
      check('产出物标题右侧展示文件变更统计', /个文件/.test(statsText) && /\\+[0-9]+/.test(statsText), statsText);
      const artifactTitleEl = artifactsBlock && artifactsBlock.querySelector('.task-field-title');
      check('产出物标题居左显示', !!artifactTitleEl && getComputedStyle(artifactTitleEl).textAlign === 'left'
        && artifactTitleEl.getBoundingClientRect().left <= artifactsBlock.getBoundingClientRect().left + 4,
      artifactTitleEl ? getComputedStyle(artifactTitleEl).textAlign : 'none');
      const outputListEl = artifactsBlock ? artifactsBlock.querySelector('.task-output-list--scroll') : null;
      check('产出物展开列表最多显示 5 条超出滚动', !!outputListEl && getComputedStyle(outputListEl).overflowY === 'auto' && parseFloat(getComputedStyle(outputListEl).maxHeight) <= 160, outputListEl ? getComputedStyle(outputListEl).maxHeight : 'none');

      const remainingBlock = card.querySelector('.task-remaining');
      const followBlock = card.querySelector('.task-followups');
      check('剩余未执行已合并进后续计划（不再单独成块）', !remainingBlock && !!followBlock && /后续计划/.test(followBlock.innerText) && /补充边界用例/.test(followBlock.innerText) && /接入真实模型推理/.test(followBlock.innerText));
      check('后续计划位于卡片最后（产出物之后）', !!followBlock && follows(artifactsBlock, followBlock));
      const durationCount = (card.innerText.match(/耗时/g) || []).length;
      check('耗时/消耗只在底部结束信息展示一次', durationCount === 1 && !card.querySelector('.mission-stats'));
      check('总监复核结论展示且不重复“复核”前缀', !!card.querySelector('.task-reviewer') && /通过/.test(card.querySelector('.task-reviewer').innerText)
        && !/复核\\s*复核/.test(card.querySelector('.task-reviewer').innerText));

      // 后续计划：checkbox 默认选中可取消；标题栏仅【全部启动】（二次确认按排序执行）；无添加/清空按钮
      const followItems = qa('.message-list .task-followup');
      check('后续计划每项带默认选中的 checkbox', followItems.length >= 3
        && qa('.message-list .task-followup-check input').length === followItems.length
        && qa('.message-list .task-followup-check input').every((box) => box.checked && !box.disabled), 'n=' + followItems.length);
      check('后续计划去掉添加/清空与逐条启动按钮，标题栏仅【全部启动】', !q('.message-list .task-followup-add-toggle') && !q('.message-list .task-followups-cancel')
        && !q('.message-list .task-followup-start') && qa('.message-list .task-followups-start-all').length === 1 && /全部启动/.test(q('.message-list .task-followups-start-all').innerText));
      const firstFollowCheck = q('.message-list .task-followup-check input');
      firstFollowCheck.click();
      await sleep(80);
      check('可取消勾选后续计划中的某一项', !q('.message-list .task-followup-check input').checked);
      q('.message-list .task-followup-check input').click();
      await sleep(80);

      // 拖动排序：ghost 跟手 + placeholder 占位 + 落位重排并持久化
      const dragItems = qa('.message-list .task-followup');
      dragItems[0].scrollIntoView({ block: 'center' });
      await sleep(60);
      const firstText = dragItems[0].querySelector('.task-followup-text').textContent;
      const rect0 = dragItems[0].getBoundingClientRect();
      const rect1 = dragItems[1].getBoundingClientRect();
      dragItems[0].querySelector('.task-followup-drag').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: rect0.left + 8, clientY: rect0.top + rect0.height / 2 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rect0.left + 8, clientY: rect0.top + rect0.height / 2 + 8 }));
      window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: rect0.left + 8, clientY: rect1.top + rect1.height / 2 + 2 }));
      await sleep(80);
      const hadGhost = !!q('.task-followup--ghost');
      const hadPlaceholder = !!q('.task-followup--placeholder');
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
      await sleep(260);
      const afterDrag = qa('.message-list .task-followup');
      check('后续计划拖动有 ghost/placeholder 并落位重排', hadGhost && hadPlaceholder && afterDrag[0].querySelector('.task-followup-text').textContent !== firstText && !q('.task-followup--ghost') && !q('.task-followup--placeholder'));

      // 【全部启动】需二次确认；探针取消确认，不触发新一轮任务执行
      const startAllBtn = q('.message-list .task-followups-start-all');
      let confirmAsked = false;
      window.confirm = () => { confirmAsked = true; return false; };
      startAllBtn.click();
      await sleep(120);
      check('【全部启动】点击先二次确认（取消则不启动）', confirmAsked && qa('.message-list .task-followup-check input').every((box) => box.checked || box.disabled));

      // 左侧主卡片不内联展开执行详情
      check('左侧主卡片不内联展示步骤详情', !card.querySelector('.task-detail-panel .step-row'));

      // 点击会议结论 → 右侧看板打开会议讨论过程（群聊式聊天，可继续发言、@ 参与人、随时暂停）
      q('.message-list .task-meeting-field').click();
      await until(() => q('.task-board-view--visible .board-detail-host [data-meeting-chat] .chat-msg'), 6000);
      const chatMsgs = qa('.board-detail-host [data-meeting-chat] .chat-msg');
      const chatText = chatMsgs.map((el) => el.innerText).join('\\n');
      check('点击会议结论打开会议讨论过程（群聊式聊天流）', chatMsgs.length >= 3 && /产品总监/.test(chatText) && /前端/.test(chatText) && /设计/.test(chatText) && !!q('.board-detail-host [data-meeting-chat] .chat-composer-input'), 'msgs=' + chatMsgs.length);
      check('会议详情展示会议结论与返回按钮', /需求确认完成/.test((q('.board-detail-host [data-meeting-chat] .chat-conclusion') || {}).innerText || '')
        && !!q('.task-board-top .board-back-btn') && /已完成/.test((q('.board-detail-host [data-meeting-chat] .chat-head') || {}).innerText || ''));
      // 会议结束后继续发言：用户消息立即上屏，未 @ 时产品总监负责对接并流式回复
      const meetingInput = q('.board-detail-host [data-meeting-chat] .chat-composer-input');
      meetingInput.value = '补充一点：首版先只做微信小程序';
      meetingInput.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(80);
      q('.board-detail-host [data-meeting-chat] .chat-composer-send').click();
      await until(() => qa('.board-detail-host [data-meeting-chat] .chat-msg--user').some((el) => /先只做微信小程序/.test(el.innerText)), 6000);
      const meetingReply = await until(() => qa('.board-detail-host [data-meeting-chat] .chat-msg--ai').find((el) => /我负责对接/.test(el.innerText)), 12000);
      check('会议结束后仍可继续发言并收到产品总监回复', !!meetingReply && /我负责对接/.test(meetingReply.innerText));
      const meetingConclusionAfter = await until(() => /补充会议续聊要求/.test((q('.board-detail-host [data-meeting-chat] .chat-conclusion') || {}).innerText || ''), 8000);
      check('会议回复可更新会议结论', !!meetingConclusionAfter, (q('.board-detail-host [data-meeting-chat] .chat-conclusion') || {}).innerText || '');
      check('每条会议发言带复制/引用/重新生成/删除图标按钮', qa('.board-detail-host [data-meeting-chat] .chat-msg--ai').some((el) => el.querySelector('[data-action="regenerate"]') && el.querySelector('[data-action="delete"]') && el.querySelector('[data-action="copy"]') && el.querySelector('[data-action="quote"]')));
      q('.task-board-top .board-back-btn').click();
      await sleep(240);

      // 点击工作安排中的岗位行 → 右侧任务看板打开子任务详情（完整执行步骤）
      const frontRow = qa('.message-list .work-plan-item').find((row) => {
        const title = row.querySelector('.work-plan-title');
        return title && /前端框架/.test(title.textContent || '');
      });
      frontRow.click();
      await until(() => q('.task-board-view--visible .board-detail-host [data-subtask-chat] .chat-msg'), 8000);
      const subDetail = q('.board-detail-host [data-subtask-chat]');
      check('点击子任务打开任务详情（子沟通区三方聊天页，不再是任务卡片）', !!subDetail && /前端 - 1/.test(subDetail.innerText) && !q('.board-detail-host .task-card--detail[data-card-level="sub"]'), subDetail ? subDetail.innerText.slice(0, 80) : 'none');
      const subFirst = subDetail ? subDetail.querySelector('.chat-msg') : null;
      check('任务详情第一句固定为产品总监发给岗位的任务说明', !!subFirst && /产品总监/.test(subFirst.innerText) && /请负责「游戏前端框架与核心玩法开发」/.test(subFirst.innerText), subFirst ? subFirst.innerText.slice(0, 60) : 'none');
      const processToggle = q('.board-detail-host [data-subtask-chat] .chat-process-toggle');
      const processTitle = processToggle ? processToggle.innerText : '';
      if (processToggle) { processToggle.click(); await sleep(100); }
      const processSteps = qa('.board-detail-host [data-subtask-chat] .chat-process-step').length;
      check('执行步骤以聊天流内可折叠过程消息呈现', !!processToggle && /执行过程/.test(processTitle) && processSteps >= 15, 'steps=' + processSteps);
      const subComposer = q('.board-detail-host [data-subtask-chat] .chat-composer-input');
      check('任务详情包含可复用聊天输入框', !!subComposer && !!q('.board-detail-host [data-subtask-chat] .chat-composer-send'));
      if (subComposer) {
        subComposer.value = '按钮做成绿色';
        subComposer.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(80);
        q('.board-detail-host [data-subtask-chat] .chat-composer-send').click();
        await until(() => qa('.board-detail-host [data-subtask-chat] .chat-msg--user').some((el) => /按钮做成绿色/.test(el.innerText)), 8000);
      }
      const subChatReply = await until(() => qa('.board-detail-host [data-subtask-chat] .chat-msg--ai').find((el) => /前端/.test(el.innerText) && /绿色/.test(el.innerText) && !/请负责/.test(el.innerText)), 12000);
      check('任务详情发送后用户消息上屏并收到岗位流式回复', !!subChatReply && qa('.board-detail-host [data-subtask-chat] .chat-msg--user').some((el) => /按钮做成绿色/.test(el.innerText)), subChatReply ? subChatReply.innerText.slice(0, 60) : 'none');
      check('任务详情隐藏筛选条件且【返回看板】在标题栏右侧', !visible(q('.task-board-filters')) && !!q('.task-board-top .board-back-btn') && /返回看板/.test(q('.task-board-top .board-back-btn').innerText));

      q('.task-board-top .board-back-btn').click();
      await sleep(180);
      const rows = qa('.task-board-view .board-card-row');
      check('返回看板显示筛选条件与主卡片列表（来自会话）', visible(q('.task-board-filters')) && rows.length >= 1 && rows.every((row) => /来自会话/.test(row.innerText) && row.querySelector('.board-card-session-name').textContent.trim().length > 0), 'rows=' + rows.length);

      // 看板列表点击主卡片进入主卡片详情
      rows[0].click();
      await sleep(200);
      const boardMain = q('.board-detail-host .task-card[data-card-level="main"]');
      check('看板主卡片详情复用公共 TaskCard 并展示岗位状态与交付', !!boardMain && qa('.board-detail-host .work-plan-item').length >= 2 && !!q('.board-detail-host .task-final') && !visible(q('.task-board-filters')));

      q('.board-detail-host .work-plan-item').click();
      await sleep(220);
      check('看板主卡片详情可继续进入子任务详情', !!q('.board-detail-host [data-subtask-chat]') && !!q('.board-detail-parent'));
      q('.task-board-top .board-back-btn').click();
      await sleep(180);

      // 切回编辑器，点击产出物中的需求计划文档 → 右侧编辑器 Markdown 预览
      qa('.right-main-tabs .solo-tab')[0].click();
      await sleep(180);
      check('右侧 TAB 可切回编辑器视图', !q('.task-board-view--visible'));
      const toggle = q('.message-list .task-artifacts-toggle');
      if (toggle) { toggle.click(); await sleep(80); }
      const docRow = qa('.message-list .task-output-row').find((row) => /需求计划\\.md/.test(row.innerText));
      check('产出物列表可找到需求计划文档', !!docRow);
      if (docRow) docRow.click();
      await until(() => q('.editor-host--md .md-preview') && /需求计划/.test(q('.md-preview').innerText || ''), 8000);
      check('产出物文档在右侧编辑器打开真实 Markdown 预览（含用户原话白盒）', !!q('.editor-host--md .md-preview') && /需求计划/.test(q('.md-preview').innerText || '') && /休闲经营类小程序游戏/.test(q('.md-preview').innerText || '') && qa('.file-tabs .solo-tab').some((tab) => /需求计划\\.md/.test(tab.innerText)));

      // 点击主卡片标题区域 → 右侧任务看板直接打开该主卡片详情
      q('.message-list .task-card[data-card-level="main"] .mission-head').click();
      await until(() => q('.task-board-view--visible .board-detail-host .task-card[data-card-level="main"]'), 5000);
      check('点击主卡片标题区域直接打开右侧看板主卡片详情', !!q('.task-board-view--visible .board-detail-host .task-card[data-card-level="main"]') && !visible(q('.task-board-filters')));

      // 新建讨论（新对话）：沟通区必须立即清空，不得残留其它会话的消息与主卡片；切回后恢复
      const tabCountBefore = qa('.discussion-tabs .solo-tab').length;
      q('.discussion-tabs .solo-tab-create').click();
      await until(() => qa('.discussion-tabs .solo-tab').length === tabCountBefore + 1 && !!q('.message-list') && q('.message-list').children.length === 0, 8000);
      await sleep(200);
      check('新建对话后沟通区不残留旧消息与主卡片', qa('.message-list .task-card').length === 0 && qa('.message-list .chat-msg').length === 0 && q('.message-list').children.length === 0,
        'tasks=' + qa('.message-list .task-card').length + ' msgs=' + qa('.message-list .msg-card').length + ' children=' + q('.message-list').children.length);
      check('新建对话显示空态引导', /和产品总监聊聊你想做的事/.test((q('.stream-empty') || {}).innerText || ''));
      check('左栏默认宽度足够阅读任务卡片', (document.querySelector('.pane-left') || { getBoundingClientRect: () => ({ width: 0 }) }).getBoundingClientRect().width >= 460);
      qa('.discussion-tabs .solo-tab')[0].click();
      await until(() => q('.message-list .task-card[data-card-level="main"]'), 8000);
      check('切回原对话后主卡片与消息恢复', !!q('.message-list .task-card[data-card-level="main"]') && qa('.message-list .chat-msg').length >= 1);

      return out;
    })().catch((error) => {
      const prior = window.__probeOut || [];
      prior.push({
        name: 'SCRIPT_FATAL',
        ok: false,
        detail: (error && error.message) + ' :: cardHtml=' + ((document.querySelector('.message-list .task-card') || { innerHTML: 'no-card' }).innerHTML || '').slice(0, 1200),
      });
      return prior;
    });`

    const uiResults = await win.webContents.executeJavaScript(script);
    uiResults.forEach((item) => check(item.name, item.ok, item.detail));
    const finalMission = await api('GET', `/api/missions/${readyMission.id}`);
    check('后续计划合并剩余未执行并随拖拽排序持久化', !!finalMission.data && Array.isArray(finalMission.data.followUps) && finalMission.data.followUps.length >= 3
      && finalMission.data.followUps.some((item) => String(item.text).includes('补充边界用例'))
      && finalMission.data.followUps.every((item) => item.status === 'suggested')
      && !/^接入真实模型推理$/.test(finalMission.data.followUps[0].text),
    JSON.stringify((finalMission.data.followUps || []).map((item) => item.text.slice(0, 12))));
    check('后端交付区分最终交付与产出物', !!finalMission.data.delivery
      && finalMission.data.delivery.finalDeliverables.some((item) => item.path === 'index.html')
      && finalMission.data.delivery.artifacts.some((item) => /需求计划\.md$/.test(item.path))
      && finalMission.data.delivery.artifacts.some((item) => /任务总结\.md$/.test(item.path)), JSON.stringify((finalMission.data.delivery || {}).finalDeliverables));
    const finalPlanItems = finalMission.data && finalMission.data.plan ? finalMission.data.plan.items : [];
    const finalPlanSub = finalMission.data && finalMission.data.subtasks
      ? finalMission.data.subtasks.find((sub) => sub.planItemId === 'pi-2') : null;
    check('工作安排编辑已持久化（拖拽顺序/就地编辑，岗位与依赖保持模型原值）', finalPlanItems.length === 2
      && finalPlanItems[0].id === 'pi-2'
      && finalPlanItems[0].title === '游戏界面与场景设计稿（已确认）'
      && /已确认/.test(finalPlanItems[0].detail)
      && finalPlanItems[0].role === 'design'
      && Array.isArray(finalPlanItems[0].dependsOn) && finalPlanItems[0].dependsOn.length === 0
      && !!finalPlanSub && finalPlanSub.planItemId === 'pi-2'
      && Array.isArray(finalPlanSub.dependsOnSubIds) && finalPlanSub.dependsOnSubIds.length === 0,
    JSON.stringify(finalPlanItems.map((item) => item.id + ':' + item.dependsOn.join(','))));
    check('renderer 无运行时错误', rendererErrors.length === 0, rendererErrors.slice(0, 2).join(' | '));
  } catch (error) {
    check('探针执行异常', false, `${error.message} | rendererErrors=${rendererErrors.slice(0, 3).join(' || ')}`);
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
