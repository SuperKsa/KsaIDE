// 任务页：下发任务、按状态分组（进行中/待操作/已完成）、详情（子步骤进度 + 会话动作）
(function () {
  const M = window.soloMobile;
  const { h, icon, statusBadge, fmtTime, toast } = M;

  const sessionOf = (state, taskId) => (state.overview ? state.overview.sessions.find((item) => item.taskId === taskId) : null);
  const subtasksOf = (state, taskId) => {
    if (!state.overview) return [];
    const sessionIds = state.overview.sessions.filter((item) => item.taskId === taskId).map((item) => item.id);
    return state.overview.subtasks.filter((item) => sessionIds.includes(item.sessionId));
  };

  function progressBar(completed, total) {
    const ratio = total ? Math.round((completed / total) * 100) : 0;
    return h('div', { class: 'progress' },
      h('div', { class: 'progress-track' }, h('div', { class: 'progress-fill', style: `width:${ratio}%` })),
      h('span', { class: 'progress-text', text: `${completed}/${total}` }));
  }

  async function moveSession(ctx, session, action, label) {
    try {
      await M.net.api(`/api/sessions/${session.id}/${action}`, { method: 'POST' });
      toast(`${label}成功`);
      await ctx.refresh();
    } catch (error) {
      toast(`${label}失败：${error.message}`);
    }
  }

  function actionRow(ctx, task) {
    const session = sessionOf(ctx.state, task.id);
    const row = h('div', { class: 'row-actions' });
    const add = (label, action, style) => row.append(h('button', {
      class: `btn${style ? ` ${style}` : ''}`,
      type: 'button',
      onclick: (event) => { event.stopPropagation(); moveSession(ctx, session, action, label); },
    }, label));

    if (!session) return h('div');
    if (task.status === 'pending') add('开始执行', 'start', 'btn--primary');
    if (task.status === 'running') { add('暂停', 'pause'); add('停止', 'stop', 'btn--danger'); }
    if (task.status === 'paused') { add('继续', 'resume', 'btn--primary'); add('停止', 'stop', 'btn--danger'); }
    return row;
  }

  function taskCard(ctx, task) {
    const session = sessionOf(ctx.state, task.id);
    const subtasks = subtasksOf(ctx.state, task.id);
    const done = subtasks.filter((item) => item.status === 'completed').length;
    return h('div', { class: 'card', onclick: () => ctx.navigate(`#/task/${task.id}`) },
      h('div', { class: 'card-head' },
        h('div', { class: 'card-title', text: task.title }),
        statusBadge(task.status)),
      h('div', { class: 'card-meta' },
        h('span', { text: `创建于 ${fmtTime(task.createdAt)}` }),
        session ? h('span', { text: `目标：${session.goal}` }) : null),
      progressBar(done || task.progress.completed, task.progress.total),
      task.status === 'pending' || task.status === 'running' || task.status === 'paused' ? actionRow(ctx, task) : null);
  }

  function composer(ctx) {
    const { state } = ctx;
    const titleInput = h('input', { class: 'input', placeholder: '任务标题，例如：修复登录接口的空指针', value: state.draftTask.title });
    const goalInput = h('textarea', { class: 'textarea', placeholder: '目标与验收要点（可选，默认使用标题作为目标）', value: state.draftTask.goal });
    titleInput.addEventListener('input', () => { state.draftTask.title = titleInput.value; });
    goalInput.addEventListener('input', () => { state.draftTask.goal = goalInput.value; });
    const models = state.overview ? state.overview.models : [];
    const modelSelect = models.length
      ? h('select', { class: 'select' },
        h('option', { value: '', text: '默认模型' }),
        ...models.map((model) => h('option', { value: model.id, text: model.name || model.model || model.id })))
      : null;

    const submit = h('button', {
      class: 'btn btn--primary btn--block',
      type: 'button',
      onclick: async () => {
        const title = titleInput.value.trim();
        if (!title) { toast('请填写任务标题'); return; }
        submit.disabled = true;
        try {
          // core 的 POST /api/tasks 只回任务实体（保持桌面端契约不变）：会话从任务态派生后启动
          const task = await M.net.api('/api/tasks', { method: 'POST', body: { title, goal: goalInput.value.trim() || title } });
          const sessions = await M.net.api('/api/sessions');
          const session = sessions.find((item) => item.taskId === task.id);
          if (session) await M.net.api(`/api/sessions/${session.id}/start`, { method: 'POST' });
          state.draftTask = { title: '', goal: '' };
          titleInput.value = '';
          goalInput.value = '';
          toast('任务已下发到桌面执行');
          await ctx.refresh();
          ctx.navigate(`#/task/${task.id}`);
        } catch (error) {
          toast(`下发失败：${error.message}`);
        } finally {
          submit.disabled = false;
        }
      },
    }, icon('bolt'), '下发任务');

    return h('div', { class: 'card' },
      h('div', { class: 'section-title', style: 'margin-top:0' }, h('span', { text: '下发新任务' })),
      h('div', { class: 'field' }, titleInput),
      h('div', { class: 'field' }, goalInput),
      modelSelect ? h('div', { class: 'field' }, modelSelect) : null,
      submit,
      h('div', { class: 'hint', style: 'margin-top:8px' }, M.net.isNative()
        ? 'APK 内通过 UDP 广播发现桌面，任务在桌面真实执行。'
        : '当前为网页版，任务在提供本页面的桌面执行。'));
  }

  function group(ctx, title, tasks) {
    if (!tasks.length) return null;
    return h('div', {},
      h('div', { class: 'section-title' }, h('span', { text: title }), h('span', { class: 'section-count', text: String(tasks.length) })),
      ...tasks.map((task) => taskCard(ctx, task)));
  }

  M.views.tasks = (ctx) => {
    const screen = h('div', { class: 'screen' });
    screen.append(composer(ctx));
    const tasks = ctx.state.overview ? ctx.state.overview.tasks : [];
    if (!tasks.length) {
      screen.append(h('div', { class: 'empty', text: '还没有任务，在上面下发第一条。' }));
      return { el: screen, onEvent: watch(ctx) };
    }
    const running = tasks.filter((task) => task.status === 'running');
    const pending = tasks.filter((task) => task.status === 'pending' || task.status === 'paused');
    const done = tasks.filter((task) => task.status === 'completed' || task.status === 'stopped' || task.status === 'failed');
    for (const block of [group(ctx, '进行中', running), group(ctx, '待操作', pending), group(ctx, '已完成', done)]) {
      if (block) screen.append(block);
    }
    return { el: screen, onEvent: watch(ctx) };
  };

  // 任务相关事件 → 拉一次聚合快照并重绘（手机端不做增量合并，逻辑更短且不会漂移）
  function watch(ctx) {
    return async (entry) => {
      if (!['taskCreated', 'taskUpdated', 'sessionStateChanged', 'subtaskAdvanced'].includes(entry.event)) return;
      await ctx.refresh();
      ctx.rerender();
    };
  }

  M.views.taskDetail = (ctx, taskId) => {
    const screen = h('div', { class: 'screen' });
    const task = ctx.state.overview ? ctx.state.overview.tasks.find((item) => item.id === taskId) : null;
    if (!task) {
      screen.append(h('div', { class: 'empty', text: '任务不存在或已被移除。' }));
      return { el: screen };
    }
    const session = sessionOf(ctx.state, taskId);
    const subtasks = subtasksOf(ctx.state, taskId);
    const done = subtasks.filter((item) => item.status === 'completed').length;

    screen.append(
      h('div', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', { class: 'card-title', text: task.title }), statusBadge(task.status)),
        h('div', { class: 'card-meta' },
          h('span', { text: `创建于 ${fmtTime(task.createdAt)}` }),
          session ? h('span', { text: `会话 ${session.status}` }) : null),
        progressBar(done, subtasks.length || task.progress.total),
        actionRow(ctx, task)),
      h('div', { class: 'section-title' }, h('span', { text: '子步骤' }), h('span', { class: 'section-count', text: `${done}/${subtasks.length}` })),
      ...subtasks.map((subtask) => h('div', { class: 'card', style: 'padding:10px 14px' },
        h('div', { class: 'card-head' },
          h('div', { class: 'card-title', style: 'font-size:14px;font-weight:500', text: subtask.title }),
          statusBadge(subtask.status === 'completed' ? 'completed' : 'pending')),
        subtask.status !== 'completed'
          ? h('div', { class: 'row-actions' }, h('button', {
            class: 'btn',
            type: 'button',
            onclick: async (event) => {
              event.stopPropagation();
              try {
                await M.net.api(`/api/subtasks/${subtask.id}/advance`, { method: 'POST' });
                toast('子步骤已完成');
                await ctx.refresh();
                ctx.rerender();
              } catch (error) {
                toast(`推进失败：${error.message}`);
              }
            },
          }, icon('check'), '标记完成'))
          : null)),
      addSubtask(ctx, session),
      h('div', { class: 'section-title' }, h('span', { text: '最近事件' })),
      h('div', { class: 'hint' }, ...eventLines(ctx, taskId)));
    return { el: screen, onEvent: watch(ctx) };
  };

  function addSubtask(ctx, session) {
    if (!session) return h('div');
    const input = h('input', { class: 'input', placeholder: '新增子步骤…' });
    const submit = async () => {
      const title = input.value.trim();
      if (!title) return;
      try {
        await M.net.api('/api/subtasks', { method: 'POST', body: { sessionId: session.id, title } });
        input.value = '';
        toast('子步骤已添加');
        await ctx.refresh();
        ctx.rerender();
      } catch (error) {
        toast(`添加失败：${error.message}`);
      }
    };
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') submit(); });
    return h('div', { class: 'field', style: 'margin-top:10px' },
      input,
      h('button', { class: 'btn btn--block', type: 'button', style: 'margin-top:8px', onclick: submit }, icon('plus'), '添加子步骤'));
  }

  function eventLines(ctx, taskId) {
    const events = (ctx.state.overview && ctx.state.overview.events) || [];
    const related = events.filter((entry) => entry.data
      && (entry.data.taskId === taskId || entry.data.id === taskId)).slice(-12).reverse();
    if (!related.length) return ['暂无该任务的事件记录。'];
    return related.map((entry) => `${fmtTime(entry.ts)} · ${entry.event} · ${entry.data.status || entry.data.title || ''}`);
  }
})();
