// UDP 局域网发现（固定端口 7789，自研 dgram，不引第三方库）
// - 手机端广播 probe → 本服务单播回 device（一包带齐 host/port/项目，拿到即可直连）
// - 每 3s 向广播地址公告 announce：供只监听不探测的原生端被动发现
// - 端口固定不顺延：被占用则每 2s 重试（顺延即破坏「固定端口自动发现」语义）
const dgram = require('node:dgram');
const os = require('node:os');

function directedBroadcast(address, netmask) {
  const toInt = (ip) => ip.split('.').reduce((acc, part) => (acc << 8) + Number(part), 0) >>> 0;
  const broadcast = (toInt(address) | (~toInt(netmask) >>> 0)) >>> 0;
  return [24, 16, 8, 0].map((shift) => (broadcast >>> shift) & 255).join('.');
}

// 广播目标：受限广播 + 每块真实网卡的定向广播（跳过回环/虚拟网卡，避免打到 Clash 等 TUN）
function broadcastTargets() {
  const virtualName = /(flclash|clash|mihomo|meta|vethernet|wsl|hyper-v|vmware|virtualbox|vbox|docker|loopback|tap|tun|tailscale|zerotier)/i;
  const targets = ['255.255.255.255'];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    if (virtualName.test(name)) continue;
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal || !entry.netmask) continue;
      targets.push(directedBroadcast(entry.address, entry.netmask));
    }
  }
  return [...new Set(targets)];
}

function createLanBeacon({ describe, getLanHost, getHttpPort }) {
  const port = Number(process.env.SOLO_DISCOVERY_PORT) || 7789;
  const announceMs = 3000;
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let timer = null;

  const payload = (kind) => JSON.stringify({
    solo: kind,
    v: 1,
    ...describe(),
    host: getLanHost(),
    port: getHttpPort(),
    ts: Date.now(),
  });

  function announce() {
    const packet = Buffer.from(payload('announce'));
    for (const target of broadcastTargets()) {
      socket.send(packet, port, target, () => {});
    }
  }

  function start() {
    socket.on('error', (error) => {
      // 端口被占（含上一实例未退干净）：保持固定端口，2s 后重试
      console.log(`[core] 发现服务 ${port} 绑定失败：${error.message}，2s 后重试`);
      setTimeout(() => { try { socket.bind(port, '0.0.0.0'); } catch { /* 重试中 */ } }, 2000);
    });
    socket.on('message', (buffer, rinfo) => {
      let request = null;
      try { request = JSON.parse(buffer.toString()); } catch { return; } // 非本协议报文直接忽略
      if (request.solo !== 'probe') return;
      socket.send(Buffer.from(payload('device')), rinfo.port, rinfo.address, () => {});
    });
    socket.bind(port, '0.0.0.0', () => {
      socket.setBroadcast(true);
      console.log(`[core] 发现服务监听 udp://0.0.0.0:${port}（probe/announce）`);
      announce();
      timer = setInterval(announce, announceMs);
    });
  }

  function stop() {
    if (timer) clearInterval(timer);
    socket.close();
  }

  return { start, stop, port };
}

module.exports = { createLanBeacon };
