// core-host 进程入口：装配事件总线、JSON 存储、项目域、任务编排、域服务与 lanServer
const fs = require('node:fs');
const { createEventBus } = require('./eventBus');
const { createJsonStore } = require('./jsonStore');
const { createProjectService } = require('./services/projectService');
const { createTaskOrchestrator } = require('./taskOrchestrator');
const { createDiscussionHub } = require('./services/discussionHub');
const { createMissionHub } = require('./services/missionHub');
const { createTraeDatabase } = require('./services/traeDatabase');
const { createTraeSessionService } = require('./services/traeSessionService');
const { createModelService } = require('./services/modelService');
const { createAgentRuntime } = require('./services/agentRuntime');
const { createApprovalHub } = require('./services/approvalHub');
const { createArtifactStore } = require('./services/artifactStore');
const { createFileService } = require('./services/fileService');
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
const orchestrator = createTaskOrchestrator({ store, eventBus });
const discussionHub = createDiscussionHub({ store, eventBus, getActiveProjectId: () => projectService.activeId() });

// 域服务：全部经内核装配处接入，模块间不互引
const fileService = createFileService({ eventBus });
// 主卡片编排层：注入讨论室（消息/会议落库）与文件服务（会议/交付文档落真实文件）
const missionHub = createMissionHub({ store, eventBus, discussionHub, fileService });
const outlineService = createOutlineService({ fileService });
const gitService = createGitService({ root: fileService.rootPath() });
const terminalHost = createTerminalHost({ eventBus, defaultCwd: fileService.rootPath() });
const systemMonitor = createSystemMonitor();
const agentRuntime = createAgentRuntime({ eventBus, orchestrator });
const approvalHub = createApprovalHub({ eventBus, store });
const artifactStore = createArtifactStore({ store, eventBus });
const modelService = createModelService({ store, eventBus });

// Trae 原始数据库直读（密钥在 traeDatabase/traeKey.js）→ 会话消息同步到讨论室
const traeDatabase = createTraeDatabase();
const traeSessionService = createTraeSessionService({ discussionHub, traeDatabase });

let lanAddress = '';
let localAddress = '';
// 只有 fork 出来的 core 才有 IPC 通道；单独 node 起 core（白盒验收）时无 main 可转，直接跳过
const sendToMain = (payload) => { if (process.send) process.send(payload); };

// 状态事件经现有 IPC 骨干转发给 renderer：payload.event 标事件名，附带 lan/local 维持 coreReady 通道契约
const stateEvents = ['taskCreated', 'taskUpdated', 'sessionStateChanged', 'subtaskAdvanced',
  'discussionCreated', 'messageSent', 'messageWithdrawn', 'submeetingConvened', 'submeetingConcluded', 'submeetingUpdated',
  'missionCreated', 'missionUpdated',
  'agentStarted', 'agentProgress', 'agentFinished', 'agentStep',
  'approvalRequested', 'approvalDecided', 'approvalAutoApproved', 'artifactRegistered', 'fileSnapshotRecorded',
  'projectChanged', 'modelChanged'];
for (const eventName of stateEvents) {
  eventBus.subscribe(eventName, (data) => {
    sendToMain({ channel: 'coreReady', payload: { event: eventName, data, lan: lanAddress, local: localAddress } });
  });
}

// 用户消息驱动主卡片编排：需求澄清/会议/岗位并行/追加变更（missionHub 内部按消息类型去重）
eventBus.subscribe('messageSent', (message) => {
  missionHub.handleMessage(message);
});
// 会话状态活动条目迁入讨论室：落当前项目的默认讨论消息流
eventBus.subscribe('sessionStateChanged', (session) => {
  discussionHub.logSessionActivity(session, () => {});
});
// agent 步骤完成即落讨论消息（步骤持久化，左列活动流回读展示）
eventBus.subscribe('agentStep', (step) => {
  if (step.status === 'done') discussionHub.logAgentStep(step, () => {});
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

// 启动顺序：项目初始化 + 存量讨论迁移 → 立即起 lanServer（首屏尽快可用）→ 稍后加载 Trae 原始库并同步会话
projectService.initialize();
applyProject(projectService.active());
const defaultProjectId = projectService.defaultProjectId();
store.query('discussions', null, (rows) => {
  rows.filter((item) => !item.projectId && defaultProjectId).forEach((item) => {
    store.update('discussions', item.id, { projectId: defaultProjectId }, () => {});
  });
});

// Trae 原始库加载：延后到 lanServer 启动之后，避免读库/重建会话阻塞首屏
const loadTraeSession = () => {
  let traeProjectId = projectService.activeId();
  let traeReady = false;
  try {
    const info = traeSessionService.database.readFromDb();
    traeReady = true;
    if (info.projectRoot && fs.existsSync(info.projectRoot)) {
      const project = projectService.ensureLocal(info.projectRoot, { activate: true });
      applyProject(project);
      traeProjectId = project.id;
    }
  } catch (error) {
    console.log(`[core] Trae 数据库暂不可读：${error.message}`);
  }
  const finish = (result) => {
    console.log(`[core] traeSession 数据库${result.skipped ? '无变化' : '已加载'} records=${result.records || 0} turns=${result.turns || 0} files=${(result.files || []).length}`);
  };
  if (traeReady) traeSessionService.sync({ projectId: traeProjectId }, finish);
  else finish({ skipped: true, records: 0, turns: 0, files: [] });
};

// 首启不预置任何演示业务数据：无项目时项目域为空，界面走空态引导；有项目时只保证默认讨论
discussionHub.ensureProjectDiscussion(projectService.activeId(), () => {
  startLanServer(eventBus, orchestrator, {
    fileService, outlineService, gitService, terminalHost, systemMonitor, discussionHub, missionHub,
    agentRuntime, approvalHub, artifactStore, traeSessionService, modelService, projectService,
  });
  setTimeout(loadTraeSession, 150);
});
