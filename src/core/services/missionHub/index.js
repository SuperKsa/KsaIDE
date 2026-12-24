// 主卡片（Mission）域服务：一个项目/需求/任务 = 一张可演化主卡片
// 状态机：clarifying（分步澄清）→ meeting（会议文档）→ running（岗位并行子任务）→ completed/cancelled
// 双内核：配置了可用模型时由 codingEngine 调用真实 LLM + 工具执行；未配置模型时回退 clarifyPolicy 规则节拍
// 边界：本服务是产品编排层；讨论/会议/消息落库经 discussionHub，项目文件经 fileService 落真实文档
const path = require('node:path');
const policy = require('./clarifyPolicy');
const {
  decorateMission, normalizeSteps, buildFallbackPlan, cleanConclusion, formatClock, formatDateTime,
} = require('./view');

function createMissionHub({ store, eventBus, discussionHub, fileService, engine = null }) {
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

  // 旧交付文档路径：项目根/doc/solo-missions/<任务>/<文件>.md
  const docPath = (project, ...segments) => {
    if (project.kind === 'remote') return [project.root, 'doc', 'solo-missions', ...segments].join('/');
    return path.join(project.root, 'doc', 'solo-missions', ...segments);
  };

  // 项目内相对路径归一化（展示/文档按钮用正斜杠）
  const relativeToProject = (project, abs) => {
    if (!project || !abs) return abs;
    if (project.kind === 'remote') {
      const root = String(project.root).replace(/\/+$/, '');
      return abs.startsWith(`${root}/`) ? abs.slice(root.length + 1) : abs;
    }
    return path.relative(path.resolve(project.root), abs).split(path.sep).join('/');
  };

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

  const writeDoc = async (project, relativeSegments, content) => {
    if (!project || !project.root) return null;
    const file = docPath(project, ...relativeSegments);
    const written = await writeProjectFile(project, file, content);
    return { name: relativeSegments[relativeSegments.length - 1], path: file, additions: written.additions, deletions: 0, content };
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

  // 写 .ksaIDE 长文文档：路径固定为项目根相对路径（如 .ksaIDE/需求理解.md）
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

  // 模型输出的岗位名可能为英文别名或中文，统一映射到 IdeSkill 中存在的岗位 id
  const roleAliasMap = {
    designer: 'design', ui: 'design', ux: 'design', 设计: 'design', 设计师: 'design', 建模: 'design',
    dev: 'frontend', developer: 'frontend', engineer: 'frontend', 前端: 'frontend', 前端开发: 'frontend',
    server: 'backend', api: 'backend', 后端: 'backend', 后端开发: 'backend', 服务端: 'backend', 架构师: 'backend',
    test: 'testing', qa: 'testing', 测试: 'testing', 测试工程师: 'testing',
    env: 'environment', devops: 'environment', 环境: 'environment', 部署: 'environment',
    research: 'research', 调研: 'research', 产品: 'research', 产品经理: 'research',
  };
  function canonicalRole(role) {
    const key = String(role || '').trim();
    const lower = key.toLowerCase();
    if (engine && engine.getAgent(lower)) return lower;
    if (engine && engine.getAgent(key)) return key;
    if (roleAliasMap[lower]) return roleAliasMap[lower];
    if (roleAliasMap[key]) return roleAliasMap[key];
    if (/design|设计|ui|ux/i.test(key)) return 'design';
    if (/front|前端/i.test(key)) return 'frontend';
    if (/back|server|api|后端|服务/i.test(key)) return 'backend';
    if (/test|qa|测试/i.test(key)) return 'testing';
    if (/env|deploy|环境|部署/i.test(key)) return 'environment';
    if (/research|调研|产品/i.test(key)) return 'research';
    return 'frontend';
  }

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

  // —— 创建主卡片（首条需求 / Fork 共用）——
  function createMission({ projectId, discussionId, text, intent = null, title = null, modelId = null }) {
    const detectedIntent = intent || policy.detectIntent(text);
    const missionTitle = title || policy.makeTitle(text);
    const now = Date.now();
    const model = modelFor(null, modelId);
    // 模型模式：先不展示会被覆盖的规则问题，等待模型理解完成后再展示；失败时回退规则问题包
    const questions = model ? [] : policy.questionsFor(detectedIntent).map((question) => ({
      id: question.id, q: question.q, hint: question.hint, options: question.options.map((option) => ({ label: option.label, reply: option.reply || option.label })),
      answer: '', answerTs: 0, source: '',
    }));
    const brief = model
      ? `收到需求：${missionTitle}。我正在阅读项目并理解需求，稍后给出关键确认问题。`
      : `收到需求：${missionTitle}。我先拆分几个关键问题，和你逐步确认后安排对应岗位，先开会形成会议文档，再并行开发。`;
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
      thinkingText: model ? '正在阅读项目目录并理解需求，设计关键确认问题…' : '',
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
      followUpHint: '后续计划可拖动调整执行顺序；取消勾选表示暂不执行（文字变灰）；如还有补充计划，可在底部添加。',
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
    console.log(`[whitebox][missionHub] 创建主卡片 id=${stored.id} title=${stored.title} intent=${stored.intent} 问题数=${questions.length} model=${model ? model.id : '规则内核'}`);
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
    const context = [
      '# 用户原始需求', text,
      '# 项目现状', projectSummary,
      '请完成阶段一需求理解，只输出符合要求的 JSON。',
    ].join('\n\n');
    console.log(`[whitebox][missionHub] 需求理解阶段开始 mission=${mission.id} 项目摘要=${projectSummary.length}字`);
    const result = await engine.stage({ stage: 'understanding', agentId: 'director', modelId: model.id, context, temperature: 0.25, maxTokens: 8192 });
    if (!result || !result.data) return;
    const data = result.data;
    const current = getMission(mission.id);
    if (!current || current.status !== 'clarifying') return;
    const answered = current.clarify.questions.some((item) => item.answer);
    const patch = {
      pending: false,
      understandingPending: false,
      title: String(data.title || current.title).slice(0, 30),
      intent: ['game', 'web', 'app', 'generic'].includes(data.intent) ? data.intent : current.intent,
      thinkingText: '已结合项目现状阅读目录与关键文件，完成需求拆解与关键问题设计。',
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
    if (typeof data.docMarkdown === 'string' && data.docMarkdown.trim()) {
      const doc = await writeKsaDoc(fileService.project(), '.ksaIDE/需求理解.md', data.docMarkdown);
      if (doc) patch.documents = mergeDocuments(current.documents, [doc]);
    }
    const updated = commit(current, patch);
    console.log(`[whitebox][missionHub] 需求理解阶段完成 mission=${mission.id} 标题=${updated.title} 理解行数=${(patch.understanding ? patch.understanding.lines.length : 0)} 问题数=${updated.clarify.questions.length} tokens=${(result.usage && result.usage.total) || 0}`);
    // 等待期间用户补充了新需求：合并最新指令再理解一次，避免遗漏用户输入
    if (!answered && updated.clarify.questions.length && updated.commandLog.length > startLogCount) {
      const merged = updated.commandLog.map((item) => item.content).join('\n');
      console.log(`[whitebox][missionHub] 需求理解期间收到补充指令，合并后重新理解 mission=${updated.id}`);
      kickoffUnderstanding(commit(updated, { pending: true, understandingPending: true, thinkingText: '收到补充说明，正在重新理解需求…' }), merged)
        .catch((error) => { console.warn('[missionHub] 补充需求重新理解失败:', error.message); fallbackUnderstanding(updated.id); });
      return;
    }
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

  function buildUnderstandingMarkdown(mission, lines) {
    const qa = (mission.clarify && mission.clarify.questions) || [];
    const rows = [
      `# 需求理解 · ${mission.title}`,
      '',
      '## 一、原始需求',
      '',
      mission.commandLog && mission.commandLog[0] ? mission.commandLog[0].content : mission.title,
      '',
      '## 二、当前总监理解',
      '',
      ...lines.map((line) => `- ${line}`),
      '',
      '## 三、需求确认记录',
      '',
    ];
    if (qa.length) {
      qa.forEach((question) => {
        rows.push(`- **${question.q}**`);
        rows.push(`  - 确认：${question.answer || '（待确认）'}`);
      });
    } else {
      rows.push('（待确认）');
    }
    const supplements = (mission.commandLog || []).slice(1).map((item) => item.content).filter(Boolean);
    if (supplements.length) {
      rows.push('', '## 四、用户补充', '', ...supplements.map((text) => `- ${text}`));
    }
    rows.push('');
    return rows.join('\n');
  }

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
          .map((question) => `Q：${question.q}\nA：${question.answer || '（待确认）'}`)
          .join('\n');
        const previous = mission.understanding && Array.isArray(mission.understanding.lines)
          ? mission.understanding.lines.map((line) => `- ${line}`).join('\n')
          : '';
        const context = [
          '# 用户原始需求与补充指令', (mission.commandLog || []).map((item) => item.content).join('\n'),
          '# 已确认问答', qa || '（暂无）',
          '# 上一版标题与总监理解', `标题：${mission.title}\n${previous || '（无）'}`,
          '# 项目现状', projectSummary,
          '请更新主卡片标题与总监理解，只输出符合要求的 JSON。',
        ].join('\n\n');
        const result = await engine.stage({ stage: 'refresh', agentId: 'director', modelId: model.id, context, temperature: 0.2, maxTokens: 4096 });
        if (refreshSeq.get(missionId) !== seq) return getMission(missionId);
        const latest = getMission(missionId);
        if (!latest || latest.status !== 'clarifying') return latest;
        const data = result && result.data;
        if (!data) throw new Error('理解更新未返回结果');
        const lines = data.understanding && Array.isArray(data.understanding.lines)
          ? data.understanding.lines.map(String).map((line) => line.trim()).filter(Boolean).slice(0, 5)
          : [];
        const patch = { understandingPending: false, ...usagePatch(latest, result.usage) };
        if (data.title) patch.title = String(data.title).trim().slice(0, 30);
        if (lines.length) {
          patch.understanding = { label: '总监理解', lines };
          patch.brief = lines.join(' ');
        }
        if (typeof data.docMarkdown === 'string' && data.docMarkdown.trim()) {
          const doc = await writeKsaDoc(fileService.project(), '.ksaIDE/需求理解.md', data.docMarkdown);
          if (doc) patch.documents = mergeDocuments(latest.documents, [doc]);
        }
        if (refreshSeq.get(missionId) !== seq) return getMission(missionId);
        const current = getMission(missionId);
        if (!current || current.status !== 'clarifying') return current;
        const updated = commit(current, patch);
        console.log(`[whitebox][missionHub] 总监理解更新完成 mission=${missionId} 标题=${updated.title} 行数=${lines.length} tokens=${(result.usage && result.usage.total) || 0}`);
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
    const doc = await writeKsaDoc(fileService.project(), '.ksaIDE/需求理解.md', buildUnderstandingMarkdown(latest, lines.length ? lines : (latest.understanding.lines || [])));
    if (doc) patch.documents = mergeDocuments(latest.documents, [doc]);
    if (refreshSeq.get(missionId) !== seq) return getMission(missionId);
    const current = getMission(missionId);
    if (!current || current.status !== 'clarifying') return current;
    const updated = commit(current, patch);
    console.log(`[whitebox][missionHub] 总监理解规则更新完成 mission=${missionId} 行数=${(lines || []).length}`);
    if (refreshSeq.get(missionId) === seq) settleUnderstanding(missionId);
    return updated;
  }

  // —— 用户消息总入口（core 装配处订阅 messageSent）——
  function handleMessage(message) {
    if (!message || message.role !== 'user') return;
    const meta = message.meta || {};
    if (meta.missionAnswer) return; // 卡片回答留痕不二次驱动
    const discussion = discussionHub.getDiscussion(message.discussionId);
    if (!discussion) return;
    const text = String(message.content || '').trim();
    if (!text) return;
    const projectId = discussion.projectId || '';
    const latest = all('missions')
      .filter((item) => item.discussionId === discussion.id)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
    console.log(`[whitebox][missionHub] 收到用户消息 discussion=${discussion.id} 文本=${text.slice(0, 80)} 当前主卡片=${latest ? `${latest.id}/${latest.status}` : '无'}`);

    // 模型可用性在编排入口解析一次：有真实模型时，意图/需求判定交给模型理解阶段，不再被关键词门禁拦截
    const modelAvailable = !!modelFor(null, meta.modelId || null);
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
      // 无模型的规则内核下，闲聊不建卡（关键词门禁）；接入模型后首条实质消息一律建卡，由模型理解并拆解
      if (modelAvailable || policy.isRequirement(text)) {
        createMission({ projectId, discussionId: discussion.id, text, modelId: meta.modelId || null });
      }
      return;
    }
    if (latest.status === 'clarifying') {
      const question = latest.clarify.questions[latest.clarify.index];
      if (question && !question.answer) {
        applyAnswer(latest, question.id, text, 'composer', message.ts);
        return;
      }
    }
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
    if (mission.status === 'clarifying') {
      if (mission.pending) {
        // 初始理解请求仍在途：只追加指令，由 kickoffUnderstanding 合并后重新理解
        commit(mission, { commandLog, anchorTs: ts });
        return;
      }
      const updated = commit(mission, { commandLog, anchorTs: ts, understandingPending: true });
      refreshUnderstanding(updated.id).catch((error) => {
        console.warn('[missionHub] 补充指令理解更新失败:', error.message);
        settleUnderstanding(updated.id);
      });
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
        title: `处理新指令：${policy.makeTitle(text)}`,
        detail: text,
        status: 'pending',
        startedAt: 0,
        finishedAt: 0,
        workCount: 3,
        steps: normalizeSteps([
          ['think', '理解变更', '分析新指令对原需求与任务的影响'],
          ['edit', '调整方案', '更新需求结论与岗位分工'],
          ['verify', '增量交付', '完成对应调整并补充总结'],
        ]),
      };
      patch.status = 'running';
      patch.finishedAt = 0;
      patch.delivery = null;
      patch.followUps = [];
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
        thinkingText: '正在由规则内核推进需求确认会议…',
        meetingId: meeting.id,
        meetingStatus: meeting.status,
        roles: roleTemplates.map((item) => ({ code: item.role, label: item.roleLabel })),
      });
    });
  }

  // 模型会议：convene(roles=[]) 不启模拟节拍，按真实发言写入 transcript 后 conclude
  async function runMeetingWithModel(missionId, modelId, agenda) {
    const mission = getMission(missionId);
    if (!mission || mission.status === 'cancelled') return;
    const projectSummary = await engine.describeProject();
    const qa = mission.clarify.questions.map((question) => `Q：${question.q}\nA：${question.answer || '（未确认）'}`).join('\n');
    const context = [
      '# 任务标题', mission.title,
      '# 原始需求', mission.commandLog.map((item) => item.content).join('\n'),
      '# 需求确认记录', qa || '（无）',
      '# 项目现状', projectSummary,
      '请主持需求确认会议，只输出符合要求的 JSON。',
    ].join('\n\n');
    const result = await engine.stage({ stage: 'meeting', agentId: 'director', modelId, context, temperature: 0.3, maxTokens: 8192 });
    if (!result || !result.data) throw new Error('会议阶段未返回结果');
    const data = result.data;
    const utterances = (Array.isArray(data.utterances) ? data.utterances : [])
      .filter((item) => item && item.content)
      .map((item) => ({ speaker: String(item.speaker || '产品总监'), content: String(item.content) }));
    const conclusion = cleanConclusion(data.conclusion) || '需求确认完成，按岗位分工推进。';
    const roles = (Array.isArray(data.roles) ? data.roles : [])
      .filter((item) => item && (item.code || item.label))
      .map((item) => ({ code: String(item.code || item.label), label: String(item.label || item.code) }));

    const meeting = await new Promise((resolve) => {
      discussionHub.convene({
        discussionId: mission.discussionId,
        kind: 'meeting',
        title: String(data.title || `需求确认会议 · ${mission.title}`),
        roles: [],
        agenda,
      }, resolve);
    });
    const updated = commit(mission, {
      status: 'meeting',
      meetingId: meeting.id,
      meetingStatus: 'open',
      meetingConclusion: conclusion,
      meetingDocMarkdown: typeof data.docMarkdown === 'string' ? data.docMarkdown : '',
      roles: roles.length ? roles : policy.rolesFor(mission.intent).map((item) => ({ code: item.role, label: item.roleLabel })),
      ...usagePatch(mission, result.usage),
    });
    for (const item of utterances) {
      await new Promise((resolve) => {
        discussionHub.speak(meeting.id, { role: 'agent', speaker: item.speaker, content: item.content }, resolve);
      });
    }
    const current = getMission(updated.id);
    if (!current || current.status === 'cancelled') return;
    console.log(`[whitebox][missionHub] 会议阶段完成 mission=${updated.id} 发言=${utterances.length} 结论=${conclusion.slice(0, 80)}`);
    await new Promise((resolve) => {
      discussionHub.conclude(meeting.id, { conclusion }, resolve);
    });
  }

  // 会议结束事件：落会议文档 → 制定执行安排 → 并行子任务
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
    let meetingDocPath = mission.meetingDocPath;
    let documents = mission.documents || [];
    if (project && project.root) {
      if (mission.meetingDocMarkdown) {
        const doc = await writeKsaDoc(project, '.ksaIDE/会议纪要.md', mission.meetingDocMarkdown);
        if (doc) {
          meetingDocPath = doc.path;
          documents = mergeDocuments(documents, [doc]);
        }
      } else {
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
        if (doc) {
          meetingDocPath = doc.path;
          documents = mergeDocuments(documents, [{
            name: '会议纪要.md',
            path: relativeToProject(project, doc.path),
            additions: doc.additions,
          }]);
        }
      }
    }
    const updated = commit(mission, {
      meetingStatus: 'ended',
      meetingDocPath,
      meetingConclusion,
      documents,
      pending: false,
      thinkingText: '会议已形成纪要，正在制定执行安排与岗位分工…',
    });
    console.log(`[whitebox][missionHub] 会议收口 mission=${updated.id} 结论=${meetingConclusion.slice(0, 80)} 会议文档=${meetingDocPath || '无'} 已归档=${documents.length}份`);
    const model = modelFor(updated);
    if (engine && model) {
      prepareRunWithPlan(updated, model.id).catch((error) => {
        console.warn('[missionHub] 执行安排生成失败，回退规则拆解:', error.message);
        const latest = getMission(mission.id);
        if (latest && latest.status === 'meeting') startRun(latest);
      });
      return;
    }
    startRun(updated);
  }

  // 执行安排阶段（LLM）：生成计划与岗位子任务；失败由调用方回退规则模板
  async function prepareRunWithPlan(mission, modelId) {
    const projectSummary = await engine.describeProject();
    const context = [
      '# 任务标题', mission.title,
      '# 原始需求', mission.commandLog.map((item) => item.content).join('\n'),
      '# 需求确认', mission.clarify.questions.map((q) => `Q：${q.q}\nA：${q.answer || '（未确认）'}`).join('\n'),
      '# 会议结论', mission.meetingConclusion || '（无）',
      '# 项目现状', projectSummary,
      '请制定执行安排并拆解岗位子任务，只输出符合要求的 JSON。',
    ].join('\n\n');
    console.log(`[whitebox][missionHub] 执行安排阶段开始 mission=${mission.id} 项目摘要=${projectSummary.length}字`);
    commit(getMission(mission.id), { pending: true, thinkingText: '正在制定执行安排与岗位分工…' });
    const result = await engine.stage({ stage: 'plan', agentId: 'director', modelId, context, temperature: 0.25, maxTokens: 8192 });
    if (!result || !result.data) throw new Error('执行安排未返回结果');
    const data = result.data;
    const rawPlan = data.plan && typeof data.plan === 'object' ? data.plan : {};
    const stages = (Array.isArray(rawPlan.stages) ? rawPlan.stages : []).map((stage) => ({
      name: String(stage.name || '阶段'),
      items: (Array.isArray(stage.items) ? stage.items : []).filter((item) => item && item.text).map((item) => ({
        role: String(item.role || '岗位'),
        text: String(item.text),
      })),
    })).filter((stage) => stage.items.length);
    const plan = {
      title: '执行安排',
      overview: String(rawPlan.overview || ''),
      stages: stages.length ? stages : buildFallbackPlan([]).stages,
    };
    const llmSubtasks = (Array.isArray(data.subtasks) ? data.subtasks : []).filter((item) => item && (item.title || item.detail));
    if (!llmSubtasks.length) throw new Error('执行安排未包含子任务');
    const prepared = llmSubtasks.slice(0, 8).map((item) => {
      const role = canonicalRole(item.role);
      const agent = engine.getAgent(role);
      const roleLabel = String((agent && agent.roleLabel) || item.roleLabel || role || '开发');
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
    const rolesLine = String(data.rolesLine || [...new Set(prepared.map((item) => item.roleLabel))].join('、'));
    const updated = commit(mission, {
      plan,
      rolesLine,
      pending: false,
      thinkingText: '已结合项目现状完成需求拆解并制定执行安排，各岗位开始并行开发。',
      roles: [...new Set(prepared.map((item) => item.role))].map((code) => ({
        code,
        label: (prepared.find((item) => item.role === code) || {}).roleLabel || code,
      })),
      ...usagePatch(mission, result.usage),
    });
    console.log(`[whitebox][missionHub] 执行安排阶段完成 mission=${updated.id} 阶段数=${plan.stages.length} 子任务=[${prepared.map((item) => `${item.badge}:${item.title}`).join(' | ')}]`);
    startRun(updated, prepared);
  }

  // —— 并行执行入口：优先模型路径，无模型走规则节拍 ——
  function startRun(mission, preparedSubtasks = null) {
    const templates = preparedSubtasks || policy.rolesFor(mission.intent);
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
      workCount: (template.steps || []).length,
      steps: normalizeSteps(template.steps),
    }));
    const startedAt = mission.startedAt || Date.now();
    const withPlan = mission.plan ? {} : { plan: buildFallbackPlan(subtasks) };
    const updated = commit(mission, { status: 'running', startedAt, subtasks, pending: false, ...withPlan });

    const roster = subtasks.map((item) => `${item.badge} ${item.title}`).join('；');
    discussionHub.appendAgentMessage({
      discussionId: mission.discussionId,
      role: 'director',
      speaker: '产品总监',
      content: `需求已确认、会议已形成文档。现在安排岗位并行开发：${roster}。各子任务执行细节可在主卡片中展开查看，也与本对话流内容实时一致。`,
      meta: { missionId: mission.id, kind: 'missionKickoff' },
    });

    const model = modelFor(updated);
    console.log(`[whitebox][missionHub] 并行开发开始 mission=${updated.id} 子任务数=${subtasks.length} mode=${engine && model ? `模型(${model.model}) 并发2` : '规则内核'}`);
    if (engine && model) {
      // 模型路径：并发上限 2，避免多岗位同时请求导致限流
      scheduleModelSubtasks(updated.id, subtasks.map((item) => item.id));
      return;
    }
    subtasks.forEach((subtask, index) => {
      trackTimer(updated.id, setTimeout(() => {
        runSubtask(updated.id, subtask.id).catch((error) => console.warn('[missionHub] 子任务执行异常:', error.message));
      }, 500 + index * 420));
    });
  }

  // 模型岗位队列：并发 2，任一任务暂停/取消后不再派发；断点恢复时只重排未完成子任务
  function scheduleModelSubtasks(missionId, subtaskIds) {
    const queue = subtaskIds.slice();
    let stopped = false;
    const worker = async () => {
      while (queue.length) {
        if (stopped) return;
        const current = getMission(missionId);
        if (!current || current.status === 'cancelled' || current.status === 'paused') { stopped = true; return; }
        const next = queue.shift();
        try {
          await runSubtask(missionId, next);
        } catch (error) {
          console.warn('[missionHub] 岗位子任务执行异常:', error.message);
        }
        const after = getMission(missionId);
        if (!after || after.status === 'cancelled') { stopped = true; return; }
      }
    };
    Promise.all(Array.from({ length: Math.min(2, Math.max(1, queue.length)) }, worker)).catch((error) => {
      console.warn('[missionHub] 并行岗位执行异常:', error.message);
    });
  }

  // 在途子任务去重：暂停恢复后新旧队列可能同时看到同一待执行子任务，确保只执行一次
  const activeSubtasks = new Set();

  async function runSubtask(missionId, subtaskId) {
    const key = `${missionId}:${subtaskId}`;
    if (activeSubtasks.has(key)) return;
    let mission = getMission(missionId);
    if (!mission || mission.status === 'cancelled') return;
    const subtask = mission.subtasks.find((item) => item.id === subtaskId);
    if (!subtask || subtask.status !== 'pending') return;
    activeSubtasks.add(key);
    try {
      const model = modelFor(mission);
      if (engine && model) {
        await runSubtaskWithModel(missionId, subtaskId, model.id);
        return;
      }
      await runSubtaskFallback(missionId, subtaskId);
    } finally {
      activeSubtasks.delete(key);
    }
  }

  // 规则内核子任务：按模板步骤节拍推进，落步骤消息到讨论流
  async function runSubtaskFallback(missionId, subtaskId) {
    let mission = getMission(missionId);
    if (!mission || mission.status === 'cancelled') return;
    const subtask = mission.subtasks.find((item) => item.id === subtaskId);
    markSubtask(missionId, subtaskId, { status: 'running', startedAt: Date.now() });
    for (const step of subtask.steps || []) {
      await wait(520, missionId);
      mission = getMission(missionId);
      if (!mission || mission.status === 'cancelled') return;
      discussionHub.appendAgentMessage({
        discussionId: mission.discussionId,
        role: 'agent',
        speaker: subtask.roleLabel,
        content: `${step.title} · ${step.detail}`,
        meta: { missionId, missionSubtaskId: subtaskId, stepKind: step.kind, status: 'done', agentRole: subtask.role },
      });
    }
    await wait(260, missionId);
    mission = getMission(missionId);
    if (!mission || mission.status === 'cancelled') return;
    const fresh = mission.subtasks.find((item) => item.id === subtaskId);
    markSubtask(missionId, subtaskId, { status: 'done', finishedAt: Date.now(), workCount: (fresh && fresh.steps.length) || 1 });
    const latest = getMission(missionId);
    if (latest && latest.subtasks.every((item) => item.status === 'done')) completeMission(missionId);
  }

  // 模型内核子任务：真实多轮工具循环；网络/模型中断自动重试，多次失败保留断点并可继续，不存在“受阻”终态
  const SUBTASK_MAX_ATTEMPTS = 3;
  const SUBTASK_RETRY_DELAYS = [1500, 4000, 8000];

  function buildSubtaskContext(latest, freshSubtask, projectSummary, checkpointSteps) {
    const qa = (latest.clarify.questions || []).map((q) => `Q：${q.q}\nA：${q.answer || '（未确认）'}`).join('\n');
    const checkpoint = (checkpointSteps || []).length
      ? `# 断点记录（上次执行已完成以下步骤，请在此基础上继续，不要重复已完成动作）\n${(checkpointSteps || []).slice(-12).map((step, index) => `${index + 1}. ${step.title}：${String(step.detail || '').slice(0, 120)}`).join('\n')}`
      : '';
    return [
      '# 子任务执行',
      `主卡片标题：${latest.title}`,
      `原始需求：${latest.commandLog.map((item) => item.content).join('\n')}`,
      `需求确认：\n${qa || '（无）'}`,
      `会议结论：${latest.meetingConclusion || '（无）'}`,
      `执行安排概览：${latest.plan ? `${latest.plan.overview || ''}\n${(latest.plan.stages || []).map((stage) => `${stage.name}：${(stage.items || []).map((it) => `【${it.role}】${it.text}`).join('；')}`).join('\n')}` : '（无）'}`,
      `你的岗位：${freshSubtask.roleLabel}（${freshSubtask.role}）`,
      `子任务标题：${freshSubtask.title}`,
      `任务说明：${freshSubtask.detail || '无'}`,
      `已归档文档：${(latest.documents || []).map((doc) => doc.path).join('、') || '（无）'}`,
      `项目现状：\n${projectSummary}`,
      checkpoint,
      '请使用可用工具直接完成任务，把长文档写入 .ksaIDE/，最后调用 finish（或输出最终 JSON）提交结构化结果。只负责本岗位范围。',
    ].filter(Boolean).join('\n\n');
  }

  async function runSubtaskWithModel(missionId, subtaskId, modelId) {
    const mission = getMission(missionId);
    if (!mission || mission.status === 'cancelled') return;
    const subtask = mission.subtasks.find((item) => item.id === subtaskId);
    if (!subtask) return;
    // 首次执行清空计划模板步骤；断点恢复时保留上次已执行步骤，从断点继续
    const resuming = !!subtask.resumeFromCheckpoint;
    markSubtask(missionId, subtaskId, {
      status: 'running',
      startedAt: subtask.startedAt || Date.now(),
      pausedReason: '',
      resultStatus: '',
      resumeFromCheckpoint: false,
      steps: resuming ? (subtask.steps || []) : [],
      workCount: resuming ? (subtask.steps || []).length : 0,
    });
    const onStep = (step) => {
      const current = getMission(missionId);
      if (!current || current.status === 'cancelled') return;
      const sub = current.subtasks.find((item) => item.id === subtaskId);
      if (!sub) return;
      console.log(`[whitebox][missionHub] 岗位步骤 subtask=${subtaskId} kind=${step.kind} title=${step.title} detail=${String(step.detail || '').slice(0, 120)}`);
      const record = {
        kind: step.kind,
        title: step.title,
        detail: step.detail,
        time: formatClock(step.ts || Date.now()),
        isError: !!step.isError,
      };
      const steps = [...(sub.steps || []), record];
      const patchSubtasks = current.subtasks.map((item) => (
        item.id === subtaskId ? { ...item, steps, workCount: steps.length } : item
      ));
      commit(current, { subtasks: patchSubtasks });
      if (step.tool !== 'finish') {
        discussionHub.appendAgentMessage({
          discussionId: current.discussionId,
          role: 'agent',
          speaker: sub.roleLabel,
          content: `${record.title} · ${record.detail}`,
          meta: { missionId, missionSubtaskId: subtaskId, stepKind: record.kind, status: 'done', agentRole: sub.role },
        });
      }
    };

    console.log(`[whitebox][missionHub] 岗位子任务开始 mission=${missionId} subtask=${subtaskId} role=${subtask.role} title=${subtask.title}`);
    let loopResult = null;
    let lastError = '';
    for (let attempt = 1; attempt <= SUBTASK_MAX_ATTEMPTS; attempt += 1) {
      const before = getMission(missionId);
      if (!before || before.status === 'cancelled' || before.status === 'paused') return;
      const freshSubtask = before.subtasks.find((item) => item.id === subtaskId) || subtask;
      const projectSummary = await engine.describeProject();
      const context = buildSubtaskContext(before, freshSubtask, projectSummary, freshSubtask.steps || []);
      if (attempt > 1) {
        console.log(`[whitebox][missionHub] 岗位子任务第 ${attempt} 次尝试（从断点继续） subtask=${subtaskId} 已有步骤=${(freshSubtask.steps || []).length}`);
      }
      const controller = new AbortController();
      trackAbort(missionId, controller);
      try {
        loopResult = await engine.runAgentLoop({
          agentId: engine.getAgent(freshSubtask.role) ? freshSubtask.role : canonicalRole(freshSubtask.role),
          stage: 'coding',
          modelId,
          context,
          onStep,
          signal: controller.signal,
        });
        if (loopResult && loopResult.result) { lastError = ''; break; }
        lastError = '模型未返回结果';
      } catch (error) {
        const after = getMission(missionId);
        if (!after || after.status === 'cancelled') return;
        // 用户手动停止：pause() 已写好断点态，立即终止重试，不能被失败重试逻辑覆盖
        if (after.status === 'paused') return;
        lastError = error.message || String(error);
        console.warn(`[whitebox][missionHub] 岗位子任务第 ${attempt} 次执行失败: ${lastError}`);
      } finally {
        untrackAbort(missionId, controller);
      }
      if (attempt < SUBTASK_MAX_ATTEMPTS) {
        const delay = SUBTASK_RETRY_DELAYS[attempt - 1] || 4000;
        const current = getMission(missionId);
        if (current && current.status !== 'cancelled') {
          commit(current, { thinkingText: `连接中断，${Math.round(delay / 1000)} 秒后从断点自动重试（第 ${attempt + 1}/${SUBTASK_MAX_ATTEMPTS} 次）…` });
        }
        await new Promise((resolve) => { setTimeout(resolve, delay); });
      }
    }

    const current = getMission(missionId);
    if (!current || current.status === 'cancelled') return;
    // 手动停止：保留 pause() 写入的 paused 断点与步骤，不走失败暂停/自动恢复
    if (current.status === 'paused') return;
    const sub = current.subtasks.find((item) => item.id === subtaskId);
    if (!sub) return;

    if (!loopResult) {
      // 多次连接失败：保留断点并暂停任务，稍后自动/手动从断点继续（不结束为受阻）
      const patchSubtasks = current.subtasks.map((item) => (
        item.id === subtaskId ? { ...item, status: 'paused', pausedReason: lastError || '模型连接中断', resultStatus: '' } : item
      ));
      commit(current, {
        status: 'paused',
        pending: false,
        thinkingText: `模型连接中断（${lastError || '网络异常'}），已保留断点进度 ${(sub.steps || []).length} 步；恢复连接后会自动继续，也可点击【继续执行】。`,
        subtasks: patchSubtasks,
      });
      console.log(`[whitebox][missionHub] 岗位子任务连接中断，保留断点暂停 subtask=${subtaskId} 步骤=${(sub.steps || []).length} 原因=${lastError}`);
      scheduleAutoResume(missionId);
      return;
    }

    const result = loopResult.result || {};
    const summaryText = String(result.summary || '').trim() || '岗位任务执行完成';
    const remaining = Array.isArray(result.remaining) ? result.remaining.map(String).filter(Boolean) : [];
    const usageLines = Array.isArray(result.usage) ? result.usage.map(String).filter(Boolean) : [];
    const changed = loopResult.changed || [];
    const documents = Array.isArray(result.documents)
      ? result.documents.filter((doc) => doc && doc.path).map((doc) => ({
        name: String(doc.name || basenameOf(doc.path)),
        path: String(doc.path).replace(/\\/g, '/'),
      }))
      : [];
    if (summaryText) {
      discussionHub.appendAgentMessage({
        discussionId: current.discussionId,
        role: 'agent',
        speaker: sub.roleLabel,
        content: `任务完成 · ${summaryText}`,
        meta: { missionId, missionSubtaskId: subtaskId, stepKind: 'verify', status: 'done', agentRole: sub.role },
      });
    }
    const patchSubtasks = current.subtasks.map((item) => (
      item.id === subtaskId
        ? {
          ...item,
          status: 'done',
          finishedAt: Date.now(),
          workCount: (item.steps || []).length,
          resultSummary: summaryText,
          resultStatus: 'done',
          changed,
          documents,
          usage: usageLines,
          remaining,
          notes: String(result.notes || ''),
          pausedReason: '',
        }
        : item
    ));
    const updated = commit(current, {
      subtasks: patchSubtasks,
      documents: mergeDocuments(current.documents, documents),
      ...usagePatch(current, loopResult.usage),
    });
    console.log(`[whitebox][missionHub] 岗位子任务完成 subtask=${subtaskId} 步骤数=${(sub.steps || []).length} 改动=${changed.length} 摘要=${summaryText.slice(0, 100)}`);
    if (updated.subtasks.every((item) => item.status === 'done')) await completeMission(missionId);
  }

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
    const model = modelFor(updated);
    console.log(`[whitebox][missionHub] 断点继续 mission=${missionId} 待执行=${waiting.map((item) => item.badge).join('、')}`);
    if (engine && model) {
      scheduleModelSubtasks(updated.id, waiting.map((item) => item.id));
    } else {
      waiting.forEach((item, index) => {
        trackTimer(updated.id, setTimeout(() => {
          runSubtask(updated.id, item.id).catch((error) => console.warn('[missionHub] 断点子任务执行异常:', error.message));
        }, 120 + index * 420));
      });
    }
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

  // 子任务局部更新（不可变写回 + 广播）
  function markSubtask(missionId, subtaskId, patch) {
    const mission = mustMission(missionId);
    const subtasks = mission.subtasks.map((item) => (item.id === subtaskId ? { ...item, ...patch } : item));
    commit(mission, { subtasks });
  }

  const completing = new Set();

  // —— 完成收口：写文档 + 总监复核（模型优先）+ 结构化交付 ——
  // 规则兜底最终交付：优先取非文档类真实改动文件（如 index.html），避免与过程文档混在一起
  function buildFinalDeliverables(artifacts, review) {
    const byPath = new Map(artifacts.map((item) => [String(item.path || '').replace(/\\/g, '/'), item]));
    const seen = new Set();
    const list = [];
    const push = (rawPath, summary) => {
      const key = String(rawPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
      if (!key || seen.has(key)) return;
      const found = byPath.get(key);
      if (!found) return;
      seen.add(key);
      list.push({
        name: found.name,
        path: found.path,
        additions: found.additions || 0,
        deletions: found.deletions || 0,
        summary: String(summary || '').trim(),
      });
    };
    const declared = review && review.delivery && Array.isArray(review.delivery.finalDeliverables)
      ? review.delivery.finalDeliverables
      : [];
    declared.forEach((item) => {
      if (typeof item === 'string') push(item, '');
      else if (item) push(item.path || item.name, item.summary || '');
    });
    if (!list.length) {
      artifacts.forEach((item) => {
        const filePath = String(item.path || '').replace(/\\/g, '/');
        if (filePath.startsWith('.ksaIDE/') || filePath.startsWith('doc/') || /\.md$/i.test(filePath)) return;
        push(filePath, '');
      });
    }
    if (!list.length) artifacts.slice(0, 3).forEach((item) => push(item.path, ''));
    return list;
  }

  async function completeMission(missionId) {
    let mission = mustMission(missionId);
    if (mission.status === 'completed' || mission.status === 'cancelled' || completing.has(missionId)) return;
    completing.add(missionId);
    try {
      const project = fileService.project();
      const files = [];
      if (project && project.root) {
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
            ...(subtask.steps || []).map((step, index) => `${index + 1}. **${step.title}**：${step.detail}`),
            '',
          ];
          if (subtask.resultSummary) body.push('## 岗位总结', '', subtask.resultSummary, '');
          if ((subtask.remaining || []).length) body.push('## 未完成事项', '', ...subtask.remaining.map((item) => `- ${item}`), '');
          const doc = await writeDoc(project, [safeName(mission.title), `${safeName(subtask.badge)}-${safeName(subtask.title)}.md`], body.join('\n'));
          if (doc) {
            const rel = relativeToProject(project, doc.path);
            files.push({ name: doc.name, path: doc.path, relativePath: rel, additions: doc.additions, deletions: 0 });
          }
        }
      }

      const model = modelFor(mission);
      let review = null;
      if (engine && model) {
        try {
          review = await runReviewStage(mission, model.id);
        } catch (error) {
          console.warn('[missionHub] 总监复核生成失败，使用规则交付:', error.message);
        }
      }
      const summaryMarkdown = (review && review.summaryMarkdown) || buildSummary(mission, files);
      if (project && project.root) {
        const summaryDoc = await writeKsaDoc(project, `doc/solo-missions/${safeName(mission.title)}/任务总结.md`, summaryMarkdown);
        if (summaryDoc) {
          const abs = project.kind === 'remote'
            ? [String(project.root).replace(/\/+$/, ''), ...summaryDoc.path.split('/')].join('/')
            : path.join(project.root, ...summaryDoc.path.split('/'));
          files.push({ name: '任务总结.md', path: abs, relativePath: summaryDoc.path, additions: summaryDoc.additions, deletions: 0 });
        }
      }

      const finishedAt = Date.now();
      const startedAt = mission.startedAt || mission.createdAt;
      const artifacts = buildArtifacts(mission, files);
      const fallbackDelivery = buildFallbackDelivery(mission, files, artifacts);
      const deliveryInput = (review && review.delivery) || fallbackDelivery;
      const finalDeliverables = buildFinalDeliverables(artifacts, review);
      const delivery = {
        reviewer: (review && review.reviewer) || fallbackDelivery.reviewer,
        completed: Array.isArray(deliveryInput.completed) ? deliveryInput.completed.map(String).filter(Boolean) : fallbackDelivery.completed,
        remaining: Array.isArray(deliveryInput.remaining) ? deliveryInput.remaining.map(String).filter(Boolean) : fallbackDelivery.remaining,
        usage: Array.isArray(deliveryInput.usage) ? deliveryInput.usage.map(String).filter(Boolean) : fallbackDelivery.usage,
        finalDeliverables,
        artifacts,
      };
      const followTexts = review && Array.isArray(review.followUps) && review.followUps.length
        ? review.followUps.map((item) => (typeof item === 'string' ? item : item && item.text)).filter(Boolean)
        : fallbackDelivery.followUps;
      const followUps = followTexts.slice(0, 6).map((text, index) => ({ id: `fp-${index + 1}`, text: String(text), checked: true }));

      const changedList = mission.subtasks.flatMap((item) => item.changed || []);
      const additions = files.reduce((sum, file) => sum + (file.additions || 0), 0) + changedList.reduce((sum, item) => sum + (item.additions || 0), 0);
      const deletions = changedList.reduce((sum, item) => sum + (item.deletions || 0), 0);
      const stats = {
        fileCount: files.length,
        files: artifacts.length,
        additions,
        deletions,
        durationMs: finishedAt - startedAt,
        tokens: (mission.stats && mission.stats.tokens) || Math.round(additions * 42),
      };
      mission = commit(mission, { summary: summaryMarkdown, delivery, followUps, files, stats });
      const finalMission = commit(mission, { status: 'completed', finishedAt, ...(review && review.usage ? usagePatch(mission, review.usage) : {}) });
      console.log(`[whitebox][missionHub] 任务完成 mission=${finalMission.id} 最终交付=[${finalDeliverables.map((item) => item.path).join(', ')}] 产出物=${artifacts.length} 文档=${files.length} stats=${JSON.stringify(finalMission.stats)} 复核=${delivery.reviewer.slice(0, 80)}`);
    } finally {
      completing.delete(missionId);
    }
  }

  async function runReviewStage(mission, modelId) {
    const subtaskDigest = mission.subtasks.map((item) => ({
      badge: item.badge,
      role: item.roleLabel,
      title: item.title,
      status: item.resultStatus || 'done',
      summary: item.resultSummary || item.steps.map((step) => `${step.title}：${step.detail}`).join('；'),
      changedFiles: item.changed || [],
      documents: item.documents || [],
      usage: item.usage || [],
      remaining: item.remaining || [],
      notes: item.notes || '',
    }));
    // 读取已归档文档与改动文件的真实内容节选：复核以真实落盘文件为准，避免只凭摘要误判
    const project = fileService.project();
    const previews = [];
    const docPaths = [...new Set([
      ...(mission.documents || []).map((doc) => doc.path),
      ...mission.subtasks.flatMap((item) => (item.changed || []).map((change) => change.path)),
    ])].filter(Boolean).slice(0, 8);
    for (const relativePath of docPaths) {
      const content = await readProjectText(project, relativePath);
      if (content) previews.push(`### ${relativePath}\n${content.slice(0, 260)}`);
    }
    const context = [
      '# 任务标题', mission.title,
      '# 原始需求', mission.commandLog.map((item) => item.content).join('\n'),
      '# 需求确认', mission.clarify.questions.map((q) => `Q：${q.q}\nA：${q.answer || '（未确认）'}`).join('\n'),
      '# 会议结论', mission.meetingConclusion || '（无）',
      '# 执行安排', JSON.stringify(mission.plan || {}),
      '# 岗位执行结果', JSON.stringify(subtaskDigest, null, 2).slice(0, 12000),
      '# 当前真实文件内容节选（以此判断交付是否已落盘与最终交付文件）', previews.join('\n\n').slice(0, 5000) || '（无）',
      '请以产品总监身份复核并生成结构化交付，只输出符合要求的 JSON。',
    ].join('\n\n');
    console.log(`[whitebox][missionHub] 总监复核阶段开始 mission=${mission.id}`);
    const result = await engine.stage({ stage: 'review', agentId: 'director', modelId, context, temperature: 0.2, maxTokens: 8192 });
    if (!result || !result.data) return null;
    return {
      reviewer: String(result.data.reviewer || ''),
      delivery: result.data.delivery || null,
      followUps: Array.isArray(result.data.followUps) ? result.data.followUps : [],
      summaryMarkdown: typeof result.data.summaryMarkdown === 'string' ? result.data.summaryMarkdown : '',
      usage: result.usage,
      usageTotal: (result.usage && result.usage.total) || 0,
    };
  }

  // 产出物：岗位真实改动文件 + 已归档文档（按路径去重）
  function buildArtifacts(mission, files) {
    const map = new Map();
    const push = (item) => {
      if (!item || !item.path) return;
      const key = String(item.path).replace(/\\/g, '/');
      const prev = map.get(key);
      map.set(key, {
        name: item.name || basenameOf(key),
        path: key,
        additions: (prev && prev.additions ? prev.additions : 0) + (item.additions || 0),
        deletions: (prev && prev.deletions ? prev.deletions : 0) + (item.deletions || 0),
      });
    };
    (mission.subtasks || []).forEach((sub) => {
      (sub.changed || []).forEach((item) => push({ name: basenameOf(item.path), path: item.path, additions: item.additions || 0, deletions: item.deletions || 0 }));
    });
    files.forEach((file) => push({ name: file.name, path: file.relativePath || file.path, additions: file.additions || 0, deletions: 0 }));
    (mission.documents || []).forEach((doc) => push(doc));
    return [...map.values()];
  }

  function buildFallbackDelivery(mission, files, artifacts) {
    const completed = [];
    if (mission.meetingConclusion) completed.push(`需求确认与会议结论：${mission.meetingConclusion}`);
    mission.subtasks.forEach((subtask) => {
      const line = `${subtask.badge}｜${subtask.title}：已完成`;
      if (subtask.resultSummary) completed.push(`${line}（${subtask.resultSummary}）`);
      else completed.push(line);
    });
    if (files.length) completed.push(`交付文档已归档：${files.map((file) => file.name).join('、')}`);
    const remaining = [...new Set(mission.subtasks.flatMap((item) => item.remaining || []))];
    const usage = [...new Set(mission.subtasks.flatMap((item) => item.usage || []))];
    if (!usage.length) usage.push('打开任务看板查看各岗位执行详情与产出物；需求理解、会议纪要与任务总结已归档到项目文档。');
    const followUps = remaining.length ? remaining : ['打开任务看板复核各岗位执行步骤与产出物', '如有新的变更需求，直接在对话中追加指令继续迭代'];
    return {
      reviewer: remaining.length ? '总监复核：主体工作已完成，仍有未完成事项需继续处理。' : '总监复核：各岗位子任务已按执行安排完成，交付文档已归档，确认通过。',
      completed,
      remaining,
      usage,
      followUps,
      artifacts,
    };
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
    if (mission.meetingConclusion) lines.push(`### 会议结论\n\n${mission.meetingConclusion}\n`);
    if (mission.meetingDocPath) lines.push(`> 会议文档：\`${mission.meetingDocPath}\``);
    lines.push('### 岗位执行情况');
    mission.subtasks.forEach((subtask) => {
      lines.push(`- **${subtask.badge}｜${subtask.title}**：${subtask.status === 'done' ? '已完成' : subtask.status === 'running' ? '工作中' : subtask.status === 'paused' ? '已暂停待继续' : '待开始'}${subtask.resultSummary ? `——${subtask.resultSummary}` : ''}`);
    });
    lines.push('');
    if (files.length) {
      lines.push('### 交付文件');
      files.forEach((file) => lines.push(`- \`${file.relativePath || file.path}\`（+${file.additions} 行）`));
      lines.push('');
    }
    lines.push(`任务已结束，总耗时 ${Math.max(1, Math.round((Date.now() - (mission.startedAt || mission.createdAt)) / 1000))} 秒。`);
    return lines.join('\n');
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

  // 清除后续计划：用户在卡片上点击【取消】后清空并持久化
  function cancelFollowUps(missionId, cb) {
    const mission = mustMission(missionId);
    console.log(`[whitebox][missionHub] 清除后续计划 mission=${missionId} 原条数=${(mission.followUps || []).length}`);
    return cb(commit(mission, { followUps: [] }));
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

  return {
    handleMessage, answer, cancel, pause, fork, resume, cancelFollowUps,
    listMissions, getMissionView, workMessages, reconcileOnBoot,
  };
}

module.exports = { createMissionHub };
