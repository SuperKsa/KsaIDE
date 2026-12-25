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
// 预置上一进程异常退出留下的 running 假态：验证 core 启动收口（会话→stopped、主卡片→paused 保留断点）
fs.writeFileSync(path.join(dataDir, 'store.json'), JSON.stringify({
  meta: {},
  tasks: [{ id: 'task-stale-boot', title: '残留运行任务', status: 'running', createdAt: 1, updatedAt: 1 }],
  sessions: [{ id: 'session-stale-boot', taskId: 'task-stale-boot', status: 'running', goal: '残留运行会话', model: 'default', sandbox: 'local', createdAt: 1 }],
  missions: [{
    id: 'mission-stale-boot', projectId: appRoot, discussionId: 'discussion-stale-boot',
    title: '残留运行主卡片', intent: 'generic', status: 'running', pending: true, understandingPending: true,
    brief: '残留', understanding: { label: '总监理解', lines: ['残留'] },
    clarify: { index: 0, questions: [] }, commandLog: [], roles: [],
    subtasks: [{ id: 'sub-stale-boot', role: 'frontend', roleLabel: '前端', badge: '前端-1', title: '残留子任务', detail: '', status: 'running', steps: [] }],
    documents: [], followUps: [], files: [], stats: { fileCount: 0, files: 0, additions: 0, deletions: 0, durationMs: 0, tokens: 0 },
    createdAt: 1, updatedAt: 1, anchorTs: 1,
  }, {
    id: 'mission-planning-boot', projectId: appRoot, discussionId: 'discussion-planning-boot',
    title: '残留待确认安排', intent: 'generic', status: 'planning', pending: false, understandingPending: false,
    brief: '待确认', understanding: { label: '总监理解', lines: ['待确认'] },
    clarify: { index: 0, questions: [] }, commandLog: [], roles: [], subtasks: [],
    plan: { title: '工作安排', overview: '', items: [{ id: 'pi-1', title: '计划项一', detail: '细节', role: 'frontend', roleLabel: '前端', dependsOn: [] }] },
    planDrafts: [{ draftId: 'draft-1', role: 'frontend', roleLabel: '前端', badge: '前端-1', title: '计划项一', detail: '细节', steps: [] }],
    documents: [], followUps: [], files: [], stats: { fileCount: 0, files: 0, additions: 0, deletions: 0, durationMs: 0, tokens: 0 },
    createdAt: 1, updatedAt: 1, anchorTs: 1,
  }],
  discussions: [], messages: [], models: [], agents: [], subtasks: [], approvals: [], artifacts: [], submeetings: [],
}));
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
  // 项目：旧配置迁移为本地项目（已移除 Trae 数据库读取与自动激活）
  const projects = await api('GET', '/api/projects');
  if (typeof projects.data === 'string' || !projects.data || !projects.data.openIds) {
    console.log('DEBUG /api/projects:', JSON.stringify(projects).slice(0, 600));
    throw new Error(`/api/projects 响应异常: ${JSON.stringify(projects).slice(0, 300)}`);
  }
  const activeId = projects.data.activeId;
  const openIds = projects.data.openIds;
  check('项目列表含迁移项目（旧 project.json → 本地项目）', openIds.some((id) => path.resolve(id).toLowerCase() === path.resolve(appRoot).toLowerCase()), JSON.stringify(openIds));
  check('激活项目为迁移项目', path.resolve(activeId) === path.resolve(appRoot), String(activeId));
  check('项目实体不含 password 字段', projects.data.projects.every((item) => !('password' in item) && !('privateKeyPath' in item)));

  // 旧任务编排双轨已清理：/api/tasks、/api/sessions 等旧接口必须下线，不再与主卡片体系并行
  const legacySessions = await api('GET', '/api/sessions');
  const legacyTasks = await api('GET', '/api/tasks');
  check('旧任务编排接口已下线（/api/tasks、/api/sessions 返回 404）', legacySessions.status === 404 && legacyTasks.status === 404, `${legacyTasks.status}/${legacySessions.status}`);
  const bootMissions = await api('GET', `/api/missions?projectId=${encodeURIComponent(activeId)}`);
  const staleMission = (bootMissions.data || []).find((item) => item.id === 'mission-stale-boot');
  check('启动收口：残留 running 主卡片转 paused 并保留子任务断点', !!staleMission
    && staleMission.status === 'paused'
    && staleMission.pending === false
    && staleMission.understandingPending === false
    && staleMission.subtasks[0] && staleMission.subtasks[0].status === 'paused',
  staleMission ? `${staleMission.status}/${staleMission.subtasks[0] && staleMission.subtasks[0].status}` : 'missing');
  const bootPlanning = (bootMissions.data || []).find((item) => item.id === 'mission-planning-boot');
  check('启动收口：待确认安排（planning）不被误改且计划保留', !!bootPlanning
    && bootPlanning.status === 'planning'
    && bootPlanning.plan && bootPlanning.plan.items[0] && bootPlanning.plan.items[0].id === 'pi-1',
  bootPlanning ? `${bootPlanning.status}/${bootPlanning.plan && bootPlanning.plan.items.length}` : 'missing');

  const own = await api('GET', `/api/discussions?projectId=${encodeURIComponent(activeId)}`);
  check('激活项目下有默认讨论可用', own.status === 200 && own.data.length >= 1, `count=${(own.data || []).length}`);
  const traeRoute = await api('GET', '/api/trae-session');
  check('Trae 读取接口已移除（404）', traeRoute.status === 404, `status=${traeRoute.status}`);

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
  const outline = await api('GET', `/api/file/outline?path=${encodeURIComponent(path.join(appRoot, 'src', 'renderer', 'views', 'EditorPane.vue'))}`);
  check('大纲接口（Vue SFC 组件脚本可提取符号）', outline.status === 200 && outline.data.items.length > 0, `items=${outline.data.items.length}`);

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
    // 会议收口后进入“工作安排待确认”（planning），不再自动开工
    const planned = await waitValue(async () => {
      const res = await api('GET', `/api/missions/${missionId}`);
      return res.data && res.data.status === 'planning' && res.data.plan && res.data.plan.items.length ? res.data : null;
    }, 30000);
    check('会议后生成工作安排并停在待确认态', !!planned, planned ? `items=${planned.plan.items.length}` : '未进入 planning');
    if (planned) {
      check('工作安排为 items 结构且含岗位/依赖字段', planned.plan.title === '工作安排'
        && planned.plan.items.every((it) => it.id && it.title && it.roleLabel && Array.isArray(it.dependsOn)),
      JSON.stringify(planned.plan.items.map((it) => `${it.roleLabel}:${it.title}`)));
      const badSelf = await api('PUT', `/api/missions/${missionId}/plan`, {
        items: planned.plan.items.map((it, index) => (index === 0 ? { ...it, dependsOn: [it.id] } : it)),
      });
      check('计划项自依赖被拒绝（400）', badSelf.status === 400, badSelf.data && badSelf.data.error);
      const missingDep = await api('PUT', `/api/missions/${missionId}/plan`, {
        items: planned.plan.items.map((it, index) => (index === 0 ? { ...it, dependsOn: ['pi-not-exist'] } : it)),
      });
      check('计划项缺失依赖被拒绝（400）', missingDep.status === 400, missingDep.data && missingDep.data.error);
      if (planned.plan.items.length >= 2) {
        const cycleItems = planned.plan.items.map((it, index) => (
          index === 0 ? { ...it, dependsOn: [planned.plan.items[1].id] }
            : index === 1 ? { ...it, dependsOn: [planned.plan.items[0].id] } : { ...it, dependsOn: [] }
        ));
        const cycle = await api('PUT', `/api/missions/${missionId}/plan`, { items: cycleItems });
        check('计划项循环依赖被拒绝（400）', cycle.status === 400, cycle.data && cycle.data.error);
      }
      const badPlanItems = await api('PUT', `/api/missions/${missionId}/plan`, { items: 'oops' });
      check('计划项 items 非数组被拒绝（400）', badPlanItems.status === 400, badPlanItems.data && badPlanItems.data.error);
      const reordered = planned.plan.items.slice().reverse().map((it) => ({ ...it, dependsOn: [] }));
      // 构造一条真实依赖链：第二项必须等第一项完成
      if (reordered.length >= 2) reordered[1].dependsOn = [reordered[0].id];
      const savePlan = await api('PUT', `/api/missions/${missionId}/plan`, { overview: '探针调整后的概述', items: reordered });
      check('工作安排可重排/设置依赖并持久化', savePlan.status === 200
        && savePlan.data.plan.items[0].id === reordered[0].id
        && savePlan.data.plan.items[1].dependsOn[0] === reordered[0].id
        && savePlan.data.plan.overview === '探针调整后的概述');
      const saveUnderstanding = await api('PUT', `/api/missions/${missionId}/understanding`, { text: '探针编辑后的理解第一行\n探针编辑后的理解第二行' });
      check('理解复述可编辑保存并回读', saveUnderstanding.status === 200
        && saveUnderstanding.data.understanding.lines.length === 2
        && saveUnderstanding.data.brief.includes('探针编辑后的理解第一行'));
      const emptyUnderstanding = await api('PUT', `/api/missions/${missionId}/understanding`, { text: '   ' });
      check('空理解内容被拒绝（400）', emptyUnderstanding.status === 400);
      const longUnderstanding = await api('PUT', `/api/missions/${missionId}/understanding`, { text: '长'.repeat(501) });
      check('单行理解超过 500 字被拒绝（400）', longUnderstanding.status === 400);
      const manyLines = await api('PUT', `/api/missions/${missionId}/understanding`, { lines: Array.from({ length: 11 }, (_, i) => `第 ${i + 1} 行`) });
      check('理解超过 10 行被拒绝（400）', manyLines.status === 400);
      const tenLines = await api('PUT', `/api/missions/${missionId}/understanding`, { lines: Array.from({ length: 10 }, (_, i) => `理解第 ${i + 1} 行`) });
      check('10 行理解可保存且视图完整回显', tenLines.status === 200 && tenLines.data.understanding.lines.length === 10);
      const regenNoModel = await api('POST', `/api/missions/${missionId}/understanding/regenerate`, {});
      check('无模型时重新生成理解返回 409 且不毁数据', regenNoModel.status === 409);
      const pausePlan = await api('POST', `/api/missions/${missionId}/pause`, {});
      check('待确认安排可暂停并记录 pausedFrom', pausePlan.status === 200
        && pausePlan.data.status === 'paused' && pausePlan.data.pausedFrom === 'planning');
      const resumePlan = await api('POST', `/api/missions/${missionId}/resume`, {});
      check('待确认安排断点继续还原且计划不丢', resumePlan.status === 200
        && resumePlan.data.status === 'planning'
        && resumePlan.data.plan.items.length === reordered.length
        && resumePlan.data.plan.items[1].dependsOn[0] === reordered[0].id
        && resumePlan.data.subtasks.length === 0);
      const confirmed = await api('POST', `/api/missions/${missionId}/plan/confirm`, {});
      check('确认工作安排后进入执行并物化子任务', confirmed.status === 200
        && confirmed.data.status === 'running'
        && confirmed.data.subtasks.length === reordered.length
        && confirmed.data.subtasks.every((sub) => sub.planItemId && Array.isArray(sub.dependsOnSubIds)));
      // 依赖调度运行时证据：前置 running 期间，依赖项必须保持 pending
      const earlyRun = await waitValue(async () => {
        const res = await api('GET', `/api/missions/${missionId}`);
        return res.data && res.data.subtasks.some((sub) => sub.status === 'running') ? res.data : null;
      }, 8000);
      if (earlyRun && reordered.length >= 2) {
        const parentSub = earlyRun.subtasks.find((sub) => sub.planItemId === reordered[0].id);
        const childSub = earlyRun.subtasks.find((sub) => sub.planItemId === reordered[1].id);
        check('前置任务执行中时依赖项保持待开始', !!parentSub && parentSub.status === 'running'
          && !!childSub && childSub.status === 'pending',
        `parent=${parentSub && parentSub.status} child=${childSub && childSub.status}`);
      } else {
        check('前置任务执行中时依赖项保持待开始', false, '未观察到 running 子任务或计划项不足');
      }
      const editAfterConfirm = await api('PUT', `/api/missions/${missionId}/plan`, { items: reordered });
      check('执行后计划结构冻结（PUT 409）', editAfterConfirm.status === 409);
    }
    const done = await waitValue(async () => {
      const res = await api('GET', `/api/missions/${missionId}`);
      return res.data && res.data.status === 'completed' ? res.data : null;
    }, 45000);
    check('确认后经岗位执行完成', !!done, done ? `status=${done.status}` : '45s 未完成');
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
      // 后续启动建议：suggested 初态 → 排序/补充持久化 → 启动走同一消息编排
      check('完成态生成后续启动建议（suggested）', Array.isArray(done.followUps) && done.followUps.length >= 1
        && done.followUps.every((item) => item.status === 'suggested'), JSON.stringify(done.followUps));
      const firstFollow = done.followUps[0];
      const missingFollows = await api('PUT', `/api/missions/${missionId}/followups`, {});
      check('后续建议缺 items 被拒绝（400）', missingFollows.status === 400, missingFollows.data && missingFollows.data.error);
      const badFollows = await api('PUT', `/api/missions/${missionId}/followups`, { items: 'oops' });
      check('后续建议 items 非数组被拒绝（400）', badFollows.status === 400, badFollows.data && badFollows.data.error);
      const saveFollows = await api('PUT', `/api/missions/${missionId}/followups`, {
        items: [...done.followUps.slice(1), { id: firstFollow.id, text: firstFollow.text, status: 'suggested' }, { text: '探针补充建议' }],
      });
      check('后续建议可排序/补充并持久化', saveFollows.status === 200
        && saveFollows.data.followUps.length === done.followUps.length + 1
        && saveFollows.data.followUps[saveFollows.data.followUps.length - 1].text === '探针补充建议');
      const startFollow = await api('POST', `/api/missions/${missionId}/followups/${firstFollow.id}/start`, {});
      check('启动建议返回 started 态', startFollow.status === 200
        && startFollow.data.followUps.find((item) => item.id === firstFollow.id).status === 'started');
      const followMessages = await api('GET', `/api/discussions/${missionDiscussionId}/messages?limit=200`);
      const followMessageRows = followMessages.data && followMessages.data.items;
      check('启动建议以用户消息进入同一沟通区', Array.isArray(followMessageRows)
        && followMessageRows.some((item) => item.role === 'user' && item.content === firstFollow.text),
      `n=${Array.isArray(followMessageRows) ? followMessageRows.length : '?'}`);
      const startFollowAgain = await api('POST', `/api/missions/${missionId}/followups/${firstFollow.id}/start`, {});
      const followRowsAgain = (await api('GET', `/api/discussions/${missionDiscussionId}/messages?limit=200`)).data.items;
      const sameTextCount = (followRowsAgain || []).filter((item) => item.role === 'user' && item.content === firstFollow.text).length;
      check('重复启动同一建议幂等（不重发用户消息）', startFollowAgain.status === 200
        && startFollowAgain.data.followUps.find((item) => item.id === firstFollow.id).status === 'started'
        && sameTextCount === 1, `userMsgs=${sameTextCount}`);
      const startMissing = await api('POST', `/api/missions/${missionId}/followups/fp-not-exist/start`, {});
      check('启动不存在建议返回 404', startMissing.status === 404);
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

  // —— 发送框【停止】语义：clarifying 主卡片 pause → paused（断点态）→ resume 恢复澄清与问题包 ——
  const pauseDisc = await api('POST', '/api/discussions', { title: '暂停探针', projectId: opened.data.activeId });
  await api('POST', `/api/discussions/${pauseDisc.data.id}/messages`, { role: 'user', content: '做个记事本小工具' });
  const pauseMissionRow = await waitValue(async () => {
    const res = await api('GET', `/api/missions?projectId=${encodeURIComponent(opened.data.activeId)}`);
    return (res.data || []).find((item) => item.discussionId === pauseDisc.data.id) || null;
  }, 8000);
  check('暂停探针：规则内核建卡并进入澄清', !!pauseMissionRow && pauseMissionRow.status === 'clarifying' && pauseMissionRow.clarify.questions.length >= 3,
    pauseMissionRow && pauseMissionRow.status);
  if (pauseMissionRow) {
    const pausedRes = await api('POST', `/api/missions/${pauseMissionRow.id}/pause`, {});
    check('手动停止：主卡片进入 paused 并记录 pausedFrom', pausedRes.status === 200
      && pausedRes.data.status === 'paused' && pausedRes.data.pausedFrom === 'clarifying', pausedRes.data.status);
    const resumedRes = await api('POST', `/api/missions/${pauseMissionRow.id}/resume`, {});
    check('断点继续：无在执行子任务时恢复澄清态且问题包仍在', resumedRes.status === 200
      && resumedRes.data.status === 'clarifying' && resumedRes.data.clarify.questions.length >= 3, resumedRes.data.status);
  }

  // —— 对话准入：闲聊不建卡；明确需求（模型不可达时回退规则）才建卡 ——
  const gateModel = await api('POST', '/api/models', { provider: 'custom', baseUrl: 'http://127.0.0.1:1/v1', apiKey: '', model: 'gate-test-model' });
  await api('POST', `/api/models/${gateModel.data.id}/select`, {});
  const gateDisc = await api('POST', '/api/discussions', { title: '模型门禁探针', projectId: opened.data.activeId });
  await api('POST', `/api/discussions/${gateDisc.data.id}/messages`, { role: 'user', content: '你好呀，今天天气真不错' });
  const gateReply = await waitValue(async () => {
    const res = await api('GET', `/api/discussions/${gateDisc.data.id}/messages?limit=50`);
    const rows = res.data && res.data.items;
    return Array.isArray(rows) ? rows.find((item) => item.role === 'agent' && item.meta && item.meta.kind === 'intakeReply') : null;
  }, 12000);
  const gateCardAfterChat = await waitValue(async () => {
    const res = await api('GET', `/api/missions?projectId=${encodeURIComponent(opened.data.activeId)}`);
    return (res.data || []).find((item) => item.discussionId === gateDisc.data.id) || null;
  }, 800);
  check('闲聊消息不创建主卡片并由总监自然回应', !!gateReply && !gateCardAfterChat, gateReply ? gateReply.content.slice(0, 40) : '无回复');
  await api('POST', `/api/discussions/${gateDisc.data.id}/messages`, { role: 'user', content: '帮我做一个贪吃蛇网页小游戏' });
  const gateMissionRow = await waitValue(async () => {
    const res = await api('GET', `/api/missions?projectId=${encodeURIComponent(opened.data.activeId)}`);
    return (res.data || []).find((item) => item.discussionId === gateDisc.data.id) || null;
  }, 15000);
  check('明确任务消息仍创建主卡片（模型失败时规则兜底）', !!gateMissionRow && gateMissionRow.modelId === gateModel.data.id,
    gateMissionRow ? `modelId=${gateMissionRow.modelId}` : '未建卡');
  if (gateMissionRow) await api('POST', `/api/missions/${gateMissionRow.id}/cancel`, {}).catch(() => {});
  await api('POST', `/api/models/${gateModel.data.id}/delete`, {});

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
