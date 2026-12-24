// electron-vite 配置（第 9 轮前后端分层迁移）
// 分层：
//   main    Electron 壳层（窗口/生命周期/IPC，只负责把渲染层与后端接起来）
//   preload 最小桥接 API（contextBridge 暴露 soloBridge）
//   renderer 前端 ESM 模块 + Vite 打包（样式、xterm、界面代码全部走 ESM import）
//   core    后端仍是独立 Node 进程（src/core/index.js，CommonJS，不参与 electron-vite 打包），
//           由 main 通过 fork 启动，渲染层只经 REST + SSE 访问，保持进程级前后端分离
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const resolve = (p) => path.resolve(__dirname, p);

// Monaco AMD 分发（min/vs）：开发期用中间件托管，构建期拷入 out/renderer/monaco-vs
// 自研 20 行静态插件，不引入额外依赖
function monacoVendorPlugin() {
  const monacoSrc = resolve('node_modules/monaco-editor/min/vs');
  const mimeByExt = {
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.ttf': 'font/ttf',
    '.svg': 'image/svg+xml',
  };
  let servingDev = false;
  return {
    name: 'solo-monaco-vendor',
    configureServer(server) {
      servingDev = true;
      server.middlewares.use('/monaco-vs', (req, res, next) => {
        const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
        const file = path.resolve(monacoSrc, `.${urlPath}`);
        if (!file.startsWith(monacoSrc)) return next();
        if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return next();
        res.setHeader('Content-Type', mimeByExt[path.extname(file)] || 'application/octet-stream');
        fs.createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      if (servingDev) return; // 开发服务关闭不拷贝产物
      const outDir = resolve('out/renderer/monaco-vs');
      fs.mkdirSync(path.dirname(outDir), { recursive: true });
      fs.cpSync(monacoSrc, outDir, { recursive: true });
    },
  };
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: resolve('out/main'),
      rollupOptions: { input: resolve('src/main/index.js') },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: resolve('out/preload'),
      rollupOptions: { input: resolve('src/preload/index.js') },
    },
  },
  renderer: {
    root: resolve('src/renderer'),
    base: './',
    plugins: [vue(), monacoVendorPlugin()],
    resolve: {
      alias: { '@': resolve('src/renderer') },
    },
    build: {
      outDir: resolve('out/renderer'),
      rollupOptions: { input: resolve('src/renderer/index.html') },
    },
  },
});
