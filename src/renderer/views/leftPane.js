// 左列：①讨论标题 TAB（统一 TAB 组件：新建 / 切换 / 双击重命名 / 右键菜单闭环 / 拖动换位）
// ②消息流 + loading 覆盖 / 无项目空态 ③子会议详情态 ④任务状态行+上弹面板 ⑤发送框
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createLeftPane = ({ store, actions, selectors }) => {
    const el = ui.el('section', 'pane pane-left');

    const discussionTabs = ui.createTabRow({
      direction: 'horizontal',
      className: 'discussion-tabs',
      variant: 'title',
      showCreate: true,
      createIcon: 'plus',
      createTitle: '新建讨论',
      onSelect: (id) => actions.switchDiscussion(id),
      onClose: (id) => actions.closeDiscussion(id),
      onCreate: () => actions.addDiscussion(),
      onReorder: (from, to) => actions.reorderDiscussions(from, to),
      onContextMenu: (tab, event) => {
        const open = selectors.visibleDiscussions(store.get());
        ui.showContextMenu({
          x: event.clientX,
          y: event.clientY,
          items: [
            { label: '关闭当前', disabled: open.length <= 1, onClick: () => actions.closeDiscussion(tab.id) },
            { label: '关闭其他', disabled: open.length <= 1, onClick: () => actions.closeOtherDiscussions(tab.id) },
            { label: '重命名', onClick: () => promptRename(tab.id) },
          ],
        });
      },
      onDoubleClick: (tab) => promptRename(tab.id),
    });

    const promptRename = (id) => {
      const discussion = store.get().discussions.find((item) => item.id === id);
      if (!discussion) return;
      const input = ui.el('input', 'msg-edit-input');
      input.value = discussion.title;
      const modal = ui.createModal({
        title: '重命名讨论',
        content: input,
        actions: [{ label: '确定', kind: 'primary', onClick: () => actions.renameDiscussion(discussion.id, input.value) }],
      });
      modal.open();
      input.select();
    };

    const stream = views.createDiscussionStream({ store, actions, selectors });
    const detail = views.createSubmeetingDetail({ store, actions, selectors });
    const taskStatusRow = views.createTaskStatusRow({ store, actions, selectors });
    const sendBox = views.createSendBox({ store, actions, selectors });

    // 消息流宿主：loading 覆盖层与空态盖在消息流上方（内容区立即有 loading 反馈）
    const streamHost = ui.el('div', 'stream-host');
    const loadingEl = ui.el('div', 'pane-loading');
    loadingEl.append(ui.el('span', 'loading-spinner'), ui.el('span', 'loading-text', '正在加载对话…'));
    const noProjectEl = ui.el('div', 'pane-empty');
    noProjectEl.append(
      ui.el('div', 'pane-empty-title', '未打开项目'),
      ui.el('div', 'pane-empty-hint', '点击标题栏左上角 + 打开文件夹或连接远程主机')
    );
    // 内核等待超时：不再永久转圈，给错误说明与【重试连接】
    const coreTimeoutEl = ui.el('div', 'pane-empty');
    coreTimeoutEl.append(
      ui.el('div', 'pane-empty-title', '内核未就绪'),
      ui.el('div', 'pane-empty-hint', '未收到本机 core 的服务地址（127.0.0.1:7788），对话数据暂不可用。')
    );
    coreTimeoutEl.appendChild(
      ui.createButton({ label: '重试连接', kind: 'primary', onClick: () => actions.retryCore() }).el
    );
    streamHost.append(stream.el, loadingEl, noProjectEl, coreTimeoutEl);

    el.append(discussionTabs.el, streamHost, detail.el, taskStatusRow.el, sendBox.el);

    let prev = {};
    store.subscribe((state) => {
      // 左列宽度：拖拽实时落盘；同步 CSS 变量供标题栏左段等宽跟随
      if (state.leftWidth !== prev.leftWidth) {
        el.style.width = `${state.leftWidth}px`;
        document.documentElement.style.setProperty('--pane-left-width', `${state.leftWidth}px`);
      }
      if (state.discussions !== prev.discussions || state.activeDiscussionId !== prev.activeDiscussionId || state.activeProjectId !== prev.activeProjectId) {
        const visible = selectors.visibleDiscussions(state);
        discussionTabs.setTabs(
          visible.map((discussion) => ({ id: discussion.id, title: discussion.title, closeable: true })),
          state.activeDiscussionId
        );
      }
      if (state.activeSubmeetingId !== prev.activeSubmeetingId) {
        stream.el.classList.toggle('stream-wrap--hidden', !!state.activeSubmeetingId);
      }
      const connecting = state.coreStatus === 'connecting';
      const timedOut = state.coreStatus === 'timeout';
      const noProject = !connecting && !timedOut && !state.activeProjectId;
      noProjectEl.classList.toggle('pane-empty--visible', noProject);
      coreTimeoutEl.classList.toggle('pane-empty--visible', timedOut);
      // 只按显式 loading 标记判断：消息拉取失败时不能因为 messages 里没有该键就永久转圈
      const loading = connecting || (!timedOut && !noProject && (state.discussionsLoading || state.messagesLoading));
      const loadingTextEl = loadingEl.querySelector('.loading-text');
      if (loadingTextEl) loadingTextEl.textContent = connecting ? '正在连接内核…' : '正在加载对话…';
      loadingEl.classList.toggle('pane-loading--visible', !!loading);
      discussionTabs.el.classList.toggle('discussion-tabs--disabled', noProject || connecting || timedOut);
      prev = state;
    });

    return { el };
  };
})();
