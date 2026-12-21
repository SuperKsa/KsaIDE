// 自研 JSON 存储：内存态为真值，启动时从 solo-studio/data/store.json 加载，改动即原子落盘
// 对外只暴露 get/set/insert/update/remove/query 六个回调式出入函数，调用方不接触文件
// 所有回调同步回传（内存 + 同步落盘），上层状态机可以顺序书写、非法迁移可同步抛错
const fs = require('node:fs');
const path = require('node:path');

function createJsonStore() {
  const dataDir = process.env.SOLO_DATA_DIR || path.join(__dirname, '..', '..', '..', 'data'); // → solo-studio/data/（已 gitignore）；并行自测可用 SOLO_DATA_DIR 隔离
  const filePath = path.join(dataDir, 'store.json');
  const clone = (value) => JSON.parse(JSON.stringify(value));

  let state = load();

  function load() {
    // 首启无文件即空仓；文件存在则信任其内容（原子写保证不会写一半）
    if (!fs.existsSync(filePath)) return { meta: {}, tasks: [], sessions: [], subtasks: [], agents: [] };
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }

  // 原子写：先写临时文件再 rename，进程中途被杀也不会留下损坏的 store.json
  // 紧凑 JSON（无缩进）：会话导入有数千条消息时体积/序列化耗时明显更小
  function persist() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state));
    renameWithRetry(tmpPath, filePath);
  }

  // 系统边界：杀软实时扫描锁住 store.json 会让 rename 报 EPERM（首启偶发），
  // 短重试 3 次 × 100ms 退避让扫描让开，仍失败才抛错
  function renameWithRetry(from, to) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return fs.renameSync(from, to);
      } catch (err) {
        if (err.code !== 'EPERM' || attempt >= 3) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }
    }
  }

  // get/set 读写 meta 键值区（种子标记等小数据）；insert 及以下操作集合
  function get(key, cb) {
    return cb(state.meta[key]);
  }

  function set(key, value, cb) {
    state.meta[key] = value;
    persist();
    return cb(value);
  }

  // 集合惰性建仓：新增域服务（discussionHub 等）的集合首次读写即建，
  // 老 store.json 无需手工迁移，四个集合操作统一走这里
  function bucket(collection) {
    if (!state[collection]) state[collection] = [];
    return state[collection];
  }

  function insert(collection, item, cb) {
    bucket(collection).push(clone(item));
    persist();
    return cb(clone(item));
  }

  // 批量写入：一次落盘（外部会话数据一次导入几十条消息时，避免逐条原子写的开销）
  function insertMany(collection, items, cb) {
    const rows = bucket(collection);
    for (const item of items) rows.push(clone(item));
    persist();
    return cb(clone(items));
  }

  function update(collection, id, patch, cb) {
    const target = bucket(collection).find((item) => item.id === id);
    Object.assign(target, patch);
    persist();
    return cb(clone(target));
  }

  function remove(collection, id, cb) {
    state[collection] = bucket(collection).filter((item) => item.id !== id);
    persist();
    return cb(id);
  }

  // 批量替换：移除满足谓词的旧项并追加新项，一次落盘（重建导入会话数千条消息时使用）
  function replaceMany(collection, predicate, items, cb) {
    const kept = bucket(collection).filter((item) => !predicate(item));
    for (const item of items) kept.push(clone(item));
    state[collection] = kept;
    persist();
    return cb(clone(items));
  }

  function query(collection, predicate, cb) {
    const match = predicate || (() => true); // 不传谓词即取全量
    return cb(bucket(collection).filter(match).map(clone));
  }

  return { get, set, insert, insertMany, update, remove, replaceMany, query };
}

module.exports = { createJsonStore };
