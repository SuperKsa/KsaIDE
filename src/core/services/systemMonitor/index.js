// 系统监控域服务：自研采样器，1 秒粒度
// CPU% = 相邻两次 os.cpus() 快照的空闲时间增量 / 总时间增量；内存 = totalmem - freemem
const os = require('node:os');

function createSystemMonitor() {
  const snapshot = (cpus) => {
    let total = 0;
    let idle = 0;
    for (const cpu of cpus) {
      const times = cpu.times;
      total += times.user + times.nice + times.sys + times.idle + times.irq;
      idle += times.idle;
    }
    return { total, idle };
  };

  let last = snapshot(os.cpus());
  let current = { cpu: 0, memUsed: 0, memTotal: os.totalmem(), ts: Date.now() };

  const tick = () => {
    const now = snapshot(os.cpus());
    const deltaTotal = now.total - last.total;
    const deltaIdle = now.idle - last.idle;
    // 首帧无差值，沿用上一次 CPU 值（下一次采样即有真值）
    const cpu = deltaTotal > 0 ? Math.round((1 - deltaIdle / deltaTotal) * 100) : current.cpu;
    last = now;
    current = { cpu, memUsed: os.totalmem() - os.freemem(), memTotal: os.totalmem(), ts: Date.now() };
  };

  tick(); // 立即出一帧内存真值，CPU 等第二次采样
  setInterval(tick, 1000);

  return {
    read(cb) {
      return cb(current);
    },
  };
}

module.exports = { createSystemMonitor };
