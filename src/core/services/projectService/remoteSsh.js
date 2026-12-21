// 远程主机 SSH 执行（调用系统 OpenSSH）：密钥认证走 child_process 管道，密码认证走 node-pty 伪终端
// 每条远端命令都包在「随机 token 起止标记」内回传：只取标记之间的 stdout，避免横幅/提示语污染
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');

let pty = null;
try {
  pty = require('@lydell/node-pty');
} catch {
  pty = null; // 无伪终端环境下降级：密钥认证仍可用，密码认证会明确报错
}

// Windows 的 OpenSSH 可执行文件名为 ssh.exe（node-pty 按精确文件名查找）
const sshCommand = process.platform === 'win32' ? 'ssh.exe' : 'ssh';

// POSIX 单引号转义：' → '\''
const quoteArg = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

// 拼 SSH 参数：主机指纹首次自动接受、超时、端口、可选私钥
function buildArgs(profile, { batchMode = false, tty = false } = {}) {
  const port = Number(profile.port) || 22;
  const args = ['-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=15', '-p', String(port)];
  if (tty) args.push('-tt');
  if (profile.authType === 'key' && profile.privateKeyPath) {
    args.push('-i', profile.privateKeyPath);
    if (batchMode) args.push('-o', 'BatchMode=yes');
  }
  args.push(`${profile.user}@${profile.host}`);
  return args;
}

// 远端脚本包装：起止标记行 + 退出码（标记带随机 token，避免与正文撞行）
function wrapScript(script, token) {
  return [
    'stty -echo -onlcr 2>/dev/null || true',
    `echo __SOLO_BEG_${token}__`,
    script,
    '__solo_rc=$?',
    `printf '__SOLO_END_${token}__:%s' "$__solo_rc"`,
    '',
  ].join('\n');
}

// 解析被标记包裹的输出：返回 { stdout, code }，标记缺失返回 null
function parseMarked(text, token) {
  const plain = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r\n/g, '\n').replace(/\r/g, '');
  const lines = plain.split('\n');
  const beginLine = `__SOLO_BEG_${token}__`;
  const endPrefix = `__SOLO_END_${token}__:`;
  const begin = lines.indexOf(beginLine);
  if (begin < 0) return null;
  const end = lines.findIndex((line, index) => index > begin && line.startsWith(endPrefix));
  if (end < 0) return null;
  const stdout = lines.slice(begin + 1, end).join('\n');
  const code = Number(lines[end].slice(endPrefix.length)) || 0;
  return { stdout, code };
}

// 在远端执行一段 POSIX sh 脚本：返回 Promise<{ stdout, code }>，无法连接/超时/未返回标记则 reject
function runRemoteScript(profile, script, { timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const token = crypto.randomBytes(6).toString('hex');
    const body = wrapScript(script, token);
    const hostLabel = `${profile.user}@${profile.host}`;

    const failMessage = (fallback) => {
      const error = new Error(fallback);
      error.status = 400;
      return error;
    };

    if (profile.authType === 'password' && pty) {
      // 密码认证：伪终端里等 password 提示再注入一次密码，随后喂入脚本
      let proc;
      try {
        proc = pty.spawn(sshCommand, [...buildArgs(profile), 'sh -s'], {
          name: 'xterm-256color', cols: 1000, rows: 50, env: process.env,
        });
      } catch (error) {
        reject(failMessage(`SSH 启动失败：${error.message}`));
        return;
      }
      let raw = '';
      let authSent = false;
      let finished = false;
      const timer = setTimeout(() => finish(() => reject(failMessage(`SSH 执行超时（${timeout}ms）：${hostLabel}`))), timeout);

      function finish(run) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try { proc.kill(); } catch { /* 进程已退出 */ }
        run();
      }

      const sendBody = () => {
        const text = `${body}\n`;
        let offset = 0;
        const step = () => {
          if (finished) return;
          if (offset >= text.length) return;
          proc.write(text.slice(offset, offset + 700));
          offset += 700;
          setTimeout(step, 3);
        };
        step();
      };

      proc.onData((chunk) => {
        raw += chunk;
        if (finished) return;
        if (!authSent) {
          const tail = raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
          if (/password[^\n]*:\s*$/i.test(tail.slice(-160))) {
            authSent = true;
            proc.write(`${profile.password}\r`);
            setTimeout(() => proc.write('stty -echo -onlcr 2>/dev/null\r'), 200);
            setTimeout(sendBody, 450);
          }
          return;
        }
        const parsed = parseMarked(raw, token);
        if (parsed) finish(() => resolve(parsed));
      });
      proc.onExit(() => finish(() => reject(failMessage(`SSH 会话已退出：${hostLabel}（请检查主机、账号或密码）`))));
      return;
    }

    if (profile.authType === 'password' && !pty) {
      reject(failMessage('当前环境缺少伪终端，无法使用密码认证；请改用私钥认证'));
      return;
    }

    // 密钥认证 / 免密：标准管道即可，stdin 喂脚本、stdout 取标记区间
    const child = spawn(sshCommand, [...buildArgs(profile, { batchMode: true }), 'sh -s'], { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(failMessage(`SSH 执行超时（${timeout}ms）：${hostLabel}`));
    }, timeout);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(failMessage(error.code === 'ENOENT' ? '未找到系统 ssh 命令，请安装 OpenSSH 客户端' : `SSH 启动失败：${error.message}`));
    });
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', () => {
      clearTimeout(timer);
      const parsed = parseMarked(stdout, token);
      if (!parsed) {
        reject(failMessage((stderr || stdout || 'SSH 命令未返回结果').trim().slice(0, 400)));
        return;
      }
      resolve(parsed);
    });
    child.stdin.write(`${body}\n`);
    child.stdin.end();
  });
}

// 执行远端命令：非 0 退出码转成可读错误，成功返回 stdout
async function execRemote(profile, command, options = {}) {
  const result = await runRemoteScript(profile, command, options);
  if (result.code !== 0) {
    const error = new Error((result.stdout || `远端命令失败（退出码 ${result.code}）`).trim().slice(0, 400));
    error.status = 400;
    throw error;
  }
  return result.stdout;
}

// 连接探测：回显约定字符串确认 shell 可达
async function testConnection(profile) {
  const result = await runRemoteScript(profile, 'echo solo-ok', { timeout: 12000 });
  if (result.code !== 0 || result.stdout.trim() !== 'solo-ok') {
    const error = new Error((result.stdout || '远端连通性校验失败').trim().slice(0, 300));
    error.status = 400;
    throw error;
  }
  return { ok: true };
}

module.exports = { quoteArg, buildArgs, wrapScript, parseMarked, runRemoteScript, execRemote, testConnection };
