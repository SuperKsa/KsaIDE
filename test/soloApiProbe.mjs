// core REST 白盒探针（纯 node，不启动 GUI）：独立 SOLO_DATA_DIR 起 core → curl 式断言 → 关闭清理
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 取一个空闲端口作为探针 core 的独立监听端口（避开正在运行的应用实例占用的 7788）
const freePort = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

// 仓库根按本文件位置推导，换机器/换目录（含 Linux CI）都能直接跑
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-api-probe-'));
// 模拟旧版 project.json（迁移默认本地项目 = solo-studio 自身）
fs.writeFileSync(path.join(dataDir, 'project.json'), JSON.stringify({ root: appRoot }));
// 临时外部项目目录
const extraDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-extra-proj-'));

let passed = 0;
let failed = 0;
let skipped = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};
// 环境不具备（如本机未装 Trae / 密钥失效）的断言标 SKIP，不伪装成通过也不误判为回归
const skip = (name, detail = '') => {
  skipped += 1;
  console.log(`SKIP ${name}${detail ? ` :: ${detail}` : ''}`);
};

const child = spawn(process.execPath, [path.join(appRoot, 'src/core/index.js')], {
  env: { ...process.env, SOLO_DATA_DIR: dataDir, SOLO_LAN_PORT: String(freePort) },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let lan = '';
let local = '';
const ready = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('core 启动超时')), 60000);
  child.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    const match = text.match(/coreReady lan=(\S+)(?: local=(\S+))?/);
    if (match && !lan) {
      lan = match[1];
      local = match[2] || '';
      clearTimeout(timer);
      resolve();
    }
  });
  child.stderr.on('data', (chunk) => process.stderr.write(`[core-err] ${chunk}`));
});

// 本机请求优先走 local 回环（与 renderer 一致，避免代理/虚拟网卡干扰）；lan 仍用于断言局域网地址
const apiBase = () => local || lan;
const api = async (method, url, body) => {
  const response = await fetch(`${apiBase()}${url}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  return { status: response.status, data };
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (probe, timeout = 45000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await probe()) return true;
    } catch { /* 重试 */ }
    await sleep(200);
  }
  return false;
};

try {
  await ready;
  check('coreReady lan 为局域网地址', /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+$/.test(lan), lan);

  const ping = await api('GET', '/api/ping');
  check('GET /api/ping', ping.status === 200 && ping.data.ok === true);
  check('ping 返回局域网地址与本机回环地址', /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+$/.test(ping.data.lan || '') && !/198\.1[89]\./.test(ping.data.lan || '') && /^http:\/\/127\.0\.0\.1:\d+$/.test(ping.data.local || ''), `${ping.data.lan} | ${ping.data.local}`);
  // Trae 数据库直读：本机没有 Trae 库（或密钥失效）时，相关断言如实标 SKIP，保证换机/CI 跑出可信结果
  const trae = await api('GET', '/api/trae-session');
  const traeAvailable = trae.status === 200 && !!trae.data && trae.data.recordCount > 0;
  if (traeAvailable) {
    // 等待启动后异步加载的 Trae 会话完成（激活项目切到 Trae 工作区）
    await waitFor(async () => {
      const projects = await api('GET', '/api/projects');
      return !!projects.data && !!projects.data.activeId && projects.data.activeId === trae.data.projectRoot;
    });
  } else {
    skip('Trae 数据库直读相关 5 项', `本机不可用（HTTP ${trae.status} ${(trae.data && trae.data.error) || ''}）`);
  }

  // 项目：旧配置迁移 + Trae 工作区项目自动激活
  const projects = await api('GET', '/api/projects');
  if (typeof projects.data === 'string' || !projects.data || !projects.data.openIds) {
    console.log('DEBUG /api/projects:', JSON.stringify(projects).slice(0, 600));
    throw new Error(`/api/projects 响应异常: ${JSON.stringify(projects).slice(0, 300)}`);
  }
  const activeId = projects.data.activeId;
  const openIds = projects.data.openIds;
  if (traeAvailable) {
    check('项目列表含迁移项目与 Trae 工作区项目', openIds.length >= 2 && openIds.some((id) => path.resolve(id).toLowerCase() === path.resolve(appRoot).toLowerCase()), JSON.stringify(openIds));
    check('激活项目为 Trae 工作区', path.resolve(activeId) === path.resolve(trae.data.projectRoot), String(activeId));
  } else {
    check('项目列表含迁移项目（旧 project.json → 本地项目）', openIds.some((id) => path.resolve(id).toLowerCase() === path.resolve(appRoot).toLowerCase()), JSON.stringify(openIds));
    check('无 Trae 时激活项目为迁移项目', path.resolve(activeId) === path.resolve(appRoot), String(activeId));
  }
  check('项目实体不含 password 字段', projects.data.projects.every((item) => !('password' in item) && !('privateKeyPath' in item)));

  if (traeAvailable) {
    check('GET /api/trae-session 直读记录', trae.data.recordCount >= 30 && !!trae.data.dbFile, `records=${trae.data.recordCount} db=${trae.data.dbFile}`);

    // 讨论按项目隔离 + 原始消息
    const discussions = await api('GET', `/api/discussions?projectId=${encodeURIComponent(activeId)}`);
    const traeDiscussion = discussions.data.find((item) => item.source === 'traeSession');
    check('激活项目下存在 Trae 导入讨论', !!traeDiscussion, (discussions.data || []).map((d) => d.title).join(' | '));
    if (traeDiscussion) {
      const page = await api('GET', `/api/discussions/${traeDiscussion.id}/messages?limit=5000`);
      check('Trae 讨论消息数 > 2000', page.data.total > 2000, `total=${page.data.total}`);
      const hasReasoning = page.data.items.some((m) => m.meta && m.meta.tool === 'reasoning');
      const hasUser = page.data.items.some((m) => m.role === 'user');
      check('消息含用户原文与折叠思考步骤', hasUser && hasReasoning, `reasoning=${hasReasoning}`);
      check('Trae 讨论归属激活项目', traeDiscussion.projectId === activeId);
    }
  } else {
    const own = await api('GET', `/api/discussions?projectId=${encodeURIComponent(activeId)}`);
    check('无 Trae 时仍有默认讨论可用', own.status === 200 && own.data.length >= 1, `count=${(own.data || []).length}`);
  }

  // 打开并切换外部本地项目
  const opened = await api('POST', '/api/projects/openLocal', { folder: extraDir });
  check('POST /api/projects/openLocal', opened.status === 200 && opened.data.activeId === path.resolve(extraDir), String(opened.data.activeId));
  const files = await api('GET', '/api/files');
  check('切换项目后 /api/files 根跟随', files.data.path === path.resolve(extraDir) && Array.isArray(files.data.children), files.data.path);

  const probeFile = path.join(extraDir, 'hello.txt');
  const created = await api('POST', '/api/file/create', { path: probeFile, kind: 'file' });
  check('远程/本地新建文件接口', created.status === 200);
  const written = await api('POST', '/api/file', { path: probeFile, content: 'hello 世界\n' });
  check('写入文件', written.status === 200 && written.data.bytes > 0);
  const readBack = await api('GET', `/api/file?path=${encodeURIComponent(probeFile)}`);
  check('读取文件原文', readBack.data.content === 'hello 世界\n', JSON.stringify(readBack.data.content));
  const outline = await api('GET', `/api/file/outline?path=${encodeURIComponent(path.join(appRoot, 'src', 'renderer', 'views', 'editorView.js'))}`);
  check('大纲接口（含成员赋值修复后仍可用）', outline.status === 200 && outline.data.items.length > 0, `items=${outline.data.items.length}`);

  // 新项目讨论隔离
  const newDisc = await api('POST', '/api/discussions', { title: '隔离测试', projectId: opened.data.activeId });
  check('新项目创建讨论归属正确', newDisc.status === 200 && newDisc.data.projectId === opened.data.activeId);
  const otherDisc = await api('GET', `/api/discussions?projectId=${encodeURIComponent(appRoot)}`);
  check('其它项目讨论列表隔离', otherDisc.data.every((item) => item.projectId === appRoot), `count=${otherDisc.data.length}`);

  // —— 第 8 轮：主卡片 澄清回答 → 会议文档 → 岗位并行子任务 → 总结统计 / Fork / 取消 ——
  // waitFor 只回布尔，取值轮询用 waitValue
  const waitValue = async (probe, timeout = 45000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const value = await probe();
        if (value) return value;
      } catch { /* 重试 */ }
      await sleep(200);
    }
    return null;
  };
  const missionDisc = await api('POST', '/api/discussions', { title: '主卡片探针', projectId: opened.data.activeId });
  check('主卡片探针讨论创建', missionDisc.status === 200 && !!missionDisc.data.id);
  const missionDiscussionId = missionDisc.data.id;
  const requirement = await api('POST', `/api/discussions/${missionDiscussionId}/messages`, { role: 'user', content: '我想做个休闲经营类游戏，以微信小程序为主' });
  check('需求消息发送成功', requirement.status === 200 && requirement.data.message.role === 'user');
  const mission = await waitValue(async () => {
    const res = await api('GET', `/api/missions?projectId=${encodeURIComponent(opened.data.activeId)}`);
    return Array.isArray(res.data) ? res.data[0] : null;
  }, 8000);
  check('首条需求生成唯一主卡片并进入需求确认', !!mission && mission.status === 'clarifying' && mission.clarify.questions.length >= 3, mission && mission.status);
  if (mission) {
    const missionId = mission.id;
    // 逐个回答澄清问题（优先点选项；最后一题用自定义回答覆盖另一条输入路径）
    for (let guard = 0; guard < 8; guard += 1) {
      const cur = (await api('GET', `/api/missions/${missionId}`)).data;
      if (!cur || cur.status !== 'clarifying') break;
      const question = cur.clarify.questions[cur.clarify.index];
      if (!question) break;
      const useCustom = cur.clarify.index === cur.clarify.questions.length - 1;
      const answer = useCustom ? '探针自定义：像素休闲风，先上微信小程序' : (question.options[1] ? question.options[1].reply : '探针回答');
      const answerRes = await api('POST', `/api/missions/${missionId}/answer`, { questionId: question.id, answer, source: useCustom ? 'custom' : 'option' });
      check('澄清回答被接受并推进', answerRes.status === 200, answerRes.data && answerRes.data.error);
      await sleep(520);
    }
    const done = await waitValue(async () => {
      const res = await api('GET', `/api/missions/${missionId}`);
      return res.data && res.data.status === 'completed' ? res.data : null;
    }, 45000);
    check('主卡片经会议与并行子任务后完成', !!done, done ? `status=${done.status}` : '45s 未完成');
    if (done) {
      check('完成态含总结/统计/真实交付文件', !!done.summary && done.stats.fileCount >= 2 && done.files.every((file) => file.additions > 0), JSON.stringify(done.stats));
      check('岗位子任务全部完成且带工作步骤模板', done.subtasks.length >= 4 && done.subtasks.every((sub) => sub.status === 'done' && sub.workCount >= 1), `subs=${done.subtasks.length}`);
      const allWork = await api('GET', `/api/missions/${missionId}/work`);
      check('工作细节与讨论消息同源（含步骤消息）', Array.isArray(allWork.data) && allWork.data.length >= done.subtasks.length * 2 && allWork.data.some((item) => item.meta && item.meta.stepKind), `work=${allWork.data.length}`);
      const firstSub = done.subtasks[0];
      const subWork = await api('GET', `/api/missions/${missionId}/work?subtaskId=${firstSub.id}`);
      check('按子任务过滤工作细节', Array.isArray(subWork.data) && subWork.data.length >= 1 && subWork.data.every((item) => item.meta.missionSubtaskId === firstSub.id), `n=${subWork.data.length}`);
      const boardList = await api('GET', `/api/missions?projectId=${encodeURIComponent(opened.data.activeId)}`);
      check('看板列表包含该项目主卡片', boardList.data.some((item) => item.id === missionId));
      const fork = await api('POST', `/api/missions/${missionId}/fork`, {});
      check('Fork 生成新的澄清中主卡片', fork.status === 200 && fork.data.id !== missionId && fork.data.status === 'clarifying');
      const cancelled = await api('POST', `/api/missions/${fork.data.id}/cancel`, {});
      check('取消主卡片生效', cancelled.status === 200 && cancelled.data.status === 'cancelled');
    }
  }

  // 模型域：空 → 新建 → 启停 → 连通性测试（快速失败）→ 删除
  const models0 = await api('GET', '/api/models');
  check('GET /api/models 初始为空', Array.isArray(models0.data) && models0.data.length === 0);
  const providers = await api('GET', '/api/model-providers');
  check('服务商预设列表', Array.isArray(providers.data) && providers.data.length >= 5);
  const saved = await api('POST', '/api/models', { provider: 'custom', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'sk-test', model: 'deepseek-v4-flash', displayName: 'DeepSeek-V4-Flash' });
  check('POST /api/models 新建', saved.status === 200 && saved.data.id && saved.data.enabled === true, saved.data.id);
  const toggled = await api('POST', `/api/models/${saved.data.id}/toggle`, {});
  check('模型启停切换', toggled.status === 200 && toggled.data.enabled === false);
  const tested = await api('POST', `/api/models/${saved.data.id}/test`, {});
  check('模型连通性测试返回结构', tested.status === 200 && typeof tested.data.ok === 'boolean' && !!tested.data.message, tested.data.message);
  const removed = await api('POST', `/api/models/${saved.data.id}/delete`, {});
  check('删除模型', removed.status === 200 && removed.data.deleted === true);

  // 远程连接失败可读错误（127.0.0.1:1 拒绝连接）
  const remoteFail = await api('POST', '/api/projects/connectRemote', { host: '127.0.0.1', port: 1, user: 'nobody', authType: 'password', password: 'x', root: '.' });
  check('远程连接失败返回可读错误（不崩）', remoteFail.status === 400 && /SSH|超时|失败|退出|缺少/.test(remoteFail.data.error), `${remoteFail.status} ${remoteFail.data.error}`);

  // 关闭其他 / 关闭到 0 个项目
  const closeOthers = await api('POST', `/api/projects/${encodeURIComponent(opened.data.activeId)}/closeOthers`, {});
  check('关闭其他项目只保留当前', closeOthers.data.openIds.length === 1 && closeOthers.data.openIds[0] === opened.data.activeId);
  const closedAll = await api('POST', `/api/projects/${encodeURIComponent(opened.data.activeId)}/close`, {});
  check('关闭到 0 个项目', closedAll.data.openIds.length === 0 && closedAll.data.activeId === null);
  const emptyFiles = await api('GET', '/api/files');
  check('无项目时 /api/files 返回空树', emptyFiles.status === 200 && emptyFiles.data.children.length === 0 && emptyFiles.data.path === '');
  const badFile = await api('GET', '/api/file?path=x');
  check('无项目时读写返回可读 400', badFile.status === 400 && /未打开/.test(badFile.data.error), badFile.data.error);
} catch (error) {
  console.error('探针异常:', error);
  failed += 1;
} finally {
  child.kill();
  setTimeout(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* Windows 文件占用忽略 */ }
    try { fs.rmSync(extraDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
    console.log(`\n==== 汇总: pass=${passed} fail=${failed} skip=${skipped} ====`);
    process.exit(failed ? 1 : 0);
  }, 300);
}
