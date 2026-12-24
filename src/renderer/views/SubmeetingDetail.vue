<script setup>
// 子会议详情态（左列内预览区，带返回）：讨论过程全程可见 + 插话框 + 收敛
import { computed, nextTick, ref, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { openModal } from '@/services/modal.js';
import SoloButton from '@/components/common/SoloButton.vue';
import PromptModal from '@/components/modals/PromptModal.vue';

const appStore = useAppStore();
const transcriptEl = ref(null);
const inputEl = ref(null);

const statusMeta = {
  open: { text: '进行中', kind: 'info' },
  paused: { text: '已暂停', kind: 'warn' },
  ended: { text: '已结束', kind: 'ok' },
};
const timeText = (ts) => new Date(ts).toTimeString().slice(0, 5);
const roleLabel = (entry) => (entry.role === 'user' ? '我' : entry.role === 'director' ? '产品总监' : entry.speaker || 'Agent');
const roleBadge = (entry) => {
  if (entry.role === 'director') return { text: '总监', kind: 'ok' };
  if (entry.role === 'agent') return { text: entry.speaker || 'agent', kind: 'info' };
  return null;
};

const submeeting = computed(() => appStore.activeSubmeeting);
const ended = computed(() => !!submeeting.value && submeeting.value.status === 'ended');
const meta = computed(() => (submeeting.value && statusMeta[submeeting.value.status]) || statusMeta.open);
const titleText = computed(() => (submeeting.value ? `${submeeting.value.kind === 'meeting' ? '会议' : '子会议'}：${submeeting.value.title}` : ''));
const entries = computed(() => (submeeting.value ? submeeting.value.transcript || [] : []));
const inputPlaceholder = computed(() => (ended.value ? '子会议已结束' : '插话…（Enter 发送，Shift+Enter 换行）'));

const speak = () => {
  if (!inputEl.value || ended.value) return;
  const value = inputEl.value.value;
  if (!value.trim()) return;
  appStore.speakSubmeeting(value);
  inputEl.value.value = '';
};

const openConclude = () => {
  if (ended.value) return;
  openModal({
    title: '子会议收敛',
    component: PromptModal,
    props: {
      multiline: true,
      rows: 4,
      placeholder: '收敛结论…',
      inputClass: 'msg-edit-input',
      confirmLabel: '收敛',
      onSubmit: (value) => appStore.concludeSubmeeting(value),
    },
  });
};

// 过程追加时停在最新一条
watch(
  () => [submeeting.value && submeeting.value.id, entries.value.length],
  async () => {
    await nextTick();
    if (transcriptEl.value) transcriptEl.value.scrollTop = transcriptEl.value.scrollHeight;
  }
);
</script>

<template>
  <div class="discussion-detail" :class="{ 'discussion-detail--visible': !!submeeting }">
    <div class="detail-header">
      <SoloButton label="返回" title="返回消息流" @click="appStore.closeSubmeeting()" />
      <span class="detail-title">{{ titleText }}</span>
      <span class="solo-badge" :class="`solo-badge--${meta.kind}`">{{ meta.text }}</span>
      <SoloButton label="收敛" title="产出结论并结束子会议" :disabled="ended" @click="openConclude" />
    </div>
    <div ref="transcriptEl" class="detail-transcript">
      <div v-if="!entries.length" class="detail-empty">暂无讨论过程，插话开始</div>
      <div v-for="entry in entries" :key="entry.id" class="detail-line">
        <div class="detail-line-head">
          <span class="detail-line-role">{{ roleLabel(entry) }}</span>
          <span v-if="roleBadge(entry)" class="solo-badge" :class="`solo-badge--${roleBadge(entry).kind}`">{{ roleBadge(entry).text }}</span>
          <span class="detail-line-time">{{ timeText(entry.ts) }}</span>
        </div>
        <div class="detail-line-body">{{ entry.content }}</div>
      </div>
    </div>
    <div class="detail-footer">
      <textarea
        ref="inputEl"
        class="detail-input"
        rows="2"
        :placeholder="inputPlaceholder"
        :disabled="ended"
        @keydown.enter.exact.prevent="speak"
      ></textarea>
      <SoloButton label="插话" kind="primary" :disabled="ended" @click="speak" />
    </div>
  </div>
</template>
