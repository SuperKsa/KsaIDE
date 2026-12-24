<script setup>
// 左列：①讨论标题 TAB（统一 TAB 组件：新建/切换/双击重命名/右键菜单/拖动换位）
// ②消息流 + loading 覆盖 / 无项目空态 ③子会议详情态 ④任务状态栏 ⑤发送框
import { computed, watchEffect } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { showContextMenu } from '@/services/contextMenu.js';
import { openModal } from '@/services/modal.js';
import SoloTabRow from '@/components/common/SoloTabRow.vue';
import SoloButton from '@/components/common/SoloButton.vue';
import PromptModal from '@/components/modals/PromptModal.vue';
import DiscussionStream from './DiscussionStream.vue';
import SubmeetingDetail from './SubmeetingDetail.vue';
import TaskStatusBar from './TaskStatusBar.vue';
import SendBox from './SendBox.vue';

const appStore = useAppStore();

const discussionTabs = computed(() => appStore.visibleDiscussions.map((discussion) => ({
  id: discussion.id,
  title: discussion.title,
  closeable: true,
})));

const connecting = computed(() => appStore.coreStatus === 'connecting');
const timedOut = computed(() => appStore.coreStatus === 'timeout');
const noProject = computed(() => !connecting.value && !timedOut.value && !appStore.activeProjectId);
const loading = computed(() => connecting.value
  || (!timedOut.value && !noProject.value && (appStore.discussionsLoading || appStore.messagesLoading)));
const loadingText = computed(() => (connecting.value ? '正在连接内核…' : '正在加载对话…'));
const tabsDisabled = computed(() => noProject.value || connecting.value || timedOut.value);
const discussionTabsClass = computed(() => `discussion-tabs${tabsDisabled.value ? ' discussion-tabs--disabled' : ''}`);

const promptRename = (id) => {
  const discussion = appStore.discussions.find((item) => item.id === id);
  if (!discussion) return;
  openModal({
    title: '重命名讨论',
    component: PromptModal,
    props: {
      initial: discussion.title,
      confirmLabel: '确定',
      onSubmit: (value) => appStore.renameDiscussion(discussion.id, value),
    },
  });
};

const onContext = (tab, event) => {
  const open = appStore.visibleDiscussions;
  showContextMenu({
    x: event.clientX,
    y: event.clientY,
    items: [
      { label: '关闭当前', disabled: open.length <= 1, onClick: () => appStore.closeDiscussion(tab.id) },
      { label: '关闭其他', disabled: open.length <= 1, onClick: () => appStore.closeOtherDiscussions(tab.id) },
      { label: '重命名', onClick: () => promptRename(tab.id) },
    ],
  });
};

// 左列宽度：拖拽实时落盘；同步 CSS 变量供标题栏左段等宽跟随
watchEffect(() => {
  document.documentElement.style.setProperty('--pane-left-width', `${appStore.leftWidth}px`);
});
</script>

<template>
  <section class="pane pane-left" :style="{ width: `${appStore.leftWidth}px` }">
    <SoloTabRow
      direction="horizontal"
      :class-name="discussionTabsClass"
      variant="title"
      :tabs="discussionTabs"
      :active-id="appStore.activeDiscussionId"
      :show-create="true"
      create-icon="plus"
      create-title="新建讨论"
      @select="appStore.switchDiscussion"
      @close="appStore.closeDiscussion"
      @create="appStore.addDiscussion()"
      @reorder="(from, to) => appStore.reorderDiscussions(from, to)"
      @contextmenu="onContext"
      @doubleclick="(tab) => promptRename(tab.id)"
    />
    <div class="stream-host">
      <DiscussionStream :class="{ 'stream-wrap--hidden': !!appStore.activeSubmeetingId }" />
      <div class="pane-loading" :class="{ 'pane-loading--visible': loading }">
        <span class="loading-spinner"></span>
        <span class="loading-text">{{ loadingText }}</span>
      </div>
      <div class="pane-empty" :class="{ 'pane-empty--visible': noProject }">
        <div class="pane-empty-title">未打开项目</div>
        <div class="pane-empty-hint">点击标题栏左上角 + 打开文件夹或连接远程主机</div>
      </div>
      <div class="pane-empty" :class="{ 'pane-empty--visible': timedOut }">
        <div class="pane-empty-title">内核未就绪</div>
        <div class="pane-empty-hint">未收到本机 core 的服务地址（127.0.0.1:7788），对话数据暂不可用。</div>
        <SoloButton label="重试连接" kind="primary" @click="appStore.retryCore()" />
      </div>
    </div>
    <SubmeetingDetail />
    <TaskStatusBar />
    <SendBox />
  </section>
</template>
