// 主沟通区消息重试：仅重新生成指定的一条产品总监回复文本，不重跑阶段/任务状态（按用户确认口径）。
function createMessageRetry({ all, fail, discussionHub, engine, modelFor, makeStream, parseChatReply }) {
  async function retryMessage(messageId) {
    const message = all('messages').find((item) => item.id === messageId);
    if (!message) fail('消息不存在', 404);
    if (message.role === 'user') fail('只能重试产品总监的回复', 400);
    if (message.meta && message.meta.subChat) fail('子沟通区消息请在任务详情中处理', 400);
    const model = modelFor(null);
    if (!engine || !model) fail('未配置可用模型，无法重试', 409);
    const rows = all('messages')
      .filter((item) => item.discussionId === message.discussionId)
      .filter((item) => item.status !== 'withdrawn')
      .filter((item) => !(item.meta && (item.meta.missionId || item.meta.missionAnswer || item.meta.subChat)))
      .sort((a, b) => a.ts - b.ts);
    const index = rows.findIndex((item) => item.id === message.id);
    const history = index >= 0 ? rows.slice(Math.max(0, index - 10), index) : rows.slice(-10);
    const mission = all('missions')
      .filter((item) => item.discussionId === message.discussionId)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
    const context = [
      '# 近期对话',
      history.map((item) => `${item.role === 'user' ? '用户' : (item.speaker || '产品总监')}：${String(item.content || '').replace(/\s+/g, ' ').slice(0, 400)}`).join('\n') || '（无）',
      `# 需要重新生成的回复（原回复仅供参考，不要照抄）\n${String(message.content || '').slice(0, 800)}`,
      mission ? `# 当前主线任务\n标题：${mission.title}\n状态：${mission.status}\n理解：${((mission.understanding && mission.understanding.lines) || []).join('；')}` : '',
      '请重新生成这条产品总监回复，只输出对话回复重写提示词规定的 Markdown 结构。',
    ].filter(Boolean).join('\n\n');
    const stream = makeStream(
      mission ? mission.id : `discussion:${message.discussionId}`,
      `chat:${message.id}`,
      'chat',
      message.discussionId,
      { speaker: '产品总监', messageId: message.id, retrying: true },
    );
    stream.open();
    let result;
    try {
      result = await engine.stageMarkdown({
        stage: 'chatReply',
        agentId: 'director',
        modelId: model.id,
        context,
        temperature: 0.5,
        maxTokens: 1024,
        variables: { taskTitle: mission ? mission.title : '' },
        tools: ['web_search', 'web_fetch'],
        onEvent: (event) => stream.onEvent(event),
      });
      stream.close();
    } catch (error) {
      stream.fail(error);
      throw error;
    }
    const parsed = parseChatReply(result && result.content);
    const updated = await new Promise((resolve) => {
      discussionHub.updateMessage(message.id, { content: parsed.reply, meta: { ...(message.meta || {}), retriedAt: Date.now() } }, resolve);
    });
    console.log(`[whitebox][missionHub] 消息重试完成 message=${messageId} 新回复=${parsed.reply.slice(0, 80)}`);
    return updated;
  }

  return { retryMessage };
}

module.exports = { createMessageRetry };
