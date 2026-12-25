<script setup>
// 任务状态栏（第 8 轮瘦身）：整条 = 任务看板入口
// 左侧显示当前主卡片进度摘要（活跃优先，否则最近一张）；右侧“任务看板 ›”提示
import { computed } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import SoloIcon from '@/components/common/SoloIcon.vue';

const appStore = useAppStore();
const statusText = {
  clarifying: '需求确认中',
  meeting: '会议确认中',
  planning: '待确认安排',
  running: '执行中',
  paused: '已暂停 · 可继续',
  completed: '已完成',
  cancelled: '已取消',
};

// 只跟随当前沟通区的任务，避免空对话里显示其它对话的任务造成错位
const mission = computed(() => appStore.activeMission);
const active = computed(() => !!mission.value && ['clarifying', 'meeting', 'planning', 'running', 'paused'].includes(mission.value.status));
const done = computed(() => !!mission.value && mission.value.status === 'completed');
const total = computed(() => (mission.value ? (mission.value.subtasks || []).length : 0));
const doneCount = computed(() => (mission.value ? (mission.value.subtasks || []).filter((item) => item.status === 'done').length : 0));
const pausedCount = computed(() => (mission.value ? (mission.value.subtasks || []).filter((item) => item.status === 'paused').length : 0));
const labelText = computed(() => {
  if (!mission.value || !total.value) return '';
  return `进度 ${doneCount.value}/${total.value}${pausedCount.value ? ` · 待继续 ${pausedCount.value}` : ''}`;
});
const currentText = computed(() => {
  if (!mission.value) return '当前对话暂无任务 · 点击打开任务看板';
  return `${mission.value.title} · ${statusText[mission.value.status] || mission.value.status}`;
});
const dotClass = computed(() => (mission.value ? `task-entry-dot task-entry-dot--${mission.value.status}` : 'task-entry-dot'));
</script>

<template>
  <button
    type="button"
    class="task-entrybar"
    :class="{ 'task-entrybar--active': active, 'task-entrybar--done': done }"
    @click="appStore.openTaskBoard()"
  >
    <span :class="dotClass"></span>
    <span class="task-entry-left">
      <span v-if="labelText" class="task-entry-label">{{ labelText }}</span>
      <span class="task-entry-current">{{ currentText }}</span>
    </span>
    <span class="task-entry-right">
      <span class="task-entry-board">任务看板</span>
      <span class="task-entry-chevron"><SoloIcon name="chevronRight" :size="11" /></span>
    </span>
  </button>
</template>
