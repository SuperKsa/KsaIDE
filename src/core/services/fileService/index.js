// 文件域服务：项目根目录（data/project.json 持久化，默认 = solo-studio 自身）
// 目录树 / 读 / 写 / 重命名 / 删除 / 新建 / 复制路径——同步回传，供 lanServer 路由直接 return
const fs = require('node:fs');
const path = require('node:path');

function createFileService() {
  const appRoot = path.resolve(__dirname, '..', '..', '..', '..'); // services/fileService → solo-studio
  const metaFile = path.join(appRoot, 'data', 'project.json');

  // 根目录元数据：不存在则按默认值落盘（产品规则：默认编辑 solo-studio 自身）
  if (!fs.existsSync(metaFile)) {
    fs.mkdirSync(path.dirname(metaFile), { recursive: true });
    fs.writeFileSync(metaFile, `${JSON.stringify({ root: appRoot }, null, 2)}\n`);
  }
  const root = JSON.parse(fs.readFileSync(metaFile, 'utf8')).root;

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

    write(file, content, cb) {
      return cb(
        attempt(() => {
          fs.writeFileSync(file, content, 'utf8');
          return { path: file, bytes: Buffer.byteLength(content) };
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
