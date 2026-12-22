// 会话页：讨论切换 + 消息流（Markdown）+ 文本/语音输入
(function () {
  const M = window.soloMobile;
  const { h, icon, toast, fmtTime, sheet } = M;

  const roleNames = { user: '我', director: '产品总监', agent: '智能体', system: '系统' };

  function messageNode(message) {
    const mine = message.role === 'user';
    const withdrawn = message.status === 'withdrawn';
    const bubble = h('div', { class: `msg-bubble${withdrawn ? ' msg-bubble--withdrawn' : ''}` });
    if (withdrawn) bubble.textContent = '该消息已撤回';
    else bubble.append(M.md.render(message.content));
    return h('div', { class: `msg${mine ? ' msg--user' : ''}${message.role === 'system' ? ' msg--system' : ''}` },
      h('div', { class: 'msg-head' },
        h('span', { class: 'msg-speaker', text: message.speaker || roleNames[message.role] || message.role }),
        h('span', { text: fmtTime(message.ts) })),
      bubble);
  }

  M.views.chat = (ctx) => {
    const { state } = ctx;
    const overview = state.overview;
    const discussions = overview ? overview.discussions.filter((item) => item.status === 'open') : [];
    const activeId = discussions.some((item) => item.id === state.currentDiscussionId)
      ? state.currentDiscussionId
      : (discussions[0] && discussions[0].id) || '';

    const listNode = h('div', { class: 'messages' });
    const chipRow = h('div', { class: 'chip-row' });
    let loadToken = 0; // 并发加载保护：连发/SSE 同时触发时只有最后一次落 DOM

    const load = async () => {
      const token = (loadToken += 1);
      if (!activeId) {
        M.clear(listNode);
        listNode.append(h('div', { class: 'empty', text: '当前项目还没有会话，点上方「新会话」开始。' }));
        return;
      }
      try {
        const data = await M.net.api(`/api/discussions/${activeId}/messages?limit=60`);
        if (token !== loadToken) return;
        M.clear(listNode);
        if (!data.items.length) {
          listNode.append(h('div', { class: 'empty', text: '还没有消息，直接说需求即可。' }));
        } else {
          data.items.forEach((message) => listNode.append(messageNode(message)));
        }
      } catch (error) {
        if (token !== loadToken) return;
        M.clear(listNode);
        listNode.append(h('div', { class: 'empty', text: `消息加载失败：${error.message}` }));
      }
      listNode.scrollTop = listNode.scrollHeight;
    };

    discussions.forEach((discussion) => {
      chipRow.append(h('button', {
        class: `chip${discussion.id === activeId ? ' chip--active' : ''}`,
        type: 'button',
        text: discussion.title,
        onclick: () => {
          state.currentDiscussionId = discussion.id;
          ctx.rerender();
        },
      }));
    });
    chipRow.append(h('button', {
      class: 'chip',
      type: 'button',
      text: '+ 新会话',
      onclick: () => newDiscussion(ctx),
    }));

    const input = h('textarea', {
      class: 'composer-input',
      rows: 1,
      placeholder: '说需求，/ 用命令，@ 引文件',
    });
    input.addEventListener('input', () => {
      input.style.height = 'auto';
      input.style.height = `${Math.min(input.scrollHeight, 132)}px`;
    });

    const send = async () => {
      const content = input.value.trim();
      if (!content || !activeId) { if (!activeId) toast('请先创建会话'); return; }
      input.value = '';
      input.style.height = 'auto';
      try {
        await M.net.api(`/api/discussions/${activeId}/messages`, { method: 'POST', body: { content } });
        await load();
      } catch (error) {
        toast(`发送失败：${error.message}`);
        input.value = content;
      }
    };

    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        send();
      }
    });

    const micButton = h('button', {
      class: 'composer-btn',
      type: 'button',
      'aria-label': '语音输入',
      onclick: () => {
        M.net.startVoice(
          (text) => { input.value = `${input.value}${text}`; input.dispatchEvent(new Event('input')); },
          (stateName, error) => {
            micButton.classList.toggle('composer-btn--recording', stateName === 'listening');
            if (stateName === 'error') toast(error);
          });
      },
    }, icon('mic'));

    const composer = h('div', { class: 'composer' },
      h('div', { class: 'composer-row' },
        input,
        micButton,
        h('button', { class: 'composer-btn composer-btn--send', type: 'button', 'aria-label': '发送', onclick: send }, icon('send'))));

    load();

    return {
      el: h('div', { class: 'screen screen--chat' }, chipRow, listNode, composer),
      onEvent: (entry) => {
        if (entry.event === 'messageSent' || entry.event === 'messageWithdrawn' || entry.event === 'submeetingUpdated') load();
      },
    };
  };

  function newDiscussion(ctx) {
    const input = h('input', { class: 'input', placeholder: '会话标题' });
    const panel = sheet('新会话', h('div', {},
      h('div', { class: 'field' }, input),
      h('button', {
        class: 'btn btn--primary btn--block',
        type: 'button',
        onclick: async () => {
          const title = input.value.trim() || `移动端会话 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
          try {
            const created = await M.net.api('/api/discussions', {
              method: 'POST',
              body: { title, projectId: ctx.state.overview && ctx.state.overview.projects.activeId },
            });
            ctx.state.currentDiscussionId = created.id;
            panel.close();
            await ctx.refresh();
            ctx.rerender();
          } catch (error) {
            toast(`创建失败：${error.message}`);
          }
        },
      }, '创建')));
    setTimeout(() => input.focus(), 50);
  }
})();
