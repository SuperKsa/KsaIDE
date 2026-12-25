<script setup>
// 审批确认浮层：手动模式或自动模式 AI 审核需人工拍板时，展示待确认的写文件/命令动作
import { computed } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import SoloButton from './SoloButton.vue';
import SoloIcon from './SoloIcon.vue';

const appStore = useAppStore();
const pending = computed(() => (appStore.approvals || []).filter((item) => item.status === 'pending'));
const kindLabel = (kind) => ({ edit: '文件写入', execute: '命令执行' }[kind] || kind || '工具动作');
const kindIcon = (kind) => (kind === 'execute' ? 'terminal' : 'edit');
</script>

<template>
  <div v-if="pending.length" class="approval-host" data-role="approval-host">
    <div v-for="item in pending" :key="item.id" class="approval-card">
      <div class="approval-head">
        <span class="approval-icon"><SoloIcon :name="kindIcon(item.kind)" :size="12" /></span>
        <span class="approval-title">{{ (item.payload && item.payload.title) || kindLabel(item.kind) }}</span>
        <span class="approval-time">待确认</span>
      </div>
      <div class="approval-body">
        <div class="approval-summary">
          {{ kindLabel(item.kind) }}<template v-if="item.payload && item.payload.summary"> · {{ item.payload.summary }}</template>
        </div>
        <code v-if="item.payload && item.payload.command" class="approval-code">{{ item.payload.command }}</code>
      </div>
      <div class="approval-actions">
        <SoloButton label="拒绝" @click="appStore.decideApproval(item.id, false)" />
        <SoloButton label="允许" kind="primary" @click="appStore.decideApproval(item.id, true)" />
      </div>
    </div>
  </div>
</template>
