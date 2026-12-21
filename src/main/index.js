// Electron 主进程入口：创建主窗口、拉起 core-host 子进程、接通 IPC 骨干
const { app, BrowserWindow, ipcMain } = require('electron');
const { fork } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { ipcChannels } = require('./ipcChannels');

let mainWindow;
let coreHost;
let allowClose = false; // 关闭闸：false 时拦截 close 并请渲染层弹退出确认
// core 已送达但 renderer 可能尚未加载的消息缓存，renderer 就绪后补发
const deliveredCoreMessages = new Map();

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    frame: false, // 标题栏自绘：窗口不带系统边框，留白由 renderer 绘制
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: false, // preload 需 require 本目录的通道常量表
    },
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // 标题栏关闭 / 系统关闭统一经此拦截：未确认前阻止关闭并发 quitRequested
  mainWindow.on('close', (event) => {
    if (allowClose) return;
    event.preventDefault();
    mainWindow.webContents.send(ipcChannels.quitRequested);
  });
}

function startCoreHost() {
  // inherit stdio：core 的日志直接落到主进程控制台，便于验证子进程存活
  coreHost = fork(path.join(__dirname, '..', 'core', 'index.js'), {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  });
  console.log(`[main] core-host 已拉起 pid=${coreHost.pid}`);
  coreHost.on('message', (message) => {
    deliveredCoreMessages.set(message.channel, message.payload);
    console.log(`[main] 转发 core 消息 channel=${message.channel}`);
    mainWindow.webContents.send(ipcChannels[message.channel], message.payload);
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
  ipcMain.on(ipcChannels.windowForceClose, () => {
    allowClose = true;
    mainWindow.close();
  });
}

// M1 验收辅助：SOLO_SCREENSHOT=1 时启动数秒后抓整窗截图存档并退出（仅验收用，不进常规启动路径）
function captureScreenshotIfRequested() {
  if (process.env.SOLO_SCREENSHOT !== '1') return;
  // 截图模式下把窗口置顶并聚焦：被其他窗口遮挡时 Chromium 会跳过绘制，抓到空图
  mainWindow.setAlwaysOnTop(true);
  mainWindow.focus();
  setTimeout(() => {
    mainWindow.webContents.capturePage().then((image) => {
      const png = image.toPNG();
      const size = image.getSize();
      const output = path.join(__dirname, '..', '..', 'docs', 'screenshots', 'm1-layout.png');
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, png);
      console.log(`[main] 截图已保存 ${output} 尺寸=${size.width}x${size.height} 字节=${png.length}`);
      // 补拍：点开“团队”上弹面板，验证上弹衔接（同属验收取证）
      mainWindow.webContents
        .executeJavaScript(`document.querySelector('.task-status-row .solo-statusbar-seg').click(); true`)
        .then(() =>
          setTimeout(() => {
            mainWindow.webContents.capturePage().then((popupImage) => {
              const popupPng = popupImage.toPNG();
              const popupOutput = path.join(__dirname, '..', '..', 'docs', 'screenshots', 'm1-popup.png');
              fs.writeFileSync(popupOutput, popupPng);
              console.log(`[main] 截图已保存 ${popupOutput} 字节=${popupPng.length}`);
              app.exit(0);
            });
          }, 400)
        );
    });
  }, 2500); // 按验收要求：启动后 2.5 秒抓图
}

app.whenReady().then(() => {
  createMainWindow();
  wireIpc();
  startCoreHost();
  captureScreenshotIfRequested();
});

app.on('window-all-closed', () => {
  app.quit();
});
