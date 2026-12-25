// 任务产物目录约定：所有任务级文档统一放到 .ksaIDE/Data/{讨论名}/{任务名}/（需求计划.md、会议/、岗位/、任务总结.md）。
// 标题变化时目录随标题自动重命名并迁移文件；.ksaIDE/Skill 属于项目级共享技能目录，不在本迁移范围。
const fs = require('node:fs');
const path = require('node:path');

function safeSegment(text, fallback = '任务') {
  return String(text || '')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || fallback;
}

// 同一讨论下任务重名时自动追加序号，避免多个任务混写同一目录
function uniqueMissionDataDir(allMissions, title, discussionTitle, selfId = '') {
  const base = `.ksaIDE/Data/${safeSegment(discussionTitle, '讨论')}/${safeSegment(title, '任务')}`;
  const used = new Set((allMissions || [])
    .filter((item) => item && item.id !== selfId && item.dataDir)
    .map((item) => item.dataDir));
  if (!used.has(base)) return base;
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${base}-${index}`;
    if (!used.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

function localPath(project, relativePath) {
  if (!project || !project.root || project.kind === 'remote') return '';
  return path.join(project.root, ...String(relativePath || '').split('/').filter(Boolean));
}

// 目录迁移：把旧 task 目录整体移动到新标题目录（本地项目）
function relocateMissionDir(project, fromRel, toRel) {
  if (!fromRel || !toRel || fromRel === toRel) return { moved: false };
  const from = localPath(project, fromRel);
  const to = localPath(project, toRel);
  if (!from || !to) return { moved: false };
  try {
    if (!fs.existsSync(from)) return { moved: false };
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    return { moved: true };
  } catch (error) {
    console.warn(`[missionHub] 任务目录重命名失败 ${fromRel} -> ${toRel}: ${error.message}`);
    return { moved: false };
  }
}

// 文档元数据里的路径同步替换（需求计划、会议纪要、任务总结、岗位文档）
function remapDocPaths(documents, fromRel, toRel) {
  if (!fromRel || !toRel || fromRel === toRel) return documents || [];
  return (documents || []).map((doc) => {
    if (!doc || !doc.path) return doc;
    const filePath = String(doc.path).replace(/\\/g, '/');
    if (!filePath.startsWith(`${fromRel}/`) && filePath !== fromRel) return doc;
    return { ...doc, path: `${toRel}${filePath.slice(fromRel.length)}` };
  });
}

function remapSinglePath(value, fromRel, toRel) {
  const filePath = String(value || '').replace(/\\/g, '/');
  if (!filePath || !fromRel || fromRel === toRel) return value;
  if (filePath === fromRel || filePath.startsWith(`${fromRel}/`)) return `${toRel}${filePath.slice(fromRel.length)}`;
  return value;
}

module.exports = { safeSegment, uniqueMissionDataDir, relocateMissionDir, remapDocPaths, remapSinglePath };
