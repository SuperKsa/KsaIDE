// 手机端静态资源托管：把 src/mobile 以 /m 前缀挂到 lanServer
// 不装 APK 也能用（手机浏览器打开 http://<桌面IP>:7788/m）；APK 内 assets 与本目录同源
const fs = require('node:fs');
const path = require('node:path');

const mobileRoot = path.resolve(__dirname, '..', '..', 'mobile');

// 扩展名 → Content-Type（手机端只使用这几类资源）
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function createMobileHost() {
  // 路径归一：/m、/m/ → index.html；其余按相对路径取文件，越界一律拒绝
  function serve(pathname) {
    const relative = pathname.replace(/^\/m\/?/, '') || 'index.html';
    const filePath = path.resolve(mobileRoot, relative);
    if (!filePath.startsWith(mobileRoot + path.sep) && filePath !== mobileRoot) {
      return { code: 404, data: { error: `资源不存在: ${pathname}` } };
    }
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return { code: 404, data: { error: `资源不存在: ${pathname}` } };
    }
    return {
      code: 200,
      raw: {
        contentType: contentTypes[path.extname(filePath)] || 'application/octet-stream',
        buffer: fs.readFileSync(filePath),
      },
    };
  }

  return { serve, root: mobileRoot };
}

module.exports = { createMobileHost };
