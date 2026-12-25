// 需求计划.md：主卡片任务的白盒事实源（用户原话与完整 QA、理解演进、会议结论、任务框架、后续计划、工作记录、交付）。
// 纯函数生成；用户可在编辑器中手动修改本文件，下一阶段推进/岗位执行前会重新读取并作为事实源。
const pad = (value) => String(value).padStart(2, '0');
function timeText(ts) {
  if (!ts) return '';
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function buildPlanDocument(mission, { discussionTitle = '', updatedAt = Date.now() } = {}) {
  const lines = [];
  lines.push(`# 需求计划 · ${mission.title || '未命名任务'}`);
  lines.push('');
  lines.push(`- 讨论：${discussionTitle || '讨论'}`);
  lines.push(`- 任务 ID：${mission.id}`);
  lines.push(`- 当前状态：${mission.status || 'clarifying'}`);
  lines.push(`- 更新时间：${timeText(updatedAt)}`);
  lines.push('');
  lines.push('> 本文件是主卡片任务的白盒事实源，记录与用户的沟通过程、决策、任务大框架、后续计划与工作记录；可直接修改，系统在下一阶段推进/岗位执行前会重新读取本文件。');
  lines.push('');

  lines.push('## 一、用户原话与问答');
  lines.push('');
  lines.push('### 用户原始需求与后续补充');
  lines.push('');
  (mission.commandLog || []).forEach((entry) => {
    lines.push(`- [${timeText(entry.ts)}] ${String(entry.content || '').trim()}`);
  });
  if (!(mission.commandLog || []).length) lines.push('- （暂无）');
  lines.push('');
  lines.push('### 澄清问答');
  lines.push('');
  const questions = (mission.clarify && mission.clarify.questions) || [];
  if (!questions.length) lines.push('- （暂无）');
  questions.forEach((question, index) => {
    const answer = question.customAnswer || question.answer || '（未确认）';
    lines.push(`${index + 1}. **Q：${question.q}**`);
    if (question.hint) lines.push(`   - 提示：${question.hint}`);
    if (Array.isArray(question.options) && question.options.length) {
      lines.push(`   - 选项：${question.options.map((option) => option.label).join(' / ')}`);
    }
    lines.push(`   - A：${answer}`);
  });
  lines.push('');

  lines.push('## 二、总监理解');
  lines.push('');
  const understanding = (mission.understanding && mission.understanding.lines) || [];
  if (understanding.length) understanding.forEach((line) => lines.push(`- ${line}`));
  else lines.push('- （暂无）');
  lines.push('');

  if (mission.meetingConclusion || mission.meetingDocPath) {
    lines.push('## 三、会议结论');
    lines.push('');
    lines.push(mission.meetingConclusion || '（暂无结论）');
    if (mission.meetingDocPath) lines.push('', `> 会议纪要：\`${mission.meetingDocPath}\``);
    lines.push('');
  }

  lines.push('## 四、任务大框架（工作安排）');
  lines.push('');
  const plan = mission.plan || { items: [] };
  if (plan.overview) lines.push(`> ${plan.overview}`, '');
  const planItems = plan.items || [];
  if (!planItems.length) lines.push('- （待生成）');
  const subtaskByPlan = new Map((mission.subtasks || []).map((subtask) => [subtask.planItemId, subtask]));
  planItems.forEach((item) => {
    const subtask = subtaskByPlan.get(item.id);
    const deps = (item.dependsOn || []).length ? `（前置：${item.dependsOn.join('、')}）` : '';
    const statusText = subtask ? `【${subtask.status === 'done' ? '已完成' : subtask.status === 'running' ? '执行中' : subtask.status === 'paused' ? '已暂停' : '待开始'}】` : '';
    lines.push(`- ${item.id}｜${item.roleLabel || item.role}｜**${item.title}** ${statusText}${deps}`);
    lines.push(`  - ${item.detail || ''}`);
  });
  lines.push('');

  lines.push('## 五、后续计划');
  lines.push('');
  const delivery = mission.delivery || {};
  const followUps = (mission.followUps || []).filter((item) => item && item.text);
  const remaining = (delivery.remaining || []).filter(Boolean);
  const merged = [];
  followUps.forEach((item) => merged.push(`- [${item.status === 'started' ? 'x' : ' '}] ${item.text}`));
  remaining.forEach((item) => { if (!followUps.some((follow) => String(follow.text).trim() === String(item).trim())) merged.push(`- [ ] ${item}`); });
  if (!merged.length) lines.push('- （暂无）');
  else lines.push(...merged);
  lines.push('');

  lines.push('## 六、工作记录');
  lines.push('');
  const subtasks = mission.subtasks || [];
  if (!subtasks.length) lines.push('- （岗位尚未开始执行）');
  subtasks.forEach((subtask) => {
    const statusLabel = subtask.status === 'done' ? '已完成' : subtask.status === 'running' ? '执行中' : subtask.status === 'paused' ? '已暂停' : '待开始';
    lines.push(`### ${subtask.badge || subtask.roleLabel}｜${subtask.title}`);
    lines.push('');
    lines.push(`- 岗位：${subtask.roleLabel}　状态：${statusLabel}${subtask.resultSummary ? `　总结：${subtask.resultSummary}` : ''}`);
    (subtask.steps || []).forEach((step, index) => {
      lines.push(`- 步骤 ${index + 1}：${step.title} — ${String(step.detail || '').slice(0, 200)}`);
    });
    (subtask.changed || []).forEach((change) => lines.push(`- 改动文件：\`${change.path}\`（+${change.additions || 0} / -${change.deletions || 0}）`));
    if ((subtask.remaining || []).length) lines.push(`- 未完成：${subtask.remaining.join('；')}`);
    lines.push('');
  });

  if ((delivery.completed || []).length || (delivery.finalDeliverables || []).length || (delivery.artifacts || []).length) {
    lines.push('## 七、最终交付与产出物');
    lines.push('');
    if ((delivery.completed || []).length) {
      lines.push('### 已完成工作');
      lines.push('');
      delivery.completed.forEach((item) => lines.push(`- ${item}`));
      lines.push('');
    }
    if ((delivery.finalDeliverables || []).length) {
      lines.push('### 最终交付');
      lines.push('');
      delivery.finalDeliverables.forEach((item) => lines.push(`- \`${item.path}\`${item.summary ? `｜${item.summary}` : ''}`));
      lines.push('');
    }
    if ((delivery.artifacts || []).length) {
      lines.push('### 产出物');
      lines.push('');
      delivery.artifacts.forEach((item) => lines.push(`- \`${item.path}\`（+${item.additions || 0} / -${item.deletions || 0}）`));
      lines.push('');
    }
  }
  return `${lines.join('\n').trim()}\n`;
}

module.exports = { buildPlanDocument };
