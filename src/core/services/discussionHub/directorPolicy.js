// 产品总监策略：M4 规则化模拟（无真 LLM）——单一函数，输入用户消息，输出总监响应计划
// 产品哲学来源（用户对话记录第三组）："产品总监应该在聊天室里分配不同角色召开子会议"
// M5 接真 agent 后本函数替换为真实总监模型调用，输出结构（reply + submeeting）保持不变

// 需求类消息关键词：命中才触发总监响应，闲聊不骚扰用户（"不要任何小事都来骚扰用户"）
const needKeywords = ['需求', '希望', '想要', '要做', '开发', '实现', '功能', '优化', '页面', '软件', '系统', '工具', '产品', '重构'];

// 角色分配表：按消息主题匹配参与角色，表外组合走默认拆解席位
const rolePlans = [
  { match: ['界面', 'UI', 'ui', '视觉', '样式', '布局', '设计'], topic: '视觉与交互', roles: ['产品总监', 'UI 设计师', '前端开发'] },
  { match: ['架构', '性能', '并发', '重构', '结构'], topic: '架构与性能', roles: ['产品总监', '架构师', '服务端开发'] },
  { match: ['测试', '验收', '质量', 'bug', 'BUG'], topic: '测试与验收', roles: ['产品总监', '测试工程师', '评审'] },
];
const defaultPlan = { topic: '需求拆解', roles: ['产品总监', '架构师', '开发工程师'] };

function directorPolicy(message) {
  // 只对用户消息作答；未命中需求关键词的闲聊不触发分配（M5 起由真实总监自行判断语义）
  if (message.role !== 'user') return null;
  if (!needKeywords.some((word) => message.content.includes(word))) return null;

  const plan = rolePlans.find((entry) => entry.match.some((word) => message.content.includes(word))) || defaultPlan;
  const request = message.content.length > 40 ? `${message.content.slice(0, 40)}…` : message.content;
  const title = `子会议 · ${plan.topic}`;

  // 结构化分配消息：理解确认 + 子会议分配（含参与角色与议题）
  const reply = [
    '【理解确认】' + request,
    '【子会议分配】',
    `已召集「${title}」，参与角色：${plan.roles.join('、')}`,
    `议题：${request}`,
    '（M4 规则化模拟，M5 接真 agent 后由真实总监产出）',
  ].join('\n');

  return { reply, submeeting: { title, roles: plan.roles, agenda: request } };
}

module.exports = { directorPolicy };
