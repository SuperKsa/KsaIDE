// 项目级动态岗位 Skill 加载（问题沟通 §8.2）：.ksaIDE/Skill/岗位/*.md 定义动态岗位，.ksaIDE/Skill/通用/*.md 为跨岗位通用技能。
// 岗位文件格式：可选 frontmatter（name / roleLabel / badge / description / tools），正文即岗位主 Skill；
// 正文中的 ${date}/${time}/${workspace}/${taskTitle} 等变量在送入模型前由 variables.js 替换。
const fs = require('node:fs');
const path = require('node:path');

const ROLE_DIR = '岗位';
const GENERAL_DIR = '通用';
// 动态岗位默认具备读写与命令能力，保证非开发岗位也能真实产出文件；可在岗位 frontmatter 用 tools 覆盖
const defaultTools = ['list_dir', 'read_file', 'search_files', 'find_files', 'write_file', 'edit_file', 'run_command', 'load_skill'];

function parseFrontmatter(raw) {
  const text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return { meta: {}, body: text.trim() };
  const meta = {};
  match[1].split('\n').forEach((line) => {
    const index = line.indexOf(':');
    if (index > 0) meta[line.slice(0, index).trim()] = line.slice(index + 1).trim();
  });
  return { meta, body: text.slice(match[0].length).trim() };
}

function firstParagraph(body) {
  const line = String(body || '').split('\n').map((item) => item.trim()).find((item) => item && !item.startsWith('#'));
  return line ? line.slice(0, 80) : '';
}

function parseRoleFile(file) {
  const { meta, body } = parseFrontmatter(fs.readFileSync(file, 'utf8'));
  const fallback = path.basename(file, '.md');
  const id = String(meta.name || meta.id || fallback).trim();
  const roleLabel = String(meta.roleLabel || meta.badge || id).trim();
  const tools = meta.tools ? String(meta.tools).split(/[,，\s]+/).filter(Boolean) : defaultTools.slice();
  return {
    id,
    role: id,
    roleLabel,
    badge: String(meta.badge || roleLabel).trim(),
    description: String(meta.description || '').trim() || firstParagraph(body),
    tools,
    skills: [],
    prompt: 'coding',
    mode: 'subagent',
    source: 'project',
    path: file,
    content: body,
  };
}

function createProjectSkillService({ fileService }) {
  const projectRoot = () => {
    const project = fileService && fileService.project ? fileService.project() : null;
    if (!project || project.kind === 'remote' || !project.root) return '';
    return String(project.root);
  };
  const skillRoot = () => {
    const root = projectRoot();
    return root ? path.join(root, '.ksaIDE', 'Skill') : '';
  };
  const listMarkdown = (dir) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
        .map((entry) => ({ name: path.basename(entry.name, '.md'), file: path.join(dir, entry.name) }));
    } catch {
      return [];
    }
  };

  function roles() {
    const root = skillRoot();
    if (!root) return [];
    return listMarkdown(path.join(root, ROLE_DIR)).map((item) => {
      try { return parseRoleFile(item.file); } catch (error) { console.warn(`[projectSkill] 解析岗位 Skill 失败 ${item.file}: ${error.message}`); return null; }
    }).filter(Boolean);
  }

  function generals() {
    const root = skillRoot();
    if (!root) return [];
    return listMarkdown(path.join(root, GENERAL_DIR)).map((item) => {
      try {
        const { meta, body } = parseFrontmatter(fs.readFileSync(item.file, 'utf8'));
        return {
          id: String(meta.name || item.name).trim(),
          name: String(meta.name || item.name).trim(),
          description: String(meta.description || '').trim() || firstParagraph(body),
          content: body,
          path: item.file,
          source: 'project',
        };
      } catch (error) {
        console.warn(`[projectSkill] 解析通用 Skill 失败 ${item.file}: ${error.message}`);
        return null;
      }
    }).filter(Boolean);
  }

  function findRole(idOrName) {
    const key = String(idOrName || '').trim();
    if (!key) return null;
    return roles().find((role) => role.id === key || role.roleLabel === key || role.badge === key) || null;
  }

  // 供 load_skill 工具按 id 或中文名加载：先岗位主 Skill，再通用 Skill
  function loadContent(idOrName) {
    const role = findRole(idOrName);
    if (role) return { id: role.id, name: role.roleLabel, content: role.content, directory: path.dirname(role.path), kind: 'role' };
    const key = String(idOrName || '').trim();
    const general = generals().find((item) => item.id === key || item.name === key);
    if (general) return { id: general.id, name: general.name, content: general.content, directory: path.dirname(general.path), kind: 'general' };
    return null;
  }

  // 供 /api/ide-skill 合并给前端（岗位菜单、任务看板筛选随项目 Skill 实时变化）
  function summary() {
    return {
      agents: roles().map((role) => ({ id: role.id, roleLabel: role.roleLabel, badge: role.badge, description: role.description, source: 'project' })),
      skills: generals().map((item) => ({ id: item.id, name: item.name, description: item.description, source: 'project' })),
    };
  }

  return { roles, generals, findRole, loadContent, summary, skillRoot };
}

module.exports = { createProjectSkillService, parseFrontmatter, parseRoleFile };
