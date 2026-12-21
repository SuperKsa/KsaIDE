// 文件域服务：项目根目录（data/project.json 持久化，默认 = solo-studio 自身）
// 目录树 / 读 / 写 / 重命名 / 删除 / 新建 / 复制路径——同步回传，供 lanServer 路由直接 return
// 精修追加：写文件记录快照（每 path 最近 50 条，独立 snapshots.json 原子写）、时间线/快照读取、媒体原始字节
const fs = require('node:fs');
const path = require('node:path');

// 媒体扩展名 → Content-Type（/api/file/raw 用）
const mediaTypes = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
};

function createFileService({ eventBus }) {
  const appRoot = path.resolve(__dirname, '..', '..', '..', '..'); // services/fileService → solo-studio
  const dataDir = process.env.SOLO_DATA_DIR || path.join(appRoot, 'data');
  const metaFile = path.join(dataDir, 'project.json');
  const snapshotsFile = path.join(dataDir, 'snapshots.json');
  const snapshotLimit = 50;

  // 根目录元数据：不存在则按默认值落盘（产品规则：默认编辑 solo-studio 自身）
  if (!fs.existsSync(metaFile)) {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(metaFile, `${JSON.stringify({ root: appRoot }, null, 2)}\n`);
  }
  const root = JSON.parse(fs.readFileSync(metaFile, 'utf8')).root;

  // 快照仓：启动加载，写文件后追加并原子落盘（临时文件 + rename）
  let snapshots = fs.existsSync(snapshotsFile) ? JSON.parse(fs.readFileSync(snapshotsFile, 'utf8')) : [];
  let snapSeq = 0;
  const persistSnapshots = () => {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpPath = `${snapshotsFile}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(snapshots));
    fs.renameSync(tmpPath, snapshotsFile);
  };

  // 记录一次写前/写后状态：同 path 仅保留最近 snapshotLimit 条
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

  // 非编辑对象不进树：依赖目录与版本库元数据体积大、噪音多
  const skipNames = new Set(['node_modules', '.git']);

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

  return {
    rootPath: () => root,

    // 列目录树：dir 缺省即项目根
    list(dir, cb) {
      const target = dir || root;
      return cb(attempt(() => ({ path: target, children: buildTree(target, 0) })));
    },

    read(file, cb) {
      return cb(attempt(() => ({ path: file, content: fs.readFileSync(file, 'utf8') })));
    },

    // options.source：'user'（缺省）| 'ai'，落快照并广播 fileSnapshotRecorded
    write(file, content, cb, options = {}) {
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
      if (!found) {
        const error = new Error(`快照不存在: ${id}`);
        error.status = 404;
        throw error;
      }
      return cb({ id: found.id, path: found.path, ts: found.ts, source: found.source, content: found.content });
    },

    // 媒体原始字节：按扩展名给 Content-Type，未登记类型回退 octet-stream
    raw(file, cb) {
      return cb(
        attempt(() => {
          const ext = path.extname(file).slice(1).toLowerCase();
          return { contentType: mediaTypes[ext] || 'application/octet-stream', buffer: fs.readFileSync(file) };
        })
      );
    },

    rename(from, to, cb) {
      return cb(
        attempt(() => {
          fs.renameSync(from, to);
          return { from, to };
        })
      );
    },

    remove(target, cb) {
      return cb(
        attempt(() => {
          fs.rmSync(target, { recursive: true, force: true });
          return { path: target };
        })
      );
    },

    // kind: file | dir
    create(target, kind, cb) {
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
      return cb({ path: path.normalize(target) });
    },
  };
}

module.exports = { createFileService };
