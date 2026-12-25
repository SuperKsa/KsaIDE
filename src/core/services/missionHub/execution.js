// 主卡片岗位调度与执行：依赖感知调度、规则节拍、模型工具循环与断点恢复。
// 从 missionHub/index.js 拆出的单一职责模块：只负责“把已物化的子任务执行到完成/暂停”，不参与理解、会议与计划生成。
function createExecution({
  all, engine, modelFor, commit, getMission, discussionHub, formatClock, agentIdForRole,
  wait, trackTimer, trackAbort, untrackAbort, scheduleAutoResume, completeMission, markSubtask,
  usagePatch, mergeDocuments, basenameOf, readPlanDoc, queuePlanSync, makeStream,
}) {
  // 在途子任务去重：暂停恢复后新旧调度可能同时看到同一待执行子任务，确保只执行一次
  const activeSubtasks = new Set();

  // 依赖感知调度：只派发 pending 且 dependsOnSubIds 全部 done 的子任务；模型路径每 mission 并发上限 2
  const MAX_MODEL_CONCURRENCY = 2;
  function pumpSchedule(missionId) {
    const mission = getMission(missionId);
    if (!mission || mission.status !== 'running') return;
    const model = modelFor(mission);
    const ready = (mission.subtasks || []).filter((subtask) => {
      if (subtask.status !== 'pending') return false;
      return (subtask.dependsOnSubIds || []).every((depId) => {
        const dep = mission.subtasks.find((item) => item.id === depId);
        return !!dep && dep.status === 'done';
      });
    });
    if (!ready.length) return;
    if (engine && model) {
      let activeForMission = 0;
      activeSubtasks.forEach((key) => { if (key.startsWith(`${missionId}:`)) activeForMission += 1; });
      const slots = Math.max(0, MAX_MODEL_CONCURRENCY - activeForMission);
      ready.slice(0, slots).forEach((subtask) => {
        runSubtask(missionId, subtask.id).catch((error) => console.warn('[missionHub] 岗位子任务执行异常:', error.message));
      });
      return;
    }
    // 规则内核：延时节拍启动，定时器登记到 mission 以便暂停/取消统一清理
    ready.forEach((subtask, index) => {
      trackTimer(missionId, setTimeout(() => {
        runSubtask(missionId, subtask.id).catch((error) => console.warn('[missionHub] 子任务执行异常:', error.message));
      }, 300 + index * 420));
    });
  }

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
      // 任一子任务收口后推进依赖队列：前置 done 时启动后继；任务已完成/暂停时 pump 自行跳过
      pumpSchedule(missionId);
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

  function buildSubtaskContext(latest, freshSubtask, projectSummary, checkpointSteps, planDoc = '') {
    const qa = (latest.clarify.questions || []).map((q) => `Q：${q.q}\nA：${q.customAnswer || q.answer || '（未确认）'}`).join('\n');
    const checkpoint = (checkpointSteps || []).length
      ? `# 断点记录（上次执行已完成以下步骤，请在此基础上继续，不要重复已完成动作）\n${(checkpointSteps || []).slice(-12).map((step, index) => `${index + 1}. ${step.title}：${String(step.detail || '').slice(0, 120)}`).join('\n')}`
      : '';
    const subChatNotes = all('messages')
      .filter((item) => item.role === 'user' && item.meta && item.meta.subChat && item.meta.missionId === latest.id && item.meta.missionSubtaskId === freshSubtask.id)
      .slice(-6)
      .map((item) => `- ${String(item.content || '').replace(/\s+/g, ' ').slice(0, 200)}`)
      .join('\n');
    return [
      '# 子任务执行',
      `主卡片标题：${latest.title}`,
      `原始需求：${latest.commandLog.map((item) => item.content).join('\n')}`,
      `需求确认：\n${qa || '（无）'}`,
      `会议结论：${latest.meetingConclusion || '（无）'}`,
      `工作安排概览：${latest.plan ? `${latest.plan.overview || ''}\n${(latest.plan.items || []).map((it) => `【${it.roleLabel}】${it.title}${(it.dependsOn || []).length ? `（前置：${it.dependsOn.join('、')}）` : ''}`).join('\n')}` : '（无）'}`,
      `你的岗位：${freshSubtask.roleLabel}（${freshSubtask.role}）`,
      `子任务标题：${freshSubtask.title}`,
      `任务说明：${freshSubtask.detail || '无'}`,
      `已归档文档：${(latest.documents || []).map((doc) => doc.path).join('、') || '（无）'}`,
      latest.dataDir ? `你的任务文档目录：${latest.dataDir}（长文档写到这里）` : '',
      planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
      `项目现状：\n${projectSummary}`,
      subChatNotes ? `# 用户在子沟通区的补充要求（优先满足）\n${subChatNotes}` : '',
      checkpoint,
      '请使用可用工具直接完成任务，把长文档写入任务文档目录，最后调用 finish（或输出 Markdown 结果）提交结构化结果。只负责本岗位范围。',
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
      latestAction: { kind: 'think', title: resuming ? '从断点继续' : '开始思考', detail: resuming ? '读取断点步骤与任务说明' : '读取项目与任务说明，规划执行步骤', ts: Date.now() },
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
        ts: step.ts || Date.now(),
        time: formatClock(step.ts || Date.now()),
        isError: !!step.isError,
      };
      const steps = [...(sub.steps || []), record];
      const patchSubtasks = current.subtasks.map((item) => (
        item.id === subtaskId ? {
          ...item,
          steps,
          workCount: steps.length,
          latestAction: { kind: record.kind, title: record.title, detail: String(record.detail || '').slice(0, 90), ts: record.ts },
        } : item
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
      // 每次岗位执行前重读 需求计划.md：用户可能中途修改过，白盒文件为事实源
      const planDoc = readPlanDoc ? await readPlanDoc(before) : '';
      const context = buildSubtaskContext(before, freshSubtask, projectSummary, freshSubtask.steps || [], planDoc);
      if (attempt > 1) {
        console.log(`[whitebox][missionHub] 岗位子任务第 ${attempt} 次尝试（从断点继续） subtask=${subtaskId} 已有步骤=${(freshSubtask.steps || []).length}`);
      }
      const controller = new AbortController();
      trackAbort(missionId, controller);
      const codingStream = makeStream
        ? makeStream(missionId, `coding:${missionId}:${subtaskId}`, 'coding', subtaskId, { speaker: freshSubtask.roleLabel, subtaskId })
        : null;
      if (codingStream) codingStream.open();
      try {
        loopResult = await engine.runAgentLoop({
          agentId: agentIdForRole(freshSubtask.role),
          stage: 'coding',
          modelId,
          context,
          onStep,
          signal: controller.signal,
          variables: { taskTitle: before.title, missionId, roleLabel: freshSubtask.roleLabel, subtaskTitle: freshSubtask.title },
          onEvent: codingStream ? (event) => codingStream.onEvent(event) : undefined,
          onRound: codingStream ? () => codingStream.reset() : undefined,
        });
        if (loopResult && loopResult.result) {
          if (codingStream) codingStream.close();
          lastError = '';
          break;
        }
        if (codingStream) codingStream.fail(new Error('模型未返回结果'));
        lastError = '模型未返回结果';
      } catch (error) {
        if (codingStream) codingStream.fail(error);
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

  return { pumpSchedule, runSubtask };
}

module.exports = { createExecution };
