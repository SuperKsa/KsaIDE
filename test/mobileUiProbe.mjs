// 手机端 UI 走查（CDP 驱动 headless Chrome，Node 22 自带 WebSocket）
// 用法：SOLO_UI_URL=http://127.0.0.1:7803/m/ CHROME_PATH=/opt/google/chrome/chrome node test/mobileUiProbe.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const appUrl = process.env.SOLO_UI_URL || 'http://127.0.0.1:7788/m/';
const chromePath = process.env.CHROME_PATH || '/opt/google/chrome/chrome';
const port = Number(process.env.SOLO_CDP_PORT) || 9333;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-cdp-'));
const shots = process.env.SOLO_UI_SHOTS || path.join(os.tmpdir(), 'solo-mobile-shots');
fs.mkdirSync(shots, { recursive: true });

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};

const chrome = spawn(chromePath, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--window-size=390,844', 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore'] });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function targetUrl() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((item) => item.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* chrome 尚未就绪 */ }
    await wait(250);
  }
  throw new Error('CDP 未就绪');
}

const socket = new WebSocket(await targetUrl());
let seq = 0;
const pending = new Map();
const errors = [];
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = (seq += 1);
  pending.set(id, { resolve, reject });
  socket.send(JSON.stringify({ id, method, params }));
});

socket.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
    return;
  }
  if (message.method === 'Runtime.exceptionThrown') {
    errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
  }
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    errors.push(message.params.args.map((arg) => arg.value || arg.description).join(' '));
  }
};

await new Promise((resolve) => { socket.onopen = resolve; });
await send('Runtime.enable');
await send('Page.enable');

const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return result.result.value;
};
const textOf = () => evaluate('document.body.innerText');
const shot = async (name) => {
  const result = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(result.data, 'base64'));
};

try {
  await send('Page.navigate', { url: appUrl });
  await wait(3500);

  // 1. 网页版自动连接桌面（同源即桌面）
  const home = await textOf();
  check('首屏自动连上桌面并进入任务页', /局域网直连/.test(home) && /下发新任务/.test(home), home.split('\n')[1]);
  check('底部四个 TAB 齐全', ['任务', '会话', '文件', '设置'].every((label) => home.includes(label)));
  await shot('01-tasks');

  // 2. 任务详情：进度 + 子步骤
  await evaluate('document.querySelectorAll(".card")[1]?.click()');
  await wait(1200);
  const detail = await textOf();
  check('任务详情显示进度与子步骤', /子步骤/.test(detail) && /标记完成|已完成/.test(detail));
  await shot('02-task-detail');

  // 3. 会话：发送消息并等 SSE 回显（内容带时间戳，避免历史消息干扰计数）
  await evaluate(`location.hash = '#/chat'`);
  await wait(1200);
  const chatText = `手机端 UI 走查 ${Date.now()}`;
  await evaluate(`(() => { const box = document.querySelector('.composer-input'); box.value = ${JSON.stringify(chatText)}; box.dispatchEvent(new Event('input')); document.querySelector('.composer-btn--send').click(); return true; })()`);
  await wait(1800);
  const chat = await textOf();
  const occurrences = chat.split(chatText).length - 1;
  check('会话发送成功且 SSE 增量回显', occurrences === 1, `出现 ${occurrences} 次`);
  await shot('03-chat');

  // 4. 文件页：项目卡 + 目录树
  await evaluate(`location.hash = '#/files'`);
  await wait(1600);
  const files = await textOf();
  check('文件页显示项目与目录树', /本地/.test(files) && /readme\.md|a\.txt/.test(files), files.replace(/\n/g, ' | ').slice(0, 120));
  await shot('04-files');

  // 5. 打开文件预览（代码视图带行号）
  await evaluate(`(() => { const row = [...document.querySelectorAll('.tree-item')].find(item => item.textContent.includes('readme.md')); row && row.click(); return true; })()`);
  await wait(1400);
  const codeInfo = await evaluate(`(() => { const view = document.querySelector('.code-view'); const no = document.querySelector('.code-line-no'); return view ? (no ? no.textContent : 'no-line-no') : 'no-view'; })()`);
  check('文件预览渲染代码行号', codeInfo === '1', String(codeInfo));
  await shot('05-file-preview');

  // 6. Diff 视图（git 变更）
  await evaluate(`location.hash = '#/files'`);
  await wait(1500);
  const hasChip = await evaluate(`!!document.querySelector('.chip')`);
  if (hasChip) {
    await evaluate(`document.querySelector('.chip').click()`);
    await wait(1500);
    const diffInfo = await evaluate(`(() => { const view = document.querySelector('.diff-view'); if (!view) return 'no-view'; return document.querySelectorAll('.diff-line--add').length > 0 ? 'add-lines' : 'no-add'; })()`);
    check('Unified Diff 视图可打开', diffInfo === 'add-lines', String(diffInfo));
    await shot('06-diff');
  } else {
    check('Unified Diff 视图可打开', false, '未找到变更文件入口（项目不是 git 仓库或无改动）');
  }

  // 7. 设置页：端口与设备信息
  await evaluate(`location.hash = '#/settings'`);
  await wait(1200);
  const settings = await textOf();
  check('设置页显示固定端口与设备身份', /UDP 7789/.test(settings) && /HTTP 端口/.test(settings), settings.replace(/\n/g, ' | ').slice(0, 120));
  await shot('07-settings');

  check('全流程无 JS 异常', errors.length === 0, errors.slice(0, 2).join(' / '));
} catch (error) {
  failed += 1;
  console.log(`FAIL 走查异常 :: ${error.message}`);
} finally {
  chrome.kill();
  // Chrome 退出时仍在写 profile，清理交给系统临时目录，避免误报 ENOTEMPTY
  console.log(`\n截图目录：${shots}`);
  console.log(`手机端 UI 走查：${passed} 通过 / ${failed} 失败`);
  process.exit(failed ? 1 : 0);
}
