// 左列：①讨论标题 TAB 行 ②消息活动流列表 ③任务状态行+上弹面板 ④发送框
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

    const messageList = ui.createList({
      className: 'message-list',
      onToggle: actions.toggleMessage,
      onSelect: actions.selectMessage,
    });

    const taskStatusRow = views.createTaskStatusRow({ store, actions, selectors });
    const sendBox = views.createSendBox({ store, actions, selectors });

    el.append(discussionTabs.el, messageList.el, taskStatusRow.el, sendBox.el);

    store.subscribe((state) => {
      const project = state.projects.find((item) => item.id === state.activeProjectId);
      discussionTabs.setTabs(
        project.discussions.map((discussion) => ({ id: discussion.id, title: discussion.title, closeable: true })),
        state.activeDiscussionId
      );

      messageList.setItems(
        project.messages[state.activeDiscussionId].map((message) => ({
          id: message.id,
          title: message.title,
          badge: message.badge,
          metaText: message.meta,
          collapsed: state.collapsedMessageIds.includes(message.id),
          selected: state.selectedMessageId === message.id,
          body: () => {
            // 按消息种类给内容块挂类，样式层据此区分动作行/内容块（§6.1 活动流）
            const bodyEl = ui.el('div', `msg-body msg-body--${message.kind}`);
            // 子会议卡片正文展示结论，其余（用户/agent/活动）展示内容
            bodyEl.textContent = message.kind === 'submeeting' ? `结论：${message.conclusion}` : message.content;
            return bodyEl;
          },
        }))
      );
    });

    return { el };
  };
})();
