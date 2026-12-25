<script setup>
// 左侧沟通区（真实数据）：用户指令气泡 + 主卡片（公共 TaskCard）
// 主卡片由后端 mission 视图字段驱动：位于最近一条用户指令下方；后续指令更新卡片并随锚点下移
// 选中文字仍可浮动【添加到对话】插入发送框引用样式
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { openMissionDoc } from '@/lib/openDoc.js';
import TaskCard from '@/components/common/TaskCard.vue';
import ChatMessage from '@/components/common/ChatMessage.vue';

const appStore = useAppStore();

const listEl = ref(null);
const floatEl = ref(null);
const float = reactive({ visible: false, left: 0, top: 0, text: '' });

// 主卡片归属到最近一条用户指令：anchorTs 之前的最后一条可见用户消息
const visibleMessages = computed(() => {
  const rows = appStore.currentMessages || [];
  return rows
    .filter((message) => message.status !== 'withdrawn')
    .filter((message) => !(message.meta && (message.meta.missionAnswer || message.meta.missionId)))
    .sort((a, b) => a.ts - b.ts);
});

const streamItems = computed(() => {
  const messages = visibleMessages.value;
  const userIndexes = [];
  messages.forEach((message, index) => { if (message.role === 'user') userIndexes.push(index); });
  const missionsByUser = new Map();
  const orphan = [];
  // 主卡片严格按当前讨论隔离：新建/切换讨论后不得残留其它会话的卡片（任务看板仍展示项目下全部卡片）
  const missions = (appStore.missions || [])
    .filter((mission) => !!appStore.activeDiscussionId && mission.discussionId === appStore.activeDiscussionId)
    .slice()
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  missions.forEach((mission) => {
    const anchor = mission.anchorTs || mission.createdAt || 0;
    let target = -1;
    userIndexes.forEach((index) => {
      if ((messages[index].ts || 0) <= anchor) target = index;
    });
    if (target < 0 && userIndexes.length) target = userIndexes[0];
    if (target >= 0) {
      const list = missionsByUser.get(target) || [];
      list.push(mission);
      missionsByUser.set(target, list);
    } else {
      orphan.push(mission);
    }
  });
  const items = [];
  messages.forEach((message, index) => {
    items.push({ type: 'message', message, key: message.id });
    (missionsByUser.get(index) || []).forEach((mission) => items.push({ type: 'mission', mission, key: `mission-${mission.id}` }));
  });
  orphan.forEach((mission) => items.push({ type: 'mission', mission, key: `mission-${mission.id}` }));
  return items;
});

// —— 消息流滚动：默认跟随最新内容；用户上翻阅读历史后不打断，发送新消息时回到底部 ——
const stickToBottom = ref(true);
const nearBottom = () => {
  const el = listEl.value;
  return !el || (el.scrollHeight - el.scrollTop - el.clientHeight) < 90;
};
const scrollToBottom = (smooth = false) => {
  const el = listEl.value;
  if (!el) return;
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
};
const onListScroll = () => { stickToBottom.value = nearBottom(); };
watch(() => appStore.activeDiscussionId, async () => {
  stickToBottom.value = true;
  await nextTick();
  scrollToBottom();
});
// 主沟通区 AI 流式气泡（triage 等待 / 重试时的气泡；重试消息本身由 messageStream 绑定到原消息）
const chatStreams = computed(() => Object.values(appStore.streams)
  .filter((stream) => stream.scope === 'chat' && stream.targetId === appStore.activeDiscussionId)
  .filter((stream) => !(stream.retrying && stream.messageId))
  .sort((a, b) => (a.ts || 0) - (b.ts || 0)));
const streamSignature = computed(() => chatStreams.value.map((stream) => `${stream.streamId}:${(stream.text || '').length}:${(stream.reasoning || '').length}:${stream.active}`).join('|'));
const messageStream = (message) => {
  if (!message || !message.id) return null;
  return Object.values(appStore.streams)
    .find((stream) => stream.scope === 'chat' && stream.targetId === appStore.activeDiscussionId && stream.messageId === message.id) || null;
};
const quoteMessage = (message) => {
  if (!message || !message.content) return;
  appStore.addToComposer('quote', { text: message.content, source: message.role === 'user' ? '用户' : (message.speaker || '产品总监') });
};
const retryMessage = (message) => {
  if (!message || !message.id) return;
  appStore.retryMessage(message.id).catch(() => {});
};
watch(() => [visibleMessages.value.length, streamItems.value.length, chatStreams.value.length, streamSignature.value], async (next, prev) => {
  const added = !prev || next[0] > prev[0] || next[1] > prev[1] || next[2] > prev[2] || next[3] !== prev[3];
  if (!added) return;
  const lastMessage = visibleMessages.value[visibleMessages.value.length - 1];
  if (lastMessage && lastMessage.role === 'user') stickToBottom.value = true;
  if (!stickToBottom.value) return;
  await nextTick();
  scrollToBottom();
});
watch(() => (appStore.activeMission ? appStore.activeMission.updatedAt : 0), async () => {
  if (!stickToBottom.value) return;
  await nextTick();
  scrollToBottom();
});

const openBoardDetail = (missionId) => appStore.openMissionInBoard(missionId);
const openSubtaskDetail = ({ rootId, subtask }) => appStore.openMissionInBoard(rootId, subtask.id);
const answerMission = (mission, payload) => {
  appStore.answerMission(mission.id, payload.questionId, payload.answer, payload.source).catch(() => {});
};

// —— 选中文字浮动【添加到对话】 ——
const hideFloat = () => {
  float.visible = false;
  float.text = '';
};
const showFloatForSelection = async () => {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) { hideFloat(); return; }
  const text = selection.toString();
  if (!text.trim()) { hideFloat(); return; }
  const range = selection.getRangeAt(0);
  const anchor = range.commonAncestorContainer;
  const anchorEl = anchor.nodeType === 1 ? anchor : anchor.parentElement;
  if (!anchorEl || !listEl.value || !listEl.value.contains(anchorEl)) { hideFloat(); return; }
  const rect = range.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) { hideFloat(); return; }
  float.text = text;
  float.visible = true;
  await nextTick();
  const node = floatEl.value;
  if (!node) return;
  const floatRect = node.getBoundingClientRect();
  let left = rect.left + rect.width / 2 - floatRect.width / 2;
  left = Math.max(6, Math.min(left, window.innerWidth - floatRect.width - 6));
  let top = rect.bottom + 6;
  if (top + floatRect.height > window.innerHeight - 6) top = Math.max(6, rect.top - floatRect.height - 6);
  float.left = left;
  float.top = top;
};
const onListMouseUp = () => setTimeout(showFloatForSelection, 0);
const onDocMouseDown = (event) => {
  if (floatEl.value && floatEl.value.contains(event.target)) return;
  if (float.visible) hideFloat();
};
const applyFloat = () => {
  if (float.text.trim()) appStore.addToComposer('quote', { text: float.text, source: '对话' });
  hideFloat();
  const selection = window.getSelection();
  if (selection) selection.removeAllRanges();
};

onMounted(() => {
  document.addEventListener('mousedown', onDocMouseDown);
  nextTick(() => { stickToBottom.value = true; scrollToBottom(); });
});
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocMouseDown));
</script>

<template>
  <div class="stream-wrap stream-wrap--showcase" :class="{ 'stream-wrap--empty': !streamItems.length }">
    <div ref="listEl" class="solo-list message-list" @mouseup="onListMouseUp" @wheel.passive="hideFloat" @scroll.passive="onListScroll">
      <template v-for="item in streamItems" :key="item.key">
        <ChatMessage
          v-if="item.type === 'message' && item.message.role === 'user'"
          :message="item.message"
          :show-speaker="false"
          :actions="['copy', 'quote']"
          @quote="quoteMessage"
        />
        <ChatMessage
          v-else-if="item.type === 'message'"
          :message="item.message"
          :show-speaker="false"
          :actions="['copy', 'quote', 'retry']"
          :streaming="messageStream(item.message)"
          @quote="quoteMessage"
          @retry="retryMessage"
        />
        <TaskCard
          v-else
          :card="item.mission"
          level="main"
          :interactive="item.mission.status === 'clarifying'"
          @open-detail="openBoardDetail"
          @open-subtask="openSubtaskDetail"
          @open-doc="openMissionDoc($event)"
          @open-meeting="appStore.openMissionMeeting($event)"
          @answer="answerMission(item.mission, $event)"
          @fork="appStore.forkMission($event)"
          @resume="appStore.resumeMission($event)"
        />
      </template>
      <ChatMessage
        v-for="stream in chatStreams"
        :key="stream.streamId"
        :message="{ id: stream.streamId, role: 'agent', speaker: '产品总监', content: '', ts: stream.ts }"
        :show-speaker="false"
        :actions="[]"
        :streaming="stream"
      />
    </div>
    <div class="stream-empty">
      <div class="stream-empty-title">和产品总监聊聊你想做的事</div>
      <div class="stream-empty-hint">直接说出需求，或先随便聊聊；需要动手时总监会先与你确认方案。</div>
    </div>

    <Teleport to="body">
      <div
        v-if="float.visible"
        ref="floatEl"
        class="selection-float"
        :style="{ left: `${float.left}px`, top: `${float.top}px` }"
      >
        <button type="button" class="selection-float-btn" @mousedown.prevent @click="applyFloat">添加到对话</button>
      </div>
    </Teleport>
  </div>
</template>
