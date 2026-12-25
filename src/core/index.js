// core-host 进程入口：装配事件总线、JSON 存储、项目域、主卡片编排与域服务、lanServer
const { createEventBus } = require('./eventBus');
const { createJsonStore } = require('./jsonStore');
const { createProjectService } = require('./services/projectService');
const { createDiscussionHub } = require('./services/discussionHub');
const { createMissionHub } = require('./services/missionHub');
const { createModelService } = require('./services/modelService');
const { createSkillConfig } = require('./services/skillConfig');
const { createLlmClient } = require('./services/llmClient');
const { createToolHost } = require('./services/toolHost');
const { createCodingEngine } = require('./services/codingEngine');
const { createApprovalHub } = require('./services/approvalHub');
const { createArtifactStore } = require('./services/artifactStore');
const { createFileService } = require('./services/fileService');
const { createProjectSkillService } = require('./services/projectSkill');
const { createOutlineService } = require('./services/outlineService');
const { createGitService } = require('./services/gitService');
const { createTerminalHost } = require('./services/terminalHost');
const { createSystemMonitor } = require('./services/systemMonitor');
const { startLanServer } = require('./lanServer');

const eventBus = createEventBus();
// 编排与讨论室共用同一仓储：集合惰性建仓，各服务互不接触对方文件
const store = createJsonStore();
// 项目域先建：讨论/文件/git/终端都跟随当前激活项目
const projectService = createProjectService({ eventBus });
const discussionHub = createDiscussionHub({ store, eventBus, getActiveProjectId: () => projectService.activeId() });

// 域服务：全部经内核装配处接入，模块间不互引
const fileService = createFileService({ eventBus });
// 项目级动态岗位 Skill：.ksaIDE/Skill/岗位 与 通用，供引擎、工具与前端岗位菜单共用
const projectSkill = createProjectSkillService({ fileService });
// AI 配置与模型接入：IdeSkill 配置 → 模型适配器 → 工具宿主 → 编程引擎 → 主卡片编排
const skillConfig = createSkillConfig();
const modelService = createModelService({ store, eventBus });
console.log(`[whitebox][core] IdeSkill 配置加载完成 version=${skillConfig.manifest.version} agents=${skillConfig.agents.length} skills=${skillConfig.skills.length} tools=${skillConfig.tools.length} protocol=${skillConfig.protocol}`);
const llmClient = createLlmClient({ skillConfig });
const outlineService = createOutlineService({ fileService });
const gitService = createGitService({ root: fileService.rootPath() });
const terminalHost = createTerminalHost({ eventBus, defaultCwd: fileService.rootPath() });
// 审批中心先建：工具宿主的写文件/命令动作在自动模式下会经 AI 审核后决定放行或询问
const approvalHub = createApprovalHub({ eventBus, store });
const toolHost = createToolHost({ fileService, gitService, skillConfig, projectSkill, approvalHub });
const engine = createCodingEngine({ skillConfig, llmClient, toolHost, modelService, fileService, eventBus, projectSkill });
// 自动模式高风险动作的 AI 审核器：使用当前默认模型按 toolAudit 提示词快速判定
approvalHub.setAuditor(async ({ kind, payload }) => {
  const model = engine.resolveModel(null);
  if (!model) return 'ask';
  const project = fileService.project ? fileService.project() : null;
  const result = await engine.chatOnce({
    modelConfig: model,
    system: skillConfig.prompt('toolAudit'),
    context: [
      `动作类型：${kind}`,
      `动作说明：${(payload && payload.title) || ''}`,
      `动作详情：${JSON.stringify({
        path: payload && payload.path,
        command: payload && payload.command,
        cwd: payload && payload.cwd,
        summary: payload && payload.summary,
      })}`,
      `项目根目录：${project && project.root ? project.root : '（未打开项目）'}`,
    ].join('\n'),
    temperature: 0,
    maxTokens: 1200,
    stream: false,
  });
  const text = String(result.content || '');
  if (/拒绝|deny/i.test(text)) return 'deny';
  if (/允许|allow/i.test(text)) return 'allow';
  return 'ask';
});
// 主卡片编排层：注入讨论室（消息/会议落库）、文件服务（文档落真实文件）与 AI 编程引擎
const missionHub = createMissionHub({ store, eventBus, discussionHub, fileService, engine });
const systemMonitor = createSystemMonitor();
const artifactStore = createArtifactStore({ store, eventBus });

let lanAddress = '';
let localAddress = '';
// 只有 fork 出来的 core 才有 IPC 通道；单独 node 起 core（白盒验收）时无 main 可转，直接跳过
const sendToMain = (payload) => { if (process.send) process.send(payload); };

// 状态事件经现有 IPC 骨干转发给 renderer：payload.event 标事件名，附带 lan/local 维持 coreReady 通道契约
const stateEvents = ['discussionCreated', 'messageSent', 'messageUpdated', 'messageWithdrawn', 'submeetingConvened', 'submeetingConcluded', 'submeetingUpdated',
  'missionCreated', 'missionUpdated', 'missionStream',
  'approvalRequested', 'approvalDecided', 'approvalAutoApproved', 'artifactRegistered', 'fileSnapshotRecorded',
  'projectChanged', 'modelChanged'];
for (const eventName of stateEvents) {
  eventBus.subscribe(eventName, (data) => {
    sendToMain({ channel: 'coreReady', payload: { event: eventName, data, lan: lanAddress, local: localAddress } });
  });
}

// 用户消息驱动主卡片编排：对话判断/理解澄清/会议/工作安排/岗位并行/追加变更（missionHub 内部按消息类型去重）
eventBus.subscribe('messageSent', (message) => {
  missionHub.handleMessage(message);
});

// 项目切换：文件 / git / 终端服务跟随新项目根，并保证该项目有默认讨论
const applyProject = (project) => {
  fileService.setProject(project);
  gitService.setProject(project);
  terminalHost.setProject(project);
};
projectService.onActivate((project) => {
  applyProject(project);
  if (project) discussionHub.ensureProjectDiscussion(project.id, () => {});
});

// channel 名须与 main 的 ipcChannels 键名一致，main 据此查表转发给 renderer
eventBus.subscribe('lanListening', (info) => {
  lanAddress = info.lan;
  localAddress = info.local;
  sendToMain({ channel: 'coreReady', payload: { lan: lanAddress, local: localAddress, pid: process.pid } });
  console.log(`[core] coreReady lan=${lanAddress} local=${localAddress} pid=${process.pid}`);
});

// 启动顺序：项目初始化 + 存量讨论归位 → 残留运行态收口 → 起 lanServer（首屏尽快可用）
projectService.initialize();
applyProject(projectService.active());
const defaultProjectId = projectService.defaultProjectId();
store.query('discussions', null, (rows) => {
  rows.filter((item) => !item.projectId && defaultProjectId).forEach((item) => {
    store.update('discussions', item.id, { projectId: defaultProjectId }, () => {});
  });
});
// 上次进程异常退出留下的 running/pending 假态统一收口（主卡片→paused 保留断点）
missionHub.reconcileOnBoot();

// 首启不预置任何演示业务数据：无项目时项目域为空，界面走空态引导；有项目时只保证默认讨论
discussionHub.ensureProjectDiscussion(projectService.activeId(), () => {
  startLanServer(eventBus, {
    fileService, outlineService, gitService, terminalHost, systemMonitor, discussionHub, missionHub,
    approvalHub, artifactStore, modelService, projectService, skillConfig, projectSkill,
  });
});
