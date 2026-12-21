// git 域服务：包一层 git CLI（execFileSync 同步回传，与 jsonStore 的同步回调约定一致）
// 首次调用做仓库就绪：solo-studio 不是仓库就 git init + 一次初始提交（身份写仓库本地配置，不碰用户全局）
const { execFileSync } = require('node:child_process');
const path = require('node:path');

function createGitService({ root }) {
  let prepared = false;

  const run = (args) => {
    try {
      return execFileSync('git', args, {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'], // git 的 CRLF 等告警留在管道里，不污染 core 日志
      });
    } catch (error) {
      const wrapped = new Error((error.stderr || error.message || '').trim() || 'git 执行失败');
      wrapped.status = error.code === 'ENOENT' ? 500 : 400; // 机器没装 git=500，命令被 git 拒绝=400
      throw wrapped;
    }
  };

  // 就绪探测只跑一次：在父仓库内但不在 solo-studio 自己的仓库里时，仍独立 init（项目根即仓库根）
  const ensureRepo = () => {
    if (prepared) return;
    prepared = true;
    let top = '';
    try {
      top = run(['rev-parse', '--show-toplevel']).trim();
    } catch {
      top = ''; // 非仓库时 rev-parse 必然失败——这是能力探测，不是错误
    }
    if (top && path.resolve(top) === path.resolve(root)) return;
    run(['init']);
    run(['config', 'user.name', 'SoloStudio']);
    run(['config', 'user.email', 'solo@studio.local']);
    run(['add', '-A']);
    try {
      run(['commit', '-m', 'chore: 初始提交']);
    } catch {
      // 全部被 ignore 时无内容可提交，仓库已就绪即可
    }
  };

  return {
    // 工作区状态：分支名 + 每个文件的 porcelain 状态码
    status(cb) {
      ensureRepo();
      const files = run(['status', '--porcelain'])
        .split('\n')
        .filter(Boolean)
        .map((line) => ({ code: line.slice(0, 2).trim(), path: line.slice(3) }));
      const branch = run(['branch', '--show-current']).trim() || 'HEAD';
      return cb({ branch, files });
    },

    // 单文件差异：已暂存 + 未暂存两段拼接（新文件无 diff，面板显示为空）
    diff(file, cb) {
      ensureRepo();
      const staged = run(['diff', '--cached', '--', file]);
      const unstaged = run(['diff', '--', file]);
      return cb({ path: file, text: `${staged}${unstaged}`.trimEnd() });
    },

    log(limit, cb) {
      ensureRepo();
      const out = run(['log', `-n${limit}`, '--pretty=format:%h|%an|%ad|%s', '--date=format:%Y-%m-%d %H:%M']);
      return cb(
        out
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const [hash, author, date, ...rest] = line.split('|');
            return { hash, author, date, subject: rest.join('|') };
          })
      );
    },

    commit(msg, cb) {
      ensureRepo();
      const out = run(['commit', '-m', msg]);
      return cb({ ok: true, output: out.trim() });
    },

    branch(cb) {
      ensureRepo();
      const current = run(['branch', '--show-current']).trim();
      const branches = run(['branch', '--format=%(refname:short)'])
        .split('\n')
        .filter(Boolean);
      return cb({ current, branches });
    },
  };
}

module.exports = { createGitService };
