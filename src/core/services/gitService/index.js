// git 域服务：跟随当前激活项目（本地走 execFileSync，远程走 SSH 执行远端 git）
// 本地首次调用做仓库就绪：不是仓库就 git init + 一次初始提交（身份写仓库本地配置，不碰用户全局）
// 远程不做自动初始化：非仓库直接返回 400 可读错误（前端显示未连接/提示）
const { execFileSync } = require('node:child_process');
const remoteSsh = require('../projectService/remoteSsh');

function createGitService({ root: initialRoot }) {
  let project = { kind: 'local', root: initialRoot };
  let prepared = false; // 本地仓库就绪只跑一次（切换项目时重置）

  const fail = (message, status) => {
    const error = new Error(message);
    error.status = status || 400;
    return error;
  };

  // 本地 git：同步执行
  const runLocal = (args) => {
    try {
      return execFileSync('git', args, {
        cwd: project.root,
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

  // 本地仓库探测：只校验是否为 git 仓库，绝不自动 init/提交（避免改动用户任意打开的文件夹）
  const ensureLocalRepo = () => {
    if (prepared) return;
    prepared = true;
    let inside = '';
    try {
      inside = runLocal(['rev-parse', '--is-inside-work-tree']).trim();
    } catch {
      inside = ''; // 非仓库时 rev-parse 必然失败——这是能力探测，不是错误
    }
    if (inside !== 'true') throw fail('当前项目不是 git 仓库', 400);
  };

  // 远程 git：远端命令拼装（cd 项目根后执行 git）
  const runRemote = async (args) => {
    const script = `cd ${remoteSsh.quoteArg(project.root)} || exit 3\ngit ${args.join(' ')}`;
    const result = await remoteSsh.runRemoteScript(project, script, { timeout: 30000 });
    if (result.code !== 0) throw fail((result.stdout || `远端 git 失败（退出码 ${result.code}）`).trim(), 400);
    return result.stdout;
  };

  const isRemote = () => project && project.kind === 'remote';
  const requireProject = () => {
    if (!project || !project.root) throw fail('当前未打开任何项目', 400);
  };

  // 远程不做自动 init：只把远端错误转成可读提示（每次调用直接检查，轻量）
  const remoteCheck = async () => {
    const probe = await remoteSsh.runRemoteScript(project, `cd ${remoteSsh.quoteArg(project.root)} || exit 3\ngit rev-parse --is-inside-work-tree`, { timeout: 15000 });
    if (probe.code !== 0 || probe.stdout.trim() !== 'true') throw fail('远程目录不是 git 仓库', 400);
  };

  return {
    // 项目切换：重置仓库就绪标记
    setProject(next) {
      project = next || null;
      prepared = false;
    },
    root: () => (project ? project.root : ''),

    // 工作区状态：分支名 + 每个文件的 porcelain 状态码
    status(cb) {
      requireProject();
      if (isRemote()) {
        return cb(
          remoteCheck()
            .then(() => runRemote(['status', '--porcelain']))
            .then((out) => ({
              files: out.split('\n').filter(Boolean).map((line) => ({ code: line.slice(0, 2).trim(), path: line.slice(3) })),
              branch: '',
            }))
            .then(async (data) => {
              data.branch = (await runRemote(['branch', '--show-current'])).trim() || 'HEAD';
              return data;
            })
        );
      }
      ensureLocalRepo();
      const files = runLocal(['status', '--porcelain'])
        .split('\n')
        .filter(Boolean)
        .map((line) => ({ code: line.slice(0, 2).trim(), path: line.slice(3) }));
      const branch = runLocal(['branch', '--show-current']).trim() || 'HEAD';
      return cb({ branch, files });
    },

    // 单文件差异：已暂存 + 未暂存两段拼接（新文件无 diff，面板显示为空）
    diff(file, cb) {
      requireProject();
      if (isRemote()) {
        const quoted = remoteSsh.quoteArg(file);
        return cb(
          remoteCheck()
            .then(() => runRemote(['diff', '--cached', '--', quoted]))
            .then((staged) => runRemote(['diff', '--', quoted]).then((unstaged) => ({ path: file, text: `${staged}${unstaged}`.trimEnd() })))
        );
      }
      ensureLocalRepo();
      const staged = runLocal(['diff', '--cached', '--', file]);
      const unstaged = runLocal(['diff', '--', file]);
      return cb({ path: file, text: `${staged}${unstaged}`.trimEnd() });
    },

    log(limit, cb) {
      requireProject();
      const format = ['log', `-n${limit}`, '--pretty=format:%h|%an|%ad|%s', '--date=format:%Y-%m-%d %H:%M'];
      const parse = (out) =>
        out
          .split('\n')
          .filter(Boolean)
          .map((line) => {
            const [hash, author, date, ...rest] = line.split('|');
            return { hash, author, date, subject: rest.join('|') };
          });
      if (isRemote()) return cb(remoteCheck().then(() => runRemote(format)).then(parse));
      ensureLocalRepo();
      return cb(parse(runLocal(format)));
    },

    commit(msg, cb) {
      requireProject();
      if (isRemote()) {
        return cb(
          remoteCheck()
            .then(() => runRemote(['commit', '-m', remoteSsh.quoteArg(msg)]))
            .then((out) => ({ ok: true, output: out.trim() }))
        );
      }
      ensureLocalRepo();
      const out = runLocal(['commit', '-m', msg]);
      return cb({ ok: true, output: out.trim() });
    },

    branch(cb) {
      requireProject();
      if (isRemote()) {
        return cb(
          remoteCheck()
            .then(() => runRemote(['branch', '--show-current']))
            .then((currentOut) =>
              runRemote(['branch', '--format=%(refname:short)']).then((listOut) => ({
                current: currentOut.trim() || 'HEAD',
                branches: listOut.split('\n').filter(Boolean),
              }))
            )
        );
      }
      ensureLocalRepo();
      const current = runLocal(['branch', '--show-current']).trim();
      const branches = runLocal(['branch', '--format=%(refname:short)']).split('\n').filter(Boolean);
      return cb({ current, branches });
    },
  };
}

module.exports = { createGitService };
