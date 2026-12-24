// 验收截图辅助：SOLO_SCREENSHOT=1 时启动后抓整窗截图并退出（不进常规启动路径）
import path from 'node:path';
import fs from 'node:fs';
import { app } from 'electron';

function captureScreenshotIfRequested(mainWindow) {
  if (process.env.SOLO_SCREENSHOT !== '1') return;
  // 截图模式下把窗口置顶并聚焦：被其他窗口遮挡时 Chromium 会跳过绘制，抓到空图
  mainWindow.setAlwaysOnTop(true);
  mainWindow.focus();
  setTimeout(() => {
    mainWindow.webContents.capturePage().then((image) => {
      const png = image.toPNG();
      const size = image.getSize();
      // 开发态 out/main → 工程根；打包态 resources/app/out/main → resources/app
      const output = path.join(path.resolve(__dirname, '..', '..'), 'docs', 'screenshots', 'm1-layout.png');
      fs.mkdirSync(path.dirname(output), { recursive: true });
      fs.writeFileSync(output, png);
      console.log(`[main] 截图已保存 ${output} 尺寸=${size.width}x${size.height} 字节=${png.length}`);
      app.exit(0);
    });
  }, 2500); // 按验收要求：启动后 2.5 秒抓图
}

export { captureScreenshotIfRequested };
