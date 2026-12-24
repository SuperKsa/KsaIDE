<script setup>
// 大纲面板：展示当前文件的大纲符号（outlineService 真数据），点击行让编辑器跳到对应行并聚焦
import { computed, ref } from 'vue';
import { useRightStore, mediaKind } from '@/stores/rightStore.js';
import SoloIcon from '@/components/common/SoloIcon.vue';

const rightStore = useRightStore();
const collapsed = ref(false);

const iconByKind = {
  function: 'symFunction', method: 'symFunction',
  class: 'symClass', interface: 'symInterface', type: 'symInterface', enum: 'symInterface',
  variable: 'symVariable', const: 'symVariable', property: 'symVariable',
};
const mediaLabels = { image: '图片', video: '视频', audio: '音频' };

const path = computed(() => rightStore.activeFileId);
const fileName = computed(() => (path.value ? path.value.split(/[\\/]/).pop() : ''));
const activeMediaKind = computed(() => (path.value ? mediaKind(path.value) : null));
const loading = computed(() => !activeMediaKind.value && !!path.value && rightStore.outlineLoading);
const emptyText = computed(() => {
  if (!path.value) return '还没有打开的文件';
  if (activeMediaKind.value) return `${mediaLabels[activeMediaKind.value]}文件不提供大纲`;
  if (!rightStore.outline.length) return '当前文件无可提取的符号';
  return '';
});
const showRows = computed(() => !!path.value && !activeMediaKind.value && !loading.value && rightStore.outline.length > 0);
</script>

<template>
  <section class="sidebar-panel" :class="{ 'sidebar-panel--collapsed': collapsed }" data-panel="outline">
    <div class="sidebar-panel-head" @click="collapsed = !collapsed">
      <span class="sidebar-panel-chevron"><SoloIcon :name="collapsed ? 'chevronRight' : 'chevronDown'" :size="10" /></span>
      <span class="sidebar-panel-title">大纲</span>
      <span class="sidebar-panel-file">{{ fileName }}</span>
    </div>
    <div class="sidebar-panel-body">
      <div v-if="!showRows && loading" class="sidebar-empty sidebar-loading">
        <span class="loading-spinner"></span>
        <span>正在分析大纲…</span>
      </div>
      <div v-else-if="!showRows" class="sidebar-empty">{{ emptyText }}</div>
      <template v-else>
        <div
          v-for="item in rightStore.outline"
          :key="`${item.line}:${item.column}:${item.name}`"
          class="outline-row"
          :data-kind="item.kind"
          :data-line="String(item.line)"
          :title="item.doc || item.detail || item.name"
          @click="rightStore.revealLine(item.line, item.column)"
        >
          <SoloIcon :name="iconByKind[item.kind] || 'dot'" :size="12" />
          <span class="outline-name">{{ item.name }}</span>
          <span v-if="item.detail" class="outline-detail">{{ item.detail }}</span>
        </div>
      </template>
    </div>
  </section>
</template>
