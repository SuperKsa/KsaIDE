// 项目域服务：顶部项目 TAB 的真值——本地文件夹项目 + SSH 远程项目
// 持久化到 data/projects.json：{ projects, openIds, activeId, recent }；支持打开/切换/关闭/关闭其他/拖动排序
const fs = require('node:fs');
const path = require('node:path');
const remoteSsh = require('./remoteSsh');

function createProjectService({ eventBus }) {
  const appRoot = path.resolve(__dirname, '..', '..', '..', '..'); // services/projectService → solo-studio
  const dataDir = process.env.SOLO_DATA_DIR || path.join(appRoot, 'data');
  const filePath = path.join(dataDir, 'projects.json');
  const legacyMeta = path.join(dataDir, 'project.json');
  const listeners = [];

  let state = load();

  function load() {
    if (fs.existsSync(filePath)) {
      const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return { projects: saved.projects || [], openIds: saved.openIds || [], activeId: saved.activeId || null, recent: saved.recent || [] };
    }
    return { projects: [], openIds: [], activeId: null, recent: [] };
  }

  function persist() {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2));
    fs.renameSync(tmpPath, filePath);
  }

  // 对外快照：不暴露密码/私钥等敏感字段（密码只留在 core 的 projects.json 里给远端调用）
  function snapshot() {
    const sanitize = (project) => {
      if (!project) return null;
      const { password, privateKeyPath, ...rest } = project;
      return { ...rest, hasPassword: !!password, hasKey: !!privateKeyPath };
    };
    return {
      projects: state.projects.map(sanitize),
      openIds: [...state.openIds],
      activeId: state.activeId,
      recent: state.recent.map((id) => state.projects.find((item) => item.id === id)).filter(Boolean).map(sanitize),
    };
  }

  const findProject = (id) => state.projects.find((item) => item.id === id) || null;
  const active = () => (state.activeId ? findProject(state.activeId) : null);

  // 触摸最近列表：移到最前，限制 12 条
  function touchRecent(id) {
    state.recent = [id, ...state.recent.filter((item) => item !== id)].slice(0, 12);
  }

  // 激活切换：落盘 → 通知内核装配回调（各服务切 root）→ 广播 projectChanged
  function activate(project) {
    state.activeId = project ? project.id : null;
    if (project) touchRecent(project.id);
    persist();
    for (const listener of listeners) listener(project);
    eventBus.publish('projectChanged', snapshot());
  }

  // 旧版 data/project.json 迁移：建一个本地项目并默认打开
  function migrateLegacy() {
    if (!fs.existsSync(legacyMeta)) return;
    let legacyRoot = '';
    try { legacyRoot = JSON.parse(fs.readFileSync(legacyMeta, 'utf8')).root || ''; } catch { legacyRoot = ''; }
    if (!legacyRoot || !fs.existsSync(legacyRoot)) return;
    const normalized = path.resolve(legacyRoot);
    if (state.projects.some((item) => item.root.toLowerCase() === normalized.toLowerCase())) return;
    const project = { id: normalized, kind: 'local', name: path.basename(normalized) || normalized, root: normalized, createdAt: Date.now() };
    state.projects.push(project);
    if (!state.openIds.includes(project.id)) state.openIds.push(project.id);
    if (!state.activeId) state.activeId = project.id;
    touchRecent(project.id);
    persist();
  }

  // 初始化：迁移旧配置、清理已失效的打开项、保证激活项有效（允许全部关闭 = 0 个项目）
  function initialize() {
    migrateLegacy();
    const validOpen = state.openIds.filter((id) => {
      const project = findProject(id);
      if (!project) return false;
      if (project.kind === 'local') return fs.existsSync(project.root);
      return true;
    });
    state.openIds = validOpen;
    if (state.activeId && !validOpen.includes(state.activeId)) state.activeId = null;
    if (!state.activeId && validOpen.length) {
      state.activeId = state.recent.find((id) => validOpen.includes(id)) || validOpen[0];
    }
    persist();
    for (const listener of listeners) listener(active());
    return snapshot();
  }

  function onActivate(listener) {
    listeners.push(listener);
  }

  // 打开/确保本地项目：已存在则复用；不传 activate 时仅登记不激活
  function ensureLocal(folder, { activate: shouldActivate = true } = {}) {
    const normalized = path.resolve(folder);
    if (!fs.existsSync(normalized) || !fs.statSync(normalized).isDirectory()) {
      const error = new Error(`文件夹不存在或不是目录: ${normalized}`);
      error.status = 400;
      throw error;
    }
    let project = state.projects.find((item) => item.kind === 'local' && item.root.toLowerCase() === normalized.toLowerCase());
    if (!project) {
      project = { id: normalized, kind: 'local', name: path.basename(normalized) || normalized, root: normalized, createdAt: Date.now() };
      state.projects.push(project);
    }
    if (!state.openIds.includes(project.id)) state.openIds.push(project.id);
    if (shouldActivate) activate(project);
    else { touchRecent(project.id); persist(); }
    return project;
  }

  // 切换项目：只允许已打开项
  function switchProject(id) {
    if (!state.openIds.includes(id)) {
      const error = new Error(`项目未打开: ${id}`);
      error.status = 404;
      throw error;
    }
    const project = findProject(id);
    activate(project);
    return snapshot();
  }

  // 关闭项目：仅从打开列表移除；关闭当前激活项时回退到剩余打开列表中最近使用的项目
  function closeProject(id) {
    if (!state.openIds.includes(id)) return snapshot();
    const wasActive = state.activeId === id;
    state.openIds = state.openIds.filter((item) => item !== id);
    if (wasActive) {
      const remaining = state.recent.filter((item) => state.openIds.includes(item));
      const nextId = remaining[0] || state.openIds[state.openIds.length - 1] || null;
      activate(nextId ? findProject(nextId) : null);
      return snapshot();
    }
    persist();
    eventBus.publish('projectChanged', snapshot());
    return snapshot();
  }

  // 关闭其他：只保留当前项目
  function closeOthers(id) {
    if (!state.openIds.includes(id)) return snapshot();
    state.openIds = [id];
    activate(findProject(id));
    return snapshot();
  }

  // 拖动排序：调整 openIds 顺序
  function reorderProjects(from, to) {
    const list = [...state.openIds];
    if (from < 0 || from >= list.length || to < 0 || to >= list.length) return snapshot();
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    state.openIds = list;
    persist();
    eventBus.publish('projectChanged', snapshot());
    return snapshot();
  }

  // 连接远程主机：先建 SSH 探测，成功解析远端家目录/目标目录后登记为远程项目并激活
  async function connectRemote(profile) {
    const host = String(profile.host || '').trim();
    const user = String(profile.user || '').trim();
    if (!host || !user) {
      const error = new Error('缺少字段: 主机/用户名');
      error.status = 400;
      throw error;
    }
    const remote = {
      host,
      port: Number(profile.port) || 22,
      user,
      authType: profile.authType === 'key' ? 'key' : 'password',
      password: profile.authType === 'key' ? '' : String(profile.password || ''),
      privateKeyPath: profile.authType === 'key' ? String(profile.privateKeyPath || '').trim() : '',
    };
    await remoteSsh.testConnection(remote);
    const target = String(profile.root || '.').trim() || '.';
    const resolved = (await remoteSsh.execRemote(remote, `cd ${remoteSsh.quoteArg(target)} && pwd`)).trim();
    const root = resolved.split('\n').pop();
    const id = `remote:${remote.user}@${remote.host}:${remote.port}:${root}`;
    let project = findProject(id);
    if (!project) {
      project = { id, kind: 'remote', name: root.split('/').filter(Boolean).pop() || remote.host, root, ...remote, createdAt: Date.now() };
      state.projects.push(project);
    } else {
      Object.assign(project, remote);
    }
    if (!state.openIds.includes(id)) state.openIds.push(id);
    activate(project);
    return snapshot();
  }

  function list() {
    return snapshot();
  }

  function activeId() {
    return state.activeId || null;
  }

  // 默认项目：首个打开项（存量数据迁移的归属项目）
  function defaultProjectId() {
    return state.openIds[0] || state.activeId || null;
  }

  return {
    initialize, onActivate, list, active, activeId, defaultProjectId,
    ensureLocal, openLocal: (folder) => { ensureLocal(folder, { activate: true }); return snapshot(); },
    connectRemote, switchProject, closeProject, closeOthers, reorderProjects,
  };
}

module.exports = { createProjectService };
