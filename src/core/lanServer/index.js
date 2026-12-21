// 自研局域网 HTTP 服务（node:http，不引 express）：0.0.0.0 监听
// 端口 7788 被占用则顺延 7890 → 7910；路由表在 core/routes，本文件只管 CORS、分发、响应与监听
const http = require('node:http');
const os = require('node:os');
const { createRoutes } = require('../routes');

// 选真实局域网 IPv4：跳过回环/链路本地，优先 192.168/10/172.16-31，排除代理 TUN（198.18/19）与常见虚拟网卡
function findLanIp() {
  const interfaces = os.networkInterfaces();
  const virtualName = /(flclash|clash|mihomo|meta|vethernet|wsl|hyper-v|vmware|virtualbox|vbox|docker|loopback|tap|tun|tailscale|zerotier|npcap)/i;
  const candidates = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      const ip = entry.address;
      if (ip.startsWith('169.254.') || ip.startsWith('127.')) continue;
      let score = 10;
      if (/^192\.168\./.test(ip)) score = 40;
      else if (/^10\./.test(ip)) score = 30;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score = 30;
      if (/^198\.1[89]\./.test(ip)) score -= 100; // Clash TUN 等保留网段，不是真实局域网地址
      if (virtualName.test(name)) score -= 60;
      candidates.push({ ip, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates.length ? candidates[0].ip : '127.0.0.1';
}

function startLanServer(eventBus, orchestrator, services, options = {}) {
  // 多实例并行开发时端口可能被占：7788 → 7890 → 7910 顺延；SOLO_LAN_PORT 可指定单端口（探针隔离用）
  const candidatePorts = process.env.SOLO_LAN_PORT ? [Number(process.env.SOLO_LAN_PORT)] : [7788, 7890, 7910];
  const lanIp = findLanIp();
  let currentLan = '';
  let currentLocal = '';
  let currentPort = 0;
  // 渲染层以 file:// 起页，跨源读取接口需放行
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  };
  const routes = createRoutes({
    eventBus, orchestrator, services, corsHeaders,
    getLan: () => currentLan,
    getLocal: () => currentLocal,
    getHttpPort: () => currentPort,
    describeDevice: options.describeDevice,
    discoveryPort: options.discoveryPort,
  });

  // 表驱动分发：命中路径但方法不符 → 405，全未命中 → 404；response 交给需要裸写响应的路由（SSE）
  function dispatch(method, path, query, body, response) {
    const segments = path.split('/').filter(Boolean);
    let pathMatched = false;
    for (const route of routes) {
      const routeSegments = route.path.split('/').filter(Boolean);
      if (routeSegments.length !== segments.length) continue;
      const params = {};
      let matched = true;
      for (let i = 0; i < routeSegments.length; i += 1) {
        const expected = routeSegments[i];
        if (expected.startsWith(':')) params[expected.slice(1)] = decodeURIComponent(segments[i]);
        else if (expected !== segments[i]) { matched = false; break; }
      }
      if (!matched) continue;
      pathMatched = true;
      if (route.method === method) return route.handle({ params, query, body, response });
    }
    if (pathMatched) return { code: 405, data: { error: `方法不允许: ${method}` } };
    return { code: 404, data: { error: `路由不存在: ${path}` } };
  }

  function respond(response, result) {
    // 媒体原始字节（/api/file/raw）：直接写 Content-Type/Content-Length + buffer
    if (result.raw) {
      response.writeHead(200, {
        'Content-Type': result.raw.contentType, 'Content-Length': result.raw.buffer.length, ...corsHeaders,
      });
      response.end(result.raw.buffer);
      return;
    }
    response.writeHead(result.code, { 'Content-Type': 'application/json', ...corsHeaders });
    response.end(JSON.stringify(result.data));
  }

  function readBody(request, done) {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => done(raw));
  }

  const server = http.createServer((request, response) => {
    if (request.method === 'OPTIONS') { // 跨源预检
      response.writeHead(204, corsHeaders);
      response.end();
      return;
    }
    const [path, search = ''] = request.url.split('?');
    // 手机端静态资源（/m）：绕开路由表直接按文件读取，未挂载则 404
    if (path === '/m' || path.startsWith('/m/')) {
      respond(response, options.mobileHost
        ? options.mobileHost.serve(path)
        : { code: 404, data: { error: '移动端资源未挂载' } });
      return;
    }
    readBody(request, (raw) => {
      let body = null;
      if (raw) {
        try { body = JSON.parse(raw); }
        catch { return respond(response, { code: 400, data: { error: '请求体不是合法 JSON' } }); }
      }
      let result;
      try {
        result = dispatch(request.method, path, new URLSearchParams(search), body, response);
      } catch (error) {
        // 编排层抛出的非法迁移(409)/实体缺失(404)在此翻译成 HTTP 响应，原因原样带出
        respond(response, { code: error.status || 500, data: { error: error.message } });
        return;
      }
      // 路由结果允许是 Promise（远程项目文件/git/SSH 操作）：异步错误同样翻译成 HTTP 响应
      Promise.resolve(result).then(
        (resolved) => {
          if (resolved.stream) { // SSE 路由已接管响应，不再走 JSON 应答
            resolved.stream();
            return;
          }
          respond(response, resolved);
        },
        (error) => respond(response, { code: error.status || 500, data: { error: error.message } })
      );
    });
  });

  function tryListen(index) {
    const port = candidatePorts[index];
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE' && index + 1 < candidatePorts.length) {
        tryListen(index + 1);
        return;
      }
      throw error;
    });
    server.listen(port, '0.0.0.0', () => {
      currentPort = port;
      currentLan = `http://${lanIp}:${port}`;
      // 本机回环地址：Electron renderer 自身请求走 127.0.0.1，避免系统代理/虚拟网卡（Clash TUN 等）劫持
      currentLocal = `http://127.0.0.1:${port}`;
      // 经事件总线广播，core 入口订阅后向 main 上报 coreReady
      eventBus.publish('lanListening', { lan: currentLan, local: currentLocal, port });
      console.log(`[core] lanServer 监听 http://0.0.0.0:${port} → ${currentLan}（本机 ${currentLocal}）`);
    });
  }

  tryListen(0);
  return server;
}

module.exports = { startLanServer };
