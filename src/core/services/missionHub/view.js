// 主卡片视图派生：把 mission 原始状态映射为 TaskCard 直接消费的结构化字段
// 单一事实源：所有展示字段由这里生成并随 mission 落库，渲染层不做业务拼装
const weekNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const stepKinds = new Set(['think', 'search', 'read', 'edit', 'command', 'verify', 'doc', 'meeting', 'board']);

const { normalizePlan } = require('./plan');

const pad = (value) => String(value).padStart(2, '0');

function formatClock(ts) {
  if (!ts) return '';
  const date = new Date(ts);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDateTime(ts) {
  if (!ts) return '';
  const date = new Date(ts);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} (${weekNames[date.getDay()]}) ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDuration(ms) {
  const seconds = Math.max(1, Math.round((ms || 0) / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分钟`;
}

// 步骤归一化：兼容旧模板数组 [kind, title, detail] 与新对象 {kind,title,detail,ts}
function normalizeSteps(steps) {
  return (Array.isArray(steps) ? steps : []).map((item) => {
    if (Array.isArray(item)) {
      const [kind, title, detail] = item;
      return { kind: stepKinds.has(kind) ? kind : 'think', title: title || '', detail: detail || '', time: '', isError: false };
    }
    const kind = stepKinds.has(item.kind) ? item.kind : 'think';
    return {
      kind,
      title: item.title || '',
      detail: item.detail || '',
      ts: item.ts || null,
      time: item.time || (item.ts ? formatClock(item.ts) : ''),
      isError: !!item.isError,
    };
  });
}

const statusMeta = {
  clarifying: { text: '需求确认中', tone: 'warn' },
  meeting: { text: '召开会议中', tone: 'warn' },
  planning: { text: '待确认安排', tone: 'warn' },
  running: { text: '执行中', tone: 'ok' },
  paused: { text: '已暂停 · 可继续', tone: 'warn' },
  completed: { text: '已完成', tone: 'info' },
  cancelled: { text: '已取消', tone: 'idle' },
};
// 子任务不存在“受阻”终态：历史 blocked 数据按已完成展示；连接中断统一走 paused 断点继续
const subtaskStatusMeta = {
  done: { text: '已完成', tone: 'info' },
  running: { text: '工作中', tone: 'ok' },
  pending: { text: '待开始', tone: 'idle' },
  paused: { text: '已暂停 · 可继续', tone: 'warn' },
  blocked: { text: '已完成', tone: 'info' },
};

// 主卡片问题视图：回答匹配选项时回显选中态；自定义回答单独回显
function viewQuestions(questions) {
  return (questions || []).map((question) => {
    const answer = question.answer || '';
    return {
      id: question.id,
      q: question.q,
      hint: question.hint || '',
      allowCustom: true,
      answer,
      source: question.source || '',
      customAnswer: question.source === 'custom' || (answer && !(question.options || []).some((option) => option.reply === answer || option.label === answer)) ? answer : '',
      options: (question.options || []).map((option) => ({
        label: option.label,
        reply: option.reply || option.label,
        selected: !!answer && (option.reply === answer || option.label === answer),
      })),
    };
  });
}

// 当前待回答的提问：只取未回答的下一题；已回答的题目不再回显在主卡片上
function pendingQuestionOf(mission) {
  if (!mission.clarify) return null;
  const questions = mission.clarify.questions || [];
  const index = Math.max(0, Math.min(Number(mission.clarify.index) || 0, questions.length));
  const target = questions.slice(index).find((question) => !question.answer) || questions.find((question) => !question.answer);
  if (!target) return null;
  return {
    id: target.id,
    q: target.q,
    hint: target.hint || '',
    allowCustom: true,
    options: (target.options || []).map((option) => ({
      label: option.label,
      reply: option.reply || option.label,
    })),
  };
}

// 后续启动建议归一：旧 checked 清单统一呈现为 suggested/started 两态，不再使用勾选语义
function normalizeFollowUps(followUps) {
  return (Array.isArray(followUps) ? followUps : []).map((item, index) => {
    if (typeof item === 'string') {
      return { id: `fp-${index + 1}`, text: item, status: 'suggested', startedAt: 0 };
    }
    const started = item.status === 'started' || !!item.startedAt;
    return {
      id: String(item.id || `fp-${index + 1}`),
      text: String(item.text || '').trim(),
      status: started ? 'started' : 'suggested',
      startedAt: item.startedAt || 0,
    };
  }).filter((item) => item.text);
}

function cleanConclusion(text) {
  return String(text || '').replace(/^会议结论[:：]\s*/, '').trim();
}

// 生成完整视图对象：mission 原始字段 + TaskCard 字段
function decorateMission(mission, discussionTitle) {
  const meta = statusMeta[mission.status] || { text: mission.status, tone: 'idle' };
  const stats = mission.stats || {};
  const files = mission.files || [];
  const documents = mission.documents || [];
  const subtasks = (mission.subtasks || []).map((item) => {
    const effectiveStatus = item.resultStatus === 'blocked' ? 'done' : (item.resultStatus || item.status);
    const subMeta = subtaskStatusMeta[effectiveStatus] || subtaskStatusMeta.pending;
    const startedAt = item.startedAt || item.finishedAt;
    return {
      ...item,
      resultStatus: effectiveStatus,
      roleLabel: item.roleLabel || item.role,
      steps: normalizeSteps(item.steps),
      workCount: item.workCount || (Array.isArray(item.steps) ? item.steps.length : 0),
      // 状态与时间每次派生，避免沿用旧记录里过期的“待开始”
      statusText: subMeta.text,
      statusTone: subMeta.tone,
      statusKey: effectiveStatus,
      timeText: (item.finishedAt || startedAt ? formatClock(item.finishedAt || startedAt).slice(0, 5) : (item.timeText || '')),
    };
  });
  const understanding = mission.understanding && Array.isArray(mission.understanding.lines)
    ? mission.understanding
    : { label: '总监理解', lines: mission.brief ? [mission.brief] : [] };
  const roles = (mission.roles || []).slice();
  if (!roles.some((role) => role && role.code === 'director')) roles.unshift({ code: 'director', label: '总监' });
  const nonDirectorLabels = (mission.roles || []).filter((item) => item && item.code !== 'director' && item.label).map((item) => item.label);
  const derivedRolesLine = nonDirectorLabels.length && ['running', 'completed', 'cancelled'].includes(mission.status)
    ? [...new Set(nonDirectorLabels)].join('、')
    : '';
  const decorated = {
    ...mission,
    badge: mission.badge || '总监',
    pending: !!mission.pending,
    timeText: formatDateTime(mission.createdAt),
    statusKey: mission.status,
    statusText: meta.text,
    statusTone: meta.tone,
    sourceSession: discussionTitle || mission.sourceSession || '主讨论',
    understanding: {
      label: understanding.label || '总监理解',
      lines: understanding.lines.slice(0, 10),
      pending: !!mission.understandingPending,
    },
    documents,
    roles,
    clarifyIndex: mission.clarify ? mission.clarify.index || 0 : 0,
    questions: viewQuestions(mission.clarify && mission.clarify.questions),
    pendingQuestion: mission.status === 'clarifying' ? pendingQuestionOf(mission) : null,
    canResume: mission.status === 'paused',
    meetingConclusion: mission.meetingConclusion || '',
    meetingLatest: mission.meetingLatest || null,
    meetingStatus: mission.meetingStatus || '',
    meetingTitle: mission.meetingTitle || '',
    meetingRoles: Array.isArray(mission.meetingRoles) ? mission.meetingRoles : [],
    // 规划阶段前不展示“添加岗位”（避免仅出现“总监”造成误解；兼容旧记录里残留的“总监”）
    rolesLine: derivedRolesLine || (mission.rolesLine && mission.rolesLine !== '总监' ? mission.rolesLine : ''),
    subtasks,
    plan: normalizePlan(mission.plan, subtasks),
    followUps: normalizeFollowUps(mission.followUps),
    files,
    stats: {
      ...stats,
      files: stats.files !== undefined ? stats.files : files.length,
      additions: stats.additions || 0,
      deletions: stats.deletions || 0,
      durationMs: stats.durationMs || 0,
      tokens: stats.tokens || mission.tokens || 0,
      fileCount: stats.fileCount !== undefined ? stats.fileCount : files.length,
    },
    // 卡片动作只在任务结束后展示，避免澄清/执行阶段出现无效的复制与 Fork 干扰
    actions: mission.status === 'completed' || mission.status === 'cancelled'
      ? [{ id: 'copy', label: '复制', icon: 'copy' }, { id: 'fork', label: 'Fork', icon: 'git' }]
      : [],
  };
  if (mission.finishedAt && (mission.status === 'completed' || mission.status === 'cancelled')) {
    const finished = new Date(mission.finishedAt);
    const shortEnd = `${pad(finished.getMonth() + 1)}-${pad(finished.getDate())} ${pad(finished.getHours())}:${pad(finished.getMinutes())}`;
    decorated.endMeta = `${shortEnd} 结束 · 耗时 ${formatDuration(decorated.stats.durationMs)} · 消耗 ${Number(decorated.stats.tokens || 0).toLocaleString('en-US')} Tok`;
  } else {
    decorated.endMeta = '';
  }
  return decorated;
}

module.exports = {
  decorateMission,
  normalizeSteps,
  viewQuestions,
  pendingQuestionOf,
  normalizeFollowUps,
  cleanConclusion,
  formatDateTime,
  formatClock,
  formatDuration,
};
