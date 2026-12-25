// 阶段 Markdown 协议解析：纯函数、无 IO/状态依赖，供 missionHub 各阶段消费。
// 约定：每个阶段按 `## 区块名` 分区；列表用 `- `；字段用 `键：值`；步骤用 `- kind｜标题｜说明`。
// 解析失败抛出可读中文错误（缺哪一段/哪一项），由 codingEngine 交给模型按提示修复重试一次。

const STEP_KINDS = new Set(['think', 'search', 'read', 'edit', 'command', 'verify', 'doc', 'meeting', 'board']);
// 文档正文/任务总结区段是“尾部区段”：出现后其余所有行（含其自身的 ## 标题）都属于该区段
const TAIL_SECTIONS = ['文档', '任务总结'];

function cleanRaw(raw) {
  let text = String(raw || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  const fence = text.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  if (fence) text = fence[1].trim();
  return text;
}

function normalizeHeading(title) {
  return String(title || '')
    .replace(/^#+\s*/, '')
    .trim()
    .replace(/^[（(]?[一二三四五六七八九十\d]+[)）]?[、.．)）]\s*/, '')
    .replace(/[：:]\s*$/, '')
    .trim();
}

// 把 Markdown 拆成 `## 区块` 映射；tailNames 中的区段一旦开始便吞掉后续所有行
function splitSections(raw, tailNames = TAIL_SECTIONS) {
  const lines = cleanRaw(raw).split('\n');
  const sections = new Map();
  let current = null;
  let buffer = [];
  const flush = () => {
    if (current !== null) {
      const body = buffer.join('\n').trim();
      sections.set(current, sections.has(current) ? `${sections.get(current)}\n${body}` : body);
    }
    buffer = [];
  };
  for (const line of lines) {
    if (current !== null && tailNames.includes(current)) {
      buffer.push(line);
      continue;
    }
    const heading = line.match(/^\s{0,3}##\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flush();
      current = normalizeHeading(heading[1]);
      continue;
    }
    if (current !== null) buffer.push(line);
  }
  flush();
  return sections;
}

// 先精确匹配再包含匹配，容忍“阶段一、需求理解”这类带前缀的标题写法
function pickSection(sections, names) {
  for (const name of names) {
    if (sections.has(name)) return sections.get(name);
  }
  for (const name of names) {
    for (const [key, value] of sections) {
      if (key.includes(name)) return value;
    }
  }
  return '';
}

// 区块是否真实出现（用于区分“没有输出该段”与“输出了空段”，如 `## 问题` 下写 `- （无）`）
function hasSection(sections, names) {
  for (const key of sections.keys()) {
    if (names.some((name) => key.includes(name))) return true;
  }
  return false;
}

function firstLine(text) {
  const line = String(text || '').split('\n').map((item) => item.trim()).find(Boolean) || '';
  return line
    .replace(/^([-*•]|\d+[.、)])\s+/, '')
    .replace(/\*\*/g, '')
    .replace(/^[「『“"']|[」』”"']$/g, '')
    .trim();
}

// 列表项解析：优先取 `- ` 行；模型漏写列表符时按普通行兜底
function listItems(text) {
  const rows = String(text || '').split('\n').map((line) => line.trim()).filter(Boolean);
  const bullet = rows.filter((line) => /^([-*•]|\d+[.、)])\s+/.test(line));
  return (bullet.length ? bullet : rows)
    .map((line) => line.replace(/^([-*•]|\d+[.、)])\s+/, '').trim())
    .filter(Boolean);
}

function splitBlocks(text) {
  const blocks = [];
  let current = null;
  for (const raw of String(text || '').split('\n')) {
    const heading = raw.match(/^\s{0,3}###\s+(.+?)\s*$/);
    if (heading) {
      if (current) blocks.push(current);
      current = { heading: heading[1].replace(/^#+\s*/, '').trim(), lines: [] };
      continue;
    }
    if (current) current.lines.push(raw);
  }
  if (current) blocks.push(current);
  return blocks;
}

const FIELD_ALIASES = {
  岗位: 'role', 岗位id: 'role',
  岗位名: 'roleLabel', 岗位名称: 'roleLabel',
  徽标: 'badge',
  标题: 'title',
  说明: 'detail', 详情: 'detail', 描述: 'detail',
  前置: 'dependsOn', 前置依赖: 'dependsOn',
  提示: 'hint',
  步骤: 'steps',
};

// 解析 ### 块内的 `键：值` 字段与 `步骤：` 下的列表
function parseBlockFields(lines) {
  const fields = { steps: [] };
  let listKey = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const bullet = /^([-*•]|\d+[.、)])\s+(.+)$/.exec(line);
    if (bullet && listKey) {
      fields[listKey].push(bullet[2].trim());
      continue;
    }
    const kv = /^([^：:]{1,8})[：:]\s*(.*)$/.exec(line);
    if (kv) {
      const key = FIELD_ALIASES[kv[1].trim().toLowerCase()] || FIELD_ALIASES[kv[1].trim()];
      if (key) {
        const value = kv[2].trim();
        if (key === 'steps') {
          listKey = 'steps';
          if (value) fields.steps.push(value);
        } else {
          listKey = null;
          fields[key] = value;
        }
        continue;
      }
    }
    if (listKey) fields[listKey].push(line);
  }
  return fields;
}

function parseSteps(lines) {
  return (Array.isArray(lines) ? lines : []).map((line) => {
    const parts = String(line).split(/[｜|]/).map((item) => item.trim());
    if (parts.length === 1) return { kind: 'think', title: parts[0], detail: '' };
    const kind = STEP_KINDS.has(parts[0]) ? parts[0] : 'think';
    const title = kind === parts[0] ? (parts[1] || '') : parts[0];
    const detail = kind === parts[0] ? parts.slice(2).join('｜') : parts.slice(1).join('｜');
    return { kind, title, detail };
  }).filter((item) => item.title);
}

function splitOption(body) {
  const match = /^(.+?)\s*(?:=>|->|→)\s*(.+)$/.exec(body);
  if (match) return { label: match[1].trim(), reply: match[2].trim() };
  return { label: body.trim(), reply: body.trim() };
}

function parseQuestionBlock(block, index) {
  const head = block.heading;
  const parts = head.split(/[｜|]/).map((item) => item.trim()).filter(Boolean);
  let id = '';
  let q = head;
  if (parts.length > 1 && /^[a-zA-Z0-9_-]+$/.test(parts[0])) {
    id = parts[0];
    q = parts.slice(1).join('｜');
  }
  if (!id) id = `q-${index + 1}`;
  const fields = parseBlockFields(block.lines);
  const options = [];
  for (const raw of block.lines) {
    const line = raw.trim();
    const bullet = /^([-*•]|\d+[.、)])\s+(.+)$/.exec(line);
    if (bullet) {
      const option = splitOption(bullet[2].trim());
      if (option.label) options.push(option);
    }
  }
  return { id, q: q.trim(), hint: fields.hint || '', options };
}

// 阶段一：需求理解
function parseUnderstanding(raw) {
  const sections = splitSections(raw);
  const title = firstLine(pickSection(sections, ['标题', '任务标题']));
  if (!title) throw new Error('缺少「## 标题」段或标题为空');
  const lines = listItems(pickSection(sections, ['理解', '总监理解']));
  if (!lines.length) throw new Error('缺少「## 理解」段或理解为空');
  const reply = cleanRaw(pickSection(sections, ['回复', '总监回复']));
  const questions = splitBlocks(pickSection(sections, ['问题', '澄清问题']))
    .map(parseQuestionBlock)
    .filter((item) => item.q);
  const docMarkdown = cleanRaw(pickSection(sections, ['文档', '需求理解文档']));
  return {
    title: title.slice(0, 30),
    understanding: { lines: lines.slice(0, 5) },
    reply,
    questions,
    docMarkdown,
  };
}

// 刷新阶段可选问题段：未出现返回 null（保持原问题）；出现且明确写“无”返回 []；
// 出现但未按 `### id｜问题？` 格式解析出任何问题时返回 null（按格式不符处理，不误清空原问题）
function parseQuestionSection(sections) {
  if (!hasSection(sections, ['问题', '澄清问题'])) return null;
  const section = pickSection(sections, ['问题', '澄清问题']);
  const blocks = splitBlocks(section).map(parseQuestionBlock).filter((item) => item.q);
  if (blocks.length) return blocks;
  const plain = String(section || '')
    .split('\n')
    .map((line) => line.replace(/^\s*([-*•]|\d+[.、)])\s*/, '').trim())
    .filter(Boolean);
  const noneMark = /^(（无）|\(无\)|无|暂无|none|无需.*|不需要.*|没有问题.*)$/i;
  return plain.length === 0 || plain.every((line) => noneMark.test(line)) ? [] : null;
}

// 阶段二：总监理解实时更新（可选回复；可选问题段：出现即覆盖，`- （无）` 解析为空数组表示无需再确认）
function parseRefresh(raw) {
  const sections = splitSections(raw);
  const title = firstLine(pickSection(sections, ['标题', '任务标题']));
  if (!title) throw new Error('缺少「## 标题」段或标题为空');
  const lines = listItems(pickSection(sections, ['理解', '总监理解']));
  if (!lines.length) throw new Error('缺少「## 理解」段或理解为空');
  const reply = cleanRaw(pickSection(sections, ['回复', '总监回复']));
  const questions = parseQuestionSection(sections);
  const docMarkdown = cleanRaw(pickSection(sections, ['文档', '需求理解文档']));
  return { title: title.slice(0, 30), understanding: { lines: lines.slice(0, 5) }, reply, questions, docMarkdown };
}

// 阶段三·会议召集：会议标题 / 参会岗位（含本岗位议题）/ 会议议题
function parseMeetingFraming(raw) {
  const sections = splitSections(raw);
  const title = firstLine(pickSection(sections, ['会议标题', '标题'])) || '需求确认会议';
  const roles = listItems(pickSection(sections, ['参会岗位', '岗位'])).map((line) => {
    const parts = line.split(/[｜|]/).map((item) => item.trim());
    const seat = parts[0] || '';
    const match = /^([a-zA-Z0-9_-]+)\s*[：:]\s*(.+)$/.exec(seat);
    return {
      code: match ? match[1] : seat,
      label: match ? match[2].trim() : seat,
      topic: parts.slice(1).join('｜').trim(),
    };
  }).filter((item) => item.code || item.label);
  const agenda = firstLine(pickSection(sections, ['会议议题', '议题'])) || '';
  return { title, roles, agenda };
}

// 阶段三·会议开场（产品总监）：## 开场 下的背景介绍正文
function parseMeetingOpening(raw) {
  const sections = splitSections(raw, []);
  const opening = pickSection(sections, ['开场', '开场白', '会议开场']) || cleanRaw(raw);
  const content = String(opening).replace(/^#+\s*.*\n?/, '').trim();
  if (!content) throw new Error('缺少「## 开场」段或开场内容为空');
  return { content };
}

// 阶段三·岗位参会发言：## 发言 下的要点列表
function parseMeetingSpeech(raw) {
  const sections = splitSections(raw, []);
  const lines = listItems(pickSection(sections, ['发言', '意见', '观点']));
  if (!lines.length) throw new Error('缺少「## 发言」段或发言内容为空');
  return { lines: lines.slice(0, 6) };
}

// 阶段三·会议结论汇总：## 会议结论 / ## 共识与待办
function parseMeetingConclusion(raw) {
  const sections = splitSections(raw, []);
  const conclusion = firstLine(pickSection(sections, ['会议结论', '结论']));
  if (!conclusion) throw new Error('缺少「## 会议结论」段或结论为空');
  const takeaways = listItems(pickSection(sections, ['共识与待办', '待办', '共识']));
  return { conclusion, takeaways };
}

// 阶段四：工作安排与岗位草稿
function parsePlan(raw) {
  const sections = splitSections(raw);
  const overview = firstLine(pickSection(sections, ['概述', '目标', '推进节奏']));
  const itemBlocks = splitBlocks(pickSection(sections, ['工作安排', '计划']));
  if (!itemBlocks.length) throw new Error('缺少「## 工作安排」段或计划项为空');
  const items = itemBlocks.map((block, index) => {
    const fields = parseBlockFields(block.lines);
    const heading = block.heading;
    const rawId = /^[a-zA-Z0-9_-]+$/.test(heading) ? heading : '';
    const headingTitle = heading.replace(/^(pi-?\d+|计划项?\s*\d+)[\s:：、\-]*/i, '').trim();
    const title = fields.title || headingTitle || `计划项 ${index + 1}`;
    const rawDeps = String(fields.dependsOn || '').trim();
    const dependsOn = !rawDeps || /^(无|暂无|none|-|—)$/i.test(rawDeps)
      ? []
      : rawDeps.split(/[、,，\s]+/).map((item) => item.trim()).filter(Boolean);
    return {
      id: rawId || `pi-${index + 1}`,
      title,
      detail: fields.detail || title,
      role: fields.role || '',
      roleLabel: fields.roleLabel || '',
      dependsOn,
    };
  });
  const subtasks = splitBlocks(pickSection(sections, ['岗位草稿', '子任务草稿', '岗位任务草稿'])).map((block, index) => {
    const fields = parseBlockFields(block.lines);
    return {
      role: fields.role || '',
      roleLabel: fields.roleLabel || fields.role || '',
      badge: fields.badge || '',
      title: fields.title || fields.roleLabel || `子任务 ${index + 1}`,
      detail: fields.detail || '',
      steps: parseSteps(fields.steps),
    };
  });
  return { plan: { title: '工作安排', overview, items }, subtasks, rolesLine: '' };
}

// 阶段五：总监复核与结构化交付
function parseReview(raw) {
  const sections = splitSections(raw);
  const conclusion = firstLine(pickSection(sections, ['复核结论', '复核结果', '结论']));
  if (!conclusion) throw new Error('缺少「## 复核结论」段或结论为空');
  const reviewer = /^总监复核/.test(conclusion) ? conclusion : `总监复核：${conclusion}`;
  const finalDeliverables = listItems(pickSection(sections, ['最终交付', '最终交付成果'])).map((line) => {
    const parts = line.split(/[｜|]/).map((item) => item.trim());
    return { path: parts[0], summary: parts.slice(1).join('｜') };
  }).filter((item) => item.path);
  const delivery = {
    completed: listItems(pickSection(sections, ['已完成', '已完成工作'])),
    remaining: listItems(pickSection(sections, ['剩余未执行', '剩余事项', '未完成'])),
    usage: listItems(pickSection(sections, ['使用与验证', '使用方式', '使用说明', '验证方式'])),
  };
  if (finalDeliverables.length) delivery.finalDeliverables = finalDeliverables;
  const followUps = listItems(pickSection(sections, ['后续建议', '后续启动建议', '后续计划']));
  const summaryMarkdown = cleanRaw(pickSection(sections, ['任务总结', '总结']));
  return { reviewer, delivery, followUps, summaryMarkdown };
}

function basenameOf(file) {
  return String(file || '').split(/[\\/]/).pop() || '';
}

// 岗位执行结果（无工具调用/收束总结时的 Markdown 结果）
function parseCodingMarkdown(raw) {
  const sections = splitSections(raw, []);
  if (!sections.size) throw new Error('未按 Markdown 分区输出执行结果');
  const summary = firstLine(pickSection(sections, ['总结', '摘要', '结果']));
  if (!summary) throw new Error('缺少「## 总结」段或总结为空');
  const changedFiles = listItems(pickSection(sections, ['改动文件', '改动', '文件']))
    .map((line) => line.split(/[｜|]/)[0].trim())
    .filter(Boolean);
  const documents = listItems(pickSection(sections, ['文档', '产出文档'])).map((line) => {
    const parts = line.split(/[｜|]/).map((item) => item.trim());
    const file = parts.length >= 2 ? parts[1] : parts[0];
    return { name: parts.length >= 2 ? parts[0] : basenameOf(file), path: file };
  }).filter((item) => item.path);
  return {
    status: 'done',
    summary,
    changedFiles,
    steps: parseSteps(listItems(pickSection(sections, ['步骤', '执行步骤']))),
    documents,
    usage: listItems(pickSection(sections, ['使用与验证', '使用方式', '使用说明', '验证'])),
    remaining: listItems(pickSection(sections, ['剩余', '未完成', '剩余未完成'])),
    notes: String(pickSection(sections, ['说明', '备注', '给总监的说明']) || '').trim(),
  };
}

// 子沟通区岗位回复：优先取 `## 回复` 段；模型只输出正文时按首段兜底（容忍小模型漏标题）
function parseSubChatReply(raw) {
  const sections = splitSections(raw, []);
  const section = pickSection(sections, ['回复', '答复']);
  const reply = (section || cleanRaw(raw)).replace(/^#+\s*.*\n?/, '').trim();
  if (!reply) throw new Error('缺少「## 回复」段或回复为空');
  return { reply };
}

// 产品总监对话回复重写（主沟通区重试）：与子沟通区回复同构
const parseChatReply = parseSubChatReply;

// 会议后续回复：## 回复 + 可选 ## 会议结论（产生新结论时更新）
function parseMeetingReply(raw) {
  const sections = splitSections(raw, []);
  const reply = (pickSection(sections, ['回复', '答复']) || cleanRaw(raw)).replace(/^#+\s*.*\n?/, '').trim();
  if (!reply) throw new Error('缺少「## 回复」段或回复为空');
  const conclusion = firstLine(pickSection(sections, ['会议结论', '结论']));
  return { reply, conclusion };
}

module.exports = {
  parseUnderstanding,
  parseRefresh,
  parseMeetingFraming,
  parseMeetingOpening,
  parseMeetingSpeech,
  parseMeetingConclusion,
  parsePlan,
  parseReview,
  parseCodingMarkdown,
  parseSubChatReply,
  parseChatReply,
  parseMeetingReply,
};
