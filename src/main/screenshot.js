// 验收截图辅助：SOLO_SCREENSHOT=1 时启动后抓整窗截图与上弹面板截图并退出（不进常规启动路径）
const path = require('node:path');
const fs = require('node:fs');
const { app } = require('electron');

function captureScreenshotIfRequested(mainWindow) {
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

module.exports = { captureScreenshotIfRequested };
