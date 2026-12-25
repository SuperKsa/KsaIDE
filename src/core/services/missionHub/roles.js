// 岗位解析单一事实源：配置优先（IdeSkill agents 的 id / roleLabel / badge），历史别名仅做兼容，未知岗位保留原值。
// plan.js（计划归一/校验）、missionHub（计划生成与子任务执行）与视图派生共用这一份解析，不再各自维护映射表。
const roleLabels = {
  director: '总监',
  research: '调研',
  design: '设计',
  frontend: '前端',
  backend: '后端',
  testing: '测试',
  environment: '环境',
  general: '岗位',
};

// 历史数据兼容：旧规则模板/旧计划项里的中英文别名映射回内置岗位 id；未知岗位不走别名，原样保留
const roleAliasMap = {
  designer: 'design', ui: 'design', ux: 'design', 设计: 'design', 设计师: 'design', 建模: 'design', modeling: 'design',
  dev: 'frontend', developer: 'frontend', engineer: 'frontend', front: 'frontend', 前端: 'frontend', 前端开发: 'frontend',
  server: 'backend', api: 'backend', 后端: 'backend', 后端开发: 'backend', 服务端: 'backend', 架构师: 'backend',
  test: 'testing', qa: 'testing', 测试: 'testing', 测试工程师: 'testing',
  env: 'environment', devops: 'environment', 环境: 'environment', 部署: 'environment',
  research: 'research', 调研: 'research', 产品: 'research', 产品经理: 'research',
};

function agentList(agents) {
  return Array.isArray(agents) ? agents.filter((item) => item && item.id) : [];
}

function withConfiguredLabel(role, agents, fallbackLabel) {
  const target = agentList(agents).find((agent) => agent.id === role);
  return { role, roleLabel: (target && target.roleLabel) || roleLabels[role] || fallbackLabel || role };
}

// 解析岗位：配置里的 id / 中文名 / 徽标优先，其次兼容别名与常见中文变体，最后原样保留未知岗位
function resolveRole(input, agents = []) {
  const raw = String(input || '').trim();
  if (!raw) return { role: 'general', roleLabel: roleLabels.general };
  const lower = raw.toLowerCase();
  const list = agentList(agents);
  const exact = list.find((agent) => (
    String(agent.id).toLowerCase() === lower
    || String(agent.roleLabel || '').trim() === raw
    || String(agent.badge || '').trim() === raw
  ));
  if (exact) return { role: exact.id, roleLabel: exact.roleLabel || exact.id };
  const alias = roleAliasMap[lower] || roleAliasMap[raw];
  if (alias) return withConfiguredLabel(alias, list, raw);
  if (/design|设计|ui|ux/i.test(raw)) return withConfiguredLabel('design', list, raw);
  if (/front|前端/i.test(raw)) return withConfiguredLabel('frontend', list, raw);
  if (/back|server|api|后端|服务/i.test(raw)) return withConfiguredLabel('backend', list, raw);
  if (/test|qa|测试/i.test(raw)) return withConfiguredLabel('testing', list, raw);
  if (/env|deploy|环境|部署/i.test(raw)) return withConfiguredLabel('environment', list, raw);
  if (/research|调研|产品/i.test(raw)) return withConfiguredLabel('research', list, raw);
  // 未知岗位不静默改写：保留原始 code 与展示名，供后续动态岗位 Skill 识别
  return { role: raw, roleLabel: raw };
}

function createRoleResolver(engine) {
  // 每次解析时取最新岗位列表：项目 .ksaIDE/Skill/岗位 可在运行期间新增或切换项目变化
  return (input) => resolveRole(input, engine && typeof engine.listAgents === 'function' ? engine.listAgents() : []);
}

function createCanonicalRole(engine) {
  const resolve = createRoleResolver(engine);
  return (role) => resolve(role).role;
}

module.exports = { roleLabels, roleAliasMap, resolveRole, createRoleResolver, createCanonicalRole };
