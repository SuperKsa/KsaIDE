<script setup>
// 统一弹窗宿主：遮罩 + 标题栏 + 动态弹窗内容组件；具体表单由各 Modal 组件实现
import { modalState, closeModal } from '@/services/modal.js';
import SoloIcon from './SoloIcon.vue';
</script>

<template>
  <div v-if="modalState" class="solo-modal-overlay" :class="modalState.className">
    <div class="solo-modal" :class="modalState.panelClass" :style="{ width: `${modalState.width || 420}px` }">
      <div class="solo-modal-header">
        <span class="solo-modal-title">{{ modalState.title }}</span>
        <button type="button" class="solo-modal-close" @click="closeModal">
          <SoloIcon name="close" :size="10" />
        </button>
      </div>
      <component :is="modalState.component" :key="modalState.id" v-bind="modalState.props || {}" @close="closeModal" />
    </div>
  </div>
</template>
