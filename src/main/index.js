// Electron 主进程入口（electron-vite main 入口）：创建主窗口、拉起 core-host 子进程、接通 IPC 骨干
import { app, BrowserWindow, ipcMain, dialog, Menu } from 'electron';
import { fork } from 'node:child_process';
import path from 'node:path';
import { ipcChannels } from '../shared/ipcChannels.mjs';
import { captureScreenshotIfRequested } from './screenshot.js';

// 工程根：开发态 out/main → 工程根；打包态 resources/app/out/main → resources/app
const appRoot = path.resolve(__dirname, '..', '..');

let mainWindow;
let coreHost;
let allowClose = false; // 关闭闸：false 时拦截 close 并请渲染层弹退出确认
// core 已送达但 renderer 可能尚未加载的消息缓存，renderer 就绪后补发
const deliveredCoreMessages = new Map();

// 渲染层只访问本机/局域网 core：禁用 Chromium 系统代理，避免 Clash TUN 等代理把本地请求劫持成空响应
app.commandLine.appendSwitch('no-proxy-server');

// 开发者模式：SOLO_DEVTOOLS=1 或命令行 --devtools 时自动打开 DevTools，并把渲染层 console 转发到主进程终端
const devMode = process.env.SOLO_DEVTOOLS === '1' || process.argv.includes('--devtools');
if (process.env.SOLO_REMOTE_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', String(process.env.SOLO_REMOTE_DEBUG_PORT));
}
if (devMode) console.log('[main] 开发者模式已开启（DevTools + renderer console 转发）');

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    frame: false, // 标题栏自绘：窗口不带系统边框，留白由 renderer 绘制
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      sandbox: false, // preload 需 require 本目录的通道常量表与 electron 模块
    },
  });
  // 开发态走 electron-vite 的 renderer dev server（HMR），打包/预览态读构建产物
  if (process.env.ELECTRON_RENDERER_URL) mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  else mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  if (devMode) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
    mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
      const text = String(message || '');
      if (text.includes('Electron Security Warning')) return;
      console.log(`[renderer:${level}] ${text} (${sourceId || 'unknown'}:${line || 0})`);
    });
    mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
      console.log(`[renderer] 加载失败 code=${code} ${description} url=${url}`);
    });
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      console.log(`[renderer] 渲染进程异常退出 reason=${details.reason} exitCode=${details.exitCode}`);
    });
  }
  // 标题栏关闭 / 系统关闭统一经此拦截：未确认前阻止关闭并发 quitRequested
  mainWindow.on('close', (event) => {
    if (allowClose) return;
    event.preventDefault();
    // 结构化关闭请求：渲染层可用它做未保存确认（旧 quitRequested 保持不变，弹层逻辑不动）
    mainWindow.webContents.send(ipcChannels.appBeforeClose, { reason: 'close' });
    mainWindow.webContents.send(ipcChannels.quitRequested);
  });
}

function startCoreHost() {
  // 后端 core 是独立 Node 进程（不参与前端打包）：直接以源码入口 fork，保持前后端进程级隔离
  coreHost = fork(path.join(appRoot, 'src', 'core', 'index.js'), {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  });
  console.log(`[main] core-host 已拉起 pid=${coreHost.pid}`);
  coreHost.on('message', (message) => {
    deliveredCoreMessages.set(message.channel, message.payload);
    console.log(`[main] 转发 core 消息 channel=${message.channel}`);
    mainWindow.webContents.send(ipcChannels[message.channel], message.payload);
  });
  // 内核退出（崩溃/被杀）：只通知渲染层显示错误与重试，不自动重拉、不关窗口
  coreHost.on('exit', (code, signal) => {
    console.log(`[main] core-host 已退出 code=${code} signal=${signal}`);
    deliveredCoreMessages.clear();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(ipcChannels.coreExited, { code, signal });
  });
}

// 系统文件对话框（渲染层经 invoke 调用）：目录单选 / 文件多选
function wireDialogIpc() {
  ipcMain.handle(ipcChannels.pickFolder, async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '打开文件夹', properties: ['openDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle(ipcChannels.pickFiles, async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: '选择文件', properties: ['openFile', 'multiSelections'],
    });
    return result.canceled ? [] : result.filePaths;
  });
}

function wireIpc() {
  // renderer 声明就绪：补发它加载前已到达的 core 消息，消除启动竞态
  ipcMain.on(ipcChannels.rendererReady, () => {
    for (const [channel, payload] of deliveredCoreMessages) {
      mainWindow.webContents.send(ipcChannels[channel], payload);
    }
  });
  // 标题栏窗口控制三通道
  ipcMain.on(ipcChannels.windowMinimize, () => mainWindow.minimize());
  ipcMain.on(ipcChannels.windowMaximize, () => {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.on(ipcChannels.windowClose, () => mainWindow.close());
  // 放行关闭：windowForceClose（旧渲染层）与 appCloseConfirmed（新握手）落到同一动作
  const allowWindowClose = () => {
    allowClose = true;
    mainWindow.close();
  };
  ipcMain.on(ipcChannels.windowForceClose, allowWindowClose);
  ipcMain.on(ipcChannels.appCloseConfirmed, allowWindowClose);
  // 取消关闭：保持拦截态，等下一次关闭请求（allowClose 维持 false）
  ipcMain.on(ipcChannels.appCloseCanceled, () => {
    console.log('[main] 渲染层取消关闭');
  });
}

// 单实例：第二个实例只把已有窗口唤到前台后退出，避免两个 core 同时写同一 data 目录
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    // 桌面产品不需要默认菜单：去掉英文菜单栏，同时消除 Ctrl+R 重载（会丢未保存内容）与 DevTools 快捷键
    Menu.setApplicationMenu(null);
    createMainWindow();
    wireIpc();
    wireDialogIpc();
    startCoreHost();
    captureScreenshotIfRequested(mainWindow);
  });
}

app.on('window-all-closed', () => {
  app.quit();
});
