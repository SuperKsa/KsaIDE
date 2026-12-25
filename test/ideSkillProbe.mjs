// IdeSkill + OpenAI 兼容模型接入白盒探针（纯 node，不启动 GUI）
// 覆盖：配置加载 → 模拟 OpenAI 兼容 SSE 工具调用服务 → core 真实任务全链路 → 工具宿主安全边界 → 适配器解析
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
check('提示词齐全（含会议开场/岗位参会发言/会议结论汇总/子沟通区/会议续聊/消息重试/工具审核）', ['system', 'intake', 'understanding', 'refresh', 'meeting', 'meetingOpening', 'meetingRole', 'meetingConclude', 'meetingReply', 'chatReply', 'plan', 'coding', 'subChat', 'review', 'compaction', 'toolAudit'].every((name) => skillConfig.prompt(name).length > 80) && !cfgSummary.prompts.includes('clarify'), cfgSummary.prompts.join(','));
check('岗位 Agent 配置齐全（含总监/调研/设计/前端/后端/测试/环境）', ['director', 'research', 'design', 'frontend', 'backend', 'testing', 'environment'].every((id) => !!skillConfig.agent(id)), `agents=${cfgSummary.agents.length}`);
check('技能 SKILL.md frontmatter 解析', skillConfig.skills.length >= 7 && skillConfig.skill('clarify')?.content.includes('需求澄清'), `skills=${cfgSummary.skills.length}`);
check('工具注册表齐全（含开源免 Key 联网搜索与网页抓取）', ['read_file', 'write_file', 'edit_file', 'search_files', 'find_files', 'list_dir', 'run_command', 'git_status', 'git_diff', 'load_skill', 'finish', 'web_search', 'web_fetch'].every((name) => !!skillConfig.tool(name)), `tools=${cfgSummary.tools.length}`);
check('策略与模型协议配置加载', !!skillConfig.policy('permissions') && !!skillConfig.policy('context') && !!skillConfig.policy('output') && !!skillConfig.policy('storage') && skillConfig.provider('openai-compatible').endpoint === '/chat/completions');
const protocol = require(path.join(appRoot, 'src/core/services/missionHub/markdownProtocol.js'));
const { thinkingTitle } = await import(pathToFileURL(path.join(appRoot, 'src/renderer/lib/thinking.js')).href);
check('思考提示标题随思考内容提取更新（不显示 xxx正在思考/发言）', thinkingTitle('', '正在分析') === '正在分析'
  && thinkingTitle('先想想用户要什么\n## 梳理待办范围\n- 新增、完成、删除', '正在分析') === '梳理待办范围'
  && thinkingTitle('**确认关键约束**：保存方式与风格', '正在分析') === '确认关键约束'
  && thinkingTitle('用户想要一个更紧凑的界面。后面继续补充', '正在分析') === '用户想要一个更紧凑的界面',
  thinkingTitle('用户想要一个更紧凑的界面。后面继续补充', '正在分析'));
check('阶段提示词已迁 Markdown 协议（不再要求整段 JSON 输出）', ['understanding', 'refresh', 'meeting', 'plan', 'review', 'coding'].every((name) => !/只输出.*JSON|JSON 对象|符合要求的 JSON/.test(skillConfig.prompt(name))), 'prompts=' + ['understanding', 'refresh', 'meeting', 'plan', 'review', 'coding'].filter((name) => /JSON/.test(skillConfig.prompt(name))).join(','));
const tolerantUnderstanding = protocol.parseUnderstanding('## 标题\n演示任务\n\n## 理解\n- 第一行理解\n- 第二行理解\n\n## 问题\n### 没有编号的问题？\n- 选项甲 -> 甲语义\n- 选项乙 → 乙语义\n\n## 文档\n# 需求理解\n\n## 一、原始需求\n正文\n');
check('Markdown 解析容忍缺省问题编号与不同选项箭头', tolerantUnderstanding.questions.length === 1 && tolerantUnderstanding.questions[0].id === 'q-1' && tolerantUnderstanding.questions[0].options[0].reply === '甲语义' && tolerantUnderstanding.questions[0].options[1].reply === '乙语义' && tolerantUnderstanding.docMarkdown.includes('## 一、原始需求'), JSON.stringify(tolerantUnderstanding.questions[0]));
let protocolError = '';
try { protocol.parseUnderstanding('## 理解\n- 只有理解没有标题'); } catch (error) { protocolError = error.message; }
check('Markdown 解析失败给出可读修复提示', protocolError.includes('标题'), protocolError);
const codingParsed = protocol.parseCodingMarkdown('## 总结\n已完成文件写入。\n\n## 改动文件\n- hello.txt\n\n## 文档\n- 报告.md｜.ksaIDE/报告.md\n\n## 使用与验证\n- node test/ideSkillProbe.mjs\n\n## 剩余\n- 补充测试\n\n## 说明\n真实落盘。\n');
check('岗位 Markdown 结果可解析（总结/改动/文档/使用/剩余）', codingParsed.summary === '已完成文件写入。' && codingParsed.changedFiles.includes('hello.txt') && codingParsed.documents[0].path === '.ksaIDE/报告.md' && codingParsed.usage.length === 1 && codingParsed.remaining.length === 1 && codingParsed.notes === '真实落盘。', JSON.stringify(codingParsed));
const { resolveRole } = require(path.join(appRoot, 'src/core/services/missionHub/roles.js'));
const { validatePlanItems } = require(path.join(appRoot, 'src/core/services/missionHub/plan.js'));
check('岗位解析配置优先且未知岗位保留原值', resolveRole('frontend', skillConfig.agents).roleLabel === '前端'
  && resolveRole('文案', skillConfig.agents).role === '文案' && resolveRole('文案', skillConfig.agents).roleLabel === '文案'
  && resolveRole('前端开发', skillConfig.agents).role === 'frontend');
const unknownPlan = validatePlanItems([{ id: 'pi-1', title: '写脚本', detail: 'x', role: 'copywriter', roleLabel: '文案', dependsOn: [] }], (role) => resolveRole(role, skillConfig.agents));
check('工作安排校验保留未知岗位不静默改写', unknownPlan.ok && unknownPlan.items[0].role === 'copywriter' && unknownPlan.items[0].roleLabel === '文案', JSON.stringify(unknownPlan.items && unknownPlan.items[0]));
const { createProjectSkillService } = require(path.join(appRoot, 'src/core/services/projectSkill/index.js'));
const { buildVariables, renderVariables } = require(path.join(appRoot, 'src/core/services/skillConfig/variables.js'));
const skillVars = buildVariables({ workspace: 'D:/demo', taskTitle: '演示任务' });
check('Skill 变量替换支持通用/模块变量且保留未知占位符', /^\d{4}-\d{2}-\d{2}$/.test(skillVars.date) && /^星期[日一二三四五六]$/.test(skillVars.week)
  && renderVariables('${date} ${workspace} ${taskTitle}', skillVars).includes('D:/demo')
  && renderVariables('${unknown}', skillVars) === '${unknown}');
const skillProbeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'solo-skill-probe-'));
fs.mkdirSync(path.join(skillProbeDir, '.ksaIDE', 'Skill', '岗位'), { recursive: true });
fs.mkdirSync(path.join(skillProbeDir, '.ksaIDE', 'Skill', '通用'), { recursive: true });
fs.writeFileSync(path.join(skillProbeDir, '.ksaIDE', 'Skill', '岗位', '文案策划.md'), '---\nname: 文案策划\nroleLabel: 文案\ndescription: 负责营销文案\n---\n# 文案策划\n你是文案策划，当前日期 ${date}，工作区 ${workspace}。\n', 'utf8');
fs.writeFileSync(path.join(skillProbeDir, '.ksaIDE', 'Skill', '通用', '写作规范.md'), '---\nname: 写作规范\ndescription: 通用写作要求\n---\n# 写作规范\n句式简洁。\n', 'utf8');
const projectSkillService = createProjectSkillService({ fileService: { project: () => ({ id: 'p', kind: 'local', root: skillProbeDir }) } });
const dynamicRole = projectSkillService.findRole('文案策划');
check('项目 .ksaIDE/Skill/岗位 动态岗位可发现并保留职责与工具', !!dynamicRole && dynamicRole.roleLabel === '文案' && dynamicRole.description === '负责营销文案' && dynamicRole.tools.includes('write_file') && dynamicRole.content.includes('${date}'), dynamicRole && dynamicRole.id);
check('项目 .ksaIDE/Skill/通用 通用技能可按名加载', projectSkillService.generals().length === 1 && projectSkillService.loadContent('写作规范').content.includes('句式简洁'));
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

// —— 2.5 审批三档直测：工具宿主写入/命令授权关口（手动阻塞确认 / 自动低风险放行+高风险 AI 审核 / 完全直通）——
const { createApprovalHub } = require(path.join(appRoot, 'src/core/services/approvalHub/index.js'));
const stubStore = { get: (_key, cb) => cb(null), set: () => {}, query: (_coll, _query, cb) => cb([]), insert: () => {}, update: () => {} };
const gateHub = createApprovalHub({ eventBus: { publish: () => {} }, store: stubStore });
const gatedHost = createToolHost({
  fileService: fakeFileService,
  gitService: { status: (cb) => cb({ branch: 'main', files: [] }), diff: (file, cb) => cb({ path: file, text: '' }) },
  skillConfig,
  approvalHub: gateHub,
});
await gateHub.setMode('manual', (value) => value);
const manualWrite = gatedHost.execute('write_file', { path: 'gated.txt', content: 'ok' });
const pendingWrites = await new Promise((resolve) => gateHub.list('pending', resolve));
check('手动模式写文件先进入待确认并阻塞工具执行', pendingWrites.length === 1 && !fs.existsSync(path.join(toolRoot, 'gated.txt')), `pending=${pendingWrites.length}`);
gateHub.decide(pendingWrites[0].id, true, (value) => value);
const manualAllowed = await manualWrite;
check('用户允许后写文件继续执行并落盘', !manualAllowed.isError && fs.existsSync(path.join(toolRoot, 'gated.txt')), manualAllowed.content);
const manualDenyWrite = gatedHost.execute('write_file', { path: 'denied.txt', content: 'no' });
const pendingDeny = await new Promise((resolve) => gateHub.list('pending', resolve));
gateHub.decide(pendingDeny[0].id, false, (value) => value);
const manualDenied = await manualDenyWrite;
check('用户拒绝后工具不执行并返回未获批准', manualDenied.isError && manualDenied.content.includes('未获批准') && !fs.existsSync(path.join(toolRoot, 'denied.txt')), manualDenied.content);
await gateHub.setMode('auto', (value) => value);
const autoWrite = await gatedHost.execute('write_file', { path: 'auto.txt', content: 'auto' });
check('自动模式低风险写入直接放行', !autoWrite.isError && fs.readFileSync(path.join(toolRoot, 'auto.txt'), 'utf8') === 'auto', autoWrite.content);
gateHub.setAuditor(async () => 'deny');
const riskyBlocked = await gatedHost.execute('run_command', { command: 'git push --force' });
check('自动模式高风险命令经 AI 审核拒绝后不执行', riskyBlocked.isError && riskyBlocked.content.includes('未获批准') && riskyBlocked.content.includes('风险'), riskyBlocked.content);
await gateHub.setMode('full', (value) => value);
const fullWrite = await gatedHost.execute('write_file', { path: 'full.txt', content: 'full' });
check('完全模式写入不经审批直接执行', !fullWrite.isError && fs.existsSync(path.join(toolRoot, 'full.txt')), fullWrite.content);

// —— 3. 模拟 OpenAI 兼容服务（流式 SSE + 工具调用分片）——
let mockPort = 0;
const mockRequests = [];
const meetingConclusion = '立项待办事项网页应用：浏览器本地存储，简洁现代风格，先交付核心增删改查。';
const understandingMarkdown = `## 标题
待办事项网页应用

## 理解
- 你需要一个待办事项网页应用，核心是任务增删改查。
- 我先确认保存方式和界面风格两个关键点。

## 回复
好的，我理解你要做一个待办事项网页应用。先确认两点：数据保存在哪里、界面想要什么风格？

## 问题
### q-store｜数据保存在哪里？
提示：可选本地或服务端
- 推荐：浏览器本地存储 => 浏览器本地存储
- 服务端数据库 => 服务端数据库

### q-style｜界面风格倾向？
- 推荐：简洁现代 => 简洁现代
- 高密度工具风 => 高密度工具风

## 文档
# 需求理解

## 理解

待办事项网页应用，先确认存储与风格。
`;
const meetingFramingMarkdown = `## 会议标题
需求确认会议 · 待办事项网页应用

## 参会岗位
- frontend：前端｜评估前端实现方式、拆分与风险
- design：设计｜评估界面结构、交互与视觉方向

## 会议议题
确认范围、技术方向与验收标准
`;
const planMarkdown = `## 概述
先由前端完成页面与本地存储，再验证真实文件与交互。

## 工作安排
### pi-1
岗位：frontend
标题：实现待办页面与演示文件
说明：创建 hello.txt，更新其中内容并输出结构化结果。
前置：无

### pi-2
岗位：testing
标题：验证待办页面与演示文件
说明：在前端实现完成后核对 hello.txt 内容并输出验证结论。
前置：pi-1

## 岗位草稿
### 草稿 1
岗位：frontend
岗位名：前端
徽标：前端-1
标题：实现待办页面与演示文件
说明：创建 hello.txt，更新其中内容并输出结构化结果。
步骤：
- edit｜编写文件｜创建并更新 hello.txt
- verify｜确认文件｜核对文件内容

### 草稿 2
岗位：testing
岗位名：测试
徽标：测试-1
标题：验证待办页面与演示文件
说明：核对 hello.txt 内容并输出验证结论。
步骤：
- verify｜验证文件｜核对 hello.txt 内容
`;
const refreshMarkdown = `## 标题
待办事项网页应用（本地存储版）

## 理解
- 做一款简洁现代的待办事项网页应用，支持新增、完成和删除任务。
- 已确认数据保存在浏览器本地存储，不需要服务端。
- 界面采用简洁现代风格，接下来安排岗位并行开发并验证交付。

## 回复
已记录你的确认，信息齐了，我马上召集需求确认会议并推进后续安排。

## 文档
# 需求理解

## 当前理解

- 待办事项网页应用（本地存储版）
- 浏览器本地存储 + 简洁现代风格
`;
const reviewMarkdown = `## 复核结论
核心功能与文件改动已核验，通过交付。

## 最终交付
- hello.txt｜演示文件，打开可查看最终内容

## 已完成
- 实现待办事项网页应用核心增删改查
- 创建并更新 hello.txt 演示文件

## 剩余未执行
- 补充筛选与批量操作（暂未要求）

## 使用与验证
- 打开任务看板查看执行步骤与产出物
- 检查 hello.txt 内容为 hello SoloStudio

## 后续建议
- 继续实现按状态筛选待办事项
- 补充键盘快捷操作与空状态提示

## 任务总结
## 任务总结：待办事项网页应用

已完成核心流程与文件改动。
`;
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
  const messages = body.messages || [];
  const system = messages.find((item) => item.role === 'system')?.content || '';
  const lastUser = [...messages].reverse().find((item) => item.role === 'user')?.content || '';
  if (system.includes('对话判断') || system.includes('意图判断')) {
    // 近期对话里最后一条“用户：”才是本次消息，避免被历史消息误导
    const newest = lastUser.split('\n').filter((line) => line.startsWith('用户：')).pop() || lastUser;
    const toolResults = messages.filter((item) => item.role === 'tool');
    if (newest.includes('天气')) {
      if (!toolResults.length) return { type: 'tool', name: 'web_search', args: { query: '宜宾 今天 天气' } };
      return { type: 'text', content: '## 判断\n闲聊\n## 回复\n我查了一下：今天宜宾多云，气温 10 / 4℃，出门记得添衣。\n' };
    }
    if (newest.includes('现在几点')) {
      return { type: 'text', content: '## 判断\n闲聊\n## 回复\n现在是下午，系统时间已经显示在会话里了。\n' };
    }
    if (newest.includes('调研一下魔兽争霸')) {
      return { type: 'text', content: '## 判断\n新任务\n## 回复\n收到，我先理解一下这个调研任务。\n## 理解\n- 调研《魔兽争霸3》并寻找同类游戏。\n' };
    }
    if (newest.includes('直接开始调研')) {
      return { type: 'text', content: '## 判断\n追加\n## 回复\n明白，不用再确认了，我直接开始。\n## 理解\n- 直接开始调研《魔兽争霸3》，不再逐项确认。\n' };
    }
    if (newest.includes('你的调研结果是什么')) {
      return { type: 'text', content: '## 判断\n闲聊\n## 回复\n目前还在需求确认阶段，还没有开始调研，我在等你确认调研侧重点。\n' };
    }
    if (newest.includes('随便聊聊')) {
      return { type: 'text', content: '## 判断\n闲聊\n## 回复\n那就随便聊聊吧，想到要做什么随时告诉我。\n' };
    }
    if (newest.includes('继续实现按状态筛选待办事项')) {
      return { type: 'text', content: '## 判断\n追加\n## 回复\n明白，我把这条建议纳入当前任务。\n## 理解\n- 继续实现按状态筛选待办事项。\n- 在现有待办应用上叠加筛选能力，保持本地存储方案。\n- 完成后重新验证交付。\n' };
    }
    if (newest.includes('重新描述')) {
      return { type: 'text', content: '## 判断\n追加\n## 回复\n明白，我更新一下理解。\n## 理解\n- 重新描述后的需求：待办事项还要支持按优先级排序。\n- 保留当前澄清问题继续确认。\n' };
    }
    return { type: 'text', content: '## 判断\n新任务\n## 回复\n收到，我先理解一下需求。\n## 理解\n- 理解用户提出的新任务。\n' };
  }
  if (system.includes('会议后续回复')) {
    return { type: 'text', content: '## 回复\n收到，我负责对接并把这条补充同步给相关岗位。\n## 会议结论\n需求确认完成：首版仅做微信小程序，补充续聊要求。\n' };
  }
  if (system.includes('会议开场')) {
    return { type: 'text', content: '## 开场\n本次会议基于用户提出的待办事项网页应用需求展开：需要支持新增、完成、删除与优先级排序，数据保存在浏览器本地存储。请各位岗位围绕实现方案、界面风格与验证方式依次发表意见。\n' };
  }
  if (system.includes('对话回复重写')) {
    return { type: 'text', content: '## 回复\n这是重新生成后的产品总监回复。\n' };
  }
  if (system.includes('子沟通区·岗位对话')) {
    return { type: 'text', content: `## 回复\n收到，我会在后续实现中优先采用这个要求（${lastUser.includes('按钮') ? '按钮做成绿色' : '已记录'}）。\n` };
  }
  if (system.includes('实时更新')) {
    const refreshUser = [...messages].reverse().find((item) => item.role === 'user')?.content || '';
    if (refreshUser.includes('直接开始调研')) {
      return { type: 'text', content: '## 标题\n魔兽争霸3游戏调研\n\n## 理解\n- 直接开始调研《魔兽争霸3》并寻找同类游戏。\n\n## 回复\n需求已经清楚，我马上召集会议并开始调研。\n\n## 问题\n- （无）\n' };
    }
    if (refreshUser.includes('重新描述') && !refreshUser.includes('A：浏览器本地存储')) {
      return { type: 'text', content: '## 标题\n待办事项网页应用\n\n## 理解\n- 重新描述后的需求：待办事项还要支持按优先级排序。\n- 保留浏览器本地存储方案。\n- 继续确认剩余关键点。\n\n## 回复\n已更新理解：待办事项还要支持按优先级排序，我们继续确认剩下的问题。\n' };
    }
    return { type: 'text', content: refreshMarkdown };
  }
  if (system.includes('阶段一：需求理解')) {
    const phaseOneUser = [...messages].reverse().find((item) => item.role === 'user')?.content || '';
    if (phaseOneUser.includes('魔兽争霸')) {
      return { type: 'text', content: '## 标题\n魔兽争霸3游戏调研\n\n## 理解\n- 从网络调研《魔兽争霸3》并寻找目前市面上的同类游戏。\n\n## 回复\n我会从网络调研魔兽争霸3和同类游戏。先确认：你更想要综合报告还是同类游戏清单？\n\n## 问题\n### q-focus｜调研的侧重点是什么？\n- 推荐：综合调研 => 玩法与同类游戏都看\n- 同类游戏清单 => 只找同类游戏\n' };
    }
    return { type: 'text', content: understandingMarkdown };
  }
  if (system.includes('会议结论汇总')) {
    return { type: 'text', content: `## 会议结论\n${meetingConclusion}\n\n## 共识与待办\n- 前端负责单页实现与浏览器本地存储\n- 设计确认简洁现代风格\n` };
  }
  if (system.includes('岗位参会发言')) {
    const seat = /岗位：([^\n（(]+)/.exec(lastUser)?.[1]?.trim() || '岗位';
    return { type: 'text', content: `## 发言\n- ${seat}确认需求范围清晰，方案可行。\n- 需要关注本岗位的实现与验证风险。\n` };
  }
  if (system.includes('阶段三')) return { type: 'text', content: meetingFramingMarkdown };
  if (system.includes('阶段四')) return { type: 'text', content: planMarkdown };
  if (system.includes('阶段五')) return { type: 'text', content: reviewMarkdown };
  if (system.includes('岗位子任务执行提示词')) {
    if (lastUser.includes('子任务标题：继续实现按状态筛选待办事项')) {
      return { type: 'tool', name: 'finish', args: { ...toolFinishArgs, summary: '已完成按状态筛选待办事项。', changedFiles: [], steps: [] } };
    }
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
    if (request.url === '/page') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><html><head><title>测试页面</title></head><body><h1>欢迎</h1><p>这是正文内容 &amp; 更多。</p><script>var hidden = 1;</script></body></html>');
      return;
    }
    if (request.url.startsWith('/searx/search')) {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ results: [{ title: '开源搜索结果', url: 'https://example.com/a', content: '结果摘要内容' }] }));
      return;
    }
    if (request.url !== '/v1/chat/completions') {
      response.writeHead(404, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    mockRequests.push({ url: request.url, headers: request.headers, body });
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

// —— 4.5 开源免 Key 搜索工具直测：SearXNG JSON 搜索 + 网页正文抓取（本地模拟服务，不依赖外网）——
const fetchToolRes = await gatedHost.execute('web_fetch', { url: `http://127.0.0.1:${mockPort}/page` });
check('工具 web_fetch 抓取网页并提取正文', !fetchToolRes.isError && fetchToolRes.content.includes('测试页面')
  && fetchToolRes.content.includes('这是正文内容 & 更多') && !fetchToolRes.content.includes('var hidden'), fetchToolRes.content.slice(0, 80));
process.env.SOLO_SEARX_URL = `http://127.0.0.1:${mockPort}/searx`;
const searchToolRes = await gatedHost.execute('web_search', { query: 'SoloStudio 测试', maxResults: 3 });
delete process.env.SOLO_SEARX_URL;
check('工具 web_search 走开源 SearXNG 免 Key 搜索', !searchToolRes.isError && searchToolRes.content.includes('开源搜索结果')
  && searchToolRes.content.includes('https://example.com/a') && searchToolRes.content.includes('结果摘要内容'), searchToolRes.content.slice(0, 100));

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
  env: { ...process.env, SOLO_DATA_DIR: dataDir, SOLO_LAN_PORT: String(freePort), SOLO_SEARX_URL: `http://127.0.0.1:${mockPort}/searx` },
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
  // 审批三档模式：默认手动；自动=低风险放行；完全=直接运行；手动请求进入 pending 并可裁决
  const modeDefault = await api('GET', '/api/approvals/mode');
  const modeAuto = await api('POST', '/api/approvals/mode', { mode: 'auto' });
  check('审批三档模式默认手动且可切到自动', modeDefault.status === 200 && modeDefault.data.mode === 'manual'
    && modeAuto.status === 200 && modeAuto.data.mode === 'auto' && modeAuto.data.autoApprove === true, JSON.stringify(modeDefault.data));
  const manualSet = await api('POST', '/api/approvals/mode', { mode: 'manual' });
  const pendingReq = await api('POST', '/api/approvals', { kind: 'edit', payload: { title: '探针写入' } });
  check('手动模式审批请求进入 pending', manualSet.data.mode === 'manual' && pendingReq.status === 200 && pendingReq.data.status === 'pending');
  const decidedReq = await api('POST', `/api/approvals/${pendingReq.data.id}/decide`, { approved: true });
  check('审批请求可被用户裁决为通过', decidedReq.status === 200 && decidedReq.data.status === 'approved');
  const modeFull = await api('POST', '/api/approvals/mode', { mode: 'full' });
  check('审批模式可切换为完全直接运行', modeFull.status === 200 && modeFull.data.mode === 'full');

  const opened = await api('POST', '/api/projects/openLocal', { folder: projectDir });
  check('打开临时项目', opened.status === 200 && opened.data.activeId, opened.data && opened.data.error);
  fs.mkdirSync(path.join(projectDir, '.ksaIDE', 'Skill', '岗位'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, '.ksaIDE', 'Skill', '岗位', '文案策划.md'), '---\nname: 文案策划\nroleLabel: 文案\ndescription: 负责营销文案\n---\n你是文案策划，当前日期 ${date}。\n', 'utf8');
  const skillWithProject = await api('GET', '/api/ide-skill');
  check('REST /api/ide-skill 合并项目 .ksaIDE/Skill 动态岗位', skillWithProject.status === 200
    && skillWithProject.data.agents.some((item) => item.id === '文案策划' && item.source === 'project' && item.roleLabel === '文案'),
  JSON.stringify((skillWithProject.data.agents || []).map((item) => item.id)));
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
  const initialPlanDoc = path.join(projectDir, ...(mission.planDocPath || '').split('/'));
  const initialPlanText = mission.planDocPath && fs.existsSync(initialPlanDoc) ? fs.readFileSync(initialPlanDoc, 'utf8') : '';
  check('白盒 需求计划.md 写入任务目录 .ksaIDE/Data/{讨论}/{任务}/ 并含用户原话与 QA', !!mission.planDocPath
    && mission.planDocPath.startsWith('.ksaIDE/Data/') && mission.planDocPath.endsWith('/需求计划.md')
    && initialPlanText.includes('帮我做一个待办事项网页应用') && initialPlanText.includes('## 一、用户原话与问答')
    && mission.documents.some((doc) => doc.path === mission.planDocPath), mission.planDocPath);
  const understandReplyMsg = await waitValue(async () => {
    const res = await api('GET', `/api/discussions/${discussion.id}/messages?limit=200`);
    return (res.data.items || []).find((item) => item.role === 'agent'
      && String(item.content).includes('先确认两点') && !(item.meta && item.meta.missionId));
  }, 8000);
  check('需求理解完成后总监在主沟通区说明理解并发起确认问题', !!understandReplyMsg, understandReplyMsg ? String(understandReplyMsg.content).slice(0, 30) : '未回复');

  // 澄清等待回答期间，用户重新描述需求：总监判为“追加/重述”并刷新理解，不误当当前题答案
  await api('POST', `/api/discussions/${discussion.id}/messages`, { role: 'user', content: '重新描述一下需求：待办事项还要支持按优先级排序', modelId: saved.data.id });
  const redescribed = await waitValue(async () => {
    const res = await api('GET', `/api/missions/${mission.id}`);
    const cur = res.data;
    return cur && cur.understanding && cur.understanding.lines.some((line) => line.includes('按优先级排序')) && !cur.understandingPending ? cur : null;
  }, 15000);
  const redescribedAfter = redescribed || (await api('GET', `/api/missions/${mission.id}`)).data || {};
  check('澄清期间重新描述由总监判为追加并刷新理解，不误当当前题答案', !!redescribed
    && redescribed.status === 'clarifying'
    && redescribed.clarify.questions.every((q) => !q.answer)
    && redescribed.pendingQuestion && redescribed.pendingQuestion.id === 'q-store',
  redescribed ? redescribed.understanding.lines[0] : `lines=${JSON.stringify((redescribedAfter.understanding || {}).lines || [])} pending=${redescribedAfter.understandingPending} status=${redescribedAfter.status} pendingCard=${redescribedAfter.pending}`);
  const redescribedDoc = path.join(projectDir, ...((redescribed && redescribed.planDocPath) || '').split('/'));
  const redescribedDocText = redescribed && fs.existsSync(redescribedDoc) ? fs.readFileSync(redescribedDoc, 'utf8') : '';
  check('重新描述的指令写入白盒 需求计划.md', redescribedDocText.includes('按优先级排序'), redescribed ? redescribed.planDocPath : 'none');
  const refreshReplyMsg = await waitValue(async () => {
    const res = await api('GET', `/api/discussions/${discussion.id}/messages?limit=200`);
    return (res.data.items || []).find((item) => item.role === 'agent' && String(item.content).includes('已更新理解'));
  }, 8000);
  const mainChatAfterRedescribe = (await api('GET', `/api/discussions/${discussion.id}/messages?limit=200`)).data.items;
  check('澄清期间追加需求时总监在主沟通区给出回应（不再静默吞掉）', mainChatAfterRedescribe.some((item) => item.role === 'agent'
    && String(item.content).includes('明白，我更新一下理解')), `msgs=${mainChatAfterRedescribe.length}`);
  check('理解刷新完成后总监在主沟通区同步最新进展', !!refreshReplyMsg, refreshReplyMsg ? String(refreshReplyMsg.content).slice(0, 30) : '未回复');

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

  // 会议与计划草稿完成后停在 planning，必须显式确认才进入执行
  const planned = await waitValue(async () => {
    const res = await api('GET', `/api/missions/${mission.id}`);
    return res.data && res.data.status === 'planning' && res.data.plan && res.data.plan.items.length ? res.data : null;
  }, 20000);
  check('模型链路：工作安排停在待确认态且为 items 契约', !!planned
    && planned.plan.title === '工作安排'
    && planned.plan.items.length === 2
    && planned.plan.items[0].id === 'pi-1'
    && Array.isArray(planned.plan.items[0].dependsOn)
    && planned.plan.items[1].dependsOn[0] === 'pi-1', planned ? planned.status : '未进入 planning');
  // 用户手改 需求计划.md：后续阶段刷新不得覆盖，且岗位执行前重读用户版本作为事实源
  await sleep(450); // 等 planning 的防抖同步先落盘
  const manualPlanNote = '用户手改要求：所有按钮使用圆角，主色为绿色';
  const plannedDocFile = planned && planned.planDocPath ? path.join(projectDir, ...planned.planDocPath.split('/')) : '';
  if (plannedDocFile && fs.existsSync(plannedDocFile)) fs.appendFileSync(plannedDocFile, `\n${manualPlanNote}\n`, 'utf8');
  await sleep(150);
  const plannedDocText = plannedDocFile && fs.existsSync(plannedDocFile) ? fs.readFileSync(plannedDocFile, 'utf8') : '';
  check('需求计划.md 用户手改内容不被阶段刷新覆盖且随标题改名迁移保留', plannedDocText.includes(manualPlanNote)
    && plannedDocText.includes('重新描述') && plannedDocText.includes('pi-1') && plannedDocText.includes('## 一、用户原话与问答'),
  planned ? planned.planDocPath : 'none');
  const codingBeforeConfirm = mockRequests.filter((item) => (item.body.messages || []).some((msg) => msg.role === 'system' && msg.content.includes('岗位子任务执行提示词'))).length;
  check('确认前不发起任何岗位执行请求', codingBeforeConfirm === 0, `coding=${codingBeforeConfirm}`);
  const confirmedPlan = await api('POST', `/api/missions/${mission.id}/plan/confirm`, {});
  const confirmedSubtasks = confirmedPlan.data && confirmedPlan.data.subtasks ? confirmedPlan.data.subtasks : [];
  check('确认工作安排后进入执行并物化子任务与依赖', confirmedPlan.status === 200
    && confirmedPlan.data.status === 'running'
    && confirmedSubtasks.length === 2
    && confirmedSubtasks[0].planItemId === 'pi-1'
    && confirmedSubtasks[1].planItemId === 'pi-2'
    && confirmedSubtasks[1].dependsOnSubIds.includes(confirmedSubtasks[0].id),
  JSON.stringify(confirmedSubtasks.map((sub) => `${sub.planItemId}:${sub.dependsOnSubIds.length}`)));

  const done = await waitValue(async () => {
    const res = await api('GET', `/api/missions/${mission.id}`);
    return res.data && res.data.status === 'completed' ? res.data : null;
  }, 30000);
  check('模型全链路任务完成', !!done, done ? `status=${done.status}` : '30s 未完成');
  if (done) {
    check('总监理解随回答实时丰富并更新标题', done.title === '待办事项网页应用（本地存储版）' && done.understanding.lines.some((line) => line.includes('浏览器本地存储')) && done.pendingQuestion === null, done.title);
    const finalPlanDoc = path.join(projectDir, ...(done.planDocPath || '').split('/'));
    const finalPlanText = done.planDocPath && fs.existsSync(finalPlanDoc) ? fs.readFileSync(finalPlanDoc, 'utf8') : '';
    const oldDataDir = path.join(projectDir, ...(mission.dataDir || '').split('/'));
    check('标题变化自动重命名任务目录并迁移 需求计划.md（含完整 QA/会议/工作记录）', done.dataDir !== mission.dataDir
      && done.planDocPath === `${done.dataDir}/需求计划.md`
      && !fs.existsSync(oldDataDir) && fs.existsSync(finalPlanDoc)
      && finalPlanText.includes('浏览器本地存储') && finalPlanText.includes('自定义：简洁现代风格')
      && finalPlanText.includes(meetingConclusion) && finalPlanText.includes('pi-1') && finalPlanText.includes('hello.txt'),
    done.dataDir);
    check('会议结论回填一句话字段', done.meetingConclusion === meetingConclusion, done.meetingConclusion);
    const meetingDir = path.join(projectDir, ...done.dataDir.split('/'), '会议');
    const meetingFiles = fs.existsSync(meetingDir) ? fs.readdirSync(meetingDir).filter((name) => name.endsWith('.md')) : [];
    const meetingDocText = meetingFiles.length ? fs.readFileSync(path.join(meetingDir, meetingFiles[0]), 'utf8') : '';
    check('会议纪要按场分文件写入任务目录 会议/ 且含真实发言与结论', meetingFiles.length === 1
      && meetingDocText.includes(meetingConclusion)
      && meetingDocText.includes('前端确认需求范围清晰')
      && meetingDocText.includes('设计确认需求范围清晰')
      && done.meetingDocPath === `${done.dataDir}/会议/${meetingFiles[0]}`, done.meetingDocPath);
    // 会议续聊：结束后仍可发言；未 @ 由产品总监对接并更新结论；@ 岗位由该岗位以自己的 Skill 回复；发言可删除/重新生成
    const meetingId = done.meetingId;
    const meetingUrl = `/api/submeetings/${meetingId}`;
    const readMeeting = async () => (await api('GET', meetingUrl)).data;
    const beforeMeeting = await readMeeting();
    const beforeCount = (beforeMeeting.transcript || []).length;
    check('会议先由产品总监开场介绍需求背景再由参会岗位发言', beforeMeeting.transcript[0]
      && beforeMeeting.transcript[0].speaker === '产品总监' && String(beforeMeeting.transcript[0].content).includes('本次会议')
      && beforeMeeting.transcript[1] && beforeMeeting.transcript[1].speaker !== '产品总监', beforeMeeting.transcript[0] ? beforeMeeting.transcript[0].speaker : 'none');
    const missionWithMeeting = (await api('GET', `/api/missions/${mission.id}`)).data;
    check('主卡片记录会议实时最新发言与参会岗位（不含未参会执行岗位）', !!missionWithMeeting.meetingLatest
      && missionWithMeeting.meetingLatest.content.includes('会议结论')
      && Array.isArray(missionWithMeeting.meetingRoles)
      && missionWithMeeting.meetingRoles.includes('产品总监') && missionWithMeeting.meetingRoles.includes('前端') && missionWithMeeting.meetingRoles.includes('设计')
      && !missionWithMeeting.meetingRoles.includes('测试'), JSON.stringify(missionWithMeeting.meetingLatest));
    await api('POST', `${meetingUrl}/messages`, { content: '补充一点：首版仅做微信小程序' });
    const meetingContinued = await waitValue(async () => {
      const detail = await readMeeting();
      const rows = detail.transcript || [];
      const reply = rows.find((item) => item.speaker === '产品总监' && String(item.content || '').includes('我负责对接'));
      return reply ? detail : null;
    }, 12000);
    check('会议结束后仍可发言且未 @ 时由产品总监对接回复', !!meetingContinued && meetingContinued.transcript.length >= beforeCount + 2
      && meetingContinued.transcript.some((item) => item.role === 'user' && item.content === '补充一点：首版仅做微信小程序'),
    meetingContinued ? `rows=${meetingContinued.transcript.length}` : '未收到总监回复');
    check('会议续聊产生的新结论回写会议与会议纪要', !!meetingContinued && meetingContinued.conclusion === '需求确认完成：首版仅做微信小程序，补充续聊要求。', meetingContinued ? meetingContinued.conclusion : 'none');
    const missionAfterMeeting = (await api('GET', `/api/missions/${mission.id}`)).data;
    const meetingDocAfter = missionAfterMeeting && missionAfterMeeting.meetingDocPath
      ? fs.readFileSync(path.join(projectDir, ...missionAfterMeeting.meetingDocPath.split('/')), 'utf8') : '';
    check('新会议结论同步写入 mission 与会议纪要文件', missionAfterMeeting.meetingConclusion === '需求确认完成：首版仅做微信小程序，补充续聊要求。'
      && meetingDocAfter.includes('首版仅做微信小程序'), missionAfterMeeting.meetingConclusion);

    const beforeAtCount = (await readMeeting()).transcript.length;
    await api('POST', `${meetingUrl}/messages`, { content: '@设计 请确认配色方向' });
    const roleReply = await waitValue(async () => {
      const detail = await readMeeting();
      const rows = detail.transcript || [];
      return rows.slice(beforeAtCount).find((item) => item.speaker === '设计' && String(item.content || '').includes('设计确认需求范围清晰')) || null;
    }, 12000);
    const afterAtRows = ((await readMeeting()).transcript || []).slice(beforeAtCount);
    check('@ 岗位时由该岗位以自身 Skill 回应', !!roleReply && roleReply.speaker === '设计' && String(roleReply.content).includes('设计确认需求范围清晰'),
      roleReply ? roleReply.speaker : JSON.stringify(afterAtRows.map((item) => `${item.speaker}:${String(item.content || '').slice(0, 30)}`)));

    // 删除发言（二次确认由前端负责，接口删除后不再出现在 transcript）
    const deleteRes = roleReply ? await api('POST', `${meetingUrl}/utterances/${roleReply.id}/delete`, {}) : { status: 0 };
    const afterDelete = await readMeeting();
    check('会议单条发言可删除', deleteRes.status === 200 && !(afterDelete.transcript || []).some((item) => item.id === roleReply.id), `rows=${(afterDelete.transcript || []).length}`);

    // 重新生成发言：替换原发言文本而非新增一条
    const regenTarget = (await readMeeting()).transcript.find((item) => item.speaker === '产品总监' && String(item.content || '').includes('我负责对接'));
    const regenRowsBefore = (await readMeeting()).transcript.length;
    const meetingRegenRes = regenTarget ? await api('POST', `${meetingUrl}/utterances/${regenTarget.id}/regenerate`, {}) : { status: 0 };
    const regenerated = await waitValue(async () => {
      const detail = await readMeeting();
      const rows = detail.transcript || [];
      const target = rows.find((item) => item.id === (regenTarget && regenTarget.id));
      return target && String(target.content || '').includes('重新生成后的产品总监回复') ? detail : null;
    }, 12000);
    check('会议单条发言可重新生成并原位替换', meetingRegenRes.status === 200 && !!regenerated && regenerated.transcript.length === regenRowsBefore, regenerated ? `rows=${regenerated.transcript.length}` : '未替换');

    // @ 只匹配本场会议参会人员：@未参会岗位（测试）不会让测试发言，仍由产品总监对接
    const beforeNonSeat = (await readMeeting()).transcript.length;
    await api('POST', `${meetingUrl}/messages`, { content: '@测试 请复核测试用例' });
    const nonSeatReply = await waitValue(async () => {
      const detail = await readMeeting();
      const rows = detail.transcript || [];
      return rows.slice(beforeNonSeat).find((item) => item.role !== 'user') || null;
    }, 12000);
    check('@ 未参会岗位时仍由产品总监对接（只允许 @ 参会人员）', !!nonSeatReply && nonSeatReply.speaker === '产品总监', nonSeatReply ? nonSeatReply.speaker : '未回复');

    const roleDocDir = path.join(projectDir, ...done.dataDir.split('/'), '岗位');
    const roleDocs = fs.existsSync(roleDocDir) ? fs.readdirSync(roleDocDir).filter((name) => name.endsWith('.md')) : [];
    const summaryAbs = path.join(projectDir, ...done.dataDir.split('/'), '任务总结.md');
    check('岗位过程文档与任务总结归入任务文档目录', roleDocs.length === 2 && fs.existsSync(summaryAbs), `roleDocs=${roleDocs.length}`);
    check('工作安排与岗位子任务来自模型', done.plan && done.plan.title === '工作安排' && done.plan.items.length === 2 && done.plan.items[0].id === 'pi-1' && done.plan.items[1].dependsOn[0] === 'pi-1' && done.subtasks.length === 2 && done.subtasks[0].badge === '前端-1' && done.subtasks[0].planItemId === 'pi-1' && done.subtasks[1].planItemId === 'pi-2' && done.subtasks.every((sub) => sub.status === 'done'), JSON.stringify(done.plan && done.plan.items));
    const subtask = done.subtasks[0];
    const stepTitles = subtask.steps.map((step) => step.title);
    check('岗位执行记录真实工具步骤（写入/编辑/确认）', stepTitles.includes('写入文件') && stepTitles.includes('编辑文件') && stepTitles.includes('确认文件'), stepTitles.join(' → '));
    const hello = path.join(projectDir, 'hello.txt');
    check('工具真实写入并替换项目文件', fs.existsSync(hello) && fs.readFileSync(hello, 'utf8') === 'hello\nSoloStudio\n', fs.existsSync(hello) ? JSON.stringify(fs.readFileSync(hello, 'utf8')) : 'missing');
    check('岗位结构化结果落库（摘要/改动/使用）', subtask.resultSummary.includes('hello.txt') && subtask.changed.some((item) => item.path === 'hello.txt') && subtask.usage.includes('node test/ideSkillProbe.mjs'));
    check('总监复核生成结构化交付并合并剩余未执行到后续计划', done.delivery && done.delivery.reviewer.includes('通过交付') && done.delivery.completed.length === 2 && done.delivery.remaining.length === 1 && done.delivery.artifacts.some((item) => item.path === 'hello.txt') && done.followUps.length === 3 && done.followUps.some((item) => item.text.includes('补充筛选与批量操作')) && done.followUps.every((item) => item.status === 'suggested'), done.delivery && done.delivery.reviewer);
    // 启动建议：标记 started 并以用户消息进入同一沟通区（复用统一编排）
    const startedFollow = await api('POST', `/api/missions/${mission.id}/followups/${done.followUps[0].id}/start`, {});
    check('启动建议标记为 started', startedFollow.status === 200 && startedFollow.data.followUps[0].status === 'started');
    const followMsgRows = (await api('GET', `/api/discussions/${discussion.id}/messages?limit=200`)).data.items;
    check('启动建议以用户消息落库', Array.isArray(followMsgRows) && followMsgRows.some((item) => item.role === 'user' && item.content === done.followUps[0].text));
    // 完成态追加指令：总监先用提示词输出理解复述并写回主卡片（不再使用 JS 模板叙述）
    const followAppended = await waitValue(async () => {
      const res = await api('GET', `/api/missions/${mission.id}`);
      const lines = res.data && res.data.understanding ? res.data.understanding.lines : [];
      return lines.some((line) => line.includes('继续实现按状态筛选待办事项')) ? res.data : null;
    }, 15000);
    check('完成态追加指令先输出总监理解并写回主卡片', !!followAppended
      && followAppended.understanding.lines.length === 3
      && !followAppended.brief.includes('收到追加/变更指令'), followAppended ? followAppended.brief.slice(0, 50) : '未更新');
    // 完成态重新生成理解：走 refresh mock，pending 最终归位且 lines 刷新
    const regenRes = await api('POST', `/api/missions/${mission.id}/understanding/regenerate`, {});
    check('重新生成理解已受理', regenRes.status === 200 && regenRes.data.understandingPending === true);
    const regenDone = await waitValue(async () => {
      const res = await api('GET', `/api/missions/${mission.id}`);
      return res.data && res.data.understandingPending === false && res.data.understanding.lines.length === 3 ? res.data : null;
    }, 15000);
    check('重新生成理解完成并刷新 lines', !!regenDone, regenDone ? `lines=${regenDone.understanding.lines.length}` : '未完成');
    check('最终交付与产出物分开（最终交付为可打开的成果文件）', done.delivery.finalDeliverables.length === 1 && done.delivery.finalDeliverables[0].path === 'hello.txt' && done.delivery.artifacts.length > done.delivery.finalDeliverables.length && done.delivery.finalDeliverables.every((item) => !/\.(md)$/i.test(item.path)), JSON.stringify((done.delivery.finalDeliverables || []).map((item) => item.path)));
    check('完成态统计含真实文件/改动/Token 与底部结束信息（无“任务已结束”字样）', done.stats.tokens > 0 && done.stats.additions > 0 && done.statusText === '已完成' && /耗时/.test(done.endMeta) && /消耗/.test(done.endMeta), JSON.stringify(done.stats));
    const cancelledFollow = await api('POST', `/api/missions/${mission.id}/followups/cancel`, {});
    check('后续计划支持取消清空', cancelledFollow.status === 200 && Array.isArray(cancelledFollow.data.followUps) && cancelledFollow.data.followUps.length === 0);
    const work = await api('GET', `/api/missions/${mission.id}/work?subtaskId=${subtask.id}`);
    check('工作细节消息与步骤同源', Array.isArray(work.data) && work.data.length >= 3 && work.data.some((item) => item.meta && item.meta.stepKind === 'edit') && work.data.some((item) => item.content.includes('任务完成')), `work=${work.data.length}`);

    // 子沟通区：用户向岗位补充要求 → 岗位以本岗位身份回复，消息不驱动主卡片编排
    const subChatPost = await api('POST', `/api/missions/${mission.id}/subtasks/${subtask.id}/messages`, { content: '请把按钮做成绿色' });
    const subChatRows = Array.isArray(subChatPost.data) ? subChatPost.data : [];
    check('子沟通区首条为产品总监任务说明且用户消息立即上屏', subChatPost.status === 200 && subChatRows[0] && subChatRows[0].kind === 'assignment' && subChatRows[0].speaker === '产品总监'
      && subChatRows.some((item) => item.kind === 'process') && subChatRows.some((item) => item.role === 'user' && item.content === '请把按钮做成绿色'), `rows=${subChatRows.length}`);
    const subChatGet = await waitValue(async () => {
      const res = await api('GET', `/api/missions/${mission.id}/subtasks/${subtask.id}/messages`);
      const items = Array.isArray(res.data) ? res.data : [];
      return items.some((item) => item.role === 'agent' && item.speaker === '前端' && String(item.content || '').includes('按钮做成绿色')) ? items : null;
    }, 12000);
    check('子沟通区岗位异步回复且独立读取不携带主流程元信息', !!subChatGet && subChatGet[0].kind === 'assignment'
      && subChatGet.some((item) => item.speaker === '前端' && String(item.content || '').includes('按钮做成绿色'))
      && !subChatGet.some((item) => item.meta), subChatGet ? `rows=${subChatGet.length}` : '未收到岗位回复');

    // 已有主卡片后的消息同样交给总监判断：闲聊不建卡不追加；全新任务并行新建主卡片
    const ownMissions = async () => {
      const res = await api('GET', `/api/missions?projectId=${encodeURIComponent(opened.data.activeId)}`);
      return (res.data || []).filter((item) => item.discussionId === discussion.id);
    };
    const countBeforeChat = (await ownMissions()).length;
    await api('POST', `/api/discussions/${discussion.id}/messages`, { role: 'user', content: '就是随便聊聊', modelId: saved.data.id });
    const chatReply = await waitValue(async () => {
      const res = await api('GET', `/api/discussions/${discussion.id}/messages?limit=200`);
      return (res.data.items || []).find((item) => item.role === 'agent' && item.content.includes('随便聊聊吧'));
    }, 12000);
    check('已有主卡片后闲聊自然回复且不新增卡片', !!chatReply && (await ownMissions()).length === countBeforeChat, `cards=${countBeforeChat}->${(await ownMissions()).length}`);
    // 主沟通区消息重试：只重新生成该条产品总监回复文本，不重跑阶段/任务状态
    const missionBeforeRetry = (await api('GET', `/api/missions/${mission.id}`)).data;
    const retryRes = chatReply ? await api('POST', `/api/messages/${chatReply.id}/retry`, {}) : { status: 0 };
    check('主沟通区产品总监消息可重试并重写该条文本', retryRes.status === 200 && retryRes.data && retryRes.data.id === chatReply.id
      && String(retryRes.data.content).includes('重新生成后的产品总监回复'), retryRes.data ? String(retryRes.data.content).slice(0, 40) : 'none');
    const missionAfterRetry = (await api('GET', `/api/missions/${mission.id}`)).data;
    const retryRows = (await api('GET', `/api/discussions/${discussion.id}/messages?limit=200`)).data.items;
    check('消息重试不改变任务状态且原地替换不新增消息', missionAfterRetry.status === missionBeforeRetry.status
      && missionAfterRetry.subtasks.length === missionBeforeRetry.subtasks.length
      && retryRows.filter((item) => item.id === chatReply.id).length === 1
      && (await ownMissions()).length === countBeforeChat, missionAfterRetry.status);
    await api('POST', `/api/discussions/${discussion.id}/messages`, { role: 'user', content: '另开一个任务：做一个统计报表工具', modelId: saved.data.id });
    const parallelMissions = await waitValue(async () => {
      const own = await ownMissions();
      return own.length >= 2 ? own : null;
    }, 15000);
    check('已有主卡片后全新任务并行新建主卡片', !!parallelMissions && parallelMissions.some((item) => item.id !== mission.id), parallelMissions ? `cards=${parallelMissions.length}` : '未新建');
  }

  // 对话能力与闭环：闲聊实时问题先联网检索再回答；询问时间直接回答；调研类需求在聊天区说明理解；追加“直接开始”后清除旧问题并推进
  const intakeBefore = mockRequests.length;
  await api('POST', `/api/discussions/${discussion.id}/messages`, { role: 'user', content: '今天宜宾天气怎么样', modelId: saved.data.id });
  const weatherReply = await waitValue(async () => {
    const res = await api('GET', `/api/discussions/${discussion.id}/messages?limit=200`);
    return (res.data.items || []).find((item) => item.role === 'agent' && String(item.content).includes('今天宜宾多云'));
  }, 12000);
  const weatherRequests = mockRequests.slice(intakeBefore);
  check('闲聊实时问题由总监调用 web_search 并基于结果回答（不再声称无法联网）', !!weatherReply
    && weatherRequests.some((item) => (item.body.tools || []).some((tool) => tool.function.name === 'web_search'))
    && weatherRequests.some((item) => (item.body.messages || []).some((msg) => msg.role === 'tool' && String(msg.content).includes('开源搜索结果'))),
  weatherReply ? String(weatherReply.content).slice(0, 36) : '未回复');
  await api('POST', `/api/discussions/${discussion.id}/messages`, { role: 'user', content: '现在几点了呢？', modelId: saved.data.id });
  const timeReply = await waitValue(async () => {
    const res = await api('GET', `/api/discussions/${discussion.id}/messages?limit=200`);
    return (res.data.items || []).find((item) => item.role === 'agent' && String(item.content).includes('系统时间已经显示'));
  }, 12000);
  check('询问当前时间直接回复（不声称无法获取）', !!timeReply);

  const researchDiscussion = (await api('POST', '/api/discussions', { title: '调研讨论', projectId: opened.data.activeId })).data;
  await api('POST', `/api/discussions/${researchDiscussion.id}/messages`, { role: 'user', content: '调研一下魔兽争霸3这个游戏', modelId: saved.data.id });
  const researchMission = await waitValue(async () => {
    const res = await api('GET', `/api/missions?projectId=${encodeURIComponent(opened.data.activeId)}`);
    return (res.data || []).find((item) => item.discussionId === researchDiscussion.id && item.pendingQuestion && item.pendingQuestion.id === 'q-focus') || null;
  }, 20000);
  const researchUnderstandMsg = await waitValue(async () => {
    const res = await api('GET', `/api/discussions/${researchDiscussion.id}/messages?limit=200`);
    const items = res.data.items || [];
    return items.some((item) => item.role === 'agent' && String(item.content).includes('我会从网络调研魔兽争霸3')) ? items : null;
  }, 8000);
  const researchChat = researchUnderstandMsg || (await api('GET', `/api/discussions/${researchDiscussion.id}/messages?limit=200`)).data.items;
  check('调研类需求创建卡片后在聊天区说明理解与待确认问题', !!researchMission
    && researchChat.some((item) => item.role === 'agent' && String(item.content).includes('收到，我先理解一下这个调研任务'))
    && !!researchUnderstandMsg,
  researchMission ? `msgs=${researchChat.length}` : '未创建');
  if (researchMission) {
    await api('POST', `/api/discussions/${researchDiscussion.id}/messages`, { role: 'user', content: '直接开始调研，不用确认了', modelId: saved.data.id });
    const researchAdvanced = await waitValue(async () => {
      const res = await api('GET', `/api/missions/${researchMission.id}`);
      return res.data && res.data.status !== 'clarifying' ? res.data : null;
    }, 25000);
    const researchAfter = (await api('GET', `/api/missions/${researchMission.id}`)).data;
    const researchChatAfter = (await api('GET', `/api/discussions/${researchDiscussion.id}/messages?limit=200`)).data.items;
    check('追加后无需再确认时旧问题被清除并自动推进（不再卡死在需求确认）', !!researchAdvanced
      && researchAdvanced.status !== 'cancelled' && researchAdvanced.status !== 'paused'
      && researchAfter.pendingQuestion === null, researchAdvanced ? `status=${researchAdvanced.status}` : '仍停在 clarifying');
    check('追加与理解刷新后总监在主沟通区确认并说明下一步', researchChatAfter.some((item) => item.role === 'agent' && String(item.content).includes('我直接开始'))
      && researchChatAfter.some((item) => item.role === 'agent' && String(item.content).includes('我马上召集会议并开始调研')),
    `msgs=${researchChatAfter.length}`);
  }

  const urls = mockRequests.map((item) => item.url);
  check('模型请求均走 OpenAI 兼容 /chat/completions 并携带 Bearer Key', urls.length >= 7 && mockRequests.every((item) => item.url === '/v1/chat/completions' && item.headers.authorization === 'Bearer sk-mock'), `requests=${mockRequests.length}`);
  const meetingRoleRequests = mockRequests.filter((item) => (item.body.messages || []).some((msg) => msg.role === 'system' && msg.content.includes('岗位参会发言')));
  check('会议按岗位独立调用（各岗位以自己的身份与上下文发言）', meetingRoleRequests.length >= 2
    && meetingRoleRequests.some((item) => (item.body.messages || []).some((msg) => msg.role === 'user' && msg.content.includes('岗位：前端（frontend）')))
    && meetingRoleRequests.some((item) => (item.body.messages || []).some((msg) => msg.role === 'user' && msg.content.includes('岗位：设计（design）'))),
  `meetingRole=${meetingRoleRequests.length}`);
  const codingRequests = mockRequests.filter((item) => (item.body.messages || []).some((msg) => msg.role === 'system' && msg.content.includes('岗位子任务执行提示词')));
  check('岗位请求使用流式并携带工具定义（含 finish）', codingRequests.length >= 3 && codingRequests.every((item) => item.body.stream === true && Array.isArray(item.body.tools) && item.body.tools.some((tool) => tool.function.name === 'finish')), `coding=${codingRequests.length}`);
  check('岗位请求携带项目现状与需求结论上下文', codingRequests.length >= 1 && codingRequests[0].body.messages[1].content.includes('待办事项网页应用') && codingRequests[0].body.messages[1].content.includes('README.md'));
  check('岗位执行前重读用户手改后的需求计划.md', codingRequests.some((item) => (item.body.messages || []).some((msg) => msg.role === 'user' && String(msg.content || '').includes(manualPlanNote))));
  const intakeRequests = mockRequests.filter((item) => (item.body.messages || []).some((msg) => msg.role === 'system' && msg.content.includes('对话判断')));
  check('对话判断具备当前时间与联网工具（web_search/web_fetch）', intakeRequests.length >= 6
    && intakeRequests.every((item) => Array.isArray(item.body.tools)
      && item.body.tools.some((tool) => tool.function.name === 'web_search')
      && item.body.tools.some((tool) => tool.function.name === 'web_fetch'))
    && intakeRequests.every((item) => /当前时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test((item.body.messages || []).find((msg) => msg.role === 'system').content)),
  `intake=${intakeRequests.length}`);
} finally {
  child.kill();
  mockServer.close();
  await sleep(200);
}

console.log(`\n==== 汇总: pass=${passed} fail=${failed} ====`);
process.exit(failed ? 1 : 0);
