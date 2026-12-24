// 工具执行宿主：把 IdeSkill 工具注册表映射到核心服务（文件、Git、命令、技能）
// 安全边界：所有路径必须落在当前项目根内；禁止访问 .git / 依赖 / 密钥文件；禁止破坏性命令
// 远程项目：读/写/列举沿用 fileService（支持 SSH），搜索与命令执行暂只支持本地项目
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

// 文本搜索/查找时跳过的依赖与元数据目录
const skipDirs = new Set(['node_modules', '.git']);
const binaryExts = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg', 'mp4', 'webm', 'mp3', 'wav', 'ogg', 'woff', 'woff2', 'ttf', 'eot', 'zip', 'rar', '7z', 'exe', 'dll', 'so', 'dylib', 'pdf', 'class', 'jar', 'node', 'wasm']);

function globToRegExp(pattern) {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') { out += '(?:.*/)?'; i += 2; }
        else { out += '.*'; i += 1; }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`);
}

// 兼容同步回调与 Promise 返回的核心服务调用
function invoke(fn, ...args) {
  return new Promise((resolve, reject) => {
    try {
      const result = fn(...args, resolve);
      if (result && typeof result.then === 'function') result.then(resolve, reject);
    } catch (error) {
      reject(error);
    }
  });
}

function truncate(text, max = 20000) {
  const raw = String(text === undefined || text === null ? '' : text);
  if (raw.length <= max) return raw;
  const head = Math.floor(max * 0.4);
  return `${raw.slice(0, head)}\n...[内容过长已截断，共 ${raw.length} 字符]...\n${raw.slice(-(max - head))}`;
}

function createToolHost({ fileService, gitService, skillConfig }) {
  const permissions = (skillConfig && skillConfig.policy('permissions')) || {};
  const pathPolicy = permissions.pathPolicy || {};
  const commandPolicy = permissions.commandPolicy || {};
  const denyPatterns = (pathPolicy.denyPatterns || []).filter((item) => !item.startsWith('.ksaIDE'));
  const commandDeny = (commandPolicy.denyPatterns || []).map((item) => new RegExp(item, 'i'));

  const project = () => {
    const current = fileService.project();
    if (!current || !current.root) {
      const error = new Error('当前未打开任何项目');
      error.status = 400;
      throw error;
    }
    return current;
  };
  const isRemote = (proj) => proj.kind === 'remote';

  // 把模型传入的相对/绝对路径归一化为项目内绝对路径，越界即拒绝
  function resolvePath(inputPath) {
    const proj = project();
    const raw = String(inputPath || '').trim();
    if (!raw) return proj.root;
    if (isRemote(proj)) {
      const rootPosix = proj.root.replace(/\\/g, '/').replace(/\/+$/, '');
      const candidate = raw.startsWith('/') ? path.posix.normalize(raw) : path.posix.join(rootPosix, raw);
      if (candidate !== rootPosix && !candidate.startsWith(`${rootPosix}/`)) throw new Error(`路径越界：${raw}`);
      return candidate;
    }
    const root = path.resolve(proj.root);
    const candidate = path.resolve(root, raw);
    const rel = path.relative(root, candidate);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`路径越界：${raw}`);
    return candidate;
  }

  function relativeToRoot(file) {
    const proj = project();
    if (isRemote(proj)) {
      const rootPosix = proj.root.replace(/\\/g, '/').replace(/\/+$/, '');
      return file.startsWith(`${rootPosix}/`) ? file.slice(rootPosix.length + 1) : file;
    }
    return path.relative(path.resolve(proj.root), file).split(path.sep).join('/');
  }

  function assertAllowedPath(file, { write } = {}) {
    const rel = relativeToRoot(file);
    if (!rel) return;
    const normalized = rel.split(path.sep).join('/');
    if (normalized.startsWith('.ksaIDE/')) return;
    if (denyPatterns.some((pattern) => {
      if (pattern.endsWith('/')) return normalized.includes(pattern) || normalized.startsWith(pattern);
      if (pattern.startsWith('*')) return normalized.endsWith(pattern.slice(1));
      return normalized === pattern || normalized.endsWith(`/${pattern}`);
    })) {
      throw new Error(`禁止${write ? '写入' : '读取'}受保护路径：${normalized}`);
    }
  }

  async function listDir(args) {
    const dir = resolvePath(args.path);
    assertAllowedPath(dir);
    const result = await invoke(fileService.list, dir);
    const children = result.children || [];
    return children.map((item) => `${item.kind === 'folder' ? '[D]' : '[F]'} ${item.label}${item.kind === 'folder' ? '/' : ''}`).join('\n')
      + (children.length ? '' : '（空目录）');
  }

  async function readFile(args) {
    const file = resolvePath(args.path);
    assertAllowedPath(file);
    const result = await invoke(fileService.read, file);
    const lines = String(result.content || '').split(/\r?\n/);
    const offset = Math.max(1, Number(args.offset) || 1);
    const limit = Math.min(Number(args.limit) || 400, 1200);
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    const body = slice.map((line, index) => `${offset + index}| ${line}`).join('\n');
    const tail = offset - 1 + limit < lines.length ? `\n...[文件共 ${lines.length} 行，已读取 ${offset}-${offset - 1 + slice.length}]` : '';
    return truncate(body + tail);
  }

  // 本地递归遍历（跳依赖与二进制），回调处理每个文件
  function walk(dir, onFile, maxFiles = 4000) {
    let count = 0;
    const stack = [dir];
    while (stack.length && count < maxFiles) {
      const current = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (count >= maxFiles) break;
        if (entry.isDirectory()) {
          if (skipDirs.has(entry.name)) continue;
          stack.push(path.join(current, entry.name));
        } else if (entry.isFile()) {
          count += 1;
          onFile(path.join(current, entry.name));
        }
      }
    }
  }

  async function searchFiles(args) {
    const proj = project();
    if (isRemote(proj)) throw new Error('远程项目暂不支持内容搜索');
    const dir = resolvePath(args.path);
    const pattern = String(args.pattern || '');
    if (!pattern) throw new Error('缺少搜索内容 pattern');
    const maxResults = Math.min(Number(args.maxResults) || 80, 200);
    const regex = args.regex ? new RegExp(pattern, args.caseSensitive ? '' : 'i') : null;
    const needle = args.caseSensitive ? pattern : pattern.toLowerCase();
    const results = [];
    walk(dir, (file) => {
      if (results.length >= maxResults) return;
      const ext = path.extname(file).slice(1).toLowerCase();
      if (binaryExts.has(ext)) return;
      let stat;
      try { stat = fs.statSync(file); } catch { return; }
      if (stat.size > 1024 * 1024) return;
      let content;
      try { content = fs.readFileSync(file, 'utf8'); } catch { return; }
      if (content.includes('\u0000')) return;
      const rel = relativeToRoot(file);
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length && results.length < maxResults; i += 1) {
        const line = lines[i];
        const hit = regex ? regex.test(line) : (args.caseSensitive ? line.includes(needle) : line.toLowerCase().includes(needle));
        if (hit) results.push(`${rel}:${i + 1}: ${line.trim().slice(0, 240)}`);
      }
    });
    return results.length ? results.join('\n') : '（未找到匹配）';
  }

  async function findFiles(args) {
    const proj = project();
    if (isRemote(proj)) throw new Error('远程项目暂不支持文件查找');
    const dir = resolvePath(args.path);
    const pattern = String(args.pattern || '');
    if (!pattern) throw new Error('缺少 pattern');
    const regex = globToRegExp(pattern.split(path.sep).join('/'));
    const maxResults = Math.min(Number(args.maxResults) || 80, 300);
    const results = [];
    walk(dir, (file) => {
      if (results.length >= maxResults) return;
      const rel = relativeToRoot(file);
      if (regex.test(rel) || regex.test(path.basename(file))) results.push(rel);
    });
    return results.length ? results.join('\n') : '（未找到匹配文件）';
  }

  // 写文件回调签名是 (file, content, cb, options)，与通用 invoke 不同，单独封装
  function writeViaService(file, content) {
    return new Promise((resolve, reject) => {
      try {
        const result = fileService.write(file, content, resolve, { source: 'ai' });
        if (result && typeof result.then === 'function') result.then(resolve, reject);
      } catch (error) {
        reject(error);
      }
    });
  }

  async function writeFile(args) {
    const file = resolvePath(args.path);
    assertAllowedPath(file, { write: true });
    const content = args.content === undefined ? '' : String(args.content);
    await writeViaService(file, content);
    const lines = content ? content.split('\n').length : 0;
    return { text: `已写入 ${relativeToRoot(file)}（${lines} 行）`, meta: { path: file, additions: lines, deletions: 0 } };
  }

  async function editFile(args) {
    const file = resolvePath(args.path);
    assertAllowedPath(file, { write: true });
    const oldString = String(args.oldString || '');
    const newString = String(args.newString || '');
    if (!oldString) throw new Error('oldString 不能为空');
    if (oldString === newString) throw new Error('oldString 与 newString 不能相同');
    const current = await invoke(fileService.read, file);
    const content = String(current.content || '');
    const occurrences = content.split(oldString).length - 1;
    if (!occurrences) throw new Error(`未找到要替换的内容（oldString 未匹配）：${relativeToRoot(file)}`);
    if (occurrences > 1 && !args.replaceAll) throw new Error(`oldString 匹配到 ${occurrences} 处，请补充上下文或设置 replaceAll`);
    const next = args.replaceAll ? content.split(oldString).join(newString) : content.replace(oldString, newString);
    await writeViaService(file, next);
    const beforeLines = content.split('\n').length;
    const afterLines = next.split('\n').length;
    const delta = afterLines - beforeLines;
    return {
      text: `已编辑 ${relativeToRoot(file)}（替换 ${args.replaceAll ? occurrences : 1} 处，行数 ${delta >= 0 ? `+${delta}` : delta}）`,
      meta: { path: file, additions: Math.max(delta, 0), deletions: Math.max(-delta, 0) },
    };
  }

  async function runCommand(args) {
    const proj = project();
    if (isRemote(proj)) throw new Error('远程项目暂不支持命令执行');
    const command = String(args.command || '').trim();
    if (!command) throw new Error('缺少 command');
    if (commandDeny.some((regex) => regex.test(command))) throw new Error('命令命中破坏性操作拦截规则，已拒绝执行');
    // 禁止用 shell echo/重定向/Set-Content 写项目文件：不同 shell 编码不一致会损坏 UTF-8 文本
    const shellWrite = /(^|[;&|]\s*)(echo|printf|cat)\b[^;&|]*>\s*(?![&|])|Set-Content|Out-File|Add-Content/i;
    if (shellWrite.test(command)) {
      throw new Error('写文件请使用 write_file / edit_file 工具；不支持用 echo、重定向、Set-Content、Out-File 写文件（避免编码损坏）');
    }
    const cwd = resolvePath(args.cwd);
    const timeoutMs = Math.min(Number(args.timeoutMs) || commandPolicy.timeoutMsDefault || 120000, commandPolicy.timeoutMsMax || 600000);
    const maxChars = commandPolicy.maxOutputChars || 20000;
    const isWin = process.platform === 'win32';
    const shell = isWin ? 'powershell.exe' : '/bin/sh';
    const shellArgs = isWin ? ['-NoLogo', '-NoProfile', '-Command', command] : ['-lc', command];
    return await new Promise((resolve, reject) => {
      const child = spawn(shell, shellArgs, { cwd, env: process.env, windowsHide: true });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try { child.kill(); } catch { /* 进程已退出 */ }
      }, timeoutMs);
      child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('close', (code) => {
        clearTimeout(timer);
        const head = timedOut ? `[命令超时 ${timeoutMs}ms 已终止]\n` : '';
        let hint = '';
        if (code !== 0 && !timedOut && /not recognized|不是内部或外部命令|not found|无法将/i.test(`${stdout}\n${stderr}`)) {
          hint = `\n提示：当前环境为 ${process.platform === 'win32' ? 'Windows PowerShell' : '/bin/sh'}；检查文件优先使用 list_dir/read_file 工具，不要假设 python3 等命令存在。`;
        }
        const output = `${head}exitCode=${code}\n--- stdout ---\n${truncate(stdout, maxChars)}\n--- stderr ---\n${truncate(stderr, Math.floor(maxChars / 2))}${hint}`;
        resolve({ text: output, meta: { exitCode: code, timedOut } });
      });
    });
  }

  async function execute(name, rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const startedAt = Date.now();
    const briefArg = args.path || args.id || args.pattern || (args.command ? String(args.command).slice(0, 100) : '');
    console.log(`[whitebox][tool] 开始 ${name} ${briefArg}`);
    const def = skillConfig ? skillConfig.tool(name) : null;
    if (def && Array.isArray(def.input && def.input.required)) {
      const missing = def.input.required.find((key) => args[key] === undefined || args[key] === null);
      if (missing) return { content: `工具 ${name} 缺少必填参数：${missing}`, isError: true };
    }
    try {
      if (name === 'list_dir') return { content: await listDir(args) };
      if (name === 'read_file') return { content: await readFile(args) };
      if (name === 'search_files') return { content: await searchFiles(args) };
      if (name === 'find_files') return { content: await findFiles(args) };
      if (name === 'write_file') { const r = await writeFile(args); return { content: r.text, meta: r.meta }; }
      if (name === 'edit_file') { const r = await editFile(args); return { content: r.text, meta: r.meta }; }
      if (name === 'run_command') { const r = await runCommand(args); return { content: r.text, meta: r.meta }; }
      if (name === 'git_status') {
        const result = await invoke(gitService.status);
        return { content: `分支：${result.branch}\n${(result.files || []).map((item) => `${item.code} ${item.path}`).join('\n') || '（工作区干净）'}` };
      }
      if (name === 'git_diff') {
        const scope = args.path ? resolvePath(args.path) : project().root;
        const result = await invoke(gitService.diff, scope);
        return { content: truncate(result.text || '（无差异）') };
      }
      if (name === 'load_skill') {
        const skill = skillConfig.loadSkill(args.id);
        return { content: `技能目录：${skill.directory}\n\n${skill.content}` };
      }
      return { content: `未知工具：${name}`, isError: true };
    } catch (error) {
      console.log(`[whitebox][tool] 失败 ${name} ${briefArg} ms=${Date.now() - startedAt} error=${error.message || String(error)}`);
      return { content: `工具 ${name} 执行失败：${error.message || String(error)}`, isError: true };
    }
  }

  return { execute, resolvePath, relativeToRoot };
}

module.exports = { createToolHost };
