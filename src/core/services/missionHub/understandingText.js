// 需求理解文本派生：规则内核生成理解行（纯函数，不依赖 store/engine）
// 长文需求计划由 planDoc.js 统一维护为任务目录下的 需求计划.md，这里不再生成旧版需求理解文档

// 规则内核理解：按已确认问答与补充指令累积，保证无模型时理解也随沟通逐步清晰
function buildRuleUnderstanding(mission) {
  const lines = [];
  const first = mission.commandLog && mission.commandLog[0] ? mission.commandLog[0].content : mission.title;
  if (first) lines.push(`要做的事：${String(first).slice(0, 56)}`);
  (mission.clarify && mission.clarify.questions ? mission.clarify.questions : []).forEach((question) => {
    if (!question.answer) return;
    const title = String(question.q || '').replace(/[？?]\s*$/, '').slice(0, 24);
    lines.push(`已确认「${title}」：${String(question.answer).slice(0, 48)}`);
  });
  (mission.commandLog || []).slice(1).forEach((item) => {
    if (item && item.content) lines.push(`补充要求：${String(item.content).slice(0, 52)}`);
  });
  return lines.slice(0, 5);
}

module.exports = { buildRuleUnderstanding };
