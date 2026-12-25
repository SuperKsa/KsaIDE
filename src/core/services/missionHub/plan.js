// 工作安排领域模型：计划项归一、兼容旧 stages、DAG 校验与生成期依赖净化。
// 这里只放纯函数，不依赖 store/engine/HTTP；岗位解析统一委托 roles.js（可注入配置感知的 resolver）。
const { resolveRole } = require('./roles');

// 单个计划项归一：缺省 id 按数组位置确定性生成，保证同一 mission 多次派生 id 稳定
function normalizePlanItem(item, index, resolve = resolveRole) {
  const source = item && typeof item === 'object' ? item : { title: String(item || '') };
  const text = String(source.text || '').trim();
  const title = String(source.title || text || '').trim() || `计划项 ${index + 1}`;
  const detail = String(source.detail || text || title).trim();
  const mapped = resolve(source.role || source.roleLabel);
  const roleCode = mapped.role;
  const roleLabel = String(source.roleLabel || '').trim() || mapped.roleLabel;
  const normalized = {
    id: String(source.id || `pi-${index + 1}`),
    title,
    detail,
    role: roleCode,
    roleLabel: roleLabel || '岗位',
    dependsOn: Array.isArray(source.dependsOn) ? [...new Set(source.dependsOn.map(String).filter(Boolean))] : [],
  };
  if (source.stage) normalized.stage = String(source.stage);
  if (source.draftId) normalized.draftId = String(source.draftId);
  return normalized;
}

function normalizePlanItems(items, resolve = resolveRole) {
  return (Array.isArray(items) ? items : []).map((item, index) => normalizePlanItem(item, index, resolve));
}

// 工作安排视图：优先新 items；其次旧 stages 拍平（保留阶段名）；最后从子任务派生
function normalizePlan(plan, subtasks, resolve = resolveRole) {
  if (plan && Array.isArray(plan.items) && plan.items.length) {
    return { title: '工作安排', overview: String(plan.overview || ''), items: normalizePlanItems(plan.items, resolve) };
  }
  if (plan && Array.isArray(plan.stages) && plan.stages.length) {
    const items = [];
    plan.stages.forEach((stage) => {
      const stageName = String((stage && stage.name) || '').trim();
      ((stage && stage.items) || []).forEach((stageItem) => {
        const text = String((stageItem && (stageItem.text || stageItem.title)) || '').trim();
        if (!text && !(stageItem && stageItem.title)) return;
        items.push(normalizePlanItem({
          title: text || stageItem.title,
          detail: text || stageItem.title,
          role: stageItem && stageItem.role,
          roleLabel: stageItem && stageItem.roleLabel,
          stage: stageName,
        }, items.length, resolve));
      });
    });
    if (items.length) return { title: '工作安排', overview: String(plan.overview || ''), items };
  }
  if (Array.isArray(subtasks) && subtasks.length) {
    return {
      title: '工作安排',
      overview: String((plan && plan.overview) || ''),
      items: subtasks.map((sub, index) => normalizePlanItem({
        id: sub.planItemId || `pi-${index + 1}`,
        title: sub.title,
        detail: sub.detail,
        role: sub.role,
        roleLabel: sub.roleLabel,
        dependsOn: sub.dependsOnPlanIds || [],
      }, index, resolve)),
    };
  }
  return null;
}

// 计划项校验：非空、id 唯一、依赖存在、禁止自引用与循环依赖（DAG）
function validatePlanItems(input, resolve = resolveRole) {
  if (!Array.isArray(input) || !input.length) return { ok: false, error: '工作安排至少包含一个计划项' };
  const items = normalizePlanItems(input, resolve);
  const ids = new Set(items.map((item) => item.id));
  if (ids.size !== items.length) return { ok: false, error: '计划项 id 存在重复' };
  for (const item of items) {
    if (item.dependsOn.includes(item.id)) return { ok: false, error: `「${item.title}」不能把自己设为前置依赖` };
    for (const dep of item.dependsOn) {
      if (!ids.has(dep)) return { ok: false, error: `「${item.title}」依赖了不存在的计划项` };
    }
  }
  const visitState = new Map();
  const visit = (id) => {
    if (visitState.get(id) === 1) return true;
    if (visitState.get(id) === 0) return false;
    visitState.set(id, 0);
    const item = items.find((candidate) => candidate.id === id);
    const deps = item ? item.dependsOn : [];
    for (const dep of deps) {
      if (!visit(dep)) return false;
    }
    visitState.set(id, 1);
    return true;
  };
  for (const item of items) {
    if (!visit(item.id)) return { ok: false, error: '前置依赖存在循环，无法确定执行顺序' };
  }
  return { ok: true, items };
}

// 生成期净化：LLM 产出的 dependsOn 可能引用不存在/自身/成环或重复 id，直接进入 planning 会让 UI 无法移除而永久 400。
// 仅用于 LLM 生成路径；用户 PUT/confirm 仍走 validatePlanItems 严格拒绝，不静默修正。
function sanitizePlanDependencies(input, resolve = resolveRole) {
  const items = normalizePlanItems(input, resolve);
  // 显式 id 重复时保留首项，后续重复项重编 id，避免整份计划永远无法通过 PUT/confirm
  const seen = new Set();
  items.forEach((item, index) => {
    if (seen.has(item.id)) {
      let nextId = `pi-${index + 1}`;
      let suffix = 1;
      while (seen.has(nextId)) nextId = `pi-${index + 1}-${suffix++}`;
      item.id = nextId;
    }
    seen.add(item.id);
  });
  const ids = new Set(items.map((item) => item.id));
  const state = new Map();
  const clean = (item) => {
    state.set(item.id, 1);
    item.dependsOn = item.dependsOn.filter((dep) => {
      if (!ids.has(dep) || dep === item.id) return false;
      if (state.get(dep) === 1) return false; // 回边成环，优先保留先访问的依赖顺序
      if (!state.has(dep)) {
        const target = items.find((candidate) => candidate.id === dep);
        if (target) clean(target);
      }
      return true;
    });
    state.set(item.id, 2);
  };
  items.forEach((item) => { if (!state.has(item.id)) clean(item); });
  return items;
}

// 规则内核的默认工作安排：把岗位模板直接映射为可确认计划项，保证未接模型时卡片也有完整框架
function buildFallbackPlan(subtasks) {
  const list = subtasks || [];
  const planRoles = new Set(['research', 'design', 'testing']);
  return {
    title: '工作安排',
    overview: '先确认需求与方案，再按岗位并行执行，最后统一验证并归档交付。',
    items: list.map((item, index) => normalizePlanItem({
      id: `pi-${index + 1}`,
      title: item.title || `${item.roleLabel || '岗位'}任务`,
      detail: item.detail || '',
      role: item.role,
      roleLabel: item.roleLabel,
      stage: planRoles.has(item.role) ? '第一阶段：需求与方案' : '第二阶段：执行与验证',
    }, index)),
  };
}

module.exports = {
  canonicalPlanRole: resolveRole,
  normalizePlanItem,
  normalizePlanItems,
  normalizePlan,
  validatePlanItems,
  sanitizePlanDependencies,
  buildFallbackPlan,
};
