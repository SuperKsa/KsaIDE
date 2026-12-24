<script setup>
// 左侧沟通区（真实数据）：用户指令气泡 + 主卡片（公共 TaskCard）
// 主卡片由后端 mission 视图字段驱动：位于最近一条用户指令下方；后续指令更新卡片并随锚点下移
// 选中文字仍可浮动【添加到对话】插入发送框引用样式
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { openMissionDoc } from '@/lib/openDoc.js';
import TaskCard from '@/components/common/TaskCard.vue';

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

onMounted(() => document.addEventListener('mousedown', onDocMouseDown));
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocMouseDown));
</script>

<template>
  <div class="stream-wrap stream-wrap--showcase" :class="{ 'stream-wrap--empty': !streamItems.length }">
    <div ref="listEl" class="solo-list message-list" @mouseup="onListMouseUp" @wheel.passive="hideFloat">
      <template v-for="item in streamItems" :key="item.key">
        <div
          v-if="item.type === 'message' && item.message.role === 'user'"
          class="solo-card msg-card msg-card--user"
          data-role="user"
        >
          <div class="msg-user">
            <div class="msg-user-bubble msg-body">{{ item.message.content }}</div>
          </div>
        </div>
        <div
          v-else-if="item.type === 'message'"
          class="solo-card msg-card msg-card--agent"
          data-role="agent"
        >
          <div class="msg-agent">
            <div v-if="item.message.speaker" class="msg-agent-speaker">{{ item.message.speaker }}</div>
            <div class="msg-agent-body msg-body">{{ item.message.content }}</div>
          </div>
        </div>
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
          @cancel-followups="appStore.cancelMissionFollowUps($event)"
        />
      </template>
    </div>
    <div class="stream-empty">
      <div class="stream-empty-title">开始你的第一个任务</div>
      <div class="stream-empty-hint">在下方输入需求，产品总监会先理解需求、确认关键问题，再组织岗位并行开发。</div>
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
