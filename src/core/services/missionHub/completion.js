// 主卡片完成收口：归档岗位文档、总监复核（模型优先）、结构化交付与最终交付/产出物分离。
// 从 missionHub/index.js 拆出的单一职责模块：只负责“任务完成后的复核与交付”，不参与调度与执行。
const path = require('node:path');

function createCompletion({
  engine, modelFor, usagePatch, fileService,
  writeKsaDoc, readProjectText, mergeDocuments, safeName, basenameOf,
  getMission, mustMission, commit, parseReview, readPlanDoc, syncPlanDoc, makeStream,
}) {
  const completing = new Set();
  const absPathOf = (project, relativePath) => {
    if (!project || !relativePath) return '';
    return project.kind === 'remote'
      ? [String(project.root).replace(/\/+$/, ''), ...String(relativePath).split('/')].join('/')
      : path.join(project.root, ...String(relativePath).split('/'));
  };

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
    if (!usage.length) usage.push('打开任务看板查看各岗位执行详情与产出物；需求计划、会议纪要与任务总结已归档到任务文档目录。');
    const followUps = remaining.length ? remaining : ['打开任务看板复核各岗位执行步骤与产出物', '如有新的变更需求，直接在对话中追加指令继续迭代'];
    return {
      reviewer: remaining.length ? '总监复核：主体工作已完成，仍有未完成事项需继续处理。' : '总监复核：各岗位子任务已按工作安排完成，交付文档已归档，确认通过。',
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
    const planDoc = readPlanDoc ? await readPlanDoc(mission) : '';
    const context = [
      '# 任务标题', mission.title,
      '# 原始需求', mission.commandLog.map((item) => item.content).join('\n'),
      '# 需求确认', mission.clarify.questions.map((q) => `Q：${q.q}\nA：${q.customAnswer || q.answer || '（未确认）'}`).join('\n'),
      '# 会议结论', mission.meetingConclusion || '（无）',
      '# 工作安排', JSON.stringify(mission.plan || {}),
      planDoc ? `# 需求计划.md（白盒事实源，用户可能已修改，请以此为准）\n${planDoc}` : '',
      '# 岗位执行结果', JSON.stringify(subtaskDigest, null, 2).slice(0, 12000),
      '# 当前真实文件内容节选（以此判断交付是否已落盘与最终交付文件）', previews.join('\n\n').slice(0, 5000) || '（无）',
      '请以产品总监身份复核并生成结构化交付，只输出阶段五提示词规定的 Markdown 结构。',
    ].filter(Boolean).join('\n\n');
    console.log(`[whitebox][missionHub] 总监复核阶段开始 mission=${mission.id}`);
    const reviewStream = makeStream ? makeStream(mission.id, `mission:${mission.id}:review`, 'mission', mission.id, { speaker: '产品总监', label: '总监复核' }) : null;
    if (reviewStream) reviewStream.open();
    let result;
    try {
      result = await engine.stage({ stage: 'review', agentId: 'director', modelId, context, temperature: 0.2, maxTokens: 8192, parse: parseReview, onEvent: reviewStream ? (event) => reviewStream.onEvent(event) : undefined });
      if (reviewStream) reviewStream.close();
    } catch (error) {
      if (reviewStream) reviewStream.fail(error);
      throw error;
    }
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

  async function completeMission(missionId) {
    let mission = mustMission(missionId);
    if (mission.status === 'completed' || mission.status === 'cancelled' || completing.has(missionId)) return;
    completing.add(missionId);
    try {
      const project = fileService.project();
      const dataDir = mission.dataDir || `.ksaIDE/Data/${safeName(mission.title)}`;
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
          const relativePath = `${dataDir}/岗位/${safeName(subtask.badge)}-${safeName(subtask.title)}.md`;
          const doc = await writeKsaDoc(project, relativePath, body.join('\n'));
          if (doc) {
            files.push({ name: doc.name, path: absPathOf(project, relativePath), relativePath, additions: doc.additions, deletions: 0 });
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
        const summaryPath = `${dataDir}/任务总结.md`;
        const summaryDoc = await writeKsaDoc(project, summaryPath, summaryMarkdown);
        if (summaryDoc) {
          files.push({ name: '任务总结.md', path: absPathOf(project, summaryPath), relativePath: summaryPath, additions: summaryDoc.additions, deletions: 0 });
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
      // 剩余未执行合并进后续计划（后续启动建议）：同一文案只保留一条，由用户勾选全部启动
      const reviewFollows = review && Array.isArray(review.followUps) && review.followUps.length
        ? review.followUps.map((item) => (typeof item === 'string' ? item : item && item.text)).filter(Boolean)
        : fallbackDelivery.followUps;
      const mergedFollows = [...reviewFollows];
      (deliveryInput.remaining || []).forEach((item) => {
        const text = String(item || '').trim();
        if (text && !mergedFollows.some((exist) => String(exist).trim() === text)) mergedFollows.push(text);
      });
      const followTexts = mergedFollows;
      // 新复核生成建议时保留同文案建议的已启动态（如从建议启动的变更任务完成后仍能看出已启动）
      const startedBefore = new Map((mission.followUps || [])
        .filter((item) => item && (item.status === 'started' || item.startedAt))
        .map((item) => [String(item.text || '').trim(), item.startedAt || Date.now()]));
      const followUps = followTexts.slice(0, 12).map((text, index) => {
        const value = String(text);
        const startedAt = startedBefore.get(value.trim()) || 0;
        return { id: `fp-${index + 1}`, text: value, status: startedAt ? 'started' : 'suggested', startedAt };
      });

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
      if (syncPlanDoc) await syncPlanDoc(finalMission.id).catch((error) => console.warn('[missionHub] 任务完成后需求计划同步失败:', error.message));
      console.log(`[whitebox][missionHub] 任务完成 mission=${finalMission.id} 最终交付=[${finalDeliverables.map((item) => item.path).join(', ')}] 产出物=${artifacts.length} 文档=${files.length} stats=${JSON.stringify(finalMission.stats)} 复核=${delivery.reviewer.slice(0, 80)}`);
    } finally {
      completing.delete(missionId);
    }
  }

  return { completeMission };
}

module.exports = { createCompletion };
