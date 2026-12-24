<script setup>
// 时间线面板：展示当前文件的快照列表（新→旧），点击行切到该快照内容（仅替换编辑器模型，不落盘）
import { computed, ref } from 'vue';
import { useRightStore, mediaKind } from '@/stores/rightStore.js';
import SoloIcon from '@/components/common/SoloIcon.vue';

const rightStore = useRightStore();
const collapsed = ref(false);

const sourceLabels = { ai: 'AI 修改', user: '用户保存' };
const mediaLabels = { image: '图片', video: '视频', audio: '音频' };
const formatTime = (ts) =>
  new Date(ts).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
const formatSize = (bytes) => (bytes >= 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${bytes}B`);

const path = computed(() => rightStore.activeFileId);
const fileName = computed(() => (path.value ? path.value.split(/[\\/]/).pop() : ''));
const activeMediaKind = computed(() => (path.value ? mediaKind(path.value) : null));
const emptyText = computed(() => {
  if (!path.value) return '还没有打开的文件';
  if (activeMediaKind.value) return `${mediaLabels[activeMediaKind.value]}文件不记录保存点`;
  if (!rightStore.timeline.length) return '还没有保存点';
  return '';
});
const showRows = computed(() => !!path.value && !activeMediaKind.value && rightStore.timeline.length > 0);
</script>

<template>
  <section class="sidebar-panel" :class="{ 'sidebar-panel--collapsed': collapsed }" data-panel="timeline">
    <div class="sidebar-panel-head" @click="collapsed = !collapsed">
      <span class="sidebar-panel-chevron"><SoloIcon :name="collapsed ? 'chevronRight' : 'chevronDown'" :size="10" /></span>
      <span class="sidebar-panel-title">时间线</span>
      <span class="sidebar-panel-file">{{ fileName }}</span>
    </div>
    <div class="sidebar-panel-body">
      <div v-if="!showRows" class="sidebar-empty">{{ emptyText }}</div>
      <template v-else>
        <div
          v-for="item in rightStore.timeline"
          :key="item.id"
          class="timeline-row"
          :class="{ 'timeline-row--active': item.id === rightStore.previewSnapshotId }"
          :data-snapshot-id="item.id"
          :data-source="item.source"
          :title="item.preview || ''"
          @click="rightStore.previewSnapshot(item.id)"
        >
          <span class="timeline-time">{{ formatTime(item.ts) }}</span>
          <span class="timeline-badge" :class="`timeline-badge--${item.source}`">{{ sourceLabels[item.source] || '用户保存' }}</span>
          <span class="timeline-size">{{ formatSize(item.size) }}</span>
        </div>
      </template>
    </div>
  </section>
</template>
