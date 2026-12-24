<script setup>
// 会议 / 子会议卡片（.run-card）：头（图标+标题+状态徽标+折叠+查看详情）+ transit + 结论 + 操作区
// 由父级传入 submeeting 响应式对象，卡片随 prop 原地更新（不重建输入框）
import { computed, nextTick, ref, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import SoloIcon from '@/components/common/SoloIcon.vue';
import SoloButton from '@/components/common/SoloButton.vue';

const props = defineProps({ submeeting: { type: Object, required: true } });
const appStore = useAppStore();

const statusMeta = {
  open: { text: '讨论中', kind: 'ok' },
  paused: { text: '已暂停', kind: 'warn' },
  ended: { text: '已结束', kind: 'info' },
};
const timeText = (ts) => new Date(ts).toTimeString().slice(0, 5);
const speakerName = (entry) => (entry.role === 'user' ? '我' : entry.role === 'director' ? '产品总监' : entry.speaker || 'Agent');

const collapsed = ref(false);
const speakText = ref('');
const transcriptEl = ref(null);

const kind = computed(() => props.submeeting.kind || 'submeeting');
const status = computed(() => (statusMeta[props.submeeting.status] ? props.submeeting.status : 'open'));
const meta = computed(() => statusMeta[status.value]);
const entries = computed(() => props.submeeting.transcript || []);
const last = computed(() => entries.value[entries.value.length - 1] || null);
const ended = computed(() => status.value === 'ended');
const showConclusion = computed(() => ended.value || !!props.submeeting.conclusion);
const paused = computed(() => status.value === 'paused');

const openDetail = () => {
  if (props.submeeting.id) appStore.openSubmeeting(props.submeeting.id);
};

const toggleCollapse = () => {
  collapsed.value = !collapsed.value;
};

const onRootClick = (event) => {
  if (event.target === event.currentTarget || event.target.closest('.run-card-title')) openDetail();
};

const togglePause = () => {
  if (!props.submeeting.id) return;
  if (paused.value) appStore.resumeMeeting(props.submeeting.id);
  else appStore.pauseMeeting(props.submeeting.id);
};

const sendSpeak = () => {
  const content = speakText.value.trim();
  if (!content || ended.value || !props.submeeting.id) return;
  speakText.value = '';
  appStore.speakMeeting(props.submeeting.id, content);
};

watch(
  () => entries.value.length,
  async () => {
    await nextTick();
    if (transcriptEl.value) transcriptEl.value.scrollTop = transcriptEl.value.scrollHeight;
  }
);
</script>

<template>
  <div
    class="solo-card run-card"
    :class="{ 'run-card--collapsed': collapsed }"
    :data-submeeting-id="submeeting.id"
    :data-kind="kind"
    :data-status="status"
    :data-item-id="submeeting.id"
    @click="onRootClick"
  >
    <div class="run-card-head">
      <span class="run-card-icon"><SoloIcon :name="kind === 'meeting' ? 'users' : 'dot'" :size="12" /></span>
      <span class="run-card-title solo-card-title">{{ submeeting.title || '会议' }}</span>
      <span class="run-badge solo-badge" :class="[`run-badge--${status}`, `solo-badge--${meta.kind}`]">{{ meta.text }}</span>
      <button type="button" class="run-card-toggle" :title="collapsed ? '展开卡片' : '收起卡片'" @click.stop="toggleCollapse">
        <SoloIcon :name="collapsed ? 'chevronDown' : 'chevronUp'" :size="10" />
      </button>
      <button type="button" class="run-card-detail" @click.stop="openDetail">查看详情</button>
    </div>
    <div class="run-card-body">
      <div class="run-card-roles">参与：{{ (submeeting.roles || []).join('、') || '—' }}</div>
      <div v-show="entries.length" ref="transcriptEl" class="run-card-transcript">
        <div
          v-for="entry in entries"
          :key="entry.id"
          class="run-utterance"
          :class="{ 'run-utterance--user': entry.role === 'user' }"
          :data-utter-id="entry.id"
          :data-role="entry.role"
        >
          <div class="run-utterance-meta">
            <span class="run-speaker">{{ speakerName(entry) }}</span>
            <span class="run-time">{{ timeText(entry.ts) }}</span>
          </div>
          <div class="run-text">{{ entry.content }}</div>
        </div>
      </div>
      <div v-show="!entries.length" class="run-card-empty">等待发言…</div>
      <div v-show="kind !== 'meeting' && !!last" class="run-tail submeeting-tail">
        <template v-if="last">尾条：{{ speakerName(last) }}：{{ last.content }}</template>
      </div>
      <div v-show="showConclusion" class="run-card-conclusion">
        结论：{{ submeeting.conclusion || '会议已结束' }}
      </div>
    </div>
    <div v-show="!ended" class="run-card-actions">
      <SoloButton
        v-show="kind === 'meeting'"
        class="run-card-action"
        :label="paused ? '恢复讨论' : '暂停讨论'"
        :icon="paused ? 'play' : 'pause'"
        :kind="paused ? 'primary' : 'default'"
        @click="togglePause"
      />
      <div class="run-card-speakbar">
        <textarea
          v-model="speakText"
          class="run-card-input"
          rows="1"
          placeholder="插话…（Enter 发送）"
          :disabled="ended"
          @keydown.enter.exact.prevent="sendSpeak"
        ></textarea>
        <SoloButton class="run-card-send" label="插话" kind="primary" :disabled="ended" @click="sendSpeak" />
      </div>
    </div>
  </div>
</template>
