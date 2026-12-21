// 文件域服务：跟随当前激活项目（本地文件夹 / SSH 远程工作区）
// 目录树 / 读 / 写 / 重命名 / 删除 / 新建 / 复制路径 + 写文件快照（每 path 最近 50 条，独立 snapshots.json 原子写）+ 时间线/快照/媒体原始字节
// 本地操作同步回传；远程操作返回 Promise（由路由层统一 await）
const fs = require('node:fs');
const path = require('node:path');
const remoteSsh = require('../projectService/remoteSsh');

// 媒体扩展名 → Content-Type（/api/file/raw 用）
const mediaTypes = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
};

// 非编辑对象不进树：依赖目录与版本库元数据体积大、噪音多
const skipNames = new Set(['node_modules', '.git']);

const remoteQuote = remoteSsh.quoteArg;

function createFileService({ eventBus }) {
  const appRoot = path.resolve(__dirname, '..', '..', '..', '..'); // services/fileService → solo-studio
  const dataDir = process.env.SOLO_DATA_DIR || path.join(appRoot, 'data');
  const snapshotsFile = path.join(dataDir, 'snapshots.json');
  const snapshotLimit = 50;

  // 当前激活项目：由 core 装配处经 setProject 切换；为空 = 未打开任何项目
  let project = null;

  // 快照仓：启动加载，写文件后追加并原子落盘（临时文件 + rename）
  const loadSnapshots = () => (fs.existsSync(snapshotsFile) ? JSON.parse(fs.readFileSync(snapshotsFile, 'utf8')) : []);
  let snapshots = loadSnapshots();
  let snapSeq = 0;
  const persistSnapshots = () => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpPath = `${snapshotsFile}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshots));
    fs.renameSync(tmpPath, snapshotsFile);
  };

  // 记录一次写后状态：同 path 仅保留最近 snapshotLimit 条
  function recordSnapshot(file, content, source) {
    const snapshot = {
      id: `snap-${Date.now().toString(36)}-${snapSeq++}`,
      path: file,
      ts: Date.now(),
      source: source || 'user',
      size: Buffer.byteLength(content, 'utf8'),
      content,
    };
    const kept = snapshots.filter((item) => item.path === file).concat(snapshot);
    snapshots = snapshots.filter((item) => item.path !== file).concat(kept.slice(-snapshotLimit));
    persistSnapshots();
    eventBus.publish('fileSnapshotRecorded', {
      path: file,
      snapshot: { id: snapshot.id, ts: snapshot.ts, source: snapshot.source, size: snapshot.size },
    });
    return snapshot;
  }

  const readDir = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !skipNames.has(entry.name))
      // 文件夹在前、同类按名称排序（资源管理器惯例）
      .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));

  // 递归建树：节点结构与 renderer 的 tree 控件一致 { id, label, kind, expanded, children }
  const buildTree = (dir, depth) =>
    readDir(dir).map((entry) => {
      const full = path.join(dir, entry.name);
      if (!entry.isDirectory()) return { id: full, label: entry.name, kind: 'file' };
      return { id: full, label: entry.name, kind: 'folder', expanded: depth < 2, children: buildTree(full, depth + 1) };
    });

  // 文件系统错误翻译成 HTTP 语义：路径不存在 404，其余（权限/类型等）400
  const attempt = (run) => {
    try {
      return run();
    } catch (error) {
      error.status = error.code === 'ENOENT' ? 404 : 400;
      throw error;
    }
  };

  const fail = (message, status) => {
    const error = new Error(message);
    error.status = status || 400;
    throw error;
  };

  const requireProject = () => {
    if (!project) fail('当前未打开任何项目');
    return project;
  };

  const isRemote = () => project && project.kind === 'remote';

  // 远程目录树：远端 sh 递归输出 D/F 路径行，本地组装成树（同本地规则：文件夹在前、同类按名称排序）
  const remoteList = async (dir) => {
    const target = dir || project.root;
    const script = [
      `cd ${remoteQuote(target)} || exit 3`,
      '__solo_walk() {',
      '  for p in "$1"/*; do',
      '    [ -e "$p" ] || continue',
      '    b=${p##*/}',
      '    case "$b" in node_modules|.git) continue;; esac',
      '    if [ -d "$p" ]; then printf \'D\\t%s\\n\' "$p"; __solo_walk "$p"; else printf \'F\\t%s\\n\' "$p"; fi',
      '  done',
      '}',
      '__solo_start=$(pwd)',
      '__solo_walk "$__solo_start"',
    ].join('\n');
    const output = await remoteSsh.execRemote(project, script, { timeout: 30000 });
    const groups = new Map(); // 父目录 → 子项列表
    const addChild = (parent, child) => {
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(child);
    };
    for (const line of output.split('\n')) {
      if (!line || (line[0] !== 'D' && line[0] !== 'F')) continue;
      const tab = line.indexOf('\t');
      if (tab < 0) continue;
      const full = line.slice(tab + 1);
      if (!full.startsWith('/')) continue;
      const name = full.slice(full.lastIndexOf('/') + 1);
      const parent = full.slice(0, full.lastIndexOf('/')) || '/';
      if (name && !skipNames.has(name)) addChild(parent, { full, name, isDir: line[0] === 'D' });
    }
    const build = (parent, depth) => {
      const list = groups.get(parent) || [];
      list.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
      return list.map((entry) =>
        entry.isDir
          ? { id: entry.full, label: entry.name, kind: 'folder', expanded: depth < 2, children: build(entry.full, depth + 1) }
          : { id: entry.full, label: entry.name, kind: 'file' }
      );
    };
    return { path: target, children: build(target, 0) };
  };

  const remoteWrite = async (file, content) => {
    const base64 = Buffer.from(content, 'utf8').toString('base64');
    const chunks = base64.match(/.{1,3000}/g) || [''];
    const lines = ['__solo_tmp=/tmp/.solo-write-$$', ': > "$__solo_tmp"'];
    for (const chunk of chunks) lines.push(`printf '%s' '${chunk}' >> "$__solo_tmp"`);
    lines.push(`base64 -d "$__solo_tmp" > ${remoteQuote(file)}`, 'rm -f "$__solo_tmp"');
    await remoteSsh.execRemote(project, lines.join('\n'), { timeout: 90000 });
  };

  const current = () => project;

  return {
    setProject(next) { project = next || null; },
    project: current,
    rootPath: () => (project ? project.root : ''),

    // 列目录树：dir 缺省即项目根；未打开项目返回空树
    list(dir, cb) {
      if (!project) return cb({ path: '', children: [] });
      if (isRemote()) return cb(remoteList(dir));
      const target = dir || project.root;
      return cb(attempt(() => ({ path: target, children: buildTree(target, 0) })));
    },

    read(file, cb) {
      requireProject();
      if (isRemote()) {
        return cb(remoteSsh.execRemote(project, `cat ${remoteQuote(file)}`).then((content) => ({ path: file, content })));
      }
      return cb(attempt(() => ({ path: file, content: fs.readFileSync(file, 'utf8') })));
    },

    // options.source：'user'（缺省）| 'ai'，落快照并广播 fileSnapshotRecorded
    write(file, content, cb, options = {}) {
      requireProject();
      if (isRemote()) {
        return cb(
          remoteWrite(file, content).then(() => {
            recordSnapshot(file, content, options.source);
            return { path: file, bytes: Buffer.byteLength(content) };
          })
        );
      }
      return cb(
        attempt(() => {
          fs.writeFileSync(file, content, 'utf8');
          recordSnapshot(file, content, options.source);
          return { path: file, bytes: Buffer.byteLength(content) };
        })
      );
    },

    // 时间线：该 path 的快照摘要，ts 倒序（新→旧），preview 取内容前 80 字符
    timeline(file, cb) {
      const items = snapshots
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.path === file)
        .sort((a, b) => b.item.ts - a.item.ts || b.index - a.index)
        .map(({ item }) => ({
          id: item.id, ts: item.ts, source: item.source, size: item.size, preview: item.content.slice(0, 80),
        }));
      return cb({ path: file, items });
    },

    // 单个快照全量内容：缺失抛 404
    snapshot(id, cb) {
      const found = snapshots.find((item) => item.id === id);
      if (!found) fail(`快照不存在: ${id}`, 404);
      return cb({ id: found.id, path: found.path, ts: found.ts, source: found.source, content: found.content });
    },

    // 媒体原始字节：按扩展名给 Content-Type，未登记类型回退 octet-stream
    raw(file, cb) {
      requireProject();
      const ext = path.extname(file).slice(1).toLowerCase();
      const contentType = mediaTypes[ext] || 'application/octet-stream';
      if (isRemote()) {
        return cb(
          remoteSsh.execRemote(project, `base64 ${remoteQuote(file)}`, { timeout: 60000 }).then((output) => ({
            contentType,
            buffer: Buffer.from(output.replace(/\s+/g, ''), 'base64'),
          }))
        );
      }
      return cb(attempt(() => ({ contentType, buffer: fs.readFileSync(file) })));
    },

    rename(from, to, cb) {
      requireProject();
      if (isRemote()) {
        return cb(
          remoteSsh.execRemote(project, `mv ${remoteQuote(from)} ${remoteQuote(to)}`).then(() => {
            snapshots = snapshots.map((item) => (item.path === from ? { ...item, path: to } : item));
            persistSnapshots();
            return { from, to };
          })
        );
      }
      return cb(
        attempt(() => {
          fs.renameSync(from, to);
          return { from, to };
        })
      );
    },

    remove(target, cb) {
      requireProject();
      if (isRemote()) {
        return cb(remoteSsh.execRemote(project, `rm -rf ${remoteQuote(target)}`).then(() => ({ path: target })));
      }
      return cb(
        attempt(() => {
          fs.rmSync(target, { recursive: true, force: true });
          return { path: target };
        })
      );
    },

    // kind: file | dir
    create(target, kind, cb) {
      requireProject();
      if (isRemote()) {
        const script = kind === 'dir' ? `mkdir -p ${remoteQuote(target)}` : `: > ${remoteQuote(target)}`;
        return cb(remoteSsh.execRemote(project, script).then(() => ({ path: target, kind })));
      }
      return cb(
        attempt(() => {
          if (kind === 'dir') fs.mkdirSync(target, { recursive: true });
          else fs.writeFileSync(target, '');
          return { path: target, kind };
        })
      );
    },

    // 右键「复制路径」：服务端规整路径后交回，由渲染层写剪贴板
    copyPath(target, cb) {
      if (isRemote()) return cb({ path: path.posix.normalize(String(target).replace(/\\/g, '/')) });
      return cb({ path: path.normalize(target) });
    },
  };
}

module.exports = { createFileService };
