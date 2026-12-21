// 产出物登记：任务级 file | link | report 三类，path/title 随 kind 取用
// - 持久化经 jsonStore 的 artifacts 集合区（惰性建仓 + 原子落盘，重启仍在）
// - 登记即发 artifactRegistered 事件，供 UI 产出物计数与列表刷新
function createArtifactStore({ store, eventBus }) {
  const echo = (value) => value;
  let seq = 0;
  const mkId = () => `artifact-${Date.now().toString(36)}-${seq++}`;

  function register(input, cb) {
    const artifact = {
      id: mkId(),
      taskId: input.taskId,
      kind: input.kind,
      path: input.path,
      title: input.title,
      ts: Date.now(),
    };
    const stored = store.insert('artifacts', artifact, echo);
    eventBus.publish('artifactRegistered', stored);
    return cb(stored);
  }

  // 列表：taskId 缺省即全量，给了就按任务过滤（UI 产出物 TAB / 计数取数口）
  function list(taskId, cb) {
    let rows = [];
    store.query('artifacts', taskId ? (item) => item.taskId === taskId : null, (result) => { rows = result; });
    return cb(rows);
  }

  return { register, list };
}

module.exports = { createArtifactStore };
