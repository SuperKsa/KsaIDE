// 终端域服务：终端池（id 自增、标题 终端1/2/3…），每终端一个 shell 进程；终端归属当前项目
// 本地优先 node-pty（conpty 真终端），预编译加载失败则降级 child_process 管道；远程项目经系统 ssh 拉起交互会话
// 输出广播给订阅者（lanServer 的 SSE 流挂进来）；创建/关闭经 eventBus 广播
const { spawn: spawnPipe } = require('node:child_process');
const remoteSsh = require('../projectService/remoteSsh');

let pty = null;
try {
  pty = require('@lydell/node-pty');
} catch (error) {
  pty = null; // Electron ABI 预编译加载失败 → 走管道降级路径（见交接文档）
}

function createTerminalHost({ eventBus, defaultCwd }) {
  const terminals = new Map(); // id → 终端会话对象
  let seq = 0;
  let currentProject = null; // 由 core 装配处随项目切换注入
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

  // shell 拉不起来（缺 powershell/ssh、PATH 异常）：只把该终端收口为 failed 并回显原因
  // 终端留在池里让用户看到失败态并可关闭；不允许异常冒泡打死整个 core
  const failTerminal = (term, error) => {
    if (!terminals.has(term.id)) return;
    const text = `\r\n[终端启动失败] ${error.message}\r\n`;
    term.buffer = (term.buffer + text).slice(-replayLimit);
    term.status = 'failed';
    publish(term, { type: 'output', data: text });
    publish(term, { type: 'exit', status: 'failed' });
  };

  // 远程项目：ssh 交互会话；密码认证在伪终端里等 password 提示注入一次，登录后自动 cd 到项目根
  const spawnRemoteShell = (term, profile) => {
    term.cwd = `${profile.user}@${profile.host}:${profile.root}`;
    const sshCommand = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
    const args = remoteSsh.buildArgs(profile, { batchMode: profile.authType !== 'password', tty: true });
    const needsPassword = profile.authType === 'password';
    let passwordSent = !needsPassword;
    let enteredRoot = false;

    const handleOutput = (chunk) => {
      const plain = chunk.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
      if (!passwordSent && /password[^\n]*:\s*$/i.test(plain)) {
        passwordSent = true;
        term.push(`${profile.password}\r`);
      } else if (passwordSent && !enteredRoot && /[$#] $/.test(plain)) {
        enteredRoot = true;
        term.push(`cd ${remoteSsh.quoteArg(profile.root)}\r`);
      }
      term.buffer = (term.buffer + chunk).slice(-replayLimit);
      publish(term, { type: 'output', data: chunk });
    };

    if (pty) {
      let proc;
      try {
        proc = pty.spawn(sshCommand, args, { name: 'xterm-256color', cols: 100, rows: 30, env: process.env });
      } catch (error) {
        failTerminal(term, error);
        return;
      }
      proc.onData(handleOutput);
      proc.onExit(({ exitCode }) => finish(term, exitCode === 0 ? 'exited' : 'failed'));
      term.push = (data) => proc.write(data);
      term.resize = (cols, rows) => proc.resize(cols, rows);
      term.stop = () => proc.kill();
      return;
    }
    const child = spawnPipe(sshCommand, args, { env: process.env, windowsHide: true });
    child.on('error', (error) => failTerminal(term, error));
    child.stdout.on('data', (chunk) => handleOutput(chunk.toString()));
    child.stderr.on('data', (chunk) => handleOutput(chunk.toString()));
    child.on('exit', (code) => finish(term, code === 0 ? 'exited' : 'failed'));
    term.push = (data) => child.stdin.write(data);
    term.resize = () => {};
    term.stop = () => child.kill();
  };

  const spawnShell = (term) => {
    if (term.remoteProfile) {
      spawnRemoteShell(term, term.remoteProfile);
      return;
    }
    const cwd = term.cwd || defaultCwd;
    if (pty) {
      let ptyProcess;
      try {
        ptyProcess = pty.spawn('powershell.exe', ['-NoLogo'], {
          name: 'xterm-256color',
          cols: 100,
          rows: 30,
          cwd,
          env: process.env,
        });
      } catch (error) {
        failTerminal(term, error);
        return;
      }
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
    const child = spawnPipe('powershell.exe', ['-NoLogo'], { cwd, env: process.env, windowsHide: true });
    child.on('error', (error) => failTerminal(term, error));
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

  const projectSnapshot = (term) => ({ id: term.id, title: term.title, cwd: term.cwd, status: term.status, projectId: term.projectId });

  return {
    // 项目切换：后续新建终端归属新项目
    setProject(project) {
      currentProject = project || null;
    },

    create(cwd, cb, projectId) {
      seq += 1;
      const project = currentProject;
      const term = {
        id: `t${seq}`,
        title: `终端${seq}`,
        cwd: cwd || (project ? project.root : defaultCwd) || '',
        projectId: projectId || (project ? project.id : 'default'),
        remoteProfile: project && project.kind === 'remote' ? project : null,
        status: 'running',
        subscribers: new Set(),
        buffer: '',
        // 默认空实现：spawn 失败时终端仍可被列出 / 关闭（不会被误调未定义方法）
        push: () => {},
        resize: () => {},
        stop: () => {},
      };
      terminals.set(term.id, term); // 先入池，spawn 期间的失败收口才能命中该终端
      spawnShell(term);
      const payload = projectSnapshot(term);
      eventBus.publish('terminalCreated', payload);
      return cb(payload);
    },

    // projectId 传 null/缺省返回全部（兼容旧探针）；传值则只返回该项目终端
    list(projectId, cb) {
      if (typeof projectId === 'function') { cb = projectId; projectId = null; }
      const rows = [...terminals.values()].filter((term) => !projectId || term.projectId === projectId).map(projectSnapshot);
      return cb(rows);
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
      // 已失败/已结束的终端：回放完即收口，避免订阅端挂着一条永远不结束的流
      if (term.status !== 'running') handler({ type: 'exit', status: term.status });
      return () => term.subscribers.delete(handler);
    },
  };
}

module.exports = { createTerminalHost };
