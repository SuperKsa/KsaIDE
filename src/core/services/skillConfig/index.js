// IdeSkill 配置加载服务：统一读取 config/skill/IdeSkill 下的提示词、岗位 Agent、技能、工具注册表、策略与模型协议
// 单一事实源：运行时所有 AI 阶段提示词与工具契约都从这里取，不在代码里散落硬编码文案
const fs = require('node:fs');
const path = require('node:path');

// 默认配置根：solo-studio/config/skill/IdeSkill（可用 SOLO_IDE_SKILL_DIR 覆盖，便于隔离测试）
const defaultRoot = path.resolve(__dirname, '..', '..', '..', '..', 'config', 'skill', 'IdeSkill');

const readText = (file) => fs.readFileSync(file, 'utf8');
const readJson = (file) => JSON.parse(readText(file));

// SKILL.md frontmatter 解析：只取 name/description 单行字段，正文保留原文
function parseSkill(file) {
  const raw = readText(file);
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const meta = {};
  if (match) {
    match[1].split(/\r?\n/).forEach((line) => {
      const index = line.indexOf(':');
      if (index > 0) meta[line.slice(0, index).trim()] = line.slice(index + 1).trim();
    });
  }
  const id = path.basename(path.dirname(file));
  return {
    id,
    name: meta.name || id,
    description: meta.description || '',
    path: file,
    content: match ? raw.slice(match[0].length).trim() : raw.trim(),
  };
}

function createSkillConfig({ root } = {}) {
  const configRoot = root || process.env.SOLO_IDE_SKILL_DIR || defaultRoot;
  const manifestPath = path.join(configRoot, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`IdeSkill 配置缺失: ${manifestPath}`);
  }
  const manifest = readJson(manifestPath);
  const resolve = (relative) => path.join(configRoot, relative);

  const prompts = {};
  Object.entries(manifest.prompts || {}).forEach(([name, relative]) => {
    const file = resolve(relative);
    if (!fs.existsSync(file)) throw new Error(`IdeSkill 提示词缺失: ${relative}`);
    prompts[name] = readText(file).trim();
  });

  const agents = (manifest.agents || []).map((relative) => {
    const file = resolve(relative);
    if (!fs.existsSync(file)) throw new Error(`IdeSkill Agent 配置缺失: ${relative}`);
    const info = readJson(file);
    return { ...info, prompt: info.prompt || 'coding' };
  });
  const agentById = new Map(agents.map((item) => [item.id, item]));

  const skills = (manifest.skills || []).map((relative) => parseSkill(resolve(relative)));
  const skillById = new Map(skills.map((item) => [item.id, item]));
  const skillByName = new Map(skills.map((item) => [item.name, item]));

  const toolRegistry = readJson(resolve(manifest.tools));
  const tools = toolRegistry.tools || [];
  const toolByName = new Map(tools.map((item) => [item.name, item]));

  const policies = {};
  Object.entries(manifest.policies || {}).forEach(([name, relative]) => {
    policies[name] = readJson(resolve(relative));
  });

  const providers = {};
  Object.entries((manifest.providers && manifest.providers.adapters) || {}).forEach(([name, relative]) => {
    providers[name] = readJson(resolve(relative));
  });

  // 技能目录（给系统提示词里列出可用技能，模型据此调用 load_skill）
  function skillCatalog() {
    return skills.map((item) => `- ${item.id}: ${item.description.split(/[。.;]/)[0]}`).join('\n');
  }

  // 某岗位的完整系统提示词 = 通用系统提示词 + 岗位阶段提示词 + 可用技能目录
  function systemFor(agentId, stagePromptName) {
    const agent = agentId ? agentById.get(agentId) : null;
    const parts = [prompts.system || ''];
    const stage = stagePromptName || (agent && agent.prompt);
    if (stage && prompts[stage] && stage !== 'system') parts.push(prompts[stage]);
    if (agent && (agent.skills || []).length) {
      const own = agent.skills.map((id) => skillById.get(id)).filter(Boolean)
        .map((item) => `- ${item.id}: ${item.description.split(/[。.;]/)[0]}`).join('\n');
      if (own) parts.push(`## 当前岗位可用技能\n\n${own}`);
    } else if (skillCatalog()) {
      parts.push(`## 可用技能\n\n${skillCatalog()}`);
    }
    return parts.filter(Boolean).join('\n\n');
  }

  // 模型可见工具定义（OpenAI function calling 格式），allowedNames 缺省为全部
  function toolDefs(allowedNames) {
    const allow = Array.isArray(allowedNames) ? new Set(allowedNames) : null;
    return tools
      .filter((item) => !allow || allow.has(item.name))
      .map((item) => ({
        type: 'function',
        function: { name: item.name, description: item.description, parameters: item.input },
      }));
  }

  function loadSkill(idOrName) {
    const found = skillById.get(idOrName) || skillByName.get(idOrName) || skills.find((item) => item.name === idOrName);
    if (!found) {
      const error = new Error(`技能不存在: ${idOrName}`);
      error.status = 404;
      throw error;
    }
    return { directory: path.dirname(found.path), content: found.content, id: found.id, name: found.name };
  }

  function summary() {
    return {
      name: manifest.name,
      version: manifest.version,
      protocol: manifest.protocol,
      root: configRoot,
      prompts: Object.keys(prompts),
      agents: agents.map((item) => ({ id: item.id, roleLabel: item.roleLabel, mode: item.mode })),
      skills: skills.map((item) => ({ id: item.id, name: item.name, description: item.description })),
      tools: tools.map((item) => ({ name: item.name, permission: item.permission })),
      policies: Object.keys(policies),
      providers: Object.keys(providers),
    };
  }

  return {
    root: configRoot,
    manifest,
    prompts,
    prompt: (name) => prompts[name] || '',
    agents,
    agent: (id) => agentById.get(id) || null,
    skills,
    skill: (idOrName) => skillById.get(idOrName) || skillByName.get(idOrName) || null,
    tools,
    tool: (name) => toolByName.get(name) || null,
    policies,
    policy: (name) => policies[name] || null,
    providers,
    provider: (id) => providers[id] || providers[manifest.protocol] || null,
    protocol: manifest.protocol,
    skillCatalog,
    systemFor,
    toolDefs,
    loadSkill,
    summary,
  };
}

module.exports = { createSkillConfig };
