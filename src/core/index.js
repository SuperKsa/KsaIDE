// core-host 进程入口：装配事件总线、JSON 存储、任务编排、域服务与 lanServer
const { createEventBus } = require('./eventBus');
const { createJsonStore } = require('./jsonStore');
const { createTaskOrchestrator } = require('./taskOrchestrator');
const { createFileService } = require('./services/fileService');
const { createGitService } = require('./services/gitService');
const { createTerminalHost } = require('./services/terminalHost');
const { createSystemMonitor } = require('./services/systemMonitor');
const { startLanServer } = require('./lanServer');

const eventBus = createEventBus();
const orchestrator = createTaskOrchestrator({ store: createJsonStore(), eventBus });

// 域服务（M3）：全部经内核装配处接入，模块间不互引
const fileService = createFileService();
const gitService = createGitService({ root: fileService.rootPath() });
const terminalHost = createTerminalHost({ eventBus, defaultCwd: fileService.rootPath() });
const systemMonitor = createSystemMonitor();

let lanAddress = '';
// 只有 fork 出来的 core 才有 IPC 通道；单独 node 起 core（白盒验收）时无 main 可转，直接跳过
const sendToMain = (payload) => { if (process.send) process.send(payload); };

// 状态事件经现有 IPC 骨干转发给 renderer：main 按 ipcChannels 表查键名，当前 core→renderer
// 只有 coreReady 一条管道，事件统一封在该管道下发；payload.event 标事件名，
// 附带 lan 是为了维持 coreReady 通道契约（main 按 channel 缓存补发，事件可能顶替 coreReady 被补发）
const stateEvents = ['taskCreated', 'taskUpdated', 'sessionStateChanged', 'subtaskAdvanced'];
for (const eventName of stateEvents) {
  eventBus.subscribe(eventName, (data) => {
    sendToMain({ channel: 'coreReady', payload: { event: eventName, data, lan: lanAddress } });
  });
}

// channel 名须与 main 的 ipcChannels 键名一致，main 据此查表转发给 renderer
eventBus.subscribe('lanListening', (lan) => {
  lanAddress = lan;
  sendToMain({ channel: 'coreReady', payload: { lan, pid: process.pid } });
  console.log(`[core] coreReady lan=${lan} pid=${process.pid}`);
});

// 首启种子：预置 1 条演示任务（2 个子任务 + 1 个 running session），供 UI 并行联调；
// seeded 标记已落盘，重启不再灌入。种子先于监听执行，保证 main 缓存里最后一条 coreReady 仍是监听地址
orchestrator.seedDemo(() => {
  startLanServer(eventBus, orchestrator, { fileService, gitService, terminalHost, systemMonitor });
});
