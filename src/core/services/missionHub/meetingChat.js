// 会议续聊与发言操作：会议结束后仍可用户发言（未 @ 由产品总监对接；@ 岗位由该岗位以自身 Skill 回应），
// 支持随时暂停、逐条发言删除/重新生成，并可在讨论产生新结论时回写会议结论与会议纪要。
function createMeetingChat({
  all, fail, discussionHub, engine, modelFor, agentIdForRole, makeStream,
  parseMeetingSpeech, parseMeetingReply, parseChatReply,
  getMission, commit, readPlanDoc, buildMeetingMinutes, meetingDocPath, writeKsaDoc, fileService, queuePlanSync,
}) {
  function getSub(submeetingId) {
    let result = null;
    discussionHub.getSubmeeting(submeetingId, (value) => { result = value; });
    return result;
  }

  function missionOf(submeetingId) {
    return all('missions').find((item) => item.meetingId === submeetingId) || null;
  }

  const speak = (submeetingId, fields) => new Promise((resolve, reject) => {
    try {
      discussionHub.speak(submeetingId, fields, (updated) => resolve(updated));
    } catch (error) {
      reject(error);
    }
  });

  // 会议参会席位：以会议自身 roles（本场实际参会岗位）为准，不把执行岗位/其他岗位当作参会人
  function meetingSeats(mission, sub) {
    const seats = [{ label: '产品总监', role: 'director', agentId: 'director', isDirector: true }];
    const source = (sub && Array.isArray(sub.roles) && sub.roles.length ? sub.roles : null)
      || (mission && Array.isArray(mission.meetingRoles) ? mission.meetingRoles : [])
      || [];
    const roleList = (mission && mission.roles) || [];
    source.forEach((entry) => {
      const label = typeof entry === 'string' ? entry : (entry && (entry.label || entry.code));
      if (!label || label === '产品总监' || seats.some((seat) => seat.label === label)) return;
      const matched = roleList.find((role) => role && (role.label === label || role.code === label || role.roleLabel === label));
      const role = (matched && (matched.code || matched.role)) || label;
      seats.push({ label, role, agentId: agentIdForRole(role), isDirector: false });
    });
    return seats;
  }

  // @ 解析：只匹配本场会议参会人员；未 @ 任何人时由产品总监负责对接
  function mentionedTargets(mission, content, sub) {
    const text = String(content || '');
    const seats = meetingSeats(mission, sub);
    const hits = [];
    const re = /@([^\s@，,。；;：:]+)/g;
    let match;
    while ((match = re.exec(text))) {
      const token = match[1].trim();
      if (!token) continue;
      const found = seats.find((seat) => token === seat.label || token === seat.role || seat.label.startsWith(token) || token.startsWith(seat.label));
      if (found && !hits.some((item) => item.label === found.label)) hits.push(found);
    }
    if (!hits.length) hits.push(seats[0]);
    return hits;
  }

  async function updateConclusion(submeetingId, mission, conclusion) {
    const sub = getSub(submeetingId);
    const cleaned = String(conclusion || '').trim().slice(0, 120);
    if (!cleaned || !sub || cleaned === sub.conclusion) return;
    await new Promise((resolve) => discussionHub.setSubmeetingConclusion(submeetingId, cleaned, resolve));
    const latestMission = mission ? getMission(mission.id) : null;
    if (!latestMission) return;
    const updatedSub = getSub(submeetingId);
    const original = latestMission.commandLog.map((item) => item.content).join('\n\n');
    const qa = (latestMission.clarify.questions || []).map((q) => `Q：${q.q}\nA：${q.customAnswer || q.answer || '（未逐项确认）'}`).join('\n\n') || '（无）';
    const spoken = (updatedSub.transcript || []).map((entry) => ({ speaker: entry.speaker || (entry.role === 'user' ? '我' : 'Agent'), content: String(entry.content || '').trim() }));
    const seatSource = updatedSub.roles && updatedSub.roles.length ? updatedSub.roles : (latestMission.meetingRoles || []);
    const roles = seatSource.map((role) => (typeof role === 'string' ? { label: role } : role)).filter((role) => role && role.label);
    const docMarkdown = buildMeetingMinutes({
      title: updatedSub.title,
      agenda: updatedSub.agenda || '',
      original,
      qa,
      spoken,
      conclusion: cleaned,
      takeaways: [],
      roles: roles.length ? roles : (updatedSub.roles || []).map((label) => ({ label })),
      createdAt: updatedSub.createdAt,
    });
    let meetingDocPath = latestMission.meetingDocPath;
    const project = fileService.project();
    if (project && project.root) {
      const relativePath = meetingDocPath || meetingDocPathFor(latestMission, updatedSub);
      const doc = await writeKsaDoc(project, relativePath, docMarkdown);
      if (doc) meetingDocPath = doc.path;
    }
    const fresh = getMission(latestMission.id);
    if (fresh) {
      const updated = commit(fresh, { meetingConclusion: cleaned, meetingDocMarkdown: docMarkdown, meetingDocPath });
      queuePlanSync(updated.id);
    }
    console.log(`[whitebox][missionHub] 会议后续讨论更新结论 meeting=${submeetingId} 结论=${cleaned.slice(0, 80)}`);
  }

  function meetingDocPathFor(mission, sub) {
    const dataDir = mission.dataDir || '.ksaIDE';
    return meetingDocPath ? meetingDocPath(sub.title, sub.createdAt, dataDir) : `${dataDir}/会议/${sub.title}.md`;
  }

  async function generateRoleReply(submeetingId, mission, target, userText, replyToId) {
    const model = modelFor(mission);
    if (!engine || !model) return;
    const sub = getSub(submeetingId);
    const stream = makeStream(
      mission ? mission.id : `meeting:${submeetingId}`,
      `meeting:${submeetingId}:reply:${target.role}:${Date.now()}`,
      'meeting',
      submeetingId,
      { speaker: target.label, targetRole: target.role },
    );
    stream.open();
    try {
      const agentInfo = engine.getAgent(target.agentId);
      const planDoc = mission ? await readPlanDoc(mission) : '';
      const transcript = sub.transcript.slice(-16)
        .map((entry) => `- ${entry.speaker || (entry.role === 'user' ? '我' : 'Agent')}：${String(entry.content).replace(/\n/g, ' ').slice(0, 320)}`)
        .join('\n');
      const context = [
        '# 会议', `会议标题：${sub.title}`, `会议议题：${sub.agenda || '（无）'}`,
        '# 你的身份', `岗位：${target.label}（${target.role}）`,
        agentInfo && agentInfo.description ? `职责：${agentInfo.description}` : '职责：从本岗位专业视角回应讨论',
        '# 原始需求', mission ? mission.commandLog.map((item) => item.content).join('\n') : `（会议：${sub.title}）`,
        planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
        '# 会议发言记录', transcript || '（无）',
        `用户刚刚 @ 你并说：${userText}`,
        '请以本岗位身份回应用户，只输出阶段三·岗位参会发言提示词规定的 Markdown 结构。',
      ].filter(Boolean).join('\n\n');
      const result = await engine.stage({
        stage: 'meetingRole',
        agentId: target.agentId,
        modelId: model.id,
        context,
        temperature: 0.35,
        maxTokens: 1024,
        parse: parseMeetingSpeech,
        variables: { taskTitle: mission ? mission.title : sub.title, roleLabel: target.label, meetingTitle: sub.title },
        onEvent: (event) => stream.onEvent(event),
      });
      stream.close();
      const content = result.data.lines.join('\n');
      await speak(submeetingId, { role: 'agent', speaker: target.label, content, meta: { replyTo: replyToId, mentions: [target.label], kind: 'reply' } });
    } catch (error) {
      stream.fail(error);
      console.warn(`[missionHub] 会议岗位后续回复失败 speaker=${target.label} error=${error.message}`);
      const current = getSub(submeetingId);
      if (current) {
        await speak(submeetingId, { role: 'agent', speaker: target.label, content: `${target.label}已收到你的要求，会在后续讨论与执行中结合上下文确认。`, meta: { replyTo: replyToId, kind: 'reply' } });
      }
    }
  }

  async function generateDirectorReply(submeetingId, mission, userText, replyToId) {
    const model = modelFor(mission);
    const sub = getSub(submeetingId);
    if (!engine || !model) {
      await speak(submeetingId, { role: 'director', speaker: '产品总监', content: '已记录你的发言。', meta: { replyTo: replyToId, kind: 'reply' } });
      return;
    }
    const stream = makeStream(
      mission ? mission.id : `meeting:${submeetingId}`,
      `meeting:${submeetingId}:reply:director:${Date.now()}`,
      'meeting',
      submeetingId,
      { speaker: '产品总监' },
    );
    stream.open();
    try {
      const planDoc = mission ? await readPlanDoc(mission) : '';
      const transcript = sub.transcript.slice(-20)
        .map((entry) => `- ${entry.speaker || (entry.role === 'user' ? '我' : 'Agent')}：${String(entry.content).replace(/\n/g, ' ').slice(0, 360)}`)
        .join('\n');
      const context = [
        '# 会议', `会议标题：${sub.title}`, `当前会议结论：${sub.conclusion || (mission && mission.meetingConclusion) || '（暂无）'}`,
        '# 原始需求', mission ? mission.commandLog.map((item) => item.content).join('\n') : '（无）',
        planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
        '# 会议发言记录', transcript || '（无）',
        `用户最新发言：${userText}`,
        '请以产品总监身份回应会议中的最新讨论，只输出会议后续回复提示词规定的 Markdown 结构。',
      ].filter(Boolean).join('\n\n');
      const result = await engine.stageMarkdown({
        stage: 'meetingReply',
        agentId: 'director',
        modelId: model.id,
        context,
        temperature: 0.3,
        maxTokens: 768,
        variables: { taskTitle: mission ? mission.title : sub.title, meetingTitle: sub.title },
        onEvent: (event) => stream.onEvent(event),
      });
      stream.close();
      const parsed = parseMeetingReply(result && result.content);
      await speak(submeetingId, { role: 'director', speaker: '产品总监', content: parsed.reply, meta: { replyTo: replyToId, kind: 'reply' } });
      if (parsed.conclusion) await updateConclusion(submeetingId, mission, parsed.conclusion);
    } catch (error) {
      stream.fail(error);
      console.warn(`[missionHub] 会议总监后续回复失败 error=${error.message}`);
      const current = getSub(submeetingId);
      if (current) {
        await speak(submeetingId, { role: 'director', speaker: '产品总监', content: '我已记录这条讨论，模型暂时不可用，稍后可继续确认。', meta: { replyTo: replyToId, kind: 'reply' } });
      }
    }
  }

  async function generateMeetingReplies(submeetingId, mission, text, replyToId) {
    const sub = getSub(submeetingId);
    if (!sub) return;
    const targets = mentionedTargets(mission, text, sub);
    for (const target of targets) {
      const current = getSub(submeetingId);
      if (!current) return;
      // 会议暂停或主任务暂停/取消时停止后续自动发言（用户发言仍保留）
      if (current.status === 'paused') return;
      const liveMission = mission ? getMission(mission.id) : null;
      if (liveMission && (liveMission.status === 'paused' || liveMission.status === 'cancelled')) return;
      if (target.isDirector) await generateDirectorReply(submeetingId, mission, text, replyToId);
      else await generateRoleReply(submeetingId, mission, target, text, replyToId);
    }
  }

  // 用户在会议中发言：立即写入 transcript 并返回最新会议；AI 回复后台流式生成
  async function sendMeetingMessage(submeetingId, content, options = {}) {
    const text = String(content || '').trim();
    if (!text) fail('消息内容不能为空', 400);
    const mission = missionOf(submeetingId);
    let userEntry = null;
    const updated = await speak(submeetingId, {
      role: 'user',
      speaker: '我',
      content: text,
      meta: { kind: 'userMessage', quote: options.quote || null },
    });
    const transcript = updated.transcript || [];
    userEntry = transcript[transcript.length - 1] || null;
    generateMeetingReplies(submeetingId, mission, text, userEntry && userEntry.id).catch((error) => {
      console.warn('[missionHub] 会议后续回复失败:', error.message);
    });
    return updated;
  }

  async function deleteMeetingUtterance(submeetingId, utteranceId, cb) {
    const sub = getSub(submeetingId);
    const entry = (sub.transcript || []).find((item) => item.id === utteranceId);
    if (!entry) fail(`发言不存在: ${utteranceId}`, 404);
    const updated = await new Promise((resolve) => discussionHub.deleteUtterance(submeetingId, utteranceId, resolve));
    return cb ? cb(updated) : updated;
  }

  async function regenerateMeetingEntry(submeetingId, mission, entry) {
    const model = modelFor(mission);
    if (!engine || !model) return;
    const sub = getSub(submeetingId);
    const isDirector = entry.role === 'director' || entry.speaker === '产品总监';
    const stream = makeStream(
      mission ? mission.id : `meeting:${submeetingId}`,
      `meeting:${submeetingId}:regen:${entry.id}:${Date.now()}`,
      'meeting',
      submeetingId,
      { speaker: entry.speaker || '产品总监', targetUtteranceId: entry.id },
    );
    stream.open();
    try {
      const planDoc = mission ? await readPlanDoc(mission) : '';
      const transcript = sub.transcript
        .filter((item) => item.id !== entry.id)
        .slice(-18)
        .map((item) => `- ${item.speaker || (item.role === 'user' ? '我' : 'Agent')}：${String(item.content).replace(/\n/g, ' ').slice(0, 320)}`)
        .join('\n');
      let content = '';
      if (isDirector) {
        const context = [
          '# 会议', `会议标题：${sub.title}`,
          '# 会议发言记录（不含被重新生成的这条）', transcript || '（无）',
          `# 需要重新生成的发言（原内容仅供参考，不要照抄）\n${String(entry.content || '').slice(0, 500)}`,
          '请以产品总监身份重新生成这条会议发言，只输出对话回复重写提示词规定的 Markdown 结构。',
        ].join('\n\n');
        const result = await engine.stageMarkdown({
          stage: 'chatReply',
          agentId: 'director',
          modelId: model.id,
          context,
          temperature: 0.5,
          maxTokens: 640,
          variables: { taskTitle: mission ? mission.title : sub.title, meetingTitle: sub.title },
          onEvent: (event) => stream.onEvent(event),
        });
        content = parseChatReply(result && result.content).reply;
      } else {
        const agentId = agentIdForRole(entry.meta && entry.meta.targetRole ? entry.meta.targetRole : entry.speaker);
        const agentInfo = engine.getAgent(agentId);
        const context = [
          '# 会议', `会议标题：${sub.title}`, `会议议题：${sub.agenda || '（无）'}`,
          '# 你的身份', `岗位：${entry.speaker}`, agentInfo && agentInfo.description ? `职责：${agentInfo.description}` : '职责：从本岗位专业视角发言',
          '# 原始需求', mission ? mission.commandLog.map((item) => item.content).join('\n') : `（会议：${sub.title}）`,
          planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
          '# 会议发言记录（不含被重新生成的这条）', transcript || '（无）',
          `# 需要重新生成的发言（原内容仅供参考，不要照抄）\n${String(entry.content || '').slice(0, 500)}`,
          '请以本岗位身份重新生成这条会议发言，只输出阶段三·岗位参会发言提示词规定的 Markdown 结构。',
        ].filter(Boolean).join('\n\n');
        const result = await engine.stage({
          stage: 'meetingRole',
          agentId,
          modelId: model.id,
          context,
          temperature: 0.4,
          maxTokens: 1024,
          parse: parseMeetingSpeech,
          variables: { taskTitle: mission ? mission.title : sub.title, roleLabel: entry.speaker || '', meetingTitle: sub.title },
          onEvent: (event) => stream.onEvent(event),
        });
        content = result.data.lines.join('\n');
      }
      stream.close();
      await new Promise((resolve) => discussionHub.updateUtterance(submeetingId, entry.id, { content, meta: { ...(entry.meta || {}), regeneratedAt: Date.now() } }, resolve));
      console.log(`[whitebox][missionHub] 会议发言重新生成 meeting=${submeetingId} utterance=${entry.id} speaker=${entry.speaker}`);
    } catch (error) {
      stream.fail(error);
      console.warn(`[missionHub] 会议发言重新生成失败 utterance=${entry.id} error=${error.message}`);
    }
  }

  async function regenerateMeetingUtterance(submeetingId, utteranceId) {
    const sub = getSub(submeetingId);
    const entry = (sub.transcript || []).find((item) => item.id === utteranceId);
    if (!entry) fail(`发言不存在: ${utteranceId}`, 404);
    if (entry.role === 'user') fail('用户发言不能重新生成', 400);
    const mission = missionOf(submeetingId);
    regenerateMeetingEntry(submeetingId, mission, entry).catch((error) => console.warn('[missionHub] 会议发言重新生成失败:', error.message));
    return sub;
  }

  return { sendMeetingMessage, deleteMeetingUtterance, regenerateMeetingUtterance };
}

module.exports = { createMeetingChat };
