// 终端域服务：终端池（id 自增、标题 终端1/2/3…），每终端一个 shell 进程
// 优先 node-pty（conpty 真终端），预编译加载失败则降级 child_process 管道（基础命令可用，TUI 不保证）
// 输出广播给订阅者（lanServer 的 SSE 流挂进来）；创建/关闭经 eventBus 广播
const { spawn: spawnPipe } = require('node:child_process');

let pty = null;
try {
  pty = require('@lydell/node-pty');
} catch (error) {
  pty = null; // Electron ABI 预编译加载失败 → 走管道降级路径（见交接文档）
}

function createTerminalHost({ eventBus, defaultCwd }) {
  const terminals = new Map(); // id → 终端会话对象
  let seq = 0;
  const replayLimit = 64 * 1024; // 每终端留最近 64KB 输出，晚订阅者先回放（提示符不丢）

  const publish = (term, event) => {
    for (const handler of term.subscribers) handler(event);
  };

  // 终态收口：出池 + 广播 exit 给订阅者 + eventBus 广播关闭
  const finish = (term, status) => {
    if (!terminals.has(term.id)) return; // 显式 close 与进程 onExit 可能先后各到一次
    terminals.delete(term.id);
    term.status = status;
    publish(term, { type: 'exit', status });
    eventBus.publish('terminalClosed', { id: term.id });
  };

  const spawnShell = (term) => {
    if (pty) {
      const ptyProcess = pty.spawn('powershell.exe', ['-NoLogo'], {
        name: 'xterm-256color',
        cols: 100,
        rows: 30,
        cwd: term.cwd,
        env: process.env,
      });
      ptyProcess.onData((chunk) => {
        term.buffer = (term.buffer + chunk).slice(-replayLimit);
        publish(term, { type: 'output', data: chunk });
      });
      ptyProcess.onExit(({ exitCode }) => finish(term, exitCode === 0 ? 'exited' : 'failed'));
      term.push = (data) => ptyProcess.write(data);
      term.resize = (cols, rows) => ptyProcess.resize(cols, rows);
      term.stop = () => ptyProcess.kill();
      return;
    }
    // 降级：管道模式，stdin/stdout 直连（resize 无效——没有 TTY，全屏 TUI 不保证可用）
    const child = spawnPipe('powershell.exe', ['-NoLogo'], { cwd: term.cwd, env: process.env, windowsHide: true });
    const forward = (chunk) => {
      const text = chunk.toString();
      term.buffer = (term.buffer + text).slice(-replayLimit);
      publish(term, { type: 'output', data: text });
    };
    child.stdout.on('data', forward);
    child.stderr.on('data', forward);
    child.on('exit', (code) => finish(term, code === 0 ? 'exited' : 'failed'));
    term.push = (data) => child.stdin.write(data);
    term.resize = () => {};
    term.stop = () => child.kill();
  };

  return {
    create(cwd, cb) {
      seq += 1;
      const term = {
        id: `t${seq}`,
        title: `终端${seq}`,
        cwd: cwd || defaultCwd,
        status: 'running',
        subscribers: new Set(),
        buffer: '',
      };
      spawnShell(term);
      terminals.set(term.id, term);
      eventBus.publish('terminalCreated', { id: term.id, title: term.title, cwd: term.cwd });
      return cb({ id: term.id, title: term.title, cwd: term.cwd, status: term.status });
    },

    list(cb) {
      return cb([...terminals.values()].map(({ id, title, cwd, status }) => ({ id, title, cwd, status })));
    },

    input(id, data, cb) {
      const term = terminals.get(id);
      if (!term) {
        const error = new Error(`终端不存在: ${id}`);
        error.status = 404;
        throw error;
      }
      term.push(data);
      return cb({ id, bytes: data.length });
    },

    resize(id, cols, rows, cb) {
      const term = terminals.get(id);
      if (!term) {
        const error = new Error(`终端不存在: ${id}`);
        error.status = 404;
        throw error;
      }
      term.resize(cols, rows);
      return cb({ id, cols, rows });
    },

    close(id, cb) {
      const term = terminals.get(id);
      if (!term) {
        const error = new Error(`终端不存在: ${id}`);
        error.status = 404;
        throw error;
      }
      term.stop();
      finish(term, 'closed');
      return cb({ id, status: 'closed' });
    },

    // 输出流订阅：先回放缓冲再收实时输出；返回退订函数（SSE 断开即调用）
    subscribe(id, handler) {
      const term = terminals.get(id);
      if (!term) {
        const error = new Error(`终端不存在: ${id}`);
        error.status = 404;
        throw error;
      }
      term.subscribers.add(handler);
      if (term.buffer) handler({ type: 'output', data: term.buffer });
      return () => term.subscribers.delete(handler);
    },
  };
}

module.exports = { createTerminalHost };
