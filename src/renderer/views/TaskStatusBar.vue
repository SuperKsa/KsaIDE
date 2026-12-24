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
  running: '工作中',
  paused: '已暂停 · 可继续',
  completed: '已完成',
  cancelled: '已取消',
};

const mission = computed(() => appStore.currentMission);
const active = computed(() => !!mission.value && ['clarifying', 'meeting', 'running', 'paused'].includes(mission.value.status));
const done = computed(() => !!mission.value && mission.value.status === 'completed');
const total = computed(() => (mission.value ? (mission.value.subtasks || []).length : 0));
const doneCount = computed(() => (mission.value ? (mission.value.subtasks || []).filter((item) => item.status === 'done').length : 0));
const pausedCount = computed(() => (mission.value ? (mission.value.subtasks || []).filter((item) => item.status === 'paused').length : 0));
const labelText = computed(() => {
  if (!mission.value) return '任务 0/0';
  if (!total.value) return '需求澄清';
  return `任务 ${doneCount.value}/${total.value}${pausedCount.value ? ` · 待继续 ${pausedCount.value}` : ''}`;
});
const currentText = computed(() => {
  if (!mission.value) return '暂无进行中的任务 · 点击打开任务看板';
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
      <span class="task-entry-label">{{ labelText }}</span>
      <span class="task-entry-current">{{ currentText }}</span>
    </span>
    <span class="task-entry-right">
      <span class="task-entry-board">任务看板</span>
      <span class="task-entry-chevron"><SoloIcon name="chevronRight" :size="11" /></span>
    </span>
  </button>
</template>
