// core-host 进程入口：装配事件总线、JSON 存储、任务编排、域服务与 lanServer
const { createEventBus } = require('./eventBus');
const { createJsonStore } = require('./jsonStore');
const { createTaskOrchestrator } = require('./taskOrchestrator');
const { createDiscussionHub } = require('./services/discussionHub');
const { createTraeSessionService } = require('./services/traeSessionService');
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
const orchestrator = createTaskOrchestrator({ store, eventBus });
const discussionHub = createDiscussionHub({ store, eventBus });
// 本次 Trae 会话数据文件加载（session_memory jsonl → 讨论消息），启动即同步一次
const traeSessionService = createTraeSessionService({ discussionHub });

// 域服务（M5）：多 Agent 并行运行时 / 审批中心 / 产出物登记（产出物与编排同走一份 store）
const agentRuntime = createAgentRuntime({ eventBus, orchestrator });
const approvalHub = createApprovalHub({ eventBus, store }); // store 注入：审批与 auto 开关持久化（M5 拍板）
const artifactStore = createArtifactStore({ store, eventBus });

// 域服务（M3）：全部经内核装配处接入，模块间不互引
const fileService = createFileService({ eventBus });
const outlineService = createOutlineService();
const gitService = createGitService({ root: fileService.rootPath() });
const terminalHost = createTerminalHost({ eventBus, defaultCwd: fileService.rootPath() });
const systemMonitor = createSystemMonitor();

let lanAddress = '';
// 只有 fork 出来的 core 才有 IPC 通道；单独 node 起 core（白盒验收）时无 main 可转，直接跳过
const sendToMain = (payload) => { if (process.send) process.send(payload); };

// 状态事件经现有 IPC 骨干转发给 renderer：main 按 ipcChannels 表查键名，当前 core→renderer
// 只有 coreReady 一条管道，事件统一封在该管道下发；payload.event 标事件名，
// 附带 lan 是为了维持 coreReady 通道契约（main 按 channel 缓存补发，事件可能顶替 coreReady 被补发）
const stateEvents = ['taskCreated', 'taskUpdated', 'sessionStateChanged', 'subtaskAdvanced',
  'discussionCreated', 'messageSent', 'messageWithdrawn', 'submeetingConvened', 'submeetingConcluded', 'submeetingUpdated',
  // M5：并行执行 / 审批 / 产出物（M5-ui 经同一下发口渲染团队·审批·产出物 TAB）
  'agentStarted', 'agentProgress', 'agentFinished', 'agentStep',
  'approvalRequested', 'approvalDecided', 'approvalAutoApproved', 'artifactRegistered', 'fileSnapshotRecorded'];
for (const eventName of stateEvents) {
  eventBus.subscribe(eventName, (data) => {
    sendToMain({ channel: 'coreReady', payload: { event: eventName, data, lan: lanAddress } });
  });
}

// 会话状态活动条目迁入讨论室（M2ui 本地占位按计划迁移）：落默认讨论的消息流
eventBus.subscribe('sessionStateChanged', (session) => {
  discussionHub.logSessionActivity(session, () => {});
});
// 精修：agent 步骤完成即落默认讨论消息（步骤持久化，左列活动流回读展示）
eventBus.subscribe('agentStep', (step) => {
  if (step.status === 'done') discussionHub.logAgentStep(step, () => {});
});

// channel 名须与 main 的 ipcChannels 键名一致，main 据此查表转发给 renderer
eventBus.subscribe('lanListening', (lan) => {
  lanAddress = lan;
  sendToMain({ channel: 'coreReady', payload: { lan, pid: process.pid } });
  console.log(`[core] coreReady lan=${lan} pid=${process.pid}`);
});

// 首启种子：预置 1 条演示任务（2 个子任务 + 1 个 running session），供 UI 并行联调；
// seeded 标记已落盘，重启不再灌入。种子先于监听执行，保证 main 缓存里最后一条 coreReady 仍是监听地址
// 讨论室种子先跑：会话活动条目要落默认讨论，种子任务的 sessionStateChanged 才有落点
discussionHub.seed(() => {
  orchestrator.seedDemo(() => {
    traeSessionService.sync((result) => {
      console.log(`[core] traeSession 数据文件 ${result.skipped ? '已是最新' : '已加载'} turns=${result.turns} files=${(result.files || []).length}`);
      startLanServer(eventBus, orchestrator, {
        fileService, outlineService, gitService, terminalHost, systemMonitor, discussionHub,
        agentRuntime, approvalHub, artifactStore, traeSessionService,
      });
    });
  });
});
