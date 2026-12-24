// IdeSkill + OpenAI 兼容模型接入白盒探针（纯 node，不启动 GUI）
// 覆盖：配置加载 → 模拟 OpenAI 兼容 SSE 工具调用服务 → core 真实任务全链路 → 工具宿主安全边界 → 适配器解析
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const waitValue = async (probe, timeout = 30000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const value = await probe();
      if (value) return value;
    } catch { /* 重试 */ }
    await sleep(150);
  }
  return null;
};

// —— 1. 配置加载直测 ——
const { createSkillConfig } = require(path.join(appRoot, 'src/core/services/skillConfig/index.js'));
const skillConfig = createSkillConfig();
const cfgSummary = skillConfig.summary();
check('IdeSkill manifest 加载成功', cfgSummary.name === 'IdeSkill' && cfgSummary.protocol === 'openai-compatible', `${cfgSummary.name}@${cfgSummary.version}`);
check('提示词齐全（9 个阶段，含总监理解实时更新）', ['system', 'understanding', 'refresh', 'clarify', 'meeting', 'plan', 'coding', 'review', 'compaction'].every((name) => skillConfig.prompt(name).length > 80), cfgSummary.prompts.join(','));
check('岗位 Agent 配置齐全（含总监/调研/设计/前端/后端/测试/环境）', ['director', 'research', 'design', 'frontend', 'backend', 'testing', 'environment'].every((id) => !!skillConfig.agent(id)), `agents=${cfgSummary.agents.length}`);
check('技能 SKILL.md frontmatter 解析', skillConfig.skills.length >= 7 && skillConfig.skill('clarify')?.content.includes('需求澄清'), `skills=${cfgSummary.skills.length}`);
check('工具注册表齐全', ['read_file', 'write_file', 'edit_file', 'search_files', 'find_files', 'list_dir', 'run_command', 'git_status', 'git_diff', 'load_skill', 'finish'].every((name) => !!skillConfig.tool(name)), `tools=${cfgSummary.tools.length}`);
check('策略与模型协议配置加载', !!skillConfig.policy('permissions') && !!skillConfig.policy('context') && !!skillConfig.policy('output') && !!skillConfig.policy('storage') && skillConfig.provider('openai-compatible').endpoint === '/chat/completions');
const toolDefs = skillConfig.toolDefs(['read_file', 'finish']);
check('toolDefs 生成 OpenAI function 定义并过滤岗位工具', toolDefs.length === 2 && toolDefs[0].type === 'function' && toolDefs[0].function.parameters.type === 'object');
check('systemFor 拼装岗位提示词与可用技能', skillConfig.systemFor('frontend', 'coding').includes('岗位子任务执行提示词') && skillConfig.systemFor('frontend', 'coding').includes('codebase-explore'));

// —— 2. 工具宿主安全边界与小工具直测 ——
const toolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-tool-probe-'));
fs.mkdirSync(path.join(toolRoot, 'sub'), { recursive: true });
fs.writeFileSync(path.join(toolRoot, 'a.txt'), 'alpha\nbeta\nbeta\n', 'utf8');
fs.writeFileSync(path.join(toolRoot, 'sub', 'b.js'), 'export const answer = 42\n', 'utf8');
fs.writeFileSync(path.join(toolRoot, '.env'), 'SECRET=1\n', 'utf8');
const fakeFileService = {
  project: () => ({ id: 'p', kind: 'local', root: toolRoot }),
  list: (dir, cb) => cb({ path: dir, children: fs.readdirSync(dir, { withFileTypes: true }).map((entry) => ({ id: path.join(dir, entry.name), label: entry.name, kind: entry.isDirectory() ? 'folder' : 'file' })) }),
  read: (file, cb) => cb({ path: file, content: fs.readFileSync(file, 'utf8') }),
  write: (file, content, cb) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, content, 'utf8'); return cb({ path: file, bytes: Buffer.byteLength(content) }); },
};
const { createToolHost } = require(path.join(appRoot, 'src/core/services/toolHost/index.js'));
const toolHost = createToolHost({ fileService: fakeFileService, gitService: { status: (cb) => cb({ branch: 'main', files: [] }), diff: (file, cb) => cb({ path: file, text: '' }) }, skillConfig });
const listRes = await toolHost.execute('list_dir', {});
check('工具 list_dir 列项目根', listRes.content.includes('[F] a.txt') && listRes.content.includes('[D] sub/'), listRes.content.split('\n')[0]);
const readRes = await toolHost.execute('read_file', { path: 'a.txt', offset: 2, limit: 1 });
check('工具 read_file 支持行区间', readRes.content.includes('2| beta') && !readRes.content.includes('1| alpha'), readRes.content.split('\n')[0]);
const searchRes = await toolHost.execute('search_files', { pattern: 'answer = 42' });
check('工具 search_files 命中文件行', searchRes.content.includes('sub/b.js:1:'), searchRes.content);
const findRes = await toolHost.execute('find_files', { pattern: '**/*.js' });
check('工具 find_files glob 查找', findRes.content.includes('sub/b.js'), findRes.content);
const editRes = await toolHost.execute('edit_file', { path: 'a.txt', oldString: 'alpha', newString: 'ALPHA' });
check('工具 edit_file 精确替换', !editRes.isError && fs.readFileSync(path.join(toolRoot, 'a.txt'), 'utf8').startsWith('ALPHA'), editRes.content);
const multiErr = await toolHost.execute('edit_file', { path: 'a.txt', oldString: 'beta', newString: 'B' });
check('工具 edit_file 多处匹配默认拒绝', multiErr.isError && multiErr.content.includes('2 处'), multiErr.content);
const writeRes = await toolHost.execute('write_file', { path: '.ksaIDE/note.md', content: '# 标题\n内容\n' });
check('工具 write_file 自动建目录并写入 .ksaIDE', !writeRes.isError && fs.existsSync(path.join(toolRoot, '.ksaIDE', 'note.md')), writeRes.content);
const traversal = await toolHost.execute('read_file', { path: '../outside.txt' });
check('工具路径越界被拒绝', traversal.isError && traversal.content.includes('越界'), traversal.content);
const secret = await toolHost.execute('read_file', { path: '.env' });
check('工具拒绝读取 .env 受保护文件', secret.isError && secret.content.includes('受保护'), secret.content);
const cmdOk = await toolHost.execute('run_command', { command: process.platform === 'win32' ? 'Write-Output solo-ok' : 'echo solo-ok' });
check('工具 run_command 返回真实退出码与输出', cmdOk.content.includes('exitCode=0') && cmdOk.content.includes('solo-ok'), cmdOk.content.split('\n')[0]);
const cmdDeny = await toolHost.execute('run_command', { command: 'git reset --hard' });
check('破坏性命令被拦截', cmdDeny.isError && cmdDeny.content.includes('拦截'), cmdDeny.content);
const skillRes = await toolHost.execute('load_skill', { id: 'patch-edit' });
check('工具 load_skill 返回技能全文', !skillRes.isError && skillRes.content.includes('局部编辑') && skillRes.content.includes('技能目录'), skillRes.content.split('\n')[0]);

// —— 3. 模拟 OpenAI 兼容服务（流式 SSE + 工具调用分片）——
let mockPort = 0;
const mockRequests = [];
const understandingJson = {
  title: '待办事项网页应用',
  intent: 'web',
  understanding: { lines: ['你需要一个待办事项网页应用，核心是任务增删改查。', '我先确认保存方式和界面风格两个关键点。'] },
  questions: [
    { id: 'q-store', q: '数据保存在哪里？', hint: '可选本地或服务端', options: [{ label: '推荐：浏览器本地存储', reply: '浏览器本地存储' }, { label: '服务端数据库', reply: '服务端数据库' }] },
    { id: 'q-style', q: '界面风格倾向？', hint: '', options: [{ label: '推荐：简洁现代', reply: '简洁现代' }, { label: '高密度工具风', reply: '高密度工具风' }] },
  ],
  docMarkdown: '# 需求理解\n\n## 理解\n\n待办事项网页应用，先确认存储与风格。\n',
};
const meetingJson = {
  title: '需求确认会议 · 待办事项网页应用',
  utterances: [
    { speaker: '产品总监', content: '先明确范围：保留新增、完成、删除三条核心流程。' },
    { speaker: '架构师', content: '数据先落浏览器本地存储，避免引入服务端依赖。' },
    { speaker: '前端开发', content: '使用单页实现列表与输入区，保持状态简洁。' },
  ],
  conclusion: '立项待办事项网页应用：浏览器本地存储，简洁现代风格，先交付核心增删改查。',
  roles: [{ code: 'frontend', label: '前端' }],
  docMarkdown: '# 需求确认会议纪要\n\n## 会议结论\n\n立项待办事项网页应用，先交付核心增删改查。\n',
};
const planJson = {
  plan: {
    title: '执行安排',
    overview: '先由前端完成页面与本地存储，再验证真实文件与交互。',
    stages: [
      { name: '第一阶段：开发', items: [{ role: '前端', text: '实现待办事项页面并创建演示文件' }] },
      { name: '第二阶段：验证', items: [{ role: '前端', text: '检查文件内容并自测' }] },
    ],
  },
  rolesLine: '前端',
  subtasks: [{
    role: 'frontend', roleLabel: '前端', badge: '前端-1', title: '实现待办页面与演示文件',
    detail: '创建 hello.txt，更新其中内容并输出结构化结果。',
    steps: [{ kind: 'edit', title: '编写文件', detail: '创建并更新 hello.txt' }, { kind: 'verify', title: '确认文件', detail: '核对文件内容' }],
  }],
};
const refreshJson = {
  title: '待办事项网页应用（本地存储版）',
  understanding: {
    lines: [
      '做一款简洁现代的待办事项网页应用，支持新增、完成和删除任务。',
      '已确认数据保存在浏览器本地存储，不需要服务端。',
      '界面采用简洁现代风格，接下来安排岗位并行开发并验证交付。',
    ],
  },
  docMarkdown: '# 需求理解\n\n## 当前理解\n\n- 待办事项网页应用（本地存储版）\n- 浏览器本地存储 + 简洁现代风格\n',
};
const reviewJson = {
  reviewer: '总监复核：核心功能与文件改动已核验，通过交付。',
  delivery: {
    finalDeliverables: [{ path: 'hello.txt', summary: '演示文件，打开可查看最终内容' }],
    completed: ['实现待办事项网页应用核心增删改查', '创建并更新 hello.txt 演示文件'],
    remaining: ['补充筛选与批量操作（暂未要求）'],
    usage: ['打开任务看板查看执行步骤与产出物', '检查 hello.txt 内容为 hello SoloStudio'],
  },
  followUps: ['继续实现按状态筛选待办事项', '补充键盘快捷操作与空状态提示'],
  summaryMarkdown: '## 任务总结：待办事项网页应用\n\n已完成核心流程与文件改动。\n',
};
const toolFinishArgs = {
  summary: '已创建并更新 hello.txt，完成本岗位任务。',
  status: 'done',
  changedFiles: ['hello.txt'],
  steps: [{ kind: 'verify', title: '确认文件', detail: 'hello.txt 内容已更新为 SoloStudio' }],
  documents: [],
  usage: ['node test/ideSkillProbe.mjs'],
  remaining: [],
  notes: '全部改动真实落盘。',
};

function collectTools(body) {
  const messages = body.messages || [];
  return messages.filter((item) => item.role === 'tool');
}

function decideMockAction(body) {
  const system = (body.messages || []).find((item) => item.role === 'system')?.content || '';
  if (system.includes('阶段一')) return { type: 'json', data: understandingJson };
  if (system.includes('实时更新')) return { type: 'json', data: refreshJson };
  if (system.includes('阶段三')) return { type: 'json', data: meetingJson };
  if (system.includes('阶段四')) return { type: 'json', data: planJson };
  if (system.includes('阶段五')) return { type: 'json', data: reviewJson };
  if (system.includes('岗位子任务执行提示词')) {
    const toolMessages = collectTools(body);
    if (toolMessages.length === 0) {
      return { type: 'tool', name: 'write_file', args: { path: 'hello.txt', content: 'hello\nworld\n' } };
    }
    if (toolMessages.length === 1) {
      return { type: 'tool', name: 'edit_file', args: { path: 'hello.txt', oldString: 'world', newString: 'SoloStudio' } };
    }
    return { type: 'tool', name: 'finish', args: toolFinishArgs };
  }
  return { type: 'text', content: 'pong', reasoning: '先思考再回答。' };
}

function writeSse(response, payloads, usage) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  payloads.forEach((payload) => response.write(`data: ${JSON.stringify(payload)}\n\n`));
  if (usage) response.write(`data: ${JSON.stringify({ choices: [], usage })}\n\n`);
  response.write('data: [DONE]\n\n');
  response.end();
}

function streamText(response, action) {
  const usage = { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 };
  const payloads = [];
  if (action.reasoning) payloads.push({ choices: [{ delta: { reasoning_content: action.reasoning }, finish_reason: null }] });
  const content = action.type === 'json' ? JSON.stringify(action.data) : action.content;
  const mid = Math.floor(content.length / 2);
  payloads.push({ choices: [{ delta: { content: content.slice(0, mid) }, finish_reason: null }] });
  payloads.push({ choices: [{ delta: { content: content.slice(mid) }, finish_reason: null }] });
  payloads.push({ choices: [{ delta: {}, finish_reason: 'stop' }] });
  writeSse(response, payloads, usage);
}

function streamTool(response, action) {
  const callId = `call_mock_${mockRequests.length}`;
  const argsText = JSON.stringify(action.args || {});
  const middle = Math.floor(argsText.length / 2);
  const usage = { prompt_tokens: 180, completion_tokens: 50, total_tokens: 230 };
  const payloads = [
    { choices: [{ delta: { role: 'assistant', tool_calls: [{ index: 0, id: callId, type: 'function', function: { name: action.name, arguments: '' } }] }, finish_reason: null }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: argsText.slice(0, middle) } }] }, finish_reason: null }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: argsText.slice(middle) } }] }, finish_reason: null }] },
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ];
  writeSse(response, payloads, usage);
}

const mockServer = http.createServer((request, response) => {
  let raw = '';
  request.on('data', (chunk) => { raw += chunk; });
  request.on('end', () => {
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { /* 保留空体 */ }
    mockRequests.push({ url: request.url, headers: request.headers, body });
    if (request.url !== '/v1/chat/completions') {
      response.writeHead(404, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    if (request.headers.authorization !== 'Bearer sk-mock') {
      response.writeHead(401, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'bad key' } }));
      return;
    }
    const action = decideMockAction(body);
    if (body.stream === true) {
      if (action.type === 'tool') streamTool(response, action);
      else streamText(response, action);
      return;
    }
    // 非流式兜底（解析修复重试用）
    response.writeHead(200, { 'Content-Type': 'application/json' });
    if (action.type === 'tool') {
      response.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: `call_ns_${mockRequests.length}`, type: 'function', function: { name: action.name, arguments: JSON.stringify(action.args || {}) } }] }, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 90, completion_tokens: 20, total_tokens: 110 },
      }));
    } else {
      const content = action.type === 'json' ? JSON.stringify(action.data) : action.content;
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 90, completion_tokens: 20, total_tokens: 110 } }));
    }
  });
});
await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
mockPort = mockServer.address().port;

// —— 4. 适配器直测（流式文本 + reasoning + usage）——
const { createLlmClient } = require(path.join(appRoot, 'src/core/services/llmClient/index.js'));
const llmClient = createLlmClient({ skillConfig });
const adapterEvents = [];
const adapterResult = await llmClient.chat({
  model: { baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: 'sk-mock', model: 'mock-model' },
  messages: [{ role: 'user', content: 'ping' }],
  tools: [],
  stream: true,
  onEvent: (event) => adapterEvents.push(event),
});
check('模型适配器解析流式文本/思维链/用量', adapterResult.content === 'pong' && adapterResult.reasoning === '先思考再回答。' && adapterResult.usage.total === 160, JSON.stringify(adapterResult.usage));
check('模型适配器透传流式增量事件', adapterEvents.some((item) => item.type === 'text') && adapterEvents.some((item) => item.type === 'reasoning'), `events=${adapterEvents.length}`);

// —— 5. core 全链路：模型配置 → 需求理解 → 澄清 → 会议 → 执行安排 → 工具执行 → 复核交付 ——
const freePort = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-ide-skill-data-'));
const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-ide-skill-proj-'));
fs.writeFileSync(path.join(projectDir, 'README.md'), '# 待办应用\n', 'utf8');
fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'todo-demo', version: '1.0.0' }), 'utf8');

const child = spawn(process.execPath, [path.join(appRoot, 'src/core/index.js')], {
  env: { ...process.env, SOLO_DATA_DIR: dataDir, SOLO_LAN_PORT: String(freePort) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let local = '';
const ready = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('core 启动超时')), 60000);
  child.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    const match = text.match(/coreReady lan=(\S+)(?: local=(\S+))?/);
    if (match && !local) {
      local = match[2] || match[1];
      clearTimeout(timer);
      resolve();
    }
  });
  child.stderr.on('data', (chunk) => process.stderr.write(`[core-err] ${chunk}`));
});
await ready;
const api = async (method, url, body) => {
  const response = await fetch(`${local}${url}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  return { status: response.status, data };
};

try {
  const skillSummary = await api('GET', '/api/ide-skill');
  check('REST /api/ide-skill 返回配置总览', skillSummary.status === 200 && skillSummary.data.name === 'IdeSkill' && skillSummary.data.tools.length >= 12, `tools=${skillSummary.data && skillSummary.data.tools && skillSummary.data.tools.length}`);
  const skillDoc = await api('GET', '/api/ide-skill/skill/codebase-explore');
  check('REST /api/ide-skill/skill/:id 返回技能正文', skillDoc.status === 200 && skillDoc.data.content.includes('代码库探索'));

  const opened = await api('POST', '/api/projects/openLocal', { folder: projectDir });
  check('打开临时项目', opened.status === 200 && opened.data.activeId, opened.data && opened.data.error);
  const saved = await api('POST', '/api/models', {
    provider: 'custom', baseUrl: `http://127.0.0.1:${mockPort}/v1`, apiKey: 'sk-mock', model: 'mock-model', displayName: 'Mock 模型',
  });
  check('保存 OpenAI 兼容模型', saved.status === 200 && saved.data.id, saved.data && saved.data.error);
  const selected = await api('POST', `/api/models/${saved.data.id}/select`, {});
  check('选择默认模型持久化', selected.status === 200 && selected.data.selected === true);

  const discussions = await api('GET', `/api/discussions?projectId=${opened.data.activeId}`);
  const discussion = discussions.data[0];
  check('项目默认讨论可见', !!discussion);
  const sent = await api('POST', `/api/discussions/${discussion.id}/messages`, {
    role: 'user', content: '帮我做一个待办事项网页应用，可以新增、完成和删除任务', modelId: saved.data.id,
  });
  check('需求消息发送成功（带 modelId）', sent.status === 200 && sent.data.message.meta && sent.data.message.meta.modelId === saved.data.id);

  const mission = await waitValue(async () => {
    const list = await api('GET', `/api/missions?projectId=${opened.data.activeId}`);
    const item = list.data[0];
    return item && item.understanding && item.understanding.lines.length >= 2 && item.clarify.questions.length === 2 ? item : null;
  }, 20000);
  check('模型完成需求理解：标题/理解/两个澄清问题', !!mission && mission.title === '待办事项网页应用' && mission.questions.length === 2 && mission.pendingQuestion && mission.pendingQuestion.id === 'q-store', mission && mission.title);
  check('主卡片字段驱动视图（statusText/statusTone/badge/timeText）', !!mission && mission.badge === '总监' && mission.statusText === '需求确认中' && mission.statusKey === 'clarifying' && !!mission.timeText);
  const understandingDoc = path.join(projectDir, '.ksaIDE', '需求理解.md');
  check('需求理解长文写入 .ksaIDE/需求理解.md 并挂到文档按钮', fs.existsSync(understandingDoc) && fs.readFileSync(understandingDoc, 'utf8').includes('需求理解') && mission.documents.some((doc) => doc.path === '.ksaIDE/需求理解.md'));

  // 逐题回答（第一题选项、第二题自定义）
  for (let guard = 0; guard < 6; guard += 1) {
    const cur = (await api('GET', `/api/missions/${mission.id}`)).data;
    if (!cur || cur.status !== 'clarifying') break;
    const question = cur.clarify.questions[cur.clarify.index];
    if (!question) break;
    const answer = question.id === 'q-store' ? '浏览器本地存储' : '自定义：简洁现代风格';
    const res = await api('POST', `/api/missions/${mission.id}/answer`, { questionId: question.id, answer, source: question.id === 'q-store' ? 'option' : 'custom' });
    check(`澄清回答被接受（${question.id}）`, res.status === 200, res.data && res.data.error);
    await sleep(520);
  }

  const done = await waitValue(async () => {
    const res = await api('GET', `/api/missions/${mission.id}`);
    return res.data && res.data.status === 'completed' ? res.data : null;
  }, 30000);
  check('模型全链路任务完成', !!done, done ? `status=${done.status}` : '30s 未完成');
  if (done) {
    check('总监理解随回答实时丰富并更新标题', done.title === '待办事项网页应用（本地存储版）' && done.understanding.lines.some((line) => line.includes('浏览器本地存储')) && done.pendingQuestion === null, done.title);
    check('会议结论回填一句话字段', done.meetingConclusion === meetingJson.conclusion, done.meetingConclusion);
    const meetingDoc = path.join(projectDir, '.ksaIDE', '会议纪要.md');
    check('会议纪要写入 .ksaIDE/会议纪要.md', fs.existsSync(meetingDoc) && fs.readFileSync(meetingDoc, 'utf8').includes('需求确认会议纪要'));
    check('执行安排与岗位子任务来自模型', done.plan && done.plan.stages.length === 2 && done.subtasks.length === 1 && done.subtasks[0].badge === '前端-1', JSON.stringify(done.plan && done.plan.stages.map((stage) => stage.name)));
    const subtask = done.subtasks[0];
    const stepTitles = subtask.steps.map((step) => step.title);
    check('岗位执行记录真实工具步骤（写入/编辑/确认）', stepTitles.includes('写入文件') && stepTitles.includes('编辑文件') && stepTitles.includes('确认文件'), stepTitles.join(' → '));
    const hello = path.join(projectDir, 'hello.txt');
    check('工具真实写入并替换项目文件', fs.existsSync(hello) && fs.readFileSync(hello, 'utf8') === 'hello\nSoloStudio\n', fs.existsSync(hello) ? JSON.stringify(fs.readFileSync(hello, 'utf8')) : 'missing');
    check('岗位结构化结果落库（摘要/改动/使用）', subtask.resultSummary.includes('hello.txt') && subtask.changed.some((item) => item.path === 'hello.txt') && subtask.usage.includes('node test/ideSkillProbe.mjs'));
    check('总监复核生成结构化交付与后续计划', done.delivery && done.delivery.reviewer.includes('通过交付') && done.delivery.completed.length === 2 && done.delivery.remaining.length === 1 && done.delivery.artifacts.some((item) => item.path === 'hello.txt') && done.followUps.length === 2 && done.followUps.every((item) => item.checked === true), done.delivery && done.delivery.reviewer);
    check('最终交付与产出物分开（最终交付为可打开的成果文件）', done.delivery.finalDeliverables.length === 1 && done.delivery.finalDeliverables[0].path === 'hello.txt' && done.delivery.artifacts.length > done.delivery.finalDeliverables.length && done.delivery.finalDeliverables.every((item) => !/\.(md)$/i.test(item.path)), JSON.stringify((done.delivery.finalDeliverables || []).map((item) => item.path)));
    check('完成态统计含真实文件/改动/Token 与底部结束信息（无“任务已结束”字样）', done.stats.tokens > 0 && done.stats.additions > 0 && done.statusText === '已完成' && /耗时/.test(done.endMeta) && /消耗/.test(done.endMeta), JSON.stringify(done.stats));
    const cancelledFollow = await api('POST', `/api/missions/${mission.id}/followups/cancel`, {});
    check('后续计划支持取消清空', cancelledFollow.status === 200 && Array.isArray(cancelledFollow.data.followUps) && cancelledFollow.data.followUps.length === 0);
    const work = await api('GET', `/api/missions/${mission.id}/work?subtaskId=${subtask.id}`);
    check('工作细节消息与步骤同源', Array.isArray(work.data) && work.data.length >= 3 && work.data.some((item) => item.meta && item.meta.stepKind === 'edit') && work.data.some((item) => item.content.includes('任务完成')), `work=${work.data.length}`);
  }

  const urls = mockRequests.map((item) => item.url);
  check('模型请求均走 OpenAI 兼容 /chat/completions 并携带 Bearer Key', urls.length >= 7 && mockRequests.every((item) => item.url === '/v1/chat/completions' && item.headers.authorization === 'Bearer sk-mock'), `requests=${mockRequests.length}`);
  const codingRequests = mockRequests.filter((item) => (item.body.messages || []).some((msg) => msg.role === 'system' && msg.content.includes('岗位子任务执行提示词')));
  check('岗位请求使用流式并携带工具定义（含 finish）', codingRequests.length >= 3 && codingRequests.every((item) => item.body.stream === true && Array.isArray(item.body.tools) && item.body.tools.some((tool) => tool.function.name === 'finish')), `coding=${codingRequests.length}`);
  check('岗位请求携带项目现状与需求结论上下文', codingRequests.length >= 1 && codingRequests[0].body.messages[1].content.includes('待办事项网页应用') && codingRequests[0].body.messages[1].content.includes('README.md'));
} finally {
  child.kill();
  mockServer.close();
  await sleep(200);
}

console.log(`\n==== 汇总: pass=${passed} fail=${failed} ====`);
process.exit(failed ? 1 : 0);
