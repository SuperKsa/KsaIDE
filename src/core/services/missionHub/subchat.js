// 子沟通区（=任务详情）：与主沟通区一致的三方聊天现场（产品总监 / 岗位执行人 / 用户）。
// 首条固定为产品总监发给岗位执行人的任务说明；执行步骤折叠为过程消息穿插；用户补充要求带入岗位后续执行上下文。
function createSubChat({ all, mustMission, fail, discussionHub, engine, modelFor, agentIdForRole, parseSubChatReply, makeStream }) {
  const isSubChat = (message, mission, subtaskId) => {
    const meta = message.meta || {};
    return message.discussionId === mission.discussionId
      && meta.missionId === mission.id
      && meta.missionSubtaskId === subtaskId
      && meta.subChat;
  };

  // 首条任务说明（产品总监 → 岗位执行人）：幂等保证存在
  function ensureAssignment(mission, subtask) {
    const existing = all('messages')
      .filter((message) => isSubChat(message, mission, subtask.id) && message.meta && message.meta.kind === 'assignment')
      .sort((a, b) => a.ts - b.ts)[0];
    if (existing) return existing;
    const lines = [
      `【${subtask.roleLabel}】请负责「${subtask.title}」。`,
      '',
      subtask.detail || '按要求完成本岗位工作，有不确定的地方随时在这里向我确认。',
    ];
    if ((subtask.dependsOnSubIds || []).length) lines.push('', '请等待前置岗位完成后再开始执行，避免改动冲突。');
    lines.push('', '完成后请把改动、结论与需要我复核的点汇报给我。');
    return discussionHub.appendAgentMessage({
      discussionId: mission.discussionId,
      role: 'director',
      speaker: '产品总监',
      content: lines.join('\n'),
      meta: { missionId: mission.id, missionSubtaskId: subtask.id, subChat: true, speakerRole: 'director', kind: 'assignment' },
    });
  }

  // 组装任务详情聊天流：任务说明永远第一句；执行步骤折叠成一条过程消息；随后是用户/岗位/总监对话
  function buildItems(mission, subtask) {
    const assignment = ensureAssignment(mission, subtask);
    const chats = all('messages')
      .filter((message) => isSubChat(message, mission, subtask.id))
      .filter((message) => !(message.meta && message.meta.kind === 'assignment'))
      .sort((a, b) => a.ts - b.ts)
      .map((message) => ({
        id: message.id,
        kind: (message.meta && message.meta.kind) || 'chat',
        ts: message.ts,
        role: message.role,
        speaker: message.speaker || (message.role === 'user' ? '我' : subtask.roleLabel),
        speakerRole: (message.meta && message.meta.speakerRole) || (message.role === 'user' ? 'user' : 'role'),
        content: message.content,
        quote: (message.meta && message.meta.quote) || null,
        mentions: (message.meta && message.meta.mentions) || [],
      }));
    const items = [{
      id: assignment.id,
      kind: 'assignment',
      ts: assignment.ts,
      role: 'director',
      speaker: '产品总监',
      speakerRole: 'director',
      content: assignment.content,
      quote: null,
      mentions: [],
    }];
    const steps = subtask.steps || [];
    if (steps.length) {
      const stepTs = steps.find((step) => step.ts) ? steps[0].ts : (subtask.startedAt || subtask.createdAt || Date.now());
      items.push({
        id: `process-${subtask.id}`,
        kind: 'process',
        ts: stepTs,
        role: 'process',
        speaker: subtask.roleLabel,
        steps: steps.map((step) => ({
          kind: step.kind, title: step.title, detail: step.detail, time: step.time, isError: !!step.isError,
        })),
      });
    }
    chats.forEach((item) => items.push(item));
    // 任务说明固定第一句；其余按时间排序（过程消息以其开始时间穿插）
    const head = items[0];
    const rest = items.slice(1).sort((a, b) => (a.ts || 0) - (b.ts || 0));
    return [head, ...rest];
  }

  async function listSubMessages(missionId, subtaskId) {
    const mission = mustMission(missionId);
    const subtask = (mission.subtasks || []).find((item) => item.id === subtaskId);
    if (!subtask) fail(`子任务不存在: ${subtaskId}`, 404);
    return buildItems(mission, subtask);
  }

  // 用户消息立即落库并返回；岗位回复在后台流式生成，完成后落库并广播
  async function sendSubMessage(missionId, subtaskId, content, options = {}) {
    const text = String(content || '').trim();
    if (!text) fail('消息内容不能为空', 400);
    const mission = mustMission(missionId);
    const subtask = (mission.subtasks || []).find((item) => item.id === subtaskId);
    if (!subtask) fail(`子任务不存在: ${subtaskId}`, 404);
    ensureAssignment(mission, subtask);
    discussionHub.recordUserMessage({
      discussionId: mission.discussionId,
      content: text,
      meta: {
        missionId, missionSubtaskId: subtaskId, subChat: true, speakerRole: 'user',
        quote: options.quote || null,
      },
    });
    generateSubReply(missionId, subtaskId, text).catch((error) => console.warn('[missionHub] 子沟通区岗位回复失败:', error.message));
    return buildItems(mustMission(missionId), (mustMission(missionId).subtasks || []).find((item) => item.id === subtaskId) || subtask);
  }

  function appendReply(mission, subtask, speaker, reply, speakerRole, extraMeta = {}) {
    return discussionHub.appendAgentMessage({
      discussionId: mission.discussionId,
      role: speakerRole === 'director' ? 'director' : 'agent',
      speaker,
      content: reply,
      meta: { missionId: mission.id, missionSubtaskId: subtask.id, subChat: true, speakerRole, kind: 'chat', ...extraMeta },
    });
  }

  async function generateSubReply(missionId, subtaskId, text) {
    const mission = mustMission(missionId);
    const subtask = (mission.subtasks || []).find((item) => item.id === subtaskId);
    if (!subtask) return;
    const model = modelFor(mission);
    if (!engine || !model) {
      appendReply(mission, subtask, '产品总监', '已记录你在子沟通区提出的要求。', 'director');
      return;
    }
    const stream = makeStream
      ? makeStream(missionId, `subchat:${missionId}:${subtaskId}`, 'subchat', `${missionId}:${subtaskId}`, { speaker: subtask.roleLabel, subtaskId })
      : null;
    if (stream) stream.open();
    try {
      const history = buildItems(mission, subtask)
        .filter((item) => item.kind !== 'process')
        .slice(-12)
        .map((item) => `${item.speaker || (item.role === 'user' ? '我' : subtask.roleLabel)}：${String(item.content || '').replace(/\s+/g, ' ').slice(0, 300)}`)
        .join('\n');
      const context = [
        '# 主任务', `标题：${mission.title}`, `原始需求：${mission.commandLog.map((item) => item.content).join('；')}`,
        `会议结论：${mission.meetingConclusion || '（无）'}`,
        '# 你的岗位与子任务', `岗位：${subtask.roleLabel}（${subtask.role}）`, `子任务标题：${subtask.title}`, `任务说明：${subtask.detail || '（无）'}`,
        `当前状态：${subtask.status === 'done' ? '已完成' : subtask.status === 'running' ? '执行中' : subtask.status === 'paused' ? '已暂停' : '待开始'}`,
        (subtask.steps || []).length ? `已完成步骤：\n${subtask.steps.slice(-8).map((step) => `- ${step.title}：${String(step.detail || '').slice(0, 100)}`).join('\n')}` : '',
        '# 子沟通区历史对话', history || '（无）',
        '请以本岗位身份回复用户最新消息，只输出子沟通区·岗位对话提示词规定的 Markdown 结构。',
      ].filter(Boolean).join('\n\n');
      const result = await engine.stageMarkdown({
        stage: 'subChat',
        agentId: agentIdForRole(subtask.role),
        modelId: model.id,
        context,
        temperature: 0.3,
        maxTokens: 512,
        variables: { taskTitle: mission.title, missionId, roleLabel: subtask.roleLabel, subtaskTitle: subtask.title },
        onEvent: stream ? (event) => stream.onEvent(event) : undefined,
      });
      if (stream) stream.close();
      const parsed = parseSubChatReply(result && result.content);
      appendReply(mustMission(missionId), subtask, subtask.roleLabel, parsed.reply, 'role');
      console.log(`[whitebox][missionHub] 子沟通区岗位回复 mission=${missionId} subtask=${subtaskId} 角色=${subtask.roleLabel} 回复=${parsed.reply.slice(0, 80)}`);
    } catch (error) {
      if (stream) stream.fail(error);
      console.warn('[missionHub] 子沟通区岗位回复失败，回退记录提示:', error.message);
      appendReply(mustMission(missionId), subtask, '产品总监', '你的补充要求已记录在本岗位子沟通区，后续执行会纳入参考；模型暂时不可用，稍后可在任务中继续确认。', 'director');
    }
  }

  return { listSubMessages, sendSubMessage };
}

module.exports = { createSubChat };
