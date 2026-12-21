// 产品总监策略：M4 规则化模拟（无真 LLM）——单一函数，输入用户消息，输出总监响应计划
// 产品哲学来源（用户对话记录第三组）："产品总监应该在聊天室里分配不同角色召开子会议"
// 精修优先级：开会/遇难题（召集 kind:'meeting' 会议）> 原需求关键词（拆解 kind:'submeeting' 子会议，行为不变）

// 需求类消息关键词：命中才触发总监响应，闲聊不骚扰用户（"不要任何小事都来骚扰用户"）
const needKeywords = ['需求', '希望', '想要', '要做', '开发', '实现', '功能', '优化', '页面', '软件', '系统', '工具', '产品', '重构'];

// 会议关键词：用户直接要求开会/讨论；meeting 大小写不敏感单独判断
const meetingKeywords = ['开会', '会议室', '开个会', '开个讨论会', '会议', '碰一下', '对齐一下'];

// 遇难题关键词：产品总监遇到卡点无法突破时召集会议讨论
const problemKeywords = ['卡住', '难题', '解决不了', '无法推进', '遇到问题', '无法突破', '推进不下去', '被卡住'];

// 会议默认参与角色（按发言顺序）
const meetingRoles = ['产品总监', '架构师', 'UI 设计师', '测试工程师'];

// 角色分配表：按消息主题匹配参与角色，表外组合走默认拆解席位
const rolePlans = [
  { match: ['界面', 'UI', 'ui', '视觉', '样式', '布局', '设计'], topic: '视觉与交互', roles: ['产品总监', 'UI 设计师', '前端开发'] },
  { match: ['架构', '性能', '并发', '重构', '结构'], topic: '架构与性能', roles: ['产品总监', '架构师', '服务端开发'] },
  { match: ['测试', '验收', '质量', 'bug', 'BUG'], topic: '测试与验收', roles: ['产品总监', '测试工程师', '评审'] },
];
const defaultPlan = { topic: '需求拆解', roles: ['产品总监', '架构师', '开发工程师'] };

// 主题摘要：长消息截断到 40 字（总监回复与会议标题共用）
const brief = (content) => (content.length > 40 ? `${content.slice(0, 40)}…` : content);

function directorPolicy(message) {
  // 只对用户消息作答
  if (message.role !== 'user') return null;
  const content = message.content;
  const topic = brief(content);

  // 优先级 1：用户要求开会
  if (meetingKeywords.some((word) => content.includes(word)) || content.toLowerCase().includes('meeting')) {
    return {
      reply: `收到，召集会议讨论：${topic}`,
      submeeting: { kind: 'meeting', title: `会议 · ${topic}`, roles: meetingRoles, agenda: content },
    };
  }

  // 优先级 2：遇到难题（产品总监无法突破时召集会议）
  if (problemKeywords.some((word) => content.includes(word))) {
    return {
      reply: `遇到难题，召集会议讨论突破：${topic}`,
      submeeting: { kind: 'meeting', title: `难题会议 · ${topic}`, roles: meetingRoles, agenda: content },
    };
  }

  // 原需求类规则响应：未命中需求关键词的闲聊不触发分配
  if (!needKeywords.some((word) => content.includes(word))) return null;

  const plan = rolePlans.find((entry) => entry.match.some((word) => content.includes(word))) || defaultPlan;
  const title = `子会议 · ${plan.topic}`;

  // 结构化分配消息：理解确认 + 子会议分配（含参与角色与议题）——m4 验收语义，格式保持不变
  const reply = [
    '【理解确认】' + topic,
    '【子会议分配】',
    `已召集「${title}」，参与角色：${plan.roles.join('、')}`,
    `议题：${topic}`,
    '（M4 规则化模拟，M5 接真 agent 后由真实总监产出）',
  ].join('\n');

  return { reply, submeeting: { kind: 'submeeting', title, roles: plan.roles, agenda: topic } };
}

module.exports = { directorPolicy };
