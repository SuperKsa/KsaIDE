// 渲染层预载（electron-vite preload 入口）：暴露最小公共出入口，不把 ipcRenderer 本体交给页面
import { contextBridge, ipcRenderer, clipboard, shell, webFrame } from 'electron';
import { ipcChannels } from '../shared/ipcChannels.mjs';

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
  // 关闭前确认握手：main 拦截 close → onAppBeforeClose；渲染层用 confirm/cancel 回执
  onAppBeforeClose: (handler) => {
    ipcRenderer.on(ipcChannels.appBeforeClose, (_event, payload) => handler(payload));
  },
  confirmAppClose: () => {
    ipcRenderer.send(ipcChannels.appCloseConfirmed);
  },
  cancelAppClose: () => {
    ipcRenderer.send(ipcChannels.appCloseCanceled);
  },
  // 内核退出通知（崩溃/被杀）：渲染层据此显示错误态与重试入口
  onCoreExited: (handler) => {
    ipcRenderer.on(ipcChannels.coreExited, (_event, payload) => handler(payload));
  },
  // 系统文件对话框（目录单选 / 文件多选）
  pickFolder: () => ipcRenderer.invoke(ipcChannels.pickFolder),
  pickFiles: () => ipcRenderer.invoke(ipcChannels.pickFiles),
  // 剪贴板、资源管理器定位、系统浏览器与整界面缩放（preload 内 electron 模块直接完成）
  clipboardRead: () => clipboard.readText(),
  clipboardWrite: (text) => clipboard.writeText(String(text)),
  showItemInFolder: (target) => shell.showItemInFolder(target),
  openExternal: (url) => shell.openExternal(url),
  setZoomFactor: (factor) => webFrame.setZoomFactor(factor),
  getZoomFactor: () => webFrame.getZoomFactor(),
});
