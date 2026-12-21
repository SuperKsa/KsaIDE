// 渲染层预载：只暴露两个公共出入函数，不把 ipcRenderer 本体交给页面
const { contextBridge, ipcRenderer } = require('electron');
const { ipcChannels } = require('./ipcChannels');

contextBridge.exposeInMainWorld('soloBridge', {
  // 订阅 core 经 main 转发来的事件（回调式）
  onCoreEvent: (handler) => {
    ipcRenderer.on(ipcChannels.coreReady, (_event, payload) => handler(payload));
  },
  // 向 main 上报渲染层就绪，触发缓存消息补发
  notifyRendererReady: () => {
    ipcRenderer.send(ipcChannels.rendererReady);
  },
  // 窗口控制三通道：标题栏按钮经此调用，preload 不暴露 ipcRenderer 本体
  windowMinimize: () => {
    ipcRenderer.send(ipcChannels.windowMinimize);
  },
  windowMaximize: () => {
    ipcRenderer.send(ipcChannels.windowMaximize);
  },
  windowClose: () => {
    ipcRenderer.send(ipcChannels.windowClose);
  },
  // 主进程拦截关闭后请求渲染层弹退出确认
  onQuitRequested: (handler) => {
    ipcRenderer.on(ipcChannels.quitRequested, () => handler());
  },
  // 退出确认通过后强制关闭（主进程放行 close）
  windowForceClose: () => {
    ipcRenderer.send(ipcChannels.windowForceClose);
  },
});
