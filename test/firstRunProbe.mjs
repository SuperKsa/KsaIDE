// 干净首启探针（纯 node）：空数据目录 + 无旧配置 → core 必须能起来并对外提供默认讨论
// 覆盖对外发布最关键的场景：新用户第一次打开软件（没有任何 data/ 历史）
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const freePort = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-first-run-'));
const child = spawn(process.execPath, [path.join(appRoot, 'src/core/index.js')], {
  // TRAE_DB_FILE 指向不存在的库：首启门禁验证“干净数据目录”，不受本机 Trae 自动激活工作区影响
  env: { ...process.env, SOLO_DATA_DIR: dataDir, SOLO_LAN_PORT: String(freePort), TRAE_DB_FILE: path.join(dataDir, 'no-trae.db') },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
child.stdout.on('data', (chunk) => { output += chunk.toString(); });
child.stderr.on('data', (chunk) => { output += chunk.toString(); });
let exited = false;
child.on('exit', (code) => { exited = true; console.log(`[core] 退出 code=${code}`); });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const api = async (url) => {
  const response = await fetch(`http://127.0.0.1:${freePort}${url}`);
  return { status: response.status, data: await response.json() };
};

try {
  // 等 core 就绪（最多 20s）；首启若崩，进程会先退出，这里直接判失败
  const start = Date.now();
  let pingOk = false;
  while (Date.now() - start < 20000 && !exited) {
    try {
      const ping = await api('/api/ping');
      if (ping.status === 200 && ping.data.ok) { pingOk = true; break; }
    } catch { /* 尚未监听，继续等 */ }
    await sleep(200);
  }
  check('空数据目录首启 core 未崩溃且 /api/ping 可用', pingOk && !exited, exited ? '进程已退出' : '');

  if (pingOk) {
    const projects = await api('/api/projects');
    check('首启项目列表为空（不伪造项目）', Array.isArray(projects.data.openIds) && projects.data.openIds.length === 0, JSON.stringify(projects.data.openIds));
    const discussions = await api('/api/discussions');
    check('首启默认讨论可用（无项目时也返回数组）', discussions.status === 200 && Array.isArray(discussions.data), `status=${discussions.status}`);
    const tasks = await api('/api/tasks');
    check('首启任务列表可读', tasks.status === 200 && Array.isArray(tasks.data), `count=${(tasks.data || []).length}`);
    const files = await api('/api/files');
    check('首启无项目文件树为空态', files.status === 200 && files.data.path === '' && files.data.children.length === 0);
    const opened = await fetch(`http://127.0.0.1:${freePort}/api/projects/openLocal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: appRoot }),
    }).then((response) => response.json());
    check('首启后打开文件夹可用', path.resolve(opened.activeId) === path.resolve(appRoot), String(opened.activeId));
    const afterOpen = await api('/api/discussions');
    check('打开项目后自动有默认讨论', afterOpen.status === 200 && afterOpen.data.length >= 1, `count=${(afterOpen.data || []).length}`);
  }
} catch (error) {
  console.error('探针异常:', error);
  failed += 1;
} finally {
  child.kill();
  setTimeout(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 文件占用忽略 */ }
    if (failed) console.log(`\n---- core 输出（失败时保留现场）----\n${output.trim().slice(-1200)}`);
    console.log(`\n==== 汇总: pass=${passed} fail=${failed} ====`);
    process.exit(failed ? 1 : 0);
  }, 300);
}
