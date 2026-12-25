// 主卡片（Mission）域服务：一个项目/需求/任务 = 一张可演化主卡片
// 状态机：clarifying（分步澄清）→ meeting（会议文档）→ running（岗位并行子任务）→ completed/cancelled
// 双内核：配置了可用模型时由 codingEngine 调用真实 LLM + 工具执行；未配置模型时回退 clarifyPolicy 规则节拍
// 边界：本服务是产品编排层；讨论/会议/消息落库经 discussionHub，项目文件经 fileService 落真实文档
const path = require('node:path');
const policy = require('./clarifyPolicy');
const { decorateMission, normalizeSteps, cleanConclusion, formatClock } = require('./view');
const { buildFallbackPlan, normalizePlan, validatePlanItems, sanitizePlanDependencies } = require('./plan');
const { buildRuleUnderstanding } = require('./understandingText');
const { createRoleResolver } = require('./roles');
const { createCompletion } = require('./completion');
const { createSubChat } = require('./subchat');
const { createExecution } = require('./execution');
const { parseUnderstanding, parseRefresh, parseMeetingFraming, parseMeetingOpening, parseMeetingSpeech, parseMeetingConclusion, parseMeetingReply, parseChatReply, parsePlan, parseReview, parseSubChatReply } = require('./markdownProtocol');
const { createMessageRetry } = require('./messageRetry');
const { createMeetingChat } = require('./meetingChat');
const { buildMeetingMinutes, meetingDocPath: meetingDocRelativePath } = require('./meetingMinutes');
const { uniqueMissionDataDir, relocateMissionDir, remapDocPaths, remapSinglePath } = require('./dataDir');
const { buildPlanDocument } = require('./planDoc');
const { createStreamHub } = require('./stream');

function createMissionHub({ store, eventBus, discussionHub, fileService, engine = null }) {
  const echo = (value) => value;
  // AI 流式输出通道：各阶段通过 makeStream(...) 打开流并把模型增量推给渲染层
  const streamHub = createStreamHub({ eventBus });
  const makeStream = (missionId, streamId, scope, targetId = '', extraMeta = {}) => streamHub.createSource(missionId, streamId, scope, targetId, extraMeta);
  const resolveRole = createRoleResolver(engine);
  // 执行岗位：配置中存在则直接用；未知岗位保留展示名，借具备读写与命令能力的前端身份执行（动态岗位 Skill 落地后按其 Skill 执行）
  const agentIdForRole = (role) => {
    const resolved = resolveRole(role);
    if (engine && engine.getAgent(resolved.role)) return resolved.role;
    if (engine && engine.getAgent('frontend')) return 'frontend';
    return resolved.role;
  };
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

  // —— 节拍定时器登记：取消任务时一次性清理全部挂起步骤（规则内核路径） ——
  const timers = new Map();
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
  const wait = (ms, missionId) => new Promise((resolve) => {
    const timer = setTimeout(() => {
      const set = timers.get(missionId);
      if (set) set.delete(timer);
      resolve();
    }, ms);
    trackTimer(missionId, timer);
  });

  // —— 模型请求中断登记：取消任务时终止在途 LLM 请求 ——
  const aborts = new Map();
  const trackAbort = (missionId, controller) => {
    if (!aborts.has(missionId)) aborts.set(missionId, new Set());
    aborts.get(missionId).add(controller);
  };
  const untrackAbort = (missionId, controller) => {
    const set = aborts.get(missionId);
    if (set) { set.delete(controller); if (!set.size) aborts.delete(missionId); }
  };
  const abortMission = (missionId) => {
    const set = aborts.get(missionId);
    if (set) { set.forEach((controller) => controller.abort()); set.clear(); aborts.delete(missionId); }
  };

  const getMission = (id) => all('missions').find((item) => item.id === id) || null;
  const mustMission = (id) => {
    const mission = getMission(id);
    if (!mission) fail(`主卡片不存在: ${id}`, 404);
    return mission;
  };
  const discussionTitle = (discussionId) => {
    const discussion = discussionHub.getDiscussion(discussionId);
    return discussion ? discussion.title : '';
  };

  // 统一落库 + 视图派生 + 广播（渲染层事件只触发增量回读，payload 携带全量）
  const commit = (mission, patch) => {
    const merged = decorateMission({ ...mission, ...patch, updatedAt: Date.now() }, discussionTitle(mission.discussionId));
    const updated = store.update('missions', mission.id, merged, echo);
    eventBus.publish('missionUpdated', updated);
    return updated;
  };

  // 产品总监在主沟通区发言：不带 missionId，主沟通区可见（理解完成/理解更新/对话判断的回应都经这里上屏）
  function directorSay(target, content, kind = 'directorReply') {
    const text = String(content || '').trim();
    const discussionId = target && (target.discussionId || target.id);
    if (!discussionId || !text) return null;
    return discussionHub.appendAgentMessage({
      discussionId,
      role: 'agent',
      speaker: '产品总监',
      content: text,
      meta: { kind },
    });
  }

  const emptyStats = () => ({ fileCount: 0, files: 0, additions: 0, deletions: 0, durationMs: 0, tokens: 0 });

  // —— 模型解析与用量累计 ——
  const modelFor = (mission, overrideId) => {
    if (!engine) return null;
    return engine.resolveModel(overrideId || (mission && mission.modelId) || null) || engine.resolveModel(null);
  };
  function usagePatch(mission, usage) {
    const total = (usage && usage.total) || 0;
    if (!total) return {};
    return {
      tokens: (mission.tokens || 0) + total,
      stats: { ...(mission.stats || emptyStats()), tokens: (((mission.stats || emptyStats()).tokens) || 0) + total },
    };
  }

  // 文件名/目录安全化（Windows 非法字符与空白）
  const safeName = (name) => String(name).replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || '任务';
  const basenameOf = (file) => String(file).split(/[\\/]/).pop();

  // 真实写文件并统计行数（fileService 内部已包快照与远程 base64 传输）
  const writeProjectFile = async (project, absFile, content) => {
    await new Promise((resolve, reject) => {
      try {
        const result = fileService.write(absFile, content, resolve, { source: 'ai' });
        if (result && typeof result.then === 'function') result.then(resolve, reject);
      } catch (error) {
        reject(error);
      }
    });
    return { path: absFile, additions: content.split('\n').length, deletions: 0 };
  };

  // 读取项目内文本文件（相对路径），供总监复核核对真实文档内容，避免只依据旧摘要误判
  const readProjectText = async (project, relativePath) => {
    if (!project || !project.root) return '';
    const segments = String(relativePath).split('/');
    const file = project.kind === 'remote'
      ? [String(project.root).replace(/\/+$/, ''), ...segments].join('/')
      : path.join(project.root, ...segments);
    return await new Promise((resolve) => {
      try {
        const result = fileService.read(file, (value) => resolve((value && value.content) || ''));
        if (result && typeof result.then === 'function') result.then((value) => resolve((value && value.content) || ''), () => resolve(''));
      } catch {
        resolve('');
      }
    });
  };

  // 写项目内长文文档：路径为项目根相对路径（如 .ksaIDE/Data/{讨论}/{任务}/需求计划.md）
  const writeKsaDoc = async (project, relativePath, content) => {
    if (!project || !project.root) return null;
    const segments = relativePath.split('/');
    const file = project.kind === 'remote'
      ? [String(project.root).replace(/\/+$/, ''), ...segments].join('/')
      : path.join(project.root, ...segments);
    const written = await writeProjectFile(project, file, content);
    return { name: segments[segments.length - 1], path: relativePath, additions: written.additions, deletions: 0 };
  };

  const mergeDocuments = (existing, incoming) => {
    const map = new Map();
    [...(existing || []), ...(incoming || [])].forEach((item) => {
      if (!item || !item.path) return;
      const prev = map.get(item.path);
      map.set(item.path, prev ? { ...prev, ...item, additions: item.additions || prev.additions } : item);
    });
    return [...map.values()];
  };

  // —— 任务数据目录（.ksaIDE/Data/{讨论名}/{任务名}/）与白盒 需求计划.md ——
  const planDocPathOf = (dataDir) => `${dataDir}/需求计划.md`;
  const textHash = (text) => {
    let hash = 5381;
    const value = String(text || '');
    for (let index = 0; index < value.length; index += 1) hash = ((hash * 33) ^ value.charCodeAt(index)) >>> 0;
    return hash.toString(16);
  };

  // 标题变化时同步重命名任务目录、迁移文件并修正文档引用（任务创建后目录随标题自动同步）
  function titleRenamePatch(current, newTitle) {
    const title = String(newTitle || '').trim().slice(0, 30);
    if (!title || title === current.title) return {};
    const toDir = uniqueMissionDataDir(all('missions'), title, discussionTitle(current.discussionId), current.id);
    const patch = { title };
    if (current.dataDir && toDir && current.dataDir !== toDir) {
      relocateMissionDir(fileService.project(), current.dataDir, toDir);
      patch.dataDir = toDir;
      patch.documents = remapDocPaths(current.documents, current.dataDir, toDir);
      patch.meetingDocPath = remapSinglePath(current.meetingDocPath, current.dataDir, toDir);
      patch.planDocPath = planDocPathOf(toDir);
    } else if (!current.dataDir && toDir) {
      patch.dataDir = toDir;
      patch.planDocPath = planDocPathOf(toDir);
    }
    return patch;
  }

  // 读取白盒 需求计划.md（用户可能已手改；后续阶段/岗位执行前重读作为事实源）
  async function readPlanDoc(mission) {
    if (!mission) return '';
    const relativePath = mission.planDocPath || (mission.dataDir ? planDocPathOf(mission.dataDir) : '');
    if (!relativePath) return '';
    const text = await readProjectText(fileService.project(), relativePath);
    return String(text || '').trim();
  }

  // 同步白盒需求计划.md；若检测到用户手改（hash 与上次自动写入不一致）则保留用户版本，不自动覆盖
  async function syncPlanDoc(missionOrId, { force = false } = {}) {
    const id = typeof missionOrId === 'string' ? missionOrId : (missionOrId && missionOrId.id);
    const current = id ? getMission(id) : null;
    if (!current || !current.dataDir) return null;
    const project = fileService.project();
    if (!project || !project.root || project.kind === 'remote') return null;
    const relativePath = current.planDocPath || planDocPathOf(current.dataDir);
    const existing = await readProjectText(project, relativePath);
    if (!force && existing && current.planDocHash && textHash(existing) !== current.planDocHash) {
      console.log(`[whitebox][missionHub] 需求计划.md 已被用户修改，保留用户版本 mission=${current.id}`);
      return { userEdited: true, path: relativePath };
    }
    const content = buildPlanDocument(current, { discussionTitle: discussionTitle(current.discussionId) });
    const doc = await writeKsaDoc(project, relativePath, content);
    if (!doc) return null;
    const latest = getMission(current.id);
    if (latest) {
      const hash = textHash(content);
      if (latest.planDocHash !== hash || latest.planDocPath !== relativePath || !(latest.documents || []).some((item) => item.path === relativePath)) {
        commit(latest, { planDocHash: hash, planDocPath: relativePath, documents: mergeDocuments(latest.documents, [doc]) });
      }
    }
    return { path: relativePath, content };
  }

  // 需求计划.md 同步防抖：步骤/追加等高频状态变化合并写入
  const planSyncTimers = new Map();
  const queuePlanSync = (missionId) => {
    if (!missionId) return;
    clearTimeout(planSyncTimers.get(missionId));
    const timer = setTimeout(() => {
      planSyncTimers.delete(missionId);
      syncPlanDoc(missionId).catch((error) => console.warn('[missionHub] 需求计划.md 同步失败:', error.message));
    }, 220);
    planSyncTimers.set(missionId, timer);
  };

  // 模型问题归一化：过滤空题、补齐 reply、限制数量与选项数
  function normalizeLlmQuestions(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    return list.slice(0, 4).map((item, index) => {
      const text = String((item && item.q) || '').trim();
      if (!text) return null;
      let id = String((item && item.id) || `q-${index + 1}`).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32) || `q-${index + 1}`;
      while (seen.has(id)) id = `${id}-${index}`;
      seen.add(id);
      const options = (Array.isArray(item.options) ? item.options : []).slice(0, 4).map((option) => {
        if (typeof option === 'string') return { label: option, reply: option };
        const label = String((option && option.label) || '').trim();
        return label ? { label, reply: String((option && option.reply) || label).trim() } : null;
      }).filter(Boolean);
      return { id, q: text, hint: String((item && item.hint) || ''), options, answer: '', answerTs: 0, source: '' };
    }).filter(Boolean);
  }

  // 完成收口（文档归档 + 总监复核 + 结构化交付）拆到 completion.js，保持主状态机单文件可读
  const { completeMission } = createCompletion({
    engine, modelFor, usagePatch, fileService,
    writeKsaDoc, readProjectText, mergeDocuments, safeName, basenameOf,
    getMission, mustMission, commit, parseReview, readPlanDoc, syncPlanDoc, makeStream,
  });

  // —— 创建主卡片（首条需求 / Fork 共用）——
  function createMission({ projectId, discussionId, text, intent = null, title = null, modelId = null }) {
    const now = Date.now();
    const model = modelFor(null, modelId);
    // 模型路径不预置类型与标题规则：先用原文短句占位，标题与意图由总监在理解阶段生成
    const provisionalTitle = String(text || '').trim().split(/\r?\n/)[0].slice(0, 24) || '新任务';
    const detectedIntent = model ? (intent || 'generic') : (intent || policy.detectIntent(text));
    const missionTitle = title || (model ? provisionalTitle : policy.makeTitle(text));
    // 模型模式：先不展示会被覆盖的规则问题，等待模型理解完成后再展示；失败时回退规则问题包
    const questions = model ? [] : policy.questionsFor(detectedIntent).map((question) => ({
      id: question.id, q: question.q, hint: question.hint, options: question.options.map((option) => ({ label: option.label, reply: option.reply || option.label })),
      answer: '', answerTs: 0, source: '',
    }));
    const brief = model
      ? `收到需求：${missionTitle}。我正在阅读项目并理解需求，稍后给出关键确认问题。`
      : `收到需求：${missionTitle}。我先拆分几个关键问题，和你逐步确认后安排对应岗位，先开会形成会议文档，再并行开发。`;
    const dataDir = uniqueMissionDataDir(all('missions'), missionTitle, discussionTitle(discussionId));
    const mission = decorateMission({
      id: mkId('mission'),
      projectId: projectId || '',
      discussionId,
      title: missionTitle,
      intent: detectedIntent,
      status: 'clarifying',
      brief,
      pending: !!model,
      understandingPending: !!model,
      thinkingText: '',
      dataDir,
      planDocPath: planDocPathOf(dataDir),
      planDocHash: '',
      understanding: { label: '总监理解', lines: [brief] },
      documents: [],
      commandLog: [{ ts: now, content: text, kind: 'command' }],
      clarify: { index: 0, questions },
      meetingId: null,
      meetingStatus: '',
      meetingDocPath: '',
      meetingConclusion: '',
      roles: [],
      rolesLine: '',
      plan: null,
      subtasks: [],
      summary: '',
      delivery: null,
      followUps: [],
      followUpHint: '任务完成后，可把每条建议作为新指令启动；也可以拖动排序或在底部补充你自己的建议。',
      stats: emptyStats(),
      files: [],
      modelId: model ? model.id : '',
      tokens: 0,
      createdAt: now,
      updatedAt: now,
      anchorTs: now,
      startedAt: 0,
      finishedAt: 0,
    }, discussionTitle(discussionId));
    const stored = store.insert('missions', mission, echo);
    eventBus.publish('missionCreated', stored);
    eventBus.publish('missionUpdated', stored);
    // 立即落白盒 需求计划.md（含用户原话），后续阶段持续更新；用户手改后不自动覆盖
    syncPlanDoc(stored).catch((error) => console.warn('[missionHub] 初始化需求计划.md 失败:', error.message));
    console.log(`[whitebox][missionHub] 创建主卡片 id=${stored.id} title=${stored.title} intent=${stored.intent} 问题数=${questions.length} model=${model ? model.id : '规则内核'} 目录=${stored.dataDir}`);
    if (model) {
      kickoffUnderstanding(stored, text).catch((error) => {
        console.warn('[missionHub] 需求理解生成失败，回退规则内核:', error.message);
        fallbackUnderstanding(stored.id);
      });
    }
    return stored;
  }

  // 需求理解阶段（LLM）：补齐标题/理解/问题/需求理解文档，不阻塞创建响应
  async function kickoffUnderstanding(mission, text) {
    const model = modelFor(mission);
    if (!engine || !model) return;
    const projectSummary = await engine.describeProject();
    const startLogCount = mission.commandLog ? mission.commandLog.length : 0;
    const existingPlanDoc = await readPlanDoc(mission);
    const context = [
      '# 用户原始需求', text,
      existingPlanDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${existingPlanDoc}` : '',
      '# 项目现状', projectSummary,
      '请完成阶段一需求理解，只输出阶段一提示词规定的 Markdown 结构。',
    ].filter(Boolean).join('\n\n');
    console.log(`[whitebox][missionHub] 需求理解阶段开始 mission=${mission.id} 项目摘要=${projectSummary.length}字`);
    const stream = makeStream(mission.id, `understanding:${mission.id}`, 'understanding', mission.id);
    stream.open();
    let result;
    try {
      result = await engine.stage({ stage: 'understanding', agentId: 'director', modelId: model.id, context, temperature: 0.25, maxTokens: 8192, parse: parseUnderstanding, onEvent: (event) => stream.onEvent(event) });
      stream.close();
    } catch (error) {
      stream.fail(error);
      throw error;
    }
    if (!result || !result.data) {
      fallbackUnderstanding(mission.id);
      return;
    }
    const data = result.data;
    const current = getMission(mission.id);
    if (!current || current.status !== 'clarifying') return;
    const answered = current.clarify.questions.some((item) => item.answer);
    const patch = {
      pending: false,
      understandingPending: false,
      thinkingText: '',
      ...titleRenamePatch(current, data.title || current.title),
      ...usagePatch(current, result.usage),
    };
    const lines = data.understanding && Array.isArray(data.understanding.lines)
      ? data.understanding.lines.map(String).filter(Boolean).slice(0, 5)
      : [];
    if (lines.length) {
      patch.understanding = { label: '总监理解', lines };
      patch.brief = lines.join(' ');
    }
    if (!answered && Array.isArray(data.questions)) {
      const questions = normalizeLlmQuestions(data.questions);
      patch.clarify = { index: 0, questions };
    }
    const updated = commit(current, patch);
    await syncPlanDoc(updated);
    console.log(`[whitebox][missionHub] 需求理解阶段完成 mission=${mission.id} 标题=${updated.title} 理解行数=${(patch.understanding ? patch.understanding.lines.length : 0)} 问题数=${updated.clarify.questions.length} tokens=${(result.usage && result.usage.total) || 0}`);
    // 等待期间用户补充了新需求：合并最新指令再理解一次，避免遗漏用户输入
    if (!answered && updated.clarify.questions.length && updated.commandLog.length > startLogCount) {
      const merged = updated.commandLog.map((item) => item.content).join('\n');
      console.log(`[whitebox][missionHub] 需求理解期间收到补充指令，合并后重新理解 mission=${updated.id}`);
      kickoffUnderstanding(commit(updated, { pending: true, understandingPending: true, thinkingText: '收到补充说明，正在重新理解需求…' }), merged)
        .catch((error) => { console.warn('[missionHub] 补充需求重新理解失败:', error.message); fallbackUnderstanding(updated.id); });
      return;
    }
    // 理解完成后总监在主沟通区把理解与确认问题说出来，用户可直接在聊天区回答
    directorSay(updated, data.reply, 'missionReply');
    if (!answered && updated.clarify.questions.length === 0) finishClarify(updated);
  }

  // 模型需求理解失败兜底：恢复规则问题包，保证用户可以继续回答而不是卡在等待态
  function fallbackUnderstanding(missionId) {
    const current = getMission(missionId);
    if (!current || current.status !== 'clarifying' || current.clarify.questions.length) return;
    const questions = policy.questionsFor(current.intent).map((question) => ({
      id: question.id, q: question.q, hint: question.hint,
      options: question.options.map((option) => ({ label: option.label, reply: option.reply || option.label })),
      answer: '', answerTs: 0, source: '',
    }));
    const brief = `收到需求：${current.title}。我先拆分几个关键问题，和你逐步确认后安排对应岗位，先开会形成会议文档，再并行开发。`;
    commit(current, {
      pending: false,
      understandingPending: false,
      brief,
      thinkingText: '模型理解暂时失败，已切换为规则问题包，你仍然可以继续确认需求。',
      understanding: { label: '总监理解', lines: [brief] },
      clarify: { index: 0, questions },
    });
  }

  // —— 总监理解实时更新：每次用户回答/补充后，把标题与【总监理解】同步到最新、更清晰的状态 ——
  const refreshSeq = new Map();
  // 理解重新生成并发序号：用户编辑保存会递增该序号，使在途重生结果作废，避免覆盖用户手改
  const regenSeq = new Map();

  function hasUnanswered(mission) {
    return (mission.clarify && mission.clarify.questions ? mission.clarify.questions : []).some((question) => !question.answer);
  }

  // 清除待处理标记并广播；回答全部完成后进入会议
  function settleUnderstanding(missionId) {
    const current = getMission(missionId);
    if (!current || current.status !== 'clarifying') return;
    if (current.understandingPending) commit(current, { understandingPending: false });
    if (hasUnanswered(current)) return;
    finishClarify(getMission(missionId));
  }

  async function refreshUnderstanding(missionId) {
    const mission = getMission(missionId);
    if (!mission || mission.status !== 'clarifying') return mission;
    const seq = (refreshSeq.get(missionId) || 0) + 1;
    refreshSeq.set(missionId, seq);
    if (!mission.understandingPending) commit(mission, { understandingPending: true });
    const model = modelFor(mission);
    console.log(`[whitebox][missionHub] 总监理解更新开始 mission=${missionId} mode=${engine && model ? `模型(${model.model})` : '规则内核'} 已答=${(mission.clarify.questions || []).filter((q) => q.answer).length}/${(mission.clarify.questions || []).length}`);
    if (engine && model) {
      try {
        const projectSummary = await engine.describeProject();
        const qa = (mission.clarify.questions || [])
          .map((question) => `Q：${question.q}\nA：${question.customAnswer || question.answer || '（待确认）'}`)
          .join('\n');
        const previous = mission.understanding && Array.isArray(mission.understanding.lines)
          ? mission.understanding.lines.map((line) => `- ${line}`).join('\n')
          : '';
        const planDoc = await readPlanDoc(mission);
        const context = [
          '# 用户原始需求与补充指令', (mission.commandLog || []).map((item) => item.content).join('\n'),
          '# 已确认问答', qa || '（暂无）',
          '# 上一版标题与总监理解', `标题：${mission.title}\n${previous || '（无）'}`,
          planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
          '# 项目现状', projectSummary,
          '请更新主卡片标题与总监理解，只输出阶段二提示词规定的 Markdown 结构。',
        ].filter(Boolean).join('\n\n');
        const stream = makeStream(missionId, `refresh:${missionId}`, 'refresh', missionId);
        stream.open();
        let result;
        try {
          result = await engine.stage({ stage: 'refresh', agentId: 'director', modelId: model.id, context, temperature: 0.2, maxTokens: 4096, parse: parseRefresh, onEvent: (event) => stream.onEvent(event) });
          stream.close();
        } catch (error) {
          stream.fail(error);
          throw error;
        }
        if (refreshSeq.get(missionId) !== seq) return getMission(missionId);
        const latest = getMission(missionId);
        if (!latest || latest.status !== 'clarifying') return latest;
        const data = result && result.data;
        if (!data) throw new Error('理解更新未返回结果');
        const lines = data.understanding && Array.isArray(data.understanding.lines)
          ? data.understanding.lines.map(String).map((line) => line.trim()).filter(Boolean).slice(0, 5)
          : [];
        const patch = { understandingPending: false, ...usagePatch(latest, result.usage) };
        if (data.title) Object.assign(patch, titleRenamePatch(latest, data.title));
        if (lines.length) {
          patch.understanding = { label: '总监理解', lines };
          patch.brief = lines.join(' ');
        }
        // 用户补充/重述让原问题失效时，按刷新结果替换或清空澄清问题（清空后 settle 会自动进入会议）
        const answered = (latest.clarify.questions || []).some((question) => question.answer);
        if (!answered && Array.isArray(data.questions)) {
          patch.clarify = { index: 0, questions: normalizeLlmQuestions(data.questions) };
        }
        if (refreshSeq.get(missionId) !== seq) return getMission(missionId);
        const current = getMission(missionId);
        if (!current || current.status !== 'clarifying') return current;
        const updated = commit(current, patch);
        await syncPlanDoc(updated);
        console.log(`[whitebox][missionHub] 总监理解更新完成 mission=${missionId} 标题=${updated.title} 行数=${lines.length} 问题数=${updated.clarify.questions.length} tokens=${(result.usage && result.usage.total) || 0}`);
        directorSay(updated, data.reply, 'missionReply');
        if (refreshSeq.get(missionId) === seq) settleUnderstanding(missionId);
        return updated;
      } catch (error) {
        console.warn('[missionHub] 总监理解模型更新失败，回退规则理解:', error.message);
        if (refreshSeq.get(missionId) !== seq) return getMission(missionId);
      }
    }
    const latest = getMission(missionId);
    if (!latest || latest.status !== 'clarifying') return latest;
    const lines = buildRuleUnderstanding(latest);
    const patch = { understandingPending: false };
    if (lines.length) {
      patch.understanding = { label: '总监理解', lines };
      patch.brief = lines.join(' ');
    }
    if (refreshSeq.get(missionId) !== seq) return getMission(missionId);
    const current = getMission(missionId);
    if (!current || current.status !== 'clarifying') return current;
    const updated = commit(current, patch);
    await syncPlanDoc(updated);
    console.log(`[whitebox][missionHub] 总监理解规则更新完成 mission=${missionId} 行数=${(lines || []).length}`);
    if (refreshSeq.get(missionId) === seq) settleUnderstanding(missionId);
    return updated;
  }

  // —— 对话判断：产品总监先用提示词判定“闲聊 / 追加 / 新任务”，并在追加/新任务时先输出理解复述 ——
  const intakeChains = new Map();

  // Markdown 协议解析：## 判断 / ## 回复 / ## 理解（列表）；兼容旧版 ## 意图 输出
  function parseTriageMarkdown(content) {
    const raw = String(content || '').replace(/\r\n/g, '\n');
    const section = (name) => {
      const match = raw.match(new RegExp(`##\\s*(?:${name})\\s*\\n([\\s\\S]*?)(?=\\n##\\s|$)`));
      return match ? match[1].trim() : '';
    };
    const verdict = (section('判断') || section('意图')).split(/\r?\n/)[0].trim();
    if (!verdict) throw new Error('对话判断缺少「## 判断」段');
    const reply = section('回复');
    const understanding = section('理解')
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-*•]\s*/, '').trim())
      .filter(Boolean)
      .slice(0, 5);
    const head = verdict.split(/\s+/)[0];
    if (/闲聊|咨询|非任务/.test(head)) return { decision: 'chat', reply, understanding: [] };
    if (/^回答|^答案/.test(head)) return { decision: 'answer', reply, understanding };
    if (/追加|补充|修改|重述/.test(head)) return { decision: 'append', reply, understanding };
    if (/新任务|任务/.test(head)) return { decision: 'task', reply, understanding };
    throw new Error(`无法识别对话判断: ${verdict}`);
  }

  function buildIntakeContext(discussionId) {
    const rows = all('messages')
      .filter((item) => item.discussionId === discussionId)
      .sort((a, b) => a.ts - b.ts)
      .slice(-12)
      .map((item) => {
        const who = item.role === 'user' ? '用户' : (item.speaker || '产品总监');
        return `${who}：${String(item.content || '').replace(/\s+/g, ' ').slice(0, 300)}`;
      });
    return rows.join('\n');
  }

  // 当前主卡片摘要：让总监区分“针对当前任务的追加”与“另起的全新任务”
  function buildMissionContext(mission) {
    if (!mission) return '';
    const lines = mission.understanding && Array.isArray(mission.understanding.lines)
      ? mission.understanding.lines.join('；')
      : '';
    const pendingQuestion = mission.status === 'clarifying'
      ? (mission.clarify.questions || []).find((question) => !question.answer)
      : null;
    return [
      `标题：${mission.title}`,
      `状态：${mission.status}`,
      lines ? `当前理解：${lines}` : '',
      pendingQuestion
        ? `待回答的澄清问题：${pendingQuestion.q}${pendingQuestion.hint ? `（提示：${pendingQuestion.hint}）` : ''}\n可选：${(pendingQuestion.options || []).map((option) => option.label).join(' / ') || '（开放回答）'}`
        : '',
      mission.meetingConclusion ? `会议结论：${mission.meetingConclusion}` : '',
      mission.plan && (mission.plan.items || []).length
        ? `工作安排：${mission.plan.items.map((item) => `${item.roleLabel || item.role} ${item.title}`).join('；')}`
        : '',
    ].filter(Boolean).join('\n');
  }

  async function handleIntake(discussion, text, meta, ts) {
    // 队列串行执行：进入处理时重新取最新主卡片，避免连续多条消息各自建卡
    const existed = all('missions')
      .filter((item) => item.discussionId === discussion.id)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
    const model = modelFor(null, meta.modelId || null);
    if (!engine || !model) {
      if (!existed) {
        if (policy.isRequirement(text)) createMission({ projectId: discussion.projectId || '', discussionId: discussion.id, text, modelId: meta.modelId || null });
        return;
      }
      routeWithMission(existed, text, ts);
      return;
    }
    let verdict = null;
    try {
      const missionContext = buildMissionContext(existed);
      const context = [
        '# 当前主卡片',
        missionContext || '（当前对话还没有主卡片）',
        '# 近期对话（最后一条是用户最新消息）',
        buildIntakeContext(discussion.id) || `用户：${text}`,
        '请完成对话判断，只输出规定的 Markdown。',
      ].join('\n\n');
      // 对话判断只暴露思考过程（协议 Markdown 正文不直接给用户看），避免展示“## 判断”这类中间格式
      const triageStream = makeStream(existed ? existed.id : `discussion:${discussion.id}`, `triage:${discussion.id}`, 'chat', discussion.id, { speaker: '产品总监', waitingOnly: true });
      triageStream.open();
      let result;
      try {
        result = await engine.stageMarkdown({
          stage: 'intake',
          agentId: 'director',
          modelId: model.id,
          context,
          temperature: 0,
          maxTokens: 1536,
          tools: ['web_search', 'web_fetch'],
          onEvent: (event) => { if (event.type === 'reasoning') triageStream.onEvent(event); },
        });
        triageStream.close();
      } catch (error) {
        triageStream.fail(error);
        throw error;
      }
      try {
        verdict = parseTriageMarkdown(result && result.content);
      } catch (error) {
        // 小模型偶尔漏写 ## 判断 等协议标题：把原输出交回模型按提示修复一次，避免直接丢掉真实回答
        console.log(`[whitebox][missionHub] 对话判断格式不符，按提示修复重试: ${error.message}`);
        const repairContext = [
          context,
          `# 上一次输出（无法按约定解析：${error.message}）`,
          String((result && result.content) || '').slice(0, 2000) || '（空）',
          '请严格按对话判断提示词规定的 Markdown 结构（## 判断 / ## 回复，必要时 ## 理解）只输出修正后的完整结果，不要解释。',
        ].join('\n\n');
        const repaired = await engine.stageMarkdown({ stage: 'intake', agentId: 'director', modelId: model.id, context: repairContext, temperature: 0, maxTokens: 1024 });
        verdict = parseTriageMarkdown(repaired && repaired.content);
      }
      console.log(`[whitebox][missionHub] 对话判断 discussion=${discussion.id} 判断=${verdict.decision} 当前主卡片=${existed ? `${existed.id}/${existed.status}` : '无'} 回复=${verdict.reply.slice(0, 60)} 理解行数=${verdict.understanding.length}`);
    } catch (error) {
      console.warn('[missionHub] 对话判断失败，回退规则兜底:', error.message);
      if (existed) {
        routeWithMission(existed, text, ts);
        return;
      }
      if (policy.isRequirement(text)) {
        createMission({ projectId: discussion.projectId || '', discussionId: discussion.id, text, modelId: meta.modelId || null, intent: 'generic' });
      } else {
        discussionHub.appendAgentMessage({
          discussionId: discussion.id,
          role: 'agent',
          speaker: '产品总监',
          content: '我在，想聊什么都可以；如果要我帮你做点什么，直接告诉我想做的东西就行。',
          meta: { kind: 'intakeReply', fallback: true },
        });
      }
      return;
    }
    if (verdict.decision === 'task') {
      const created = createMission({ projectId: discussion.projectId || '', discussionId: discussion.id, text, modelId: meta.modelId || model.id, intent: 'generic' });
      directorSay(created, verdict.reply, 'intakeReply');
      return;
    }
    if (verdict.decision === 'answer' && existed && existed.status === 'clarifying') {
      const question = existed.clarify.questions[existed.clarify.index];
      if (question && !question.answer) {
        applyAnswer(existed, question.id, text, 'composer', ts);
        directorSay(existed, verdict.reply, 'intakeReply');
        return;
      }
    }
    if (verdict.decision === 'append' && existed) {
      appendCommand(existed, text, ts, verdict.understanding);
      directorSay(existed, verdict.reply, 'intakeReply');
      return;
    }
    // 闲聊（或无主卡片却判为追加）：自然回复，不建卡也不改动任务
    directorSay(existed || { discussionId: discussion.id }, verdict.reply || '你好，我在。想聊点什么，或者想让我帮你做什么？', 'intakeReply');
  }

  function scheduleIntake(discussion, text, meta, ts) {
    const prev = intakeChains.get(discussion.id) || Promise.resolve();
    const next = prev
      .then(() => handleIntake(discussion, text, meta, ts))
      .catch((error) => console.warn('[missionHub] 对话准入处理异常:', error.message));
    intakeChains.set(discussion.id, next);
    next.finally(() => { if (intakeChains.get(discussion.id) === next) intakeChains.delete(discussion.id); });
  }

  function routeWithMission(latest, text, ts) {
    if (latest.status === 'clarifying') {
      const question = latest.clarify.questions[latest.clarify.index];
      if (question && !question.answer) {
        applyAnswer(latest, question.id, text, 'composer', ts);
        return;
      }
    }
    appendCommand(latest, text, ts);
  }

  // —— 用户消息总入口（core 装配处订阅 messageSent）——
  function handleMessage(message) {
    if (!message || message.role !== 'user') return;
    const meta = message.meta || {};
    if (meta.missionAnswer || meta.subChat) return; // 卡片回答留痕与子沟通区消息不驱动主卡片编排
    const discussion = discussionHub.getDiscussion(message.discussionId);
    if (!discussion) return;
    const text = String(message.content || '').trim();
    if (!text) return;
    const projectId = discussion.projectId || '';
    const latest = all('missions')
      .filter((item) => item.discussionId === discussion.id)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
    console.log(`[whitebox][missionHub] 收到用户消息 discussion=${discussion.id} 文本=${text.slice(0, 80)} 当前主卡片=${latest ? `${latest.id}/${latest.status}` : '无'}`);

    // 无模型：沿用规则内核兜底；有模型：澄清答题之外的每条消息都先由总监判断 闲聊/追加/新任务
    const modelAvailable = !!modelFor(null, meta.modelId || null);
    if (!modelAvailable) {
      if (policy.wantsNewCard(text)) {
        createMission({ projectId, discussionId: discussion.id, text, modelId: meta.modelId || null });
        return;
      }
      if (!latest) {
        if (policy.wantsMeeting(text)) {
          const mission = createMission({ projectId, discussionId: discussion.id, text, modelId: meta.modelId || null });
          startMeeting(mission, text);
          return;
        }
        if (policy.isRequirement(text)) {
          createMission({ projectId, discussionId: discussion.id, text, modelId: meta.modelId || null });
        }
        return;
      }
      routeWithMission(latest, text, message.ts);
      return;
    }
    // 有模型：包括澄清期间在内的每条消息都先交给产品总监判断（回答当前问题 / 重述需求 / 闲聊 / 新任务）
    scheduleIntake(discussion, text, meta, message.ts);
  }

  // 追加指令：更新叙述与锚点；模型路径用总监给出的理解复述（understandingLines），并先刷新理解再继续推进
  function appendCommand(mission, text, ts, understandingLines = null) {
    const commandLog = [...mission.commandLog, { ts, content: text, kind: 'command' }];
    queuePlanSync(mission.id);
    const lines = Array.isArray(understandingLines)
      ? understandingLines.map((line) => String(line).trim()).filter(Boolean).slice(0, 10)
      : [];
    const fromModel = Array.isArray(understandingLines);
    const understandingPatch = lines.length
      ? {
        understanding: { ...(mission.understanding || {}), label: '总监理解', lines },
        brief: lines.join(' '),
        understandingPending: false,
      }
      : {};
    const patch = {
      commandLog,
      anchorTs: ts,
      ...understandingPatch,
      // 规则兜底路径才使用 JS 拼接叙述；模型路径不得生成写死文案
      ...(fromModel ? {} : { brief: `${mission.brief}\n\n收到追加/变更指令：${text}。已纳入当前任务范围，岗位按新要求继续对齐。` }),
    };
    if (mission.status === 'clarifying') {
      if (mission.pending) {
        // 初始理解请求仍在途：只追加指令，由 kickoffUnderstanding 合并后重新理解
        commit(mission, { commandLog, anchorTs: ts, ...understandingPatch });
        return;
      }
      const updated = commit(mission, { commandLog, anchorTs: ts, understandingPending: true, ...understandingPatch });
      refreshUnderstanding(updated.id).catch((error) => {
        console.warn('[missionHub] 补充指令理解更新失败:', error.message);
        settleUnderstanding(updated.id);
      });
      return;
    }
    if (mission.status === 'planning') {
      // 工作安排待确认时收到补充：纳入指令记录与最新理解，提示用户可直接调整框架后确认；不自动覆盖用户编辑
      commit(mission, { commandLog, anchorTs: ts, ...understandingPatch, thinkingText: '补充要求已记录，可直接调整工作安排后确认执行。' });
      return;
    }
    if (mission.status === 'paused') {
      // 暂停（手动停止或断网断点）后收到新消息：追加指令并自动从断点续跑，用户无需再找【继续执行】
      const updated = commit(mission, patch);
      resume(updated.id, () => {});
      return;
    }
    if (mission.status === 'completed' || mission.status === 'cancelled') {
      const changeCount = (mission.subtasks || []).filter((item) => item.roleLabel === '变更').length + 1;
      const changeSubtask = {
        id: mkId('msub'),
        role: 'frontend',
        roleLabel: '变更',
        badge: `变更-${changeCount}`,
        title: fromModel ? (lines[0] || String(text).trim()).slice(0, 24) : `处理新指令：${policy.makeTitle(text)}`,
        detail: text,
        status: 'pending',
        startedAt: 0,
        finishedAt: 0,
        workCount: fromModel ? 0 : 3,
        steps: fromModel ? [] : normalizeSteps([
          ['think', '理解变更', '分析新指令对原需求与任务的影响'],
          ['edit', '调整方案', '更新需求结论与岗位分工'],
          ['verify', '增量交付', '完成对应调整并补充总结'],
        ]),
      };
      patch.status = 'running';
      patch.finishedAt = 0;
      patch.delivery = null;
      // 不清空 followUps：用户可从“后续启动建议”连续启动多条，started 标记需保留；
      // 列表仅由用户主动【清空】或下一次复核完成重新生成
      patch.startedAt = mission.startedAt || Date.now();
      patch.subtasks = [...(mission.subtasks || []), changeSubtask];
      const updated = commit(mission, patch);
      runSubtask(updated.id, changeSubtask.id).catch((error) => console.warn('[missionHub] 变更子任务执行失败:', error.message));
      return;
    }
    commit(mission, patch);
  }

  // 预留：模型在任务执行中回调（当前主流程不使用，保持契约扩展点）
  function answer(missionId, input, cb) {
    const mission = mustMission(missionId);
    if (mission.status !== 'clarifying') fail('当前主卡片不在需求确认阶段', 409);
    const question = mission.clarify.questions.find((item) => item.id === input.questionId);
    if (!question) fail(`问题不存在: ${input.questionId}`, 404);
    if (question.answer) fail('该问题已回答', 409);
    const answerText = String(input.answer || '').trim();
    if (!answerText) fail('回答内容不能为空', 400);
    console.log(`[whitebox][missionHub] 收到澄清回答 mission=${mission.id} question=${input.questionId} source=${input.source || 'option'} answer=${answerText.slice(0, 80)}`);
    const recorded = discussionHub.recordUserMessage({
      discussionId: mission.discussionId,
      content: answerText,
      meta: { missionId: mission.id, questionId: question.id, missionAnswer: true },
    });
    applyAnswer(mission, question.id, answerText, input.source || 'option', recorded.ts);
    return cb(getMission(missionId));
  }

  // 推进澄清状态：记录答案 → 隐藏已答问题 → 实时刷新【总监理解/标题】→ 全部答完进入会议
  function applyAnswer(mission, questionId, answerText, source, ts) {
    const questions = mission.clarify.questions.map((question) => (
      question.id === questionId
        ? { ...question, answer: answerText, answerTs: ts, source }
        : question
    ));
    const answeredIndex = questions.findIndex((question) => question.id === questionId);
    const index = Math.max(mission.clarify.index, answeredIndex + 1);
    const updated = commit(mission, { clarify: { index, questions }, anchorTs: ts, understandingPending: true });
    queuePlanSync(updated.id);
    console.log(`[whitebox][missionHub] 记录澄清回答 mission=${updated.id} question=${questionId} index=${index}/${questions.length} 剩余未答=${questions.filter((q) => !q.answer).length}`);
    refreshUnderstanding(updated.id).catch((error) => {
      console.warn('[missionHub] 回答后理解更新失败:', error.message);
      settleUnderstanding(updated.id);
    });
  }

  // 澄清完成：汇总答案 → 进入会议
  function finishClarify(mission) {
    if (!mission || mission.status !== 'clarifying') return;
    if (hasUnanswered(mission)) return;
    const brief = policy.summarizeBrief(mission);
    const updated = commit(mission, { brief, status: 'meeting', pending: false, understandingPending: false });
    queuePlanSync(updated.id);
    console.log(`[whitebox][missionHub] 澄清完成进入会议 mission=${updated.id} 问答=${updated.clarify.questions.length}`);
    startMeeting(updated);
  }

  const meetingSpeakerRoles = ['产品总监', '架构师', 'UI 设计师', '前端开发', '服务端开发'];

  function buildAgenda(mission) {
    const qa = mission.clarify.questions
      .map((question) => `Q：${question.q}\nA：${question.answer || '（用户要求直接开会，未逐题确认）'}`)
      .join('\n\n');
    return `原始需求：${mission.commandLog[0] ? mission.commandLog[0].content : mission.title}\n\n需求确认记录：\n${qa}`;
  }

  function startMeeting(mission, agendaOverride = '') {
    const agenda = agendaOverride || buildAgenda(mission);
    const model = modelFor(mission);
    console.log(`[whitebox][missionHub] 会议阶段开始 mission=${mission.id} mode=${engine && model ? `模型(${model.model})` : '规则内核'}`);
    if (engine && model) {
      commit(mission, { pending: true, thinkingText: '正在召开需求确认会议并整理会议纪要…' });
      runMeetingWithModel(mission.id, model.id, agenda).catch((error) => {
        console.warn('[missionHub] 模型会议生成失败，回退规则会议:', error.message);
        fallbackConvene(mission.id, agenda);
      });
      return;
    }
    fallbackConvene(mission.id, agenda);
  }

  // 规则内核会议：discussionHub 按角色节拍模拟发言
  function fallbackConvene(missionId, agenda) {
    const mission = getMission(missionId);
    if (!mission || mission.status === 'cancelled') return;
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
        pending: false,
        thinkingText: '',
        meetingId: meeting.id,
        meetingStatus: meeting.status,
        meetingTitle: meeting.title,
        meetingRoles: meetingSpeakerRoles,
        meetingLatest: null,
        roles: roleTemplates.map((item) => ({ code: item.role, label: item.roleLabel })),
      });
    });
  }

  // 模型会议：召集 → 各岗位以自己的 Skill 身份独立发言（独立上下文）→ 产品总监汇总结论；不启规则节拍模拟
  async function runMeetingWithModel(missionId, modelId, agenda) {
    const mission = getMission(missionId);
    if (!mission || mission.status === 'cancelled') return;
    const addUsage = (a, b) => ({
      prompt: ((a && a.prompt) || 0) + ((b && b.prompt) || 0),
      completion: ((a && a.completion) || 0) + ((b && b.completion) || 0),
      total: ((a && a.total) || 0) + ((b && b.total) || 0),
    });
    const projectSummary = await engine.describeProject();
    const original = mission.commandLog.map((item) => item.content).join('\n');
    const qa = mission.clarify.questions.map((question) => `Q：${question.q}\nA：${question.customAnswer || question.answer || '（未确认）'}`).join('\n');
    const planDoc = await readPlanDoc(mission);
    const framingContext = [
      '# 任务标题', mission.title,
      '# 原始需求', original,
      '# 需求确认记录', qa || '（无）',
      planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
      '# 项目现状', projectSummary,
      '请召集需求确认会议，只输出阶段三提示词规定的 Markdown 结构。',
    ].filter(Boolean).join('\n\n');
    const framingStream = makeStream(missionId, `mission:${missionId}:meeting`, 'mission', missionId, { speaker: '产品总监', label: '会议召集' });
    framingStream.open();
    let framingResult;
    try {
      framingResult = await engine.stage({ stage: 'meeting', agentId: 'director', modelId, context: framingContext, temperature: 0.3, maxTokens: 4096, parse: parseMeetingFraming, onEvent: (event) => framingStream.onEvent(event) });
      framingStream.close();
    } catch (error) {
      framingStream.fail(error);
      throw error;
    }
    if (!framingResult || !framingResult.data) throw new Error('会议召集未返回结果');
    let totalUsage = framingResult.usage || {};
    const framing = framingResult.data;
    const rawSeats = framing.roles.length
      ? framing.roles
      : policy.rolesFor(mission.intent).map((item) => ({ code: item.role, label: item.roleLabel, topic: '' }));
    const seats = rawSeats
      .map((item) => {
        const resolved = resolveRole(item.code || item.label);
        return { role: resolved.role, label: resolved.roleLabel, topic: String(item.topic || '').trim() };
      })
      .filter((item) => item.label)
      .filter((item, index, list) => list.findIndex((other) => other.label === item.label) === index)
      .slice(0, 5);
    const meetingTitle = String(framing.title || `需求确认会议 · ${mission.title}`).slice(0, 60);
    const meetingAgenda = String(framing.agenda || agenda || '').trim();
    const meeting = await new Promise((resolve) => {
      discussionHub.convene({
        discussionId: mission.discussionId,
        kind: 'meeting',
        title: meetingTitle,
        roles: ['产品总监', ...seats.map((item) => item.label)],
        agenda: meetingAgenda,
        simulate: false,
      }, resolve);
    });
    commit(getMission(missionId), {
      status: 'meeting',
      pending: false,
      meetingId: meeting.id,
      meetingStatus: 'open',
      meetingTitle,
      meetingRoles: ['产品总监', ...seats.map((item) => item.label)],
      meetingLatest: null,
      roles: seats.map((item) => ({ code: item.role, label: item.label })),
      thinkingText: '',
    });
    const speak = (speaker, role, content) => new Promise((resolve) => {
      discussionHub.speak(meeting.id, { role, speaker, content }, resolve);
    });
    const spoken = [];
    // 会议开场：产品总监先介绍需求背景、已确认结论与本次会议重点，再请各岗位发言
    const openingStream = makeStream(missionId, `meeting:${meeting.id}:opening`, 'meeting', meeting.id, { speaker: '产品总监' });
    openingStream.open();
    let opening = '';
    try {
      const openingContext = [
        '# 会议', `会议标题：${meetingTitle}`, `会议议程：${meetingAgenda || '确认需求范围、方案与验收标准'}`,
        '# 原始需求', original,
        '# 需求确认记录', qa || '（无）',
        planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
        '# 项目现状', projectSummary,
        `# 参会岗位与议题\n${seats.map((item) => `- ${item.label}：${item.topic || '从本岗位视角给出方案建议、风险与待确认点'}`).join('\n')}`,
        '请先向参会岗位说明需求背景与本次会议重点，只输出会议开场提示词规定的 Markdown 结构。',
      ].filter(Boolean).join('\n\n');
      const openingResult = await engine.stageMarkdown({
        stage: 'meetingOpening',
        agentId: 'director',
        modelId,
        context: openingContext,
        temperature: 0.35,
        maxTokens: 1024,
        variables: { taskTitle: mission.title, meetingTitle },
        onEvent: (event) => openingStream.onEvent(event),
      });
      openingStream.close();
      totalUsage = addUsage(totalUsage, openingResult && openingResult.usage);
      opening = parseMeetingOpening(openingResult && openingResult.content).content;
    } catch (error) {
      openingStream.fail(error);
      console.warn('[missionHub] 会议开场生成失败，使用需求背景兜底:', error.message);
      opening = `本次会议围绕「${meetingTitle}」展开。\n\n原始需求：${String(original).slice(0, 180)}${meetingAgenda ? `\n\n会议议程：${String(meetingAgenda).slice(0, 240)}` : ''}\n\n请各岗位结合以上背景与各自议题依次发言。`;
    }
    if (opening) {
      spoken.push({ speaker: '产品总监', content: opening });
      await speak('产品总监', 'director', opening);
    }
    for (const seat of seats) {
      const current = getMission(missionId);
      if (!current || current.status === 'cancelled') return;
      const agentId = agentIdForRole(seat.role);
      const agentInfo = engine.getAgent(agentId);
      const roleContext = [
        '# 会议', `会议标题：${meetingTitle}`, `会议议题：${meetingAgenda || '按需求确认结论推进'}`,
        '# 你的身份',
        `岗位：${seat.label}（${seat.role}）`,
        agentInfo && agentInfo.description ? `职责：${agentInfo.description}` : '职责：从本岗位视角评估需求与实施要点',
        `本岗位本次要回答的问题：${seat.topic || '从本岗位视角给出方案建议、风险与待确认点'}`,
        '# 原始需求', original,
        '# 需求确认', qa || '（无）',
        planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
        '# 项目现状', projectSummary,
        spoken.length ? `# 会议已有发言\n${spoken.map((item) => `- ${item.speaker}：${String(item.content).replace(/\n/g, ' ')}`).join('\n')}` : '',
        '请以本岗位身份发表意见，只输出阶段三·岗位参会发言提示词规定的 Markdown 结构。',
      ].filter(Boolean).join('\n\n');
      let content = '';
      const speechStream = makeStream(missionId, `meeting:${meeting.id}:${seat.role}`, 'meeting', meeting.id, { speaker: seat.label });
      speechStream.open();
      try {
        const result = await engine.stage({ stage: 'meetingRole', agentId, modelId, context: roleContext, temperature: 0.35, maxTokens: 1024, parse: parseMeetingSpeech, variables: { taskTitle: mission.title, roleLabel: seat.label, meetingTitle }, onEvent: (event) => speechStream.onEvent(event) });
        totalUsage = addUsage(totalUsage, result.usage);
        content = result.data.lines.join('\n');
        speechStream.close();
      } catch (error) {
        speechStream.fail(error);
        // 单个岗位发言失败不拖垮整场会议：记录简短的缺省意见，交由总监在结论中确认
        console.warn(`[missionHub] 岗位参会发言失败 seat=${seat.role} error=${error.message}`);
        content = `已了解需求与本岗位议题，具体方案在执行阶段结合项目现状确认。`;
      }
      spoken.push({ speaker: seat.label, content });
      await speak(seat.label, 'agent', content);
    }
    const beforeConclude = getMission(missionId);
    if (!beforeConclude || beforeConclude.status === 'cancelled') return;
    const concludeContext = [
      '# 会议', `会议标题：${meetingTitle}`, `会议议题：${meetingAgenda || '（需求确认）'}`,
      '# 原始需求', original,
      '# 需求确认', qa || '（无）',
      planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
      '# 岗位发言记录', spoken.map((item) => `- ${item.speaker}：${String(item.content).replace(/\n/g, ' ')}`).join('\n'),
      '请汇总会议结论与分工共识，只输出阶段三·会议结论汇总提示词规定的 Markdown 结构。',
    ].filter(Boolean).join('\n\n');
    const concludeStream = makeStream(missionId, `meeting:${meeting.id}:conclude`, 'meeting', meeting.id, { speaker: '产品总监' });
    concludeStream.open();
    let concludeResult;
    try {
      concludeResult = await engine.stage({ stage: 'meetingConclude', agentId: 'director', modelId, context: concludeContext, temperature: 0.2, maxTokens: 2048, parse: parseMeetingConclusion, onEvent: (event) => concludeStream.onEvent(event) });
      concludeStream.close();
    } catch (error) {
      concludeStream.fail(error);
      throw error;
    }
    totalUsage = addUsage(totalUsage, concludeResult.usage);
    const conclusion = cleanConclusion(concludeResult.data.conclusion) || '需求确认完成，按岗位分工推进。';
    const finalRoles = seats.map((item) => ({ code: item.role, label: item.label }));
    // 会议纪要由运行时按真实发言与结论生成白盒记录，不依赖模型是否复述全文
    const docMarkdown = buildMeetingMinutes({
      title: meetingTitle, agenda: meetingAgenda, original, qa, spoken, conclusion,
      takeaways: concludeResult.data.takeaways || [], roles: finalRoles, createdAt: meeting.createdAt,
    });
    await speak('产品总监', 'director', `会议结论：${conclusion}`);
    const afterSpeak = getMission(missionId);
    if (!afterSpeak || afterSpeak.status === 'cancelled') return;
    commit(afterSpeak, {
      meetingConclusion: conclusion,
      meetingDocMarkdown: docMarkdown,
      meetingStatus: 'open',
      roles: finalRoles,
      pending: false,
      thinkingText: '会议已形成结论，正在归档会议纪要…',
      ...usagePatch(afterSpeak, totalUsage),
    });
    console.log(`[whitebox][missionHub] 会议阶段完成 mission=${missionId} 参会=${finalRoles.map((item) => item.label).join('、')} 发言=${spoken.length + 1} 结论=${conclusion.slice(0, 80)} tokens=${totalUsage.total || 0}`);
    await new Promise((resolve) => {
      discussionHub.conclude(meeting.id, { conclusion }, resolve);
    });
  }

  // 会议过程实时同步到主卡片：记录最新发言与会议状态，随 submeetingUpdated 刷新
  eventBus.subscribe('submeetingUpdated', (submeeting) => {
    if (!submeeting || !submeeting.id) return;
    const mission = all('missions').find((item) => item.meetingId === submeeting.id);
    if (!mission) return;
    const transcript = submeeting.transcript || [];
    const last = transcript.length ? transcript[transcript.length - 1] : null;
    const latest = last ? {
      id: last.id,
      speaker: last.speaker || (last.role === 'user' ? '我' : (last.role === 'director' ? '产品总监' : '岗位')),
      role: last.role || '',
      content: String(last.content || '').replace(/\s+/g, ' ').trim().slice(0, 240),
      ts: last.ts || 0,
    } : null;
    const prev = mission.meetingLatest || null;
    const sameLatest = (!latest && !prev) || (latest && prev && latest.id === prev.id && latest.content === prev.content);
    const patch = {};
    if (!sameLatest) patch.meetingLatest = latest;
    if (submeeting.status && mission.meetingStatus !== submeeting.status) patch.meetingStatus = submeeting.status;
    if (submeeting.title && mission.meetingTitle !== submeeting.title) patch.meetingTitle = submeeting.title;
    if (Object.keys(patch).length) commit(getMission(mission.id) || mission, patch);
  });

  // 会议结束事件：落会议文档 → 拟定工作安排（待用户确认）
  eventBus.subscribe('submeetingConcluded', (submeeting) => {
    const mission = all('missions').find((item) => item.meetingId === submeeting.id);
    if (!mission) return;
    handleMeetingConcluded(mission, submeeting).catch((error) => {
      console.error('[missionHub] 会议收口失败:', error.message);
    });
  });

  async function handleMeetingConcluded(mission, submeeting) {
    const project = fileService.project();
    const meetingConclusion = cleanConclusion(mission.meetingConclusion || submeeting.conclusion);
    const spoken = (submeeting.transcript || []).map((entry) => ({
      speaker: entry.speaker || (entry.role === 'user' ? '我' : 'Agent'),
      content: String(entry.content || '').trim(),
    }));
    const qa = (mission.clarify.questions || []).map((q) => `Q：${q.q}\nA：${q.customAnswer || q.answer || '（未逐项确认）'}`).join('\n\n') || '（无）';
    const original = (mission.commandLog || []).map((entry) => entry.content).join('\n\n');
    const meetingTitle = mission.meetingTitle || submeeting.title || `需求确认会议 · ${mission.title}`;
    // 真实会议用运行时按发言生成的纪要；规则兜底会议在这里按 transcript 现成生成，统一落到按场分文件路径
    const docMarkdown = mission.meetingDocMarkdown || buildMeetingMinutes({
      title: meetingTitle,
      agenda: submeeting.agenda || '',
      original,
      qa,
      spoken,
      conclusion: meetingConclusion,
      takeaways: [],
      roles: (mission.roles || []).length ? mission.roles : (submeeting.roles || []),
      createdAt: submeeting.createdAt,
    });
    let meetingDocPath = mission.meetingDocPath;
    let documents = mission.documents || [];
    if (project && project.root) {
      const dataDir = mission.dataDir || `.ksaIDE/Data/${safeName(discussionTitle(mission.discussionId) || '讨论')}/${safeName(mission.title)}`;
      const doc = await writeKsaDoc(project, meetingDocRelativePath(meetingTitle, submeeting.createdAt, dataDir), docMarkdown);
      if (doc) {
        meetingDocPath = doc.path;
        documents = mergeDocuments(documents, [doc]);
      }
    }
    // 写文件期间任务可能被取消或更新：commit 前重取最新快照，避免旧快照覆盖状态
    const latest = getMission(mission.id);
    if (!latest || latest.status === 'cancelled') return;
    const updated = commit(latest, {
      meetingStatus: 'ended',
      meetingDocPath,
      meetingConclusion,
      documents: mergeDocuments(latest.documents, documents),
      pending: false,
      thinkingText: '会议已形成纪要，正在拟定工作安排供你确认…',
    });
    queuePlanSync(updated.id);
    console.log(`[whitebox][missionHub] 会议收口 mission=${updated.id} 结论=${meetingConclusion.slice(0, 80)} 会议文档=${meetingDocPath || '无'} 已归档=${documents.length}份`);
    const model = modelFor(updated);
    if (engine && model) {
      prepareRunWithPlan(updated, model.id).catch((error) => {
        console.warn('[missionHub] 工作安排生成失败，回退规则框架:', error.message);
        const latest = getMission(mission.id);
        if (latest && (latest.status === 'meeting' || latest.status === 'planning')) enterFallbackPlanning(latest);
      });
      return;
    }
    enterFallbackPlanning(updated);
  }

  // 工作安排阶段（LLM）：生成可编辑计划框架与岗位子任务草稿，落 planning 等用户确认，不自动执行
  // 岗位合并：保留会议参会岗位与执行岗位的并集（不因后续计划只用到部分岗位而丢掉会议参与者，@ 岗位仍可回应）
  function mergeMissionRoles(existing, items) {
    const map = new Map();
    const push = (code, label) => {
      if (!code || code === 'director' || map.has(code)) return;
      map.set(code, { code, label: label || code });
    };
    (existing || []).forEach((item) => {
      if (!item) return;
      if (typeof item === 'string') push(item, item);
      else push(item.code || item.role, item.label || item.roleLabel);
    });
    (items || []).forEach((item) => {
      if (!item) return;
      if (typeof item === 'string') push(item, item);
      else push(item.role, item.roleLabel || item.label);
    });
    return [...map.values()];
  }

  async function prepareRunWithPlan(mission, modelId) {
    const projectSummary = await engine.describeProject();
    const planDoc = await readPlanDoc(mission);
    const context = [
      '# 任务标题', mission.title,
      '# 原始需求', mission.commandLog.map((item) => item.content).join('\n'),
      '# 需求确认', mission.clarify.questions.map((q) => `Q：${q.q}\nA：${q.customAnswer || q.answer || '（未确认）'}`).join('\n'),
      '# 会议结论', mission.meetingConclusion || '（无）',
      planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
      '# 项目现状', projectSummary,
      '请制定工作安排（每项含岗位与前置依赖）并拆解岗位任务草稿，只输出阶段四提示词规定的 Markdown 结构。',
    ].filter(Boolean).join('\n\n');
    console.log(`[whitebox][missionHub] 工作安排阶段开始 mission=${mission.id} 项目摘要=${projectSummary.length}字`);
    commit(getMission(mission.id), { pending: true, thinkingText: '正在拟定工作安排与岗位分工…' });
    const planStream = makeStream(mission.id, `mission:${mission.id}:plan`, 'mission', mission.id, { speaker: '产品总监', label: '工作安排' });
    planStream.open();
    let result;
    try {
      result = await engine.stage({ stage: 'plan', agentId: 'director', modelId, context, temperature: 0.25, maxTokens: 8192, parse: parsePlan, onEvent: (event) => planStream.onEvent(event) });
      planStream.close();
    } catch (error) {
      planStream.fail(error);
      throw error;
    }
    // 模型请求期间用户可能已取消/暂停：迟到结果必须作废，不能把任务写回 planning 复活
    const latest = getMission(mission.id);
    if (!latest || latest.status !== 'meeting') {
      console.log(`[whitebox][missionHub] 工作安排结果作废：任务状态已变化 mission=${mission.id} status=${latest ? latest.status : 'missing'}`);
      return;
    }
    if (!result || !result.data) throw new Error('工作安排未返回结果');
    const data = result.data;
    const llmSubtasks = (Array.isArray(data.subtasks) ? data.subtasks : []).filter((item) => item && (item.title || item.detail));
    if (!llmSubtasks.length) throw new Error('工作安排未包含岗位子任务草稿');
    const prepared = llmSubtasks.slice(0, 8).map((item) => {
      const resolvedRole = resolveRole(item.role || item.roleLabel);
      const role = resolvedRole.role;
      const agent = engine.getAgent(role);
      const roleLabel = String((agent && agent.roleLabel) || item.roleLabel || resolvedRole.roleLabel || role || '执行');
      return {
        role,
        roleLabel,
        badge: String(item.badge || `${roleLabel}-1`),
        title: String(item.title || '子任务').slice(0, 40),
        detail: String(item.detail || ''),
        steps: normalizeSteps(item.steps),
      };
    }).map((item, index, list) => {
      const used = list.slice(0, index).filter((other) => other.role === item.role).length;
      return { ...item, badge: item.badge && item.badge !== `${item.roleLabel}-1` ? item.badge : `${item.roleLabel}-${used + 1}` };
    });
    // 草稿与计划项通过 draftId 关联：用户确认时把草稿的 steps/detail 合并进物化子任务
    const planDrafts = prepared.map((item, index) => ({ ...item, draftId: `draft-${index + 1}` }));
    const normalized = normalizePlan(data.plan, prepared, resolveRole) || buildFallbackPlan(prepared);
    // 生成期净化非法依赖（自引用/未知/成环），避免用户无法在 UI 移除而卡死在 planning
    const sanitizedItems = sanitizePlanDependencies(normalized.items, resolveRole);
    const items = sanitizedItems.map((item, index) => {
      const draft = planDrafts[index] || planDrafts.find((candidate) => candidate.role === item.role) || null;
      return draft ? { ...item, draftId: draft.draftId } : item;
    });
    const plan = { title: '工作安排', overview: normalized.overview || '', items };
    const rolesLine = String(data.rolesLine || [...new Set(prepared.map((item) => item.roleLabel))].join('、'));
    const updated = commit(latest, {
      status: 'planning',
      plan,
      planDrafts,
      rolesLine,
      pending: false,
      thinkingText: '工作安排已生成，可调整顺序、岗位与前置依赖；确认后开始执行。',
      roles: mergeMissionRoles(latest.roles, prepared),
      ...usagePatch(latest, result.usage),
    });
    queuePlanSync(updated.id);
    console.log(`[whitebox][missionHub] 工作安排待确认 mission=${updated.id} 计划项=${items.length} 草稿=[${prepared.map((item) => `${item.badge}:${item.title}`).join(' | ')}]`);
  }

  // 规则内核/LLM 失败兜底：用岗位模板生成可确认工作安排并进入 planning，不自动执行
  function enterFallbackPlanning(mission) {
    const templates = policy.rolesFor(mission.intent);
    const planDrafts = templates.map((template, index) => ({ ...template, draftId: `draft-${index + 1}` }));
    const fallback = buildFallbackPlan(planDrafts);
    const items = fallback.items.map((item, index) => (planDrafts[index] ? { ...item, draftId: planDrafts[index].draftId } : item));
    const updated = commit(mission, {
      status: 'planning',
      plan: { ...fallback, items },
      planDrafts,
      roles: mergeMissionRoles(mission.roles, planDrafts),
      pending: false,
      thinkingText: '工作安排已生成，确认后开始执行。',
    });
    queuePlanSync(updated.id);
    console.log(`[whitebox][missionHub] 规则工作安排待确认 mission=${mission.id} 计划项=${items.length}`);
    return updated;
  }

  // 确认时把计划项物化为子任务：建立 planItemId→subId 映射与 dependsOnSubIds，合并草稿执行素材
  function materializeSubtasks(mission) {
    const items = (mission.plan && mission.plan.items) || [];
    const drafts = mission.planDrafts || [];
    const idMap = new Map();
    const subtasks = items.map((item) => {
      const id = mkId('msub');
      idMap.set(item.id, id);
      const draft = drafts.find((candidate) => candidate.draftId === item.draftId) || null;
      // 用户确认前可能改过岗位/标题/细节/依赖：以计划项为准，草稿只补执行步骤与同角色徽标
      const role = item.role || (draft && draft.role) || 'general';
      const roleLabel = item.roleLabel || (draft && draft.roleLabel) || '岗位';
      const reuseBadge = draft && draft.badge && draft.role === role;
      return {
        id,
        planItemId: item.id,
        dependsOnPlanIds: Array.isArray(item.dependsOn) ? item.dependsOn.slice() : [],
        dependsOnSubIds: [],
        role,
        roleLabel,
        badge: reuseBadge ? draft.badge : `${roleLabel}-1`,
        title: item.title || (draft && draft.title) || '子任务',
        detail: item.detail || (draft && draft.detail) || '',
        status: 'pending',
        startedAt: 0,
        finishedAt: 0,
        workCount: (draft && draft.steps ? draft.steps.length : 0),
        steps: normalizeSteps((draft && draft.steps) || []),
      };
    });
    subtasks.forEach((subtask) => {
      subtask.dependsOnSubIds = subtask.dependsOnPlanIds
        .map((planItemId) => idMap.get(planItemId))
        .filter(Boolean);
    });
    // 用户可能把多项改为同一岗位：保证物化后的岗位徽标不重复
    const usedBadges = new Set();
    subtasks.forEach((subtask) => {
      if (usedBadges.has(subtask.badge)) {
        let index = 1;
        while (usedBadges.has(`${subtask.roleLabel}-${index}`)) index += 1;
        subtask.badge = `${subtask.roleLabel}-${index}`;
      }
      usedBadges.add(subtask.badge);
    });
    return subtasks;
  }

  // 用户确认工作安排：planning → running，物化子任务并启动依赖感知调度
  function confirmPlan(missionId, cb) {
    const mission = mustMission(missionId);
    if (mission.status !== 'planning') fail(`当前状态（${mission.status}）不能确认工作安排`, 409);
    const validation = validatePlanItems(mission.plan ? mission.plan.items : [], resolveRole);
    if (!validation.ok) fail(validation.error, 400);
    const plan = { title: '工作安排', overview: mission.plan.overview || '', items: validation.items };
    const subtasks = materializeSubtasks({ ...mission, plan });
    const startedAt = mission.startedAt || Date.now();
    const updated = commit(mission, {
      status: 'running',
      plan,
      planDrafts: [],
      subtasks,
      startedAt,
      pending: false,
      pausedFrom: '',
      thinkingText: '工作安排已确认，各岗位按前置依赖与并发上限开始执行。',
    });
    const roster = subtasks.map((item) => `${item.badge} ${item.title}`).join('；');
    discussionHub.appendAgentMessage({
      discussionId: mission.discussionId,
      role: 'director',
      speaker: '产品总监',
      content: `工作安排已确认：${roster}。有前置依赖的岗位会在前序成果完成后启动，各子任务执行细节可在主卡片与任务看板中查看。`,
      meta: { missionId: mission.id, kind: 'missionKickoff' },
    });
    queuePlanSync(updated.id);
    console.log(`[whitebox][missionHub] 工作安排确认，开始调度 mission=${missionId} 子任务=${subtasks.length}`);
    pumpSchedule(updated.id);
    return cb(decorateMission(getMission(missionId), discussionTitle(mission.discussionId)));
  }

  // 保存工作安排编辑：仅 planning（或 paused 自 planning）可改；后端做 DAG 校验
  function updatePlan(missionId, patch, cb) {
    const mission = mustMission(missionId);
    const editable = mission.status === 'planning'
      || (mission.status === 'paused' && mission.pausedFrom === 'planning');
    if (!editable) fail('工作安排仅在待确认阶段可编辑；执行中的变更请在对话区追加指令', 409);
    if (patch.items !== undefined && !Array.isArray(patch.items)) fail('items 必须是数组', 400);
    const sourceItems = Array.isArray(patch.items) ? patch.items : (mission.plan && mission.plan.items);
    const validation = validatePlanItems(sourceItems, resolveRole);
    if (!validation.ok) fail(validation.error, 400);
    const plan = {
      title: '工作安排',
      overview: typeof patch.overview === 'string' ? patch.overview : (mission.plan && mission.plan.overview) || '',
      items: validation.items,
    };
    const updated = commit(mission, { plan });
    queuePlanSync(updated.id);
    return cb(decorateMission(updated, discussionTitle(mission.discussionId)));
  }

  // 岗位调度与执行拆到 execution.js，保持主状态机单文件可读
  const { pumpSchedule, runSubtask } = createExecution({
    all, engine, modelFor, commit, getMission, discussionHub, formatClock, agentIdForRole,
    wait, trackTimer, trackAbort, untrackAbort, scheduleAutoResume, completeMission, markSubtask,
    usagePatch, mergeDocuments, basenameOf, readPlanDoc, queuePlanSync, makeStream,
  });

  // 自动断点恢复：暂停后定时探测并恢复，用户取消任务或手动继续时清理
  const autoResumeTimers = new Map();
  function clearAutoResume(missionId) {
    const timer = autoResumeTimers.get(missionId);
    if (timer) { clearTimeout(timer); autoResumeTimers.delete(missionId); }
  }
  function scheduleAutoResume(missionId) {
    clearAutoResume(missionId);
    const timer = setTimeout(() => {
      autoResumeTimers.delete(missionId);
      const current = getMission(missionId);
      if (!current || current.status !== 'paused') return;
      try { resume(missionId, () => {}); } catch { scheduleAutoResume(missionId); }
    }, 15000);
    autoResumeTimers.set(missionId, timer);
  }

  // 断点继续：把暂停的子任务恢复为待执行并重新排队（手动点击或自动定时调用）
  function resume(missionId, cb) {
    const mission = mustMission(missionId);
    clearAutoResume(missionId);
    if (mission.status === 'cancelled') fail('任务已取消，不能继续', 409);
    if (mission.status === 'completed') return cb(decorateMission(mission, discussionTitle(mission.discussionId)));
    const hadPaused = (mission.subtasks || []).some((item) => item.status === 'paused');
    if (mission.status === 'running' && !hadPaused) return cb(decorateMission(mission, discussionTitle(mission.discussionId)));
    const subtasks = (mission.subtasks || []).map((item) => {
      if (item.status === 'paused') return { ...item, status: 'pending', pausedReason: '', resumeFromCheckpoint: true };
      if (item.status === 'pending') return { ...item, pausedReason: '' };
      return item;
    });
    const waiting = subtasks.filter((item) => item.status === 'pending');
    if (!waiting.length) {
      // 澄清/会议/计划阶段被停止（尚未产生待执行子任务）：回到停止前阶段，避免 paused 卡死
      if (mission.pausedFrom === 'meeting') {
        commit(mission, { status: 'meeting', pausedFrom: '', pending: false, understandingPending: false });
        startMeeting(getMission(mission.id));
        return cb(decorateMission(getMission(missionId), discussionTitle(mission.discussionId)));
      }
      if (mission.pausedFrom === 'planning') {
        // 工作安排待确认时被停止：原样回到 planning，计划与草稿不丢，等待用户确认
        const restoredPlan = commit(mission, { status: 'planning', pausedFrom: '', pending: false });
        return cb(decorateMission(restoredPlan, discussionTitle(restoredPlan.discussionId)));
      }
      const existedQuestions = (mission.clarify && mission.clarify.questions) || [];
      const restorePatch = { status: 'clarifying', pausedFrom: '', pending: false, understandingPending: false };
      if (!existedQuestions.length) {
        restorePatch.clarify = { index: 0, questions: policy.questionsFor(mission.intent).map((question) => ({
          id: question.id, q: question.q, hint: question.hint,
          options: question.options.map((option) => ({ label: option.label, reply: option.reply || option.label })),
          answer: '', answerTs: 0, source: '',
        })) };
      }
      const restored = commit(mission, restorePatch);
      return cb(decorateMission(restored, discussionTitle(restored.discussionId)));
    }
    const updated = commit(mission, {
      status: 'running',
      subtasks,
      pausedFrom: '',
      pending: false,
      thinkingText: '已恢复断点，继续执行未完成的子任务…',
    });
    console.log(`[whitebox][missionHub] 断点继续 mission=${missionId} 待执行=${waiting.map((item) => item.badge).join('、')}`);
    // 统一走依赖感知调度：模型路径并发 2，规则路径延时节拍；未满足依赖的子任务继续等待
    pumpSchedule(updated.id);
    return cb(decorateMission(getMission(missionId), discussionTitle(mission.discussionId)));
  }

  // 用户手动停止（发送框【停止】）：中止在途模型请求与规则节拍，保留断点进入 paused；不触发自动恢复
  function pause(missionId, cb) {
    const mission = mustMission(missionId);
    if (mission.status === 'completed' || mission.status === 'cancelled') {
      return cb(decorateMission(mission, discussionTitle(mission.discussionId)));
    }
    clearTimers(missionId);
    clearAutoResume(missionId);
    abortMission(missionId);
    const subtasks = (mission.subtasks || []).map((item) => (
      item.status === 'running' ? { ...item, status: 'paused', pausedReason: '用户手动停止，执行断点已保留' } : item
    ));
    const updated = commit(mission, {
      status: 'paused',
      pausedFrom: mission.status,
      pending: false,
      understandingPending: false,
      thinkingText: '已停止当前工作并保留进度；点击【继续执行】或直接发送消息即可从断点继续。',
      ...(subtasks.length ? { subtasks } : {}),
    });
    console.log(`[whitebox][missionHub] 用户手动停止 mission=${missionId} 原状态=${mission.status} 运行中子任务=${subtasks.filter((item) => item.status === 'paused').length}`);
    return cb(decorateMission(updated, discussionTitle(updated.discussionId)));
  }

  // 启动收口：上一进程退出时仍在途的任务不可能继续内存执行——
  // running/meeting 落 paused 保留断点（不伪造完成、不留 running 假态导致发送框误显【停止】）；
  // clarifying 只清在途标记，问题尚未生成时补规则问题包，保证重启后可继续回答
  function reconcileOnBoot() {
    all('missions').forEach((mission) => {
      if (mission.status === 'running' || mission.status === 'meeting') {
        const subtasks = (mission.subtasks || []).map((item) => (
          item.status === 'running' ? { ...item, status: 'paused', pausedReason: '软件重启，执行断点已保留' } : item
        ));
        commit(mission, {
          status: 'paused',
          pausedFrom: mission.status,
          pending: false,
          understandingPending: false,
          thinkingText: '软件上次退出时任务正在执行，进度断点已保留；点击【继续执行】或发送消息即可继续。',
          ...(subtasks.length ? { subtasks } : {}),
        });
        console.log(`[whitebox][missionHub] 启动收口：在途任务转 paused mission=${mission.id} 原状态=${mission.status}`);
        return;
      }
      if (mission.status === 'clarifying') {
        const questions = (mission.clarify && mission.clarify.questions) || [];
        if (mission.pending || mission.understandingPending || !questions.length) {
          const patch = { pending: false, understandingPending: false };
          if (!questions.length) {
            patch.clarify = { index: 0, questions: policy.questionsFor(mission.intent).map((question) => ({
              id: question.id, q: question.q, hint: question.hint,
              options: question.options.map((option) => ({ label: option.label, reply: option.reply || option.label })),
              answer: '', answerTs: 0, source: '',
            })) };
          }
          commit(mission, patch);
          console.log(`[whitebox][missionHub] 启动收口：澄清中任务清在途标记 mission=${mission.id} 补规则问题=${!questions.length}`);
        }
      }
    });
  }

  // 子任务局部更新（不可变写回 + 广播），并防抖同步白盒需求计划的工作记录
  function markSubtask(missionId, subtaskId, patch) {
    const mission = mustMission(missionId);
    const subtasks = mission.subtasks.map((item) => (item.id === subtaskId ? { ...item, ...patch } : item));
    commit(mission, { subtasks });
    queuePlanSync(missionId);
  }

  // —— 取消：停掉全部节拍，状态落 cancelled ——
  function cancel(missionId, cb) {
    const mission = mustMission(missionId);
    clearTimers(missionId);
    clearAutoResume(missionId);
    abortMission(missionId);
    console.log(`[whitebox][missionHub] 取消任务 mission=${missionId} 原状态=${mission.status}`);
    return cb(commit(mission, { status: 'cancelled', pending: false, understandingPending: false }));
  }

  // 清空后续启动建议：用户点击【清空】后清空并持久化
  function cancelFollowUps(missionId, cb) {
    const mission = mustMission(missionId);
    console.log(`[whitebox][missionHub] 清空后续计划 mission=${missionId} 原条数=${(mission.followUps || []).length}`);
    const updated = commit(mission, { followUps: [] });
    queuePlanSync(updated.id);
    return cb(updated);
  }

  // —— 理解复述编辑：用户手动改写并持久化，长文同步 .ksaIDE/需求理解.md ——
  function updateUnderstanding(missionId, body, cb) {
    const mission = mustMission(missionId);
    let lines;
    if (body && Array.isArray(body.lines)) lines = body.lines;
    else if (body && typeof body.text === 'string') lines = body.text.split(/\r?\n/);
    else fail('缺少理解内容（lines 或 text）', 400);
    lines = lines.map((line) => String(line).trim()).filter(Boolean);
    if (!lines.length) fail('理解内容不能为空', 400);
    if (lines.length > 10) fail('理解最多 10 行', 400);
    if (lines.some((line) => line.length > 500)) fail('单行理解不能超过 500 字', 400);
    // 手改优先于在途重新生成：递增序号使其迟到结果作废
    regenSeq.set(missionId, (regenSeq.get(missionId) || 0) + 1);
    const updated = commit(mission, {
      understanding: { ...(mission.understanding || {}), label: '总监理解', lines },
      brief: lines.join(' '),
      understandingPending: false,
    });
    // 白盒需求计划.md 同步（用户手改优先，冲突时不覆盖）
    syncPlanDoc(updated).catch((error) => console.warn('[missionHub] 需求计划.md 同步失败:', error.message));
    return cb(decorateMission(updated, discussionTitle(mission.discussionId)));
  }

  // —— 理解复述重新生成：复用 refresh 阶段，不回退状态机、不重建澄清问题 ——
  async function runRegenerateUnderstanding(missionId, seq) {
    const mission = getMission(missionId);
    if (!mission) return;
    const model = modelFor(mission);
    if (!engine || !model) {
      commit(mission, { understandingPending: false });
      return;
    }
    if (!mission.understandingPending) commit(mission, { understandingPending: true });
    try {
      const projectSummary = await engine.describeProject();
      const qa = ((mission.clarify && mission.clarify.questions) || [])
        .map((question) => `Q：${question.q}\nA：${question.customAnswer || question.answer || '（未确认）'}`)
        .join('\n');
      const previous = mission.understanding && Array.isArray(mission.understanding.lines)
        ? mission.understanding.lines.map((line) => `- ${line}`).join('\n')
        : '';
      const planDoc = await readPlanDoc(mission);
      const context = [
        '# 用户原始需求与补充指令', (mission.commandLog || []).map((item) => item.content).join('\n'),
        '# 已确认问答', qa || '（暂无）',
        '# 会议结论', mission.meetingConclusion || '（无）',
        '# 上一版理解', previous || '（无）',
        planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
        '# 项目现状', projectSummary,
        '请结合全部上下文重新生成更准确的总监理解，只输出阶段二提示词规定的 Markdown 结构。',
      ].filter(Boolean).join('\n\n');
      const stream = makeStream(missionId, `refresh:${missionId}`, 'refresh', missionId);
      stream.open();
      let result;
      try {
        result = await engine.stage({ stage: 'refresh', agentId: 'director', modelId: model.id, context, temperature: 0.3, maxTokens: 4096, parse: parseRefresh, onEvent: (event) => stream.onEvent(event) });
        stream.close();
      } catch (error) {
        stream.fail(error);
        throw error;
      }
      if (regenSeq.get(missionId) !== seq) return;
      const current = getMission(missionId);
      if (!current) return;
      const data = (result && result.data) || {};
      const lines = Array.isArray(data.understanding && data.understanding.lines)
        ? data.understanding.lines.map(String).map((line) => line.trim()).filter(Boolean).slice(0, 5)
        : [];
      const patch = { understandingPending: false, ...usagePatch(current, result.usage) };
      if (data.title) Object.assign(patch, titleRenamePatch(current, data.title));
      if (lines.length) {
        patch.understanding = { label: '总监理解', lines };
        patch.brief = lines.join(' ');
      }
      if (regenSeq.get(missionId) !== seq) return;
      const regenerated = commit(current, patch);
      await syncPlanDoc(regenerated);
      console.log(`[whitebox][missionHub] 理解复述重新生成完成 mission=${missionId} 行数=${lines.length}`);
    } catch (error) {
      if (regenSeq.get(missionId) !== seq) return;
      const current = getMission(missionId);
      if (current) commit(current, { understandingPending: false });
      throw error;
    }
  }

  function regenerateUnderstanding(missionId, cb) {
    const mission = mustMission(missionId);
    if (!engine || !modelFor(mission)) fail('当前未配置可用模型，无法重新生成理解', 409);
    const seq = (regenSeq.get(missionId) || 0) + 1;
    regenSeq.set(missionId, seq);
    // 异步执行：立即返回 pending 视图，完成后经 missionUpdated 广播刷新
    runRegenerateUnderstanding(missionId, seq).catch((error) => console.warn('[missionHub] 理解重新生成失败:', error.message));
    return cb(decorateMission({ ...mission, understandingPending: true }, discussionTitle(mission.discussionId)));
  }

  // —— 后续启动建议整体保存：排序/补充/启动态合并，修复旧版仅本地态不上送的缺口 ——
  function updateFollowUps(missionId, items, cb) {
    const mission = mustMission(missionId);
    if (!Array.isArray(items)) fail('followUps 必须是数组', 400);
    const oldMap = new Map((mission.followUps || []).map((item) => [item.id, item]));
    const followUps = items.slice(0, 12).map((raw, index) => {
      const text = String((raw && typeof raw === 'object' ? raw.text : raw) || '').trim();
      if (!text) return null;
      const id = String((raw && raw.id) || `fp-${Date.now().toString(36)}-${index + 1}`);
      const old = oldMap.get(id);
      const startedAt = (raw && raw.startedAt) || (old && old.startedAt) || 0;
      const started = ((raw && raw.status) === 'started') || !!startedAt || ((old && old.status) === 'started');
      return { id, text, status: started ? 'started' : 'suggested', startedAt: started ? (startedAt || Date.now()) : 0 };
    }).filter(Boolean);
    const updated = commit(mission, { followUps });
    queuePlanSync(updated.id);
    return cb(decorateMission(updated, discussionTitle(mission.discussionId)));
  }

  // —— 启动一条建议：标记 started，并以用户消息走统一 messageSent→handleMessage 编排 ——
  function startFollowUp(missionId, itemId, cb) {
    const mission = mustMission(missionId);
    const item = (mission.followUps || []).find((row) => row.id === itemId);
    if (!item) fail('该启动建议不存在或已被清空', 404);
    // 幂等：已启动过的建议直接返回当前视图，不重复发送用户消息与触发重跑
    if (item.status === 'started') {
      return cb(decorateMission(mission, discussionTitle(mission.discussionId)));
    }
    const followUps = (mission.followUps || []).map((row) => (
      row.id === itemId ? { ...row, status: 'started', startedAt: Date.now() } : row
    ));
    const followUpdated = commit(mission, { followUps });
    queuePlanSync(followUpdated.id);
    // 与 POST /api/discussions/:id/messages 同一入口：落用户消息 → messageSent → missionHub 编排
    discussionHub.sendMessage({
      discussionId: mission.discussionId,
      role: 'user',
      speaker: '用户',
      content: item.text,
    }, echo);
    return cb(decorateMission(getMission(missionId), discussionTitle(mission.discussionId)));
  }

  // Fork：以原任务为蓝本在同一讨论开一张新主卡片，重新走澄清
  function fork(missionId, cb) {
    const source = mustMission(missionId);
    const created = createMission({
      projectId: source.projectId,
      discussionId: source.discussionId,
      text: source.commandLog && source.commandLog[0] ? source.commandLog[0].content : source.title,
      intent: source.intent,
      title: source.title,
      modelId: source.modelId || null,
    });
    return cb(created);
  }

  // —— 查询 ——
  function listMissions(projectId, cb) {
    const rows = all('missions')
      .filter((item) => !projectId || item.projectId === projectId)
      .sort((a, b) => (b.anchorTs || b.updatedAt) - (a.anchorTs || a.updatedAt))
      .map((item) => decorateMission(item, discussionTitle(item.discussionId)));
    return cb(rows);
  }

  function getMissionView(missionId, cb) {
    const mission = mustMission(missionId);
    return cb(decorateMission(mission, discussionTitle(mission.discussionId)));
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

  // 子沟通区（用户 ↔ 岗位执行人现场对话）拆到 subchat.js
  const { listSubMessages, sendSubMessage } = createSubChat({ all, mustMission, fail, discussionHub, engine, modelFor, agentIdForRole, parseSubChatReply, makeStream });
  const { retryMessage } = createMessageRetry({ all, fail, discussionHub, engine, modelFor, makeStream, parseChatReply });
  const { sendMeetingMessage, deleteMeetingUtterance, regenerateMeetingUtterance } = createMeetingChat({
    all, fail, discussionHub, engine, modelFor, agentIdForRole, makeStream,
    parseMeetingSpeech, parseMeetingReply, parseChatReply,
    getMission, commit, readPlanDoc, buildMeetingMinutes, meetingDocPath: meetingDocRelativePath,
    writeKsaDoc, fileService, queuePlanSync,
  });

  return {
    handleMessage, answer, cancel, pause, fork, resume, cancelFollowUps,
    updatePlan, confirmPlan,
    updateUnderstanding, regenerateUnderstanding,
    updateFollowUps, startFollowUp,
    listMissions, getMissionView, workMessages, reconcileOnBoot,
    listSubMessages, sendSubMessage,
    retryMessage, sendMeetingMessage, deleteMeetingUtterance, regenerateMeetingUtterance,
  };
}

module.exports = { createMissionHub };
