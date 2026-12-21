// 左列：①讨论标题 TAB 行（真实讨论：新建 / 切换 / 双击·右键重命名 / 拖动换位）
// ②消息活动流 + 子会议卡片 ③子会议详情态（左列内，带返回）④任务状态行+上弹面板 ⑤发送框
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createLeftPane = ({ store, actions, selectors }) => {
    const el = ui.el('section', 'pane pane-left');

    const discussionTabs = ui.createTabRow({
      className: 'discussion-tabs',
      showCreate: true,
      createTitle: '新建讨论',
      onSelect: actions.switchDiscussion,
      onClose: actions.closeDiscussion,
      onCreate: actions.addDiscussion,
      onReorder: actions.reorderDiscussions,
    });

    // 可见讨论（TAB 索引 → 讨论实体），随每次重渲染刷新
    let visibleTabs = [];
    const promptRename = (index) => {
      const discussion = visibleTabs[index];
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
    // 双击 / 右键 → 重命名：事件委托挂在 tabRow 容器上，tab 重渲染不丢监听
    const tabIndexOf = (target) => Array.from(discussionTabs.el.querySelectorAll('.solo-tab')).indexOf(target);
    discussionTabs.el.addEventListener('dblclick', (event) => {
      const tab = event.target.closest('.solo-tab');
      if (tab) promptRename(tabIndexOf(tab));
    });
    discussionTabs.el.addEventListener('contextmenu', (event) => {
      const tab = event.target.closest('.solo-tab');
      if (!tab) return;
      event.preventDefault();
      promptRename(tabIndexOf(tab));
    });

    const stream = views.createDiscussionStream({ store, actions, selectors });
    const detail = views.createSubmeetingDetail({ store, actions, selectors });
    const taskStatusRow = views.createTaskStatusRow({ store, actions, selectors });
    const sendBox = views.createSendBox({ store, actions, selectors });

    el.append(discussionTabs.el, stream.el, detail.el, taskStatusRow.el, sendBox.el);

    store.subscribe((state) => {
      visibleTabs = selectors.visibleDiscussions(state);
      discussionTabs.setTabs(
        visibleTabs.map((discussion) => ({ id: discussion.id, title: discussion.title, closeable: true })),
        state.activeDiscussionId
      );
      // 子会议详情态：消息流让位（详情态自带返回）
      stream.el.classList.toggle('stream-wrap--hidden', !!state.activeSubmeetingId);
    });

    return { el };
  };
})();
