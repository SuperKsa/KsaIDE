<script setup>
// 卡片执行详情步骤流：把原沟通区的步骤展示收进卡片/子卡片展开区（固定高度可滚动）
// 结构化步骤：{ kind, title, detail, time }；点击步骤行可展开/收起完整 detail
import { reactive } from 'vue';
import SoloIcon from './SoloIcon.vue';

const props = defineProps({ steps: { type: Array, default: () => [] } });

const iconByKind = {
  think: 'sparkle', search: 'search', read: 'file', edit: 'edit', command: 'terminal',
  verify: 'check', doc: 'doc', meeting: 'users', board: 'board',
};
const expanded = reactive(new Set());

const toggle = (index) => {
  if (expanded.has(index)) expanded.delete(index);
  else expanded.add(index);
};
</script>

<template>
  <div class="task-steps">
    <div class="task-steps-scroll">
      <div class="step-group-body task-steps-list">
        <div
          v-for="(item, index) in props.steps"
          :key="index"
          class="step-row"
          :class="[`step-row--${item.kind || 'think'}`, { 'step-row--expanded': expanded.has(index), 'step-row--error': !!item.isError }]"
          :data-step-kind="item.kind || 'think'"
          :data-expanded="expanded.has(index) ? '1' : '0'"
          :title="`${item.title}（点击展开详情）`"
          @click="toggle(index)"
        >
          <span class="step-icon">
            <SoloIcon :name="iconByKind[item.kind] || 'dot'" :size="12" />
          </span>
          <div class="step-main">
            <div class="step-line">
              <span class="step-title">{{ item.title }}</span>
              <span class="step-detail-summary">{{ item.detail }}</span>
            </div>
            <div class="step-detail">
              <span v-if="item.detail">{{ item.detail }}</span>
              <span v-if="item.time" class="task-step-time">{{ item.time }}</span>
            </div>
          </div>
          <span class="step-status-dot" :class="{ 'step-status-dot--error': !!item.isError }" :title="item.isError ? '执行失败' : '已完成'"></span>
        </div>
      </div>
    </div>
  </div>
</template>
