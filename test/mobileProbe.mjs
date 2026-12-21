// 移动端链路白盒探针（纯 node，不启动 GUI）：UDP 固定端口发现 + /m 静态托管 + 聚合接口 + SSE 实时流
// 独立 SOLO_DATA_DIR / 端口起 core → 真实发 UDP 广播包与 HTTP 请求 → 断言 → 关闭清理
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const appRoot = path.resolve(import.meta.dirname, '..');

const freeTcpPort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

const freeUdpPort = () => new Promise((resolve, reject) => {
  const socket = dgram.createSocket('udp4');
  socket.once('error', reject);
  socket.bind(0, '127.0.0.1', () => {
    const { port } = socket.address();
    socket.close(() => resolve(port));
  });
});

const httpPort = await freeTcpPort();
const discoveryPort = await freeUdpPort();
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-mobile-probe-'));
const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-mobile-project-'));
fs.writeFileSync(path.join(projectDir, 'readme.md'), '# probe\n\n移动端探针用的项目文件。\n');
fs.writeFileSync(path.join(dataDir, 'project.json'), JSON.stringify({ root: projectDir }));

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};

const child = spawn(process.execPath, [path.join(appRoot, 'src/core/index.js')], {
  env: { ...process.env, SOLO_DATA_DIR: dataDir, SOLO_LAN_PORT: String(httpPort), SOLO_DISCOVERY_PORT: String(discoveryPort) },
  stdio: ['ignore', 'pipe', 'pipe'],
});

const ready = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('core 启动超时')), 30000);
  child.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    if (/发现服务监听/.test(text)) {
      clearTimeout(timer);
      resolve();
    }
  });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
});

const base = `http://127.0.0.1:${httpPort}`;
const api = async (pathname, options = {}) => {
  const response = await fetch(`${base}${pathname}`, {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  return { status: response.status, data: await response.json().catch(() => null) };
};

// 发一个真实 UDP probe，收单播回包
const probe = () => new Promise((resolve, reject) => {
  const socket = dgram.createSocket('udp4');
  const timer = setTimeout(() => { socket.close(); reject(new Error('probe 无回包')); }, 3000);
  socket.on('message', (buffer) => {
    clearTimeout(timer);
    socket.close();
    resolve(JSON.parse(buffer.toString()));
  });
  socket.bind(0, '0.0.0.0', () => {
    socket.setBroadcast(true);
    socket.send(Buffer.from(JSON.stringify({ solo: 'probe', v: 1, app: 'solo-mobile', clientId: 'probe-client' })), discoveryPort, '127.0.0.1');
  });
});

// 监听公告：与 core 共用发现端口（双方 reuseAddr），收到第一条 announce 即返回
const waitAnnounce = () => new Promise((resolve, reject) => {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const timer = setTimeout(() => { socket.close(); reject(new Error('未收到 announce')); }, 8000);
  socket.on('message', (buffer) => {
    const payload = JSON.parse(buffer.toString());
    if (payload.solo !== 'announce') return;
    clearTimeout(timer);
    socket.close();
    resolve(payload);
  });
  socket.bind(discoveryPort, '0.0.0.0');
});

// SSE 读取：拿到第一条匹配事件或超时
const readEvent = (matchEvent, timeoutMs = 5000) => new Promise((resolve, reject) => {
  const controller = new AbortController();
  const timer = setTimeout(() => { controller.abort(); reject(new Error(`SSE 未收到 ${matchEvent}`)); }, timeoutMs);
  fetch(`${base}/api/events/stream`, { signal: controller.signal }).then(async (response) => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (const block of buffer.split('\n\n')) {
        if (!block.startsWith('data: ')) continue;
        const entry = JSON.parse(block.slice(6));
        if (entry.event !== matchEvent) continue;
        clearTimeout(timer);
        controller.abort();
        resolve(entry);
        return;
      }
    }
  }).catch(() => {});
});

try {
  await ready;

  // 1. 设备身份
  const device = await api('/api/device');
  check('GET /api/device 200', device.status === 200);
  check('设备身份含 id/name/端口/项目', !!device.data.id && !!device.data.name
    && device.data.port === httpPort && device.data.discoveryPort === discoveryPort
    && device.data.projects.some((item) => item.root === projectDir), JSON.stringify(device.data.projects));
  check('设备身份带局域网完整地址', /^http:\/\/[\d.]+:\d+$/.test(device.data.lan), device.data.lan);

  // 2. UDP 发现：probe → device（单播回包）
  const reply = await probe();
  check('UDP probe 回包类型 device', reply.solo === 'device', reply.solo);
  check('UDP 回包带直连地址与端口', reply.port === httpPort && !!reply.host, `${reply.host}:${reply.port}`);
  check('UDP 回包带项目清单', Array.isArray(reply.projects) && reply.projects.length === 1);
  check('probe 与 HTTP 设备身份一致', reply.id === device.data.id);

  // 3. UDP 公告：announce 周期广播
  const announce = await waitAnnounce();
  check('UDP announce 周期广播可达', announce.solo === 'announce' && announce.port === httpPort, `ts=${announce.ts}`);

  // 4. 手机端静态托管
  const index = await fetch(`${base}/m/`);
  const indexHtml = await index.text();
  check('GET /m/ 返回 HTML', index.status === 200 && /Solo 移动端/.test(indexHtml));
  const script = await fetch(`${base}/m/js/app.js`);
  check('/m/js/app.js 正确 MIME', script.status === 200 && /javascript/.test(script.headers.get('content-type')));
  const style = await fetch(`${base}/m/styles.css`);
  check('/m/styles.css 正确 MIME', style.status === 200 && /text\/css/.test(style.headers.get('content-type')));
  const manifest = await fetch(`${base}/m/manifest.webmanifest`);
  check('/m/manifest.webmanifest 可安装', manifest.status === 200 && /manifest\+json/.test(manifest.headers.get('content-type')));
  const icon = await fetch(`${base}/m/assets/icon-64.png`);
  check('/m/assets 图标可取', icon.status === 200 && /image\/png/.test(icon.headers.get('content-type')));
  const traversal = await fetch(`${base}/m/../package.json`);
  check('/m 路径越界被拒绝', traversal.status === 404, String(traversal.status));

  // 5. 首屏聚合
  const overview = await api('/api/mobile/overview');
  const keys = ['device', 'projects', 'tasks', 'sessions', 'subtasks', 'discussions', 'models', 'agents', 'events'];
  check('GET /api/mobile/overview 聚合字段齐全', overview.status === 200 && keys.every((key) => key in overview.data), Object.keys(overview.data).join(','));
  check('聚合接口带种子任务与子步骤', overview.data.tasks.length >= 1 && overview.data.subtasks.length >= 2);

  // 6. 任务下发链路（手机端「下发任务」真实走这三步）
  const created = await api('/api/tasks', { method: 'POST', body: { title: '移动端探针任务', goal: '验证手机下发' } });
  check('POST /api/tasks 创建任务', created.status === 200 && created.data.status === 'pending');
  const sessionList = await api('/api/sessions');
  const session = sessionList.data.find((item) => item.taskId === created.data.id);
  check('新任务自带初始会话', !!session && session.goal === '验证手机下发');
  const started = await api(`/api/sessions/${session.id}/start`, { method: 'POST' });
  check('启动会话 → running', started.status === 200 && started.data.status === 'running');
  const sub = await api('/api/subtasks', { method: 'POST', body: { sessionId: session.id, title: '探针子步骤' } });
  check('新增子步骤', sub.status === 200 && sub.data.title === '探针子步骤');
  const subs = await api(`/api/tasks/${created.data.id}/subtasks`);
  check('GET /api/tasks/:id/subtasks 只返回本任务', subs.status === 200 && subs.data.length === 1);
  const advanced = await api(`/api/subtasks/${sub.data.id}/advance`, { method: 'POST' });
  check('推进子步骤 → completed', advanced.status === 200 && advanced.data.status === 'completed');
  const taskAfter = await api(`/api/tasks/${created.data.id}`);
  check('任务进度随子步骤收敛', taskAfter.data.progress.completed === 1 && taskAfter.data.progress.total === 1, JSON.stringify(taskAfter.data.progress));

  // 7. 会话消息 + SSE 实时流
  const discussions = await api('/api/discussions');
  const discussionId = discussions.data[0].id;
  const eventPromise = readEvent('messageSent');
  await new Promise((resolve) => setTimeout(resolve, 200));
  const sent = await api(`/api/discussions/${discussionId}/messages`, { method: 'POST', body: { content: '手机端探针消息' } });
  check('POST 讨论消息成功', sent.status === 200 && sent.data.message.content === '手机端探针消息');
  const event = await eventPromise;
  check('SSE 实时推送 messageSent', event.data.content === '手机端探针消息', event.event);

  // 8. 文件与差异接口（手机端产物预览依赖）
  const files = await api('/api/files');
  check('GET /api/files 单层列表', files.status === 200 && files.data.children.some((item) => item.label === 'readme.md'));
  const read = await api(`/api/file?path=${encodeURIComponent(path.join(projectDir, 'readme.md'))}`);
  check('GET /api/file 读取内容', read.status === 200 && /移动端探针用的项目文件/.test(read.data.content));
} catch (error) {
  failed += 1;
  console.log(`FAIL 探针异常 :: ${error.message}`);
} finally {
  child.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(projectDir, { recursive: true, force: true });
  console.log(`\n移动端探针结果：${passed} 通过 / ${failed} 失败`);
  process.exit(failed ? 1 : 0);
}
