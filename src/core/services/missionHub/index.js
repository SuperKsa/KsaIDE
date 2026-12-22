// 主卡片（Mission）域服务（第 8 轮）：一个项目/需求/任务 = 一张可演化主卡片
// 状态机：clarifying（分步澄清）→ meeting（会议文档）→ running（岗位并行子任务）→ completed/cancelled
// 边界：本服务是产品编排层；讨论/会议/消息落库经 discussionHub 构造注入，项目文件经 fileService 落真实文档
// 模拟内核：澄清问题包/岗位模板/工作步骤来自 clarifyPolicy 规则表；未来接真 LLM 只替换策略生成函数
const path = require('node:path');
const policy = require('./clarifyPolicy');

function createMissionHub({ store, eventBus, discussionHub, fileService }) {
  const echo = (value) => value;
  let seq = 0;
  // 时间戳 + 进程内序号：重启后也不与已落盘 id 撞号
  const mkId = (prefix) => `${prefix}-${Date.now().toString(36)}-${seq++}`;

  const all = (collection) => {
    let rows = [];
    store.query(collection, null, (result) => { rows = result; });
    return rows;
  };

  function fail(message, status) {
    const error = new Error(message);
    error.status = status;
    throw error;
  }

  // —— 节拍定时器登记：取消任务时一次性清理全部挂起步骤 ——
  const timers = new Map(); // missionId → Set<Timeout>
  const trackTimer = (missionId, timer) => {
    if (!timers.has(missionId)) timers.set(missionId, new Set());
    timers.get(missionId).add(timer);
    return timer;
  };
  const clearTimers = (missionId) => {
    const set = timers.get(missionId);
    if (set) { set.forEach(clearTimeout); set.clear(); }
    timers.delete(missionId);
  };
  // 可取消等待：任务被取消后 await 链不再继续写状态
  const wait = (ms, missionId) => new Promise((resolve) => {
    const timer = setTimeout(() => {
      const set = timers.get(missionId);
      if (set) set.delete(timer);
      resolve();
    }, ms);
    trackTimer(missionId, timer);
  });

  const getMission = (id) => all('missions').find((item) => item.id === id) || null;
  const mustMission = (id) => {
    const mission = getMission(id);
    if (!mission) fail(`主卡片不存在: ${id}`, 404);
    return mission;
  };

  // 统一落库 + 广播（渲染层事件只触发增量回读，payload 携带全量）
  const commit = (mission, patch) => {
    const updated = store.update('missions', mission.id, { ...patch, updatedAt: Date.now() }, echo);
    eventBus.publish('missionUpdated', updated);
    return updated;
  };

  const emptyStats = () => ({ fileCount: 0, additions: 0, deletions: 0, durationMs: 0, tokens: 0 });

  // 文件名/目录安全化（Windows 非法字符与空白）
  const safeName = (name) => String(name).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || '任务';

  // 项目内文档绝对路径：本地用 path.join，远程 POSIX 用 '/' 拼接
  const docPath = (project, ...segments) => {
    if (project.kind === 'remote') return [project.root, 'doc', 'solo-missions', ...segments].join('/');
    return path.join(project.root, 'doc', 'solo-missions', ...segments);
  };

  // 真实写 Markdown 文档并统计行数（文件服务内部已包快照与远程 base64 传输）
  const writeDoc = async (project, relativeSegments, content) => {
    if (!project || !project.root) return null;
    const file = docPath(project, ...relativeSegments);
    await new Promise((resolve) => fileService.write(file, content, resolve, { source: 'ai' }));
    const additions = content.split('\n').length;
    return { name: relativeSegments[relativeSegments.length - 1], path: file, additions, deletions: 0, content };
  };

  // —— 创建主卡片（首条需求 / Fork 共用）——
  function createMission({ projectId, discussionId, text, intent = null, title = null }) {
    const detectedIntent = intent || policy.detectIntent(text);
    const missionTitle = title || policy.makeTitle(text);
    const now = Date.now();
    const questions = policy.questionsFor(detectedIntent).map((question) => ({
      id: question.id, q: question.q, hint: question.hint, options: question.options,
      answer: '', answerTs: 0, source: '',
    }));
    const mission = {
      id: mkId('mission'),
      projectId: projectId || '',
      discussionId,
      title: missionTitle,
      intent: detectedIntent,
      status: 'clarifying', // clarifying | meeting | running | completed | cancelled
      brief: `收到需求：${missionTitle}。我先拆分几个关键问题，和你逐步确认后安排对应岗位，先开会形成会议文档，再并行开发。`,
      commandLog: [{ ts: now, content: text, kind: 'command' }],
      clarify: { index: 0, questions },
      meetingId: null,
      meetingStatus: '',
      meetingDocPath: '',
      roles: [],
      subtasks: [],
      summary: '',
      stats: emptyStats(),
      files: [],
      createdAt: now,
      updatedAt: now,
      anchorTs: now, // 流排序锚点：始终排在最近一条相关用户消息之后
      startedAt: 0,
      finishedAt: 0,
    };
    const stored = store.insert('missions', mission, echo);
    eventBus.publish('missionCreated', stored);
    eventBus.publish('missionUpdated', stored);
    return stored;
  }

  // —— 用户消息总入口（core 装配处订阅 messageSent；只处理实时用户消息）——
  function handleMessage(message) {
    if (!message || message.role !== 'user') return;
    const meta = message.meta || {};
    if (meta.imported || meta.missionAnswer) return; // Trae 导入消息 / 卡片回答留痕不二次驱动
    const discussion = discussionHub.getDiscussion(message.discussionId);
    if (!discussion || discussion.source === 'traeSession') return; // 导入讨论保持只读档案

    const text = String(message.content || '').trim();
    if (!text) return;
    const projectId = discussion.projectId || '';
    const latest = all('missions')
      .filter((item) => item.discussionId === discussion.id)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;

    // 明确“全新任务/新卡片”：并行新开一张主卡片
    if (policy.wantsNewCard(text)) {
      createMission({ projectId, discussionId: discussion.id, text });
      return;
    }

    if (!latest) {
      // 直接要求开会：建卡后跳过澄清直接召集会议（议题=用户原话）
      if (policy.wantsMeeting(text)) {
        const mission = createMission({ projectId, discussionId: discussion.id, text });
        startMeeting(mission, text);
        return;
      }
      if (policy.isRequirement(text)) createMission({ projectId, discussionId: discussion.id, text });
      return;
    }

    // 澄清阶段：底部输入框文本 = 回答当前问题（选项/卡片输入走 answer 接口，不经过这里）
    if (latest.status === 'clarifying') {
      const question = latest.clarify.questions[latest.clarify.index];
      if (question && !question.answer) {
        applyAnswer(latest, question.id, text, 'composer', message.ts);
        return;
      }
    }

    // 其余阶段：视为对当前主卡片的变更/追加指令——卡片更新并重新锚定到最新消息之下
    appendCommand(latest, text, message.ts);
  }

  // 追加指令：更新叙述与锚点；已结束卡片重开一轮“变更子任务”，让卡片继续演化
  function appendCommand(mission, text, ts) {
    const commandLog = [...mission.commandLog, { ts, content: text, kind: 'command' }];
    const patch = {
      commandLog,
      anchorTs: ts,
      brief: `${mission.brief}\n\n收到追加/变更指令：${text}。已纳入当前任务范围，岗位按新要求继续对齐。`,
    };
    if (mission.status === 'completed' || mission.status === 'cancelled') {
      const changeSubtask = {
        id: mkId('msub'),
        role: 'research',
        roleLabel: '变更',
        badge: `变更-${mission.subtasks.filter((item) => item.role === 'research').length + 1}`,
        title: `处理新指令：${policy.makeTitle(text)}`,
        detail: text,
        status: 'pending',
        startedAt: 0,
        finishedAt: 0,
        workCount: 0,
        steps: [
          ['think', '理解变更', '分析新指令对原需求与任务的影响'],
          ['edit', '调整方案', '更新需求结论与岗位分工'],
          ['verify', '增量交付', '完成对应调整并补充总结'],
        ],
      };
      patch.status = 'running';
      patch.finishedAt = 0;
      patch.startedAt = mission.startedAt || Date.now();
      patch.subtasks = [...mission.subtasks, changeSubtask];
      const updated = commit(mission, patch);
      runSubtask(updated.id, changeSubtask.id);
      return;
    }
    commit(mission, patch);
  }

  // —— 回答澄清问题（选项点击 / 卡片自定义输入；先落用户消息留痕，再推进状态机）——
  function answer(missionId, input, cb) {
    const mission = mustMission(missionId);
    if (mission.status !== 'clarifying') fail('当前主卡片不在需求确认阶段', 409);
    const question = mission.clarify.questions.find((item) => item.id === input.questionId);
    if (!question) fail(`问题不存在: ${input.questionId}`, 404);
    if (question.answer) fail('该问题已回答', 409);
    const answerText = String(input.answer || '').trim();
    if (!answerText) fail('回答内容不能为空', 400);

    const recorded = discussionHub.recordUserMessage({
      discussionId: mission.discussionId,
      content: answerText,
      meta: { missionId: mission.id, questionId: question.id, missionAnswer: true },
    });
    applyAnswer(mission, question.id, answerText, input.source || 'option', recorded.ts);
    return cb(getMission(missionId));
  }

  // 推进澄清状态：记录答案 → 下标前进 → 节拍后出下一题或进入会议
  function applyAnswer(mission, questionId, answerText, source, ts) {
    const questions = mission.clarify.questions.map((question) => (
      question.id === questionId
        ? { ...question, answer: answerText, answerTs: ts, source }
        : question
    ));
    const answeredIndex = questions.findIndex((question) => question.id === questionId);
    const index = Math.max(mission.clarify.index, answeredIndex + 1);
    const updated = commit(mission, { clarify: { index, questions }, anchorTs: ts });
    const missionId = updated.id;

    wait(420, missionId).then(() => {
      const current = getMission(missionId);
      if (!current || current.status !== 'clarifying') return;
      if (current.clarify.index < current.clarify.questions.length) {
        commit(current, {}); // 下标已落库：广播驱动卡片展开下一题
        return;
      }
      finishClarify(current);
    });
  }

  // 澄清完成：汇总答案 → 进入会议
  function finishClarify(mission) {
    const brief = policy.summarizeBrief(mission);
    const updated = commit(mission, { brief, status: 'meeting' });
    startMeeting(updated);
  }

  // 会议参与角色（复用第 7 轮会议模拟节拍，角色顺序即发言顺序）
  const meetingSpeakerRoles = ['产品总监', '架构师', 'UI 设计师', '前端开发', '服务端开发'];

  function startMeeting(mission, agendaOverride = '') {
    const qa = mission.clarify.questions
      .map((question) => `Q：${question.q}\nA：${question.answer || '（用户要求直接开会，未逐题确认）'}`)
      .join('\n\n');
    const agenda = agendaOverride || `原始需求：${mission.commandLog[0] ? mission.commandLog[0].content : mission.title}\n\n需求确认记录：\n${qa}`;
    const roleTemplates = policy.rolesFor(mission.intent);
    discussionHub.convene({
      discussionId: mission.discussionId,
      kind: 'meeting',
      title: `需求确认会议 · ${mission.title}`,
      roles: meetingSpeakerRoles,
      agenda,
    }, (meeting) => {
      commit(mission, {
        status: 'meeting',
        meetingId: meeting.id,
        meetingStatus: meeting.status,
        roles: roleTemplates.map((item) => ({ code: item.role, label: item.roleLabel })),
      });
    });
  }

  // 会议结束事件：落会议文档 → 岗位拆解 → 并行子任务
  eventBus.subscribe('submeetingConcluded', (submeeting) => {
    const mission = all('missions').find((item) => item.meetingId === submeeting.id);
    if (!mission) return;
    handleMeetingConcluded(mission, submeeting).catch((error) => {
      console.error('[missionHub] 会议收口失败:', error.message);
    });
  });

  async function handleMeetingConcluded(mission, submeeting) {
    const project = fileService.project();
    let meetingDocPath = mission.meetingDocPath;
    if (project && project.root) {
      const transcript = (submeeting.transcript || [])
        .map((entry) => `### ${entry.speaker || (entry.role === 'user' ? '我' : 'Agent')} · ${new Date(entry.ts).toLocaleString('zh-CN')}\n\n${entry.content}`)
        .join('\n\n');
      const content = [
        `# 需求确认会议 · ${mission.title}`,
        '',
        `- 会议时间：${new Date(submeeting.createdAt).toLocaleString('zh-CN')} ~ ${new Date().toLocaleString('zh-CN')}`,
        `- 参与岗位：${meetingSpeakerRoles.join('、')}`,
        '',
        '## 一、原始需求',
        '',
        mission.commandLog.map((entry) => entry.content).join('\n\n'),
        '',
        '## 二、需求确认记录',
        '',
        mission.clarify.questions.map((q) => `### ${q.q}\n\n- 提示：${q.hint || '—'}\n- 确认：${q.answer || '（未逐项确认）'}`).join('\n\n'),
        '',
        '## 三、会议发言记录',
        '',
        transcript,
        '',
        '## 四、会议结论',
        '',
        submeeting.conclusion || '会议已结束，按各岗位分工推进。',
        '',
      ].join('\n');
      const doc = await writeDoc(project, [safeName(mission.title), '会议文档.md'], content);
      if (doc) meetingDocPath = doc.path;
    }
    const updated = commit(mission, { meetingStatus: 'ended', meetingDocPath });
    startRun(updated);
  }

  // —— 并行执行：按岗位模板生成子任务，错峰启动，各自向讨论流写工作步骤 ——
  function startRun(mission) {
    const templates = policy.rolesFor(mission.intent);
    const subtasks = templates.map((template) => ({
      id: mkId('msub'),
      role: template.role,
      roleLabel: template.roleLabel,
      badge: template.badge,
      title: template.title,
      detail: template.detail,
      status: 'pending',
      startedAt: 0,
      finishedAt: 0,
      workCount: template.steps.length,
      steps: template.steps,
    }));
    const startedAt = mission.startedAt || Date.now();
    const updated = commit(mission, { status: 'running', startedAt, subtasks });

    const roster = subtasks.map((item) => `${item.badge} ${item.title}`).join('；');
    discussionHub.appendAgentMessage({
      discussionId: mission.discussionId,
      role: 'director',
      speaker: '产品总监',
      content: `需求已确认、会议已形成文档。现在安排岗位并行开发：${roster}。各子任务执行细节可在主卡片中展开查看，也与本对话流内容实时一致。`,
      meta: { missionId: mission.id, kind: 'missionKickoff' },
    });

    subtasks.forEach((subtask, index) => {
      trackTimer(updated.id, setTimeout(() => runSubtask(updated.id, subtask.id), 500 + index * 420));
    });
  }

  async function runSubtask(missionId, subtaskId) {
    let mission = getMission(missionId);
    if (!mission || mission.status === 'cancelled') return;
    const subtask = mission.subtasks.find((item) => item.id === subtaskId);
    if (!subtask || subtask.status !== 'pending') return;

    markSubtask(missionId, subtaskId, { status: 'running', startedAt: Date.now() });

    for (const step of subtask.steps || []) {
      await wait(520, missionId);
      mission = getMission(missionId);
      if (!mission || mission.status === 'cancelled') return;
      const [stepKind, title, detail] = step;
      discussionHub.appendAgentMessage({
        discussionId: mission.discussionId,
        role: 'agent',
        speaker: subtask.roleLabel,
        content: `${title} · ${detail}`,
        meta: { missionId, missionSubtaskId: subtaskId, stepKind, status: 'done', agentRole: subtask.role },
      });
    }

    await wait(260, missionId);
    mission = getMission(missionId);
    if (!mission || mission.status === 'cancelled') return;
    markSubtask(missionId, subtaskId, { status: 'done', finishedAt: Date.now() });

    const latest = getMission(missionId);
    if (latest && latest.subtasks.every((item) => item.status === 'done')) completeMission(missionId);
  }

  // 子任务局部更新（不可变写回 + 广播）
  function markSubtask(missionId, subtaskId, patch) {
    const mission = mustMission(missionId);
    const subtasks = mission.subtasks.map((item) => (item.id === subtaskId ? { ...item, ...patch } : item));
    commit(mission, { subtasks });
  }

  // —— 完成收口：写各岗位交付文档 + 总结文档，统计真实行数/耗时/Token 估算 ——
  async function completeMission(missionId) {
    const mission = mustMission(missionId);
    if (mission.status === 'completed') return;
    const project = fileService.project();
    const files = [];

    if (project && project.root) {
      // 各子任务交付文档（工作步骤即真实过程记录）
      for (const subtask of mission.subtasks) {
        const body = [
          `# ${subtask.badge} · ${subtask.title}`,
          '',
          `岗位：${subtask.roleLabel}　状态：已完成`,
          '',
          '## 任务说明',
          '',
          subtask.detail,
          '',
          '## 工作过程',
          '',
          ...(subtask.steps || []).map((step, index) => `${index + 1}. **${step[1]}**：${step[2]}`),
          '',
        ].join('\n');
        const doc = await writeDoc(project, [safeName(mission.title), `${safeName(subtask.badge)}-${safeName(subtask.title)}.md`], body);
        if (doc) files.push({ name: doc.name, path: doc.path, additions: doc.additions, deletions: 0 });
      }

      const summary = buildSummary(mission, files);
      const summaryDoc = await writeDoc(project, [safeName(mission.title), '任务总结.md'], summary);
      if (summaryDoc) files.push({ name: summaryDoc.name, path: summaryDoc.path, additions: summaryDoc.additions, deletions: 0 });
      commit(mission, { summary });
    }

    const finishedAt = Date.now();
    const startedAt = mission.startedAt || mission.createdAt;
    const additions = files.reduce((sum, file) => sum + file.additions, 0);
    const stats = {
      fileCount: files.length,
      additions,
      deletions: 0,
      durationMs: finishedAt - startedAt,
      // 模拟 Token 消耗估算：文档规模 + 每个工作步骤的过程产出
      tokens: Math.round(additions * 42 + mission.subtasks.reduce((sum, item) => sum + (item.workCount || 0) * 900, 0)),
    };
    commit(mission, { status: 'completed', finishedAt, files, stats });
  }

  // 完成态 Markdown 总结（卡片底部与总结文档共用）
  function buildSummary(mission, files) {
    const lines = [];
    lines.push(`## 任务总结：${mission.title}`);
    lines.push('');
    lines.push('### 需求确认结论');
    mission.clarify.questions.forEach((question) => {
      lines.push(`- **${question.q}** ${question.answer || '未逐项确认'}`);
    });
    lines.push('');
    if (mission.meetingDocPath) lines.push(`> 会议文档：\`${mission.meetingDocPath}\``);
    lines.push('### 岗位执行情况');
    mission.subtasks.forEach((subtask) => {
      lines.push(`- **${subtask.badge}｜${subtask.title}**：${subtask.status === 'done' ? '已完成' : subtask.status === 'running' ? '工作中' : '待开始'}`);
    });
    lines.push('');
    if (files.length) {
      lines.push('### 交付文件');
      files.forEach((file) => lines.push(`- \`${file.path}\`（+${file.additions} 行）`));
      lines.push('');
    }
    lines.push(`任务已结束，总耗时 ${Math.max(1, Math.round((Date.now() - (mission.startedAt || mission.createdAt)) / 1000))} 秒（模拟节拍）。`);
    return lines.join('\n');
  }

  // —— 取消：停掉全部节拍，状态落 cancelled ——
  function cancel(missionId, cb) {
    const mission = mustMission(missionId);
    clearTimers(missionId);
    return cb(commit(mission, { status: 'cancelled' }));
  }

  // Fork：以原任务为蓝本在同一讨论开一张新主卡片，重新走澄清
  function fork(missionId, cb) {
    const source = mustMission(missionId);
    const created = createMission({
      projectId: source.projectId,
      discussionId: source.discussionId,
      text: source.title,
      intent: source.intent,
    });
    return cb(created);
  }

  // —— 查询 ——
  function listMissions(projectId, cb) {
    const rows = all('missions')
      .filter((item) => !projectId || item.projectId === projectId)
      .sort((a, b) => (b.anchorTs || b.updatedAt) - (a.anchorTs || a.updatedAt));
    return cb(rows);
  }

  function getMissionView(missionId, cb) {
    return cb(mustMission(missionId));
  }

  // 工作细节：与沟通区同源——按 meta.missionId / missionSubtaskId 过滤消息
  function workMessages(missionId, subtaskId, cb) {
    const mission = mustMission(missionId);
    const rows = all('messages')
      .filter((message) => {
        const meta = message.meta || {};
        return message.discussionId === mission.discussionId
          && meta.missionId === missionId
          && (!subtaskId || meta.missionSubtaskId === subtaskId);
      })
      .sort((a, b) => a.ts - b.ts)
      .map((message) => ({
        id: message.id, ts: message.ts, role: message.role, speaker: message.speaker,
        content: message.content, meta: message.meta,
      }));
    return cb(rows);
  }

  return {
    handleMessage, answer, cancel, fork,
    listMissions, getMissionView, workMessages,
  };
}

module.exports = { createMissionHub };
