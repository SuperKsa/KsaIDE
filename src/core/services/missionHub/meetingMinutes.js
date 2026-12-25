// 会议纪要生成（纯函数）：以真实发言与结论为准生成完整 Markdown，并按会议分文件命名。
// 路径：{dataDir}/会议/{会议名称}_{YYYYMMDD-HHmmss}.md（任务目录统一在 .ksaIDE/Data/{讨论名}/{任务名}/ 下）。
const pad = (value) => String(value).padStart(2, '0');

function safeName(name) {
  return String(name || '会议')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || '会议';
}

function fileStamp(ts) {
  const date = new Date(ts || Date.now());
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

// 每场会议独立文件：落在任务目录的 会议/ 下，同名会议用时间戳区分，不会互相覆盖
function meetingDocPath(title, ts, dataDir = '.ksaIDE') {
  return `${String(dataDir || '.ksaIDE').replace(/\/+$/, '')}/会议/${safeName(title)}_${fileStamp(ts)}.md`;
}

function buildMeetingMinutes({ title, agenda, original, qa, spoken, conclusion, takeaways, roles, createdAt }) {
  const roleNames = (roles || []).map((item) => (typeof item === 'string' ? item : item.label || item.code || '')).filter(Boolean);
  const lines = [
    `# ${title || '需求确认会议'}`,
    '',
    `- 会议时间：${new Date(createdAt || Date.now()).toLocaleString('zh-CN')}`,
    `- 参会岗位：${roleNames.join('、') || '—'}`,
  ];
  if (agenda) lines.push(`- 会议议题：${String(agenda).replace(/\s+/g, ' ').trim()}`);
  lines.push('', '## 一、原始需求', '', String(original || '').trim() || '（无）', '');
  lines.push('## 二、需求确认记录', '', String(qa || '').trim() || '（无）', '');
  lines.push('## 三、发言记录', '');
  (spoken || []).forEach((item) => {
    lines.push(`### ${item.speaker || '发言人'}`, '', String(item.content || '').trim(), '');
  });
  lines.push('## 四、会议结论', '', String(conclusion || '').trim() || '（无）', '');
  if (Array.isArray(takeaways) && takeaways.length) {
    lines.push('## 五、共识与待办', '', ...takeaways.map((item) => `- ${item}`), '');
  }
  return lines.join('\n');
}

module.exports = { buildMeetingMinutes, meetingDocPath, safeName };
