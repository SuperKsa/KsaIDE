// 主卡片组件（第 8 轮核心）：一个项目/需求/任务的唯一卡片镜像
// 左列沟通流与右侧任务看板详情共用本组件（embedded:'board' 时头部不跳转）
// 持久节点 + 增量 update：澄清输入草稿、子任务展开态、工作流滚动在 store 高频刷新时不丢
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const statusMeta = {
    clarifying: { text: '需求确认中', kind: 'warn' },
    meeting: { text: '会议确认中', kind: 'warn' },
    running: { text: '工作中', kind: 'ok' },
    completed: { text: '任务已结束', kind: 'info' },
    cancelled: { text: '已取消', kind: 'danger' },
  };
  const subtaskStatusText = { pending: '待开始', running: '工作中', done: '已完成' };

  // 2026-12-22 (周二) 10:32
  const formatTime = (ts) => {
    if (!ts) return '';
    const date = new Date(ts);
    const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()];
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} (${week}) ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };
  const formatDuration = (ms) => {
    if (!ms || ms < 1000) return '不足 1 秒';
    const minutes = Math.round(ms / 60000);
    if (minutes < 1) return `${Math.round(ms / 1000)} 秒`;
    if (minutes < 60) return `${minutes} 分钟`;
    return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
  };
  const formatTokens = (tokens) => (tokens >= 10000 ? `${(tokens / 10000).toFixed(1)} 万 Tok` : `${tokens || 0} Tok`);

  views.createMissionCard = ({ store, actions, embedded = '' } = {}) => {
    const el = ui.el('div', `solo-card mission-card${embedded === 'board' ? ' mission-card--board' : ''}`);

    // —— 头部：总监徽标 + 标题 + 创建时间 + 状态 + 进入看板 chevron ——
    const head = ui.el('div', 'mission-head');
    const badge = ui.el('span', 'mission-role-badge', '总监');
    const titleEl = ui.el('span', 'mission-title');
    const timeEl = ui.el('span', 'mission-time');
    const statusEl = ui.el('span', 'mission-status solo-badge');
    const openIcon = ui.el('span', 'mission-open');
    openIcon.appendChild(ui.icon(ui.icons.chevronRight, 12));
    head.append(badge, titleEl, timeEl, statusEl, openIcon);
    el.appendChild(head);
    head.addEventListener('click', () => {
      if (embedded === 'board' || !currentMission) return;
      actions.openMissionInBoard(currentMission.id);
    });

    // —— 总监叙述（随澄清/追加指令演化，Markdown 渲染换行）——
    const briefEl = ui.el('div', 'mission-brief md-host');
    el.appendChild(briefEl);

    // —— 阶段主体（澄清向导 / 会议行 / 子任务手风琴）——
    const bodyEl = ui.el('div', 'mission-body');
    el.appendChild(bodyEl);

    // —— 完成/取消尾部（总结、统计、文件、复制/Fork）——
    const footEl = ui.el('div', 'mission-foot');
    el.appendChild(footEl);

    let currentMission = null;
    let renderedBrief = '';
    const questionNodes = new Map(); // questionId → 持久节点
    const subtaskNodes = new Map(); // subtaskId → { root, feed, state }
    const expandedSubs = new Set();

    // 工作细节：优先用当前讨论已同步消息（实时同源），否则走 REST（看板跨讨论详情）
    const refreshSubFeed = (mission, subtaskId, feed) => {
      const local = (store.get().messages[mission.discussionId] || []).filter((message) => {
        const meta = message.meta || {};
        return meta.missionId === mission.id && meta.missionSubtaskId === subtaskId;
      });
      if (local.length) {
        feed.setItems(local);
        return;
      }
      actions.fetchMissionWork(mission.id, subtaskId).then((items) => {
        if (expandedSubs.has(subtaskId)) feed.setItems(items);
      });
    };

    // —— 澄清问答节点（只创建一次，输入草稿与焦点不被 update 冲掉）——
    const buildQuestionNode = (mission, question, index) => {
      const node = ui.el('div', 'clarify-q');
      node.dataset.qid = question.id;
      node.appendChild(ui.el('div', 'clarify-q-title', question.q));
      if (question.hint) node.appendChild(ui.el('div', 'clarify-q-hint', question.hint));

      const optionRow = ui.el('div', 'clarify-options');
      const optionBtns = (question.options || []).map((option) => {
        const btn = ui.el('button', 'clarify-option', option.label);
        btn.type = 'button';
        btn.addEventListener('click', () => {
          if (question.answer) return;
          actions.answerMission(mission.id, question.id, option.reply, 'option').catch(() => {});
        });
        optionRow.appendChild(btn);
        return { btn, option };
      });
      node.appendChild(optionRow);

      // 当前未回答题：自定义回答输入
      const customRow = ui.el('div', 'clarify-custom');
      const input = ui.el('input', 'clarify-input');
      input.placeholder = '自定义回答';
      const sendBtn = ui.createButton({
        label: '发送',
        kind: 'primary',
        onClick: () => {
          const answer = input.value.trim();
          if (!answer) return;
          actions.answerMission(mission.id, question.id, answer, 'custom')
            .then(() => { input.value = ''; })
            .catch(() => {});
        },
      });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') sendBtn.el.click();
      });
      customRow.append(input, sendBtn.el);
      node.appendChild(customRow);

      // 已回答摘要（选项命中时高亮选项，自定义答案显示回答行）
      const answerEl = ui.el('div', 'clarify-answer');
      node.appendChild(answerEl);

      node._update = (latest, isCurrent) => {
        const answered = !!latest.answer;
        node.classList.toggle('clarify-q--answered', answered);
        node.classList.toggle('clarify-q--current', isCurrent);
        customRow.hidden = answered || !isCurrent;
        optionBtns.forEach(({ btn, option }) => {
          const selected = answered && latest.answer === option.reply;
          btn.classList.toggle('clarify-option--selected', !!selected);
          btn.disabled = answered;
        });
        if (answered) {
          answerEl.hidden = false;
          answerEl.textContent = `✓ ${latest.answer}`;
        } else {
          answerEl.hidden = true;
          answerEl.textContent = '';
        }
      };
      return node;
    };

    // —— 子任务手风琴节点（展开区挂载持久 workFeed）——
    const buildSubtaskNode = (mission, subtask) => {
      const root = ui.el('div', 'mission-sub');
      root.dataset.sid = subtask.id;
      const headBtn = ui.el('button', 'mission-sub-head');
      headBtn.type = 'button';
      const badgeEl = ui.el('span', 'mission-sub-badge', subtask.badge || subtask.roleLabel);
      const titleNode = ui.el('span', 'mission-sub-title', subtask.title);
      const stateEl = ui.el('span', `mission-sub-state mission-sub-state--${subtask.status}`, subtaskStatusText[subtask.status] || subtask.status);
      const chevron = ui.el('span', 'mission-sub-chevron');
      chevron.appendChild(ui.icon(ui.icons.chevronRight, 11));
      headBtn.append(badgeEl, titleNode, stateEl, chevron);
      root.appendChild(headBtn);

      const detail = ui.el('div', 'mission-sub-detail');
      detail.hidden = true;
      detail.appendChild(ui.el('p', 'mission-sub-desc', subtask.detail || ''));
      const feedHost = ui.el('div', 'mission-sub-feed');
      const feed = ui.createWorkFeed();
      feedHost.appendChild(feed.el);
      detail.appendChild(feedHost);
      root.appendChild(detail);

      headBtn.addEventListener('click', () => {
        const expanded = !expandedSubs.has(subtask.id);
        if (expanded) expandedSubs.add(subtask.id);
        else expandedSubs.delete(subtask.id);
        root.classList.toggle('mission-sub--expanded', expanded);
        detail.hidden = !expanded;
        if (expanded) refreshSubFeed(mission, subtask.id, feed);
      });

      return {
        root,
        update(latest) {
          stateEl.textContent = subtaskStatusText[latest.status] || latest.status;
          stateEl.className = `mission-sub-state mission-sub-state--${latest.status}`;
          const expanded = expandedSubs.has(latest.id);
          root.classList.toggle('mission-sub--expanded', expanded);
          detail.hidden = !expanded;
          if (expanded) refreshSubFeed(mission, latest.id, feed);
        },
      };
    };

    // —— 会议阶段行：点击复用左列子会议详情 ——
    const renderMeeting = (mission) => {
      const row = ui.el('button', 'mission-meeting-row');
      row.type = 'button';
      const iconWrap = ui.el('span', 'mission-meeting-icon');
      iconWrap.appendChild(ui.icon(ui.icons.users, 12));
      const label = ui.el('span', 'mission-meeting-title', `需求确认会议 · ${mission.meetingStatus === 'ended' ? '已形成会议文档' : '进行中'}`);
      const stateText = ui.el('span', `mission-meeting-state mission-meeting-state--${mission.meetingStatus || 'open'}`,
        mission.meetingStatus === 'ended' ? '会议已结束' : '会议中');
      const chevron = ui.el('span', 'mission-meeting-chevron');
      chevron.appendChild(ui.icon(ui.icons.chevronRight, 11));
      row.append(iconWrap, label, stateText, chevron);
      if (mission.meetingId) {
        row.addEventListener('click', () => actions.openSubmeeting(mission.meetingId));
      }
      // 会议结论摘要（来自已同步的 submeeting 实体）
      const sub = (store.get().submeetings[mission.discussionId] || []).find((item) => item.id === mission.meetingId);
      if (sub && sub.conclusion) {
        const conclusion = ui.el('div', 'mission-meeting-conclusion md-host');
        conclusion.appendChild(ui.markdown.render(sub.conclusion));
        const wrap = ui.el('div', 'mission-meeting-wrap');
        wrap.append(row, conclusion);
        return wrap;
      }
      return row;
    };

    // —— 完成尾部：总结 + 统计 + 文件清单 + 复制/Fork ——
    const renderFoot = (mission) => {
      footEl.innerHTML = '';
      if (mission.status !== 'completed' && mission.status !== 'cancelled') {
        // 活跃态给一个低调的取消入口
        const activeBar = ui.el('div', 'mission-active-bar');
        const cancelBtn = ui.el('button', 'mission-cancel-btn', '取消任务');
        cancelBtn.type = 'button';
        cancelBtn.addEventListener('click', () => actions.cancelMission(mission.id).catch(() => {}));
        activeBar.appendChild(cancelBtn);
        footEl.appendChild(activeBar);
        return;
      }
      if (mission.status === 'cancelled') {
        footEl.appendChild(ui.el('div', 'mission-cancelled-tip', '任务已取消，可在看板筛选“已取消”中查看，或 Fork 后重新开始。'));
      }
      if (mission.summary) {
        const doneHead = ui.el('div', 'mission-done-head', '任务已结束');
        const summary = ui.el('div', 'mission-summary md-host');
        summary.appendChild(ui.markdown.render(mission.summary));
        footEl.append(doneHead, summary);
      }
      const stats = mission.stats || {};
      if (mission.status === 'completed') {
        const statsRow = ui.el('div', 'mission-stats');
        statsRow.append(
          ui.el('span', 'mission-stat-files', `${stats.fileCount || (mission.files || []).length} 个文件`),
          ui.el('span', 'mission-stat-add', `+${stats.additions || 0}`),
          ui.el('span', 'mission-stat-del', `-${stats.deletions || 0}`),
          ui.el('span', 'mission-stat-duration', `耗时 ${formatDuration(stats.durationMs)}`),
          ui.el('span', 'mission-stat-tokens', `消耗 ${formatTokens(stats.tokens)}`)
        );
        footEl.appendChild(statsRow);

        if ((mission.files || []).length) {
          const fileList = ui.el('div', 'mission-filelist');
          mission.files.forEach((file) => {
            const row = ui.el('button', 'mission-file-row');
            row.type = 'button';
            const icon = ui.el('span', 'mission-file-icon');
            icon.appendChild(ui.fileIconFor(file.name, 13));
            const name = ui.el('span', 'mission-file-name', file.name);
            const pathText = ui.el('span', 'mission-file-path', file.path);
            const add = ui.el('span', 'mission-file-add', `+${file.additions || 0}`);
            row.append(icon, name, pathText, add);
            row.addEventListener('click', () => {
              const right = window.soloStores.rightStore;
              if (right && file.path) right.actions.openFile(file.path, file.name);
              actions.setRightMainView('editor');
            });
            fileList.appendChild(row);
          });
          footEl.appendChild(fileList);
        }

        const actionsRow = ui.el('div', 'mission-done-actions');
        const copyBtn = ui.createButton({
          label: '复制总结',
          iconName: 'copy',
          onClick: () => {
            const text = mission.summary || '';
            if (window.soloBridge && window.soloBridge.clipboardWrite) window.soloBridge.clipboardWrite(text);
            else if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {});
            copyBtn.setLabel('已复制');
            setTimeout(() => copyBtn.setLabel('复制总结'), 1400);
          },
        });
        const forkBtn = ui.createButton({ label: 'Fork 新卡片', iconName: 'git', onClick: () => actions.forkMission(mission.id).catch(() => {}) });
        const endMeta = ui.el('span', 'mission-end-meta',
          `${formatTime(mission.finishedAt)} 结束 | 耗时 ${formatDuration(stats.durationMs)} | 消耗 ${formatTokens(stats.tokens)}`);
        actionsRow.append(copyBtn.el, forkBtn.el, endMeta);
        footEl.appendChild(actionsRow);
      }
    };

    // —— 主更新：头部/叙述增量，阶段主体按类型重建（节点 Map 保状态）——
    const update = (mission) => {
      if (!mission) return;
      currentMission = mission;
      el.dataset.missionId = mission.id;
      el.dataset.status = mission.status;
      titleEl.textContent = mission.title;
      timeEl.textContent = `${formatTime(mission.createdAt)} 创建`;
      const meta = statusMeta[mission.status] || statusMeta.clarifying;
      statusEl.textContent = meta.text;
      statusEl.className = `mission-status solo-badge solo-badge--${meta.kind} mission-status--${mission.status}`;

      if (renderedBrief !== mission.brief) {
        renderedBrief = mission.brief;
        briefEl.innerHTML = '';
        briefEl.appendChild(ui.markdown.render(mission.brief || ''));
      }

      // 阶段主体：结构随阶段切换；同阶段内 question/subtask 节点复用
      const phaseSignature = mission.status === 'clarifying'
        ? `clarify:${mission.clarify.questions.length}`
        : mission.status === 'meeting'
          ? `meeting:${mission.meetingId}:${mission.meetingStatus}`
          : `run:${mission.subtasks.length}`;
      if (bodyEl.dataset.phase !== phaseSignature.split(':')[0]) {
        bodyEl.innerHTML = '';
        questionNodes.clear();
        subtaskNodes.clear();
        bodyEl.dataset.phase = phaseSignature.split(':')[0];
      }

      if (mission.status === 'clarifying') {
        let listEl = bodyEl.querySelector('.clarify-list');
        let hintEl = bodyEl.querySelector('.clarify-hint');
        if (!hintEl) {
          hintEl = ui.el('div', 'clarify-hint');
          hintEl.append(
            ui.el('span', 'clarify-hint-line'),
            ui.el('span', 'clarify-hint-text', 'AI 提问阶段，可以快速选择让 AI 一步步提问，也可在底部输入框更详细地描述'),
            ui.el('span', 'clarify-hint-line')
          );
          bodyEl.appendChild(hintEl);
        }
        if (!listEl) {
          listEl = ui.el('div', 'clarify-list');
          bodyEl.appendChild(listEl);
        }
        mission.clarify.questions.forEach((question, index) => {
          let node = questionNodes.get(question.id);
          if (!node) {
            node = buildQuestionNode(mission, question, index);
            questionNodes.set(question.id, node);
            listEl.appendChild(node);
          }
          node._update(question, index === mission.clarify.index);
        });
      } else if (mission.status === 'meeting') {
        const meetingEl = bodyEl.querySelector('.mission-meeting-wrap, .mission-meeting-row');
        const next = renderMeeting(mission);
        if (meetingEl) meetingEl.replaceWith(next);
        else bodyEl.appendChild(next);
      } else {
        // running / completed / cancelled 都展示子任务执行情况
        let listEl = bodyEl.querySelector('.mission-subtasks');
        if (!listEl) {
          listEl = ui.el('div', 'mission-subtasks');
          bodyEl.appendChild(listEl);
        }
        mission.subtasks.forEach((subtask) => {
          let entry = subtaskNodes.get(subtask.id);
          if (!entry) {
            const rootEntry = buildSubtaskNode(mission, subtask);
            entry = rootEntry;
            subtaskNodes.set(subtask.id, entry);
            listEl.appendChild(entry.root);
          }
          entry.update(subtask);
        });
      }

      renderFoot(mission);
    };

    return { el, update };
  };
})();
