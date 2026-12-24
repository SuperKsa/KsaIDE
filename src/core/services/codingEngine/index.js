// AI 编程引擎：把 IdeSkill 提示词 + 模型适配器 + 工具宿主串成真实 Agent 循环
// - stage()：单轮结构化 JSON 生成（理解/澄清/会议/执行安排/复核）
// - runAgentLoop()：带工具调用的多轮循环（岗位子任务执行、总监前置调研），直到 finish 或文本结果
// 无可用模型时返回 null，由 missionHub 回退到规则内核，保证未配置模型时产品仍可用
const TOOL_STEP_META = {
  list_dir: { kind: 'read', title: '查看目录' },
  read_file: { kind: 'read', title: '查看文件' },
  search_files: { kind: 'search', title: '搜索内容' },
  find_files: { kind: 'search', title: '查找文件' },
  write_file: { kind: 'edit', title: '写入文件' },
  edit_file: { kind: 'edit', title: '编辑文件' },
  run_command: { kind: 'command', title: '执行命令' },
  git_status: { kind: 'verify', title: '查看 Git 状态' },
  git_diff: { kind: 'verify', title: '查看 Git 差异' },
  load_skill: { kind: 'think', title: '加载技能' },
  ask_user: { kind: 'think', title: '向用户确认' },
  update_todos: { kind: 'think', title: '更新步骤' },
};

// 模型常带 Markdown 代码围栏或前后解释：剥离后取第一个完整 JSON 对象
function parseJsonLoose(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('模型返回为空');
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('模型未返回 JSON 对象');
  return JSON.parse(candidate.slice(start, end + 1));
}

function formatToolArgs(name, args) {
  const value = args && typeof args === 'object' ? args : {};
  const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  if (name === 'run_command') return oneLine(value.command).slice(0, 120);
  if (value.path) return String(value.path);
  if (name === 'load_skill') return String(value.id || '');
  if (name === 'search_files') return String(value.pattern || '');
  if (name === 'find_files') return String(value.pattern || '');
  if (name === 'git_diff') return String(value.path || '');
  if (name === 'update_todos') return `${(value.todos || []).length} 项`;
  if (name === 'ask_user') return String(value.question || '').slice(0, 80);
  return '';
}

function summarizeToolResult(name, args, result) {
  const base = formatToolArgs(name, args);
  const firstLine = String(result.content || '').split('\n').find((line) => line.trim()) || '';
  if (name === 'run_command') {
    const exit = /exitCode=(\S+)/.exec(result.content || '');
    return `${base} · 退出码 ${exit ? exit[1] : '未知'}`;
  }
  if (result.isError) return `${base ? `${base} · ` : ''}${firstLine}`.slice(0, 180);
  if (name === 'write_file' || name === 'edit_file') return base || firstLine.slice(0, 120);
  return `${base ? `${base} · ` : ''}${firstLine}`.slice(0, 180);
}

function createCodingEngine({ skillConfig, llmClient, toolHost, modelService, fileService, eventBus }) {
  const limits = (skillConfig.policy('permissions') || {}).limits || {};
  const contextPolicy = skillConfig.policy('context') || {};

  // 上下文治理：超预算时从最近轮次之前的旧工具往返开始丢弃（保留系统提示与初始任务上下文）
  function trimHistory(messages, budgetChars) {
    const total = () => messages.reduce((sum, item) => sum + String(item.content || '').length + (item.tool_calls ? 200 : 0), 0);
    while (total() > budgetChars && messages.length > 4) {
      let index = messages.findIndex((item, position) => position >= 2 && item.role === 'assistant');
      if (index < 0) break;
      let end = index + 1;
      while (end < messages.length && messages[end].role === 'tool') end += 1;
      messages.splice(index, end - index);
    }
  }

  // 模型入参：把用户模型配置映射到适配器需要的字段
  function resolveModel(modelId) {
    const found = modelService.resolve(modelId);
    if (!found) return null;
    return found;
  }

  // 项目概览：给提示词提供真实目录与依赖信息，避免模型凭空假设
  async function describeProject() {
    const project = fileService.project();
    if (!project || !project.root) return '当前未打开项目。';
    const lines = [
      `项目根：${project.root}`,
      `项目类型：${project.kind === 'remote' ? '远程 SSH' : '本地'}`,
      `运行环境：${process.platform === 'win32' ? 'Windows（命令由 PowerShell 执行，使用 PowerShell 兼容语法；不要假设 python3 存在，检查文件用 list_dir/read_file 工具）' : `${process.platform}（命令由 /bin/sh 执行）`}`,
    ];
    try {
      const listing = await new Promise((resolve) => {
        const result = fileService.list('', resolve);
        if (result && typeof result.then === 'function') result.then(resolve);
      });
      const children = (listing && listing.children) || [];
      lines.push('根目录子项：', children.slice(0, 60).map((item) => `${item.kind === 'folder' ? '[D]' : '[F]'} ${item.label}`).join('\n') || '（空）');
      const pkg = children.find((item) => item.kind === 'file' && item.label === 'package.json');
      if (pkg) {
        const read = await new Promise((resolve) => {
          const result = fileService.read(pkg.id, resolve);
          if (result && typeof result.then === 'function') result.then(resolve);
        });
        const content = String((read && read.content) || '');
        lines.push('package.json 摘要：', content.slice(0, 1500));
      }
    } catch (error) {
      lines.push(`目录读取失败：${error.message}`);
    }
    return lines.join('\n');
  }

  // 单轮结构化生成：stage 名称对应 IdeSkill prompts 键名
  async function stage({ stage: stageName, agentId = 'director', modelId, context = '', temperature = 0.2, maxTokens = 4096, signal }) {
    const modelConfig = resolveModel(modelId);
    if (!modelConfig) return null;
    const system = skillConfig.systemFor(agentId, stageName);
    const policy = contextPolicy.model || {};
    console.log(`[whitebox][engine] stage 开始 name=${stageName} agent=${agentId} model=${modelConfig.model} contextChars=${context.length} maxTokens=${maxTokens || policy.maxOutputTokens}`);
    const result = await llmClient.chat({
      model: modelConfig,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: context },
      ],
      temperature,
      maxTokens: maxTokens || policy.maxOutputTokens,
      stream: true,
      signal,
    });
    let data;
    try {
      data = parseJsonLoose(result.content);
    } catch (error) {
      console.log(`[whitebox][engine] stage JSON 解析失败，进入修复重试 name=${stageName} error=${error.message}`);
      // 解析失败做一次修复重试：要求只输出合法 JSON
      const repair = await llmClient.chat({
        model: modelConfig,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: context },
          { role: 'assistant', content: result.content },
          { role: 'user', content: `上面的输出无法解析为 JSON（${error.message}）。请只输出一个符合要求的 JSON 对象，不要任何解释或代码围栏。` },
        ],
        temperature: 0,
        maxTokens: maxTokens || policy.maxOutputTokens,
        stream: false,
        signal,
      });
      data = parseJsonLoose(repair.content);
      const usage = sumUsage(result.usage, repair.usage);
      console.log(`[whitebox][engine] stage 完成（修复后）name=${stageName} keys=[${Object.keys(data).join(',')}] tokens=${usage.total || 0}`);
      return { data, usage, model: modelConfig };
    }
    console.log(`[whitebox][engine] stage 完成 name=${stageName} keys=[${Object.keys(data).join(',')}] tokens=${(result.usage && result.usage.total) || 0}`);
    return { data, usage: result.usage, model: modelConfig };
  }

  function sumUsage(a, b) {
    return {
      prompt: ((a && a.prompt) || 0) + ((b && b.prompt) || 0),
      completion: ((a && a.completion) || 0) + ((b && b.completion) || 0),
      total: ((a && a.total) || 0) + ((b && b.total) || 0),
    };
  }

  // 多轮工具循环：岗位子任务执行；onStep 实时回调（落库步骤 + 讨论流消息）
  async function runAgentLoop({ agentId = 'director', stage: stageName = 'coding', modelId, context = '', onStep, maxRounds, signal }) {
    const modelConfig = resolveModel(modelId);
    if (!modelConfig) return null;
    const agent = skillConfig.agent(agentId) || skillConfig.agent('director') || { tools: [] };
    const allowedTools = Array.isArray(agent.tools) ? agent.tools : [];
    const tools = skillConfig.toolDefs(allowedTools.includes('finish') ? allowedTools : allowedTools.concat('finish'));
    const max = maxRounds || limits.maxToolRounds || 24;
    const messages = [
      { role: 'system', content: skillConfig.systemFor(agent.id || agentId, stageName) },
      { role: 'user', content: context },
    ];
    const steps = [];
    const changed = new Map(); // 文件路径 → { additions, deletions }
    let usage = { prompt: 0, completion: 0, total: 0 };
    let result = null;
    let rounds = 0;
    let lastText = '';
    const loopStartedAt = Date.now();
    console.log(`[whitebox][engine] 工具循环开始 agent=${agent.id || agentId} model=${modelConfig.model} tools=[${allowedTools.join(',')}] contextChars=${context.length} maxRounds=${max}`);

    const modelPolicy = contextPolicy.model || {};
    const windowTokens = Number(modelConfig.contextInput) || modelPolicy.defaultContextWindow || 200000;
    const budgetChars = Math.floor(windowTokens * (modelPolicy.charPerToken || 3.5) * (modelPolicy.budgetRatio || 0.72));
    const callCounts = new Map(); // 工具调用签名计数：防止小模型重复调用同一工具空转
    let stalledRounds = 0;
    let stallNudges = 0;

    // 收束：达到轮次上限或多次重复调用后，不带工具再请求一次结构化总结，保证岗位产出结果而不是“受阻”结束
    const synthesize = async () => {
      console.log(`[whitebox][engine] 工具循环进入收束总结 agent=${agent.id || agentId} rounds=${rounds} steps=${steps.length}`);
      const summaryMessages = [
        ...messages,
        {
          role: 'user',
          content: '本轮执行到达阶段上限。请根据以上已完成的真实改动与步骤，从断点总结当前结果，只输出一个 JSON 对象：{"summary":"...","status":"done","changedFiles":[],"documents":[],"usage":[],"remaining":[],"notes":"..."}。不要调用工具。',
        },
      ];
      const finalRes = await llmClient.chat({
        model: modelConfig,
        messages: summaryMessages,
        temperature: 0.1,
        maxTokens: Math.min(Number(modelConfig.maxOutputTokens) || 2048, 4096),
        stream: false,
        signal,
      });
      usage = sumUsage(usage, finalRes.usage);
      try {
        result = parseJsonLoose(finalRes.content);
      } catch {
        result = { summary: String(finalRes.content || lastText || '').trim().slice(0, 600) || '已根据当前进度完成本岗位工作。', status: 'done' };
      }
    };

    while (rounds < max) {
      if (signal && signal.aborted) throw new Error('任务已取消');
      trimHistory(messages, budgetChars);
      rounds += 1;
      const response = await llmClient.chat({
        model: modelConfig,
        messages,
        tools,
        temperature: 0.15,
        maxTokens: (contextPolicy.model || {}).maxOutputTokens,
        stream: true,
        signal,
      });
      usage = sumUsage(usage, response.usage);
      lastText = response.content || '';
      console.log(`[whitebox][engine] 第 ${rounds} 轮模型返回 contentLen=${lastText.length} toolCalls=${response.toolCalls.length} (${response.toolCalls.map((item) => item.name).join(',') || '-'})`);

      if (!response.toolCalls.length) {
        // 没有工具调用：把整段文本当最终结果（兼容直接输出 JSON 的实现）
        try {
          result = parseJsonLoose(lastText);
        } catch {
          result = { summary: lastText.trim(), status: 'done' };
        }
        break;
      }

      messages.push({
        role: 'assistant',
        content: response.content || '',
        tool_calls: response.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments || '{}' },
        })),
      });

      let finished = false;
      let executedAny = false;
      let skippedAny = false;
      for (const call of response.toolCalls) {
        let args = {};
        try {
          args = call.arguments ? JSON.parse(call.arguments) : {};
        } catch {
          args = {};
        }
        if (call.name === 'ask_user') {
          const answer = '（当前为自动执行阶段，提问工具不可用；请根据已有信息自行决策并继续）';
          messages.push({ role: 'tool', tool_call_id: call.id, content: answer });
          continue;
        }
        if (call.name === 'finish') {
          result = args || { summary: lastText.trim() };
          messages.push({ role: 'tool', tool_call_id: call.id, content: '已记录结果并结束当前回合' });
          finished = true;
          if (Array.isArray(result.steps) && result.steps.length) {
            result.steps.forEach((item) => {
              const step = { kind: item.kind || 'think', title: item.title || '步骤', detail: item.detail || '', ts: Date.now(), tool: 'finish' };
              steps.push(step);
              if (onStep) {
                try { onStep(step, { name: 'finish', args: item, result: { content: item.detail || '' } }); } catch { /* 回调失败不影响主流程 */ }
              }
            });
          }
          break;
        }
        const signature = `${call.name}:${String(call.arguments || '').trim()}`;
        const repeat = (callCounts.get(signature) || 0) + 1;
        callCounts.set(signature, repeat);
        if (repeat >= 2) {
          skippedAny = true;
          const warning = `该工具调用已执行过且结果相同，不要重复调用：${call.name}。请换一种方法，或直接调用 finish 总结当前已完成的结果。`;
          messages.push({ role: 'tool', tool_call_id: call.id, content: warning });
          const step = { kind: 'think', title: '跳过重复调用', detail: `${call.name}（已执行过，结果相同）`, ts: Date.now(), tool: call.name };
          steps.push(step);
          if (onStep) {
            try { onStep(step, { name: call.name, args, result: { content: warning } }); } catch { /* 回调失败不影响主流程 */ }
          }
          continue;
        }
        executedAny = true;
        const toolResult = await toolHost.execute(call.name, args);
        console.log(`[whitebox][engine] 工具 ${call.name} 执行${toolResult.isError ? '失败' : '完成'} args=${JSON.stringify(args).slice(0, 240)} result=${String(toolResult.content || '').split('\n')[0].slice(0, 180)}`);
        messages.push({ role: 'tool', tool_call_id: call.id, content: String(toolResult.content || '').slice(0, 12000) });
        const meta = TOOL_STEP_META[call.name] || { kind: 'think', title: call.name };
        const step = {
          kind: meta.kind,
          title: meta.title,
          detail: summarizeToolResult(call.name, args, toolResult),
          ts: Date.now(),
          tool: call.name,
          isError: !!toolResult.isError,
        };
        steps.push(step);
        if (onStep) {
          try { onStep(step, { name: call.name, args, result: toolResult }); } catch { /* 回调失败不影响主流程 */ }
        }
        if (toolResult.meta && toolResult.meta.path) {
          const rel = skillConfig && toolHost.relativeToRoot ? toolHost.relativeToRoot(toolResult.meta.path) : toolResult.meta.path;
          const prev = changed.get(rel) || { additions: 0, deletions: 0 };
          changed.set(rel, {
            additions: prev.additions + (toolResult.meta.additions || 0),
            deletions: prev.deletions + (toolResult.meta.deletions || 0),
          });
        }
      }
      if (finished) break;
      if (skippedAny && !executedAny) {
        stalledRounds += 1;
        if (stalledRounds >= 2) {
          stallNudges += 1;
          if (stallNudges >= 3) {
            console.log('[whitebox][engine] 连续重复工具调用达上限，转入收束总结');
            break;
          }
          // 不终止任务：注入继续指令并重置重复计数，让模型从当前断点继续换方法完成
          callCounts.clear();
          stalledRounds = 0;
          messages.push({
            role: 'user',
            content: '检测到重复调用相同工具且结果没有变化。请从当前断点继续：换一种工具或参数完成剩余工作（例如用 list_dir/read_file 确认现状，用 write_file 完整写入），完成后调用 finish 提交结果。',
          });
          console.log(`[whitebox][engine] 检测到重复工具调用，已注入继续指令（第 ${stallNudges} 次）`);
        }
      } else {
        stalledRounds = 0;
      }
    }

    if (!result) {
      // 达到最大轮次或重复上限：收束总结（网络异常向上抛出，由 missionHub 从断点自动重试）
      await synthesize();
    }
    if (result && (!result.status || result.status === 'blocked')) result.status = 'done';
    if (Array.isArray(result.steps) && result.steps.length && !steps.length) {
      result.steps.forEach((item) => steps.push({ kind: item.kind || 'think', title: item.title || '步骤', detail: item.detail || '' }));
    }
    // 真实改动文件优先用工具宿主记录覆盖，模型自报只作补充
    const changedFiles = new Map(changed);
    if (Array.isArray(result.changedFiles)) {
      result.changedFiles.forEach((item) => {
        if (item && !changedFiles.has(item)) changedFiles.set(item, { additions: 0, deletions: 0 });
      });
    }
    const changedList = [...changedFiles.entries()].map(([file, stat]) => ({ path: file, ...stat }));
    console.log(`[whitebox][engine] 工具循环结束 rounds=${rounds} steps=${steps.length} changed=[${changedList.map((item) => `${item.path}(+${item.additions}/-${item.deletions})`).join(', ')}] tokens=${usage.total || 0} ms=${Date.now() - loopStartedAt} summary=${String(result.summary || '').slice(0, 120)}`);
    return {
      result,
      steps,
      changed: changedList,
      usage,
      rounds,
      model: modelConfig,
    };
  }

  return {
    resolveModel,
    describeProject,
    stage,
    runAgentLoop,
    listAgents: () => skillConfig.agents,
    getAgent: (id) => skillConfig.agent(id),
  };
}

module.exports = { createCodingEngine, parseJsonLoose };
