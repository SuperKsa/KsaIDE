<script setup>
// 公共聊天消息组件：主沟通区 / 子沟通区（任务详情）/ 会议共用
// 消息按方向排列：岗位名 3px 圆角浅色胶囊在气泡内、时间与操作按钮跟随气泡方向排在下一行；
// 用户消息绿底白字，AI 消息浅底 Markdown；流式阶段从思考内容提取标题作为提示，不显示“xxx正在思考/发言”。
import { computed, ref } from 'vue';
import MarkdownBody from './MarkdownBody.vue';
import SoloIcon from './SoloIcon.vue';
import { thinkingTitle } from '@/lib/thinking.js';

const props = defineProps({
  message: { type: Object, required: true },
  showSpeaker: { type: Boolean, default: true },
  actions: { type: Array, default: () => ['copy', 'quote'] },
  streaming: { type: Object, default: null }, // { active, text, reasoning, error }
  pendingLabel: { type: String, default: '正在分析' },
});
const emit = defineEmits(['copy', 'quote', 'retry', 'delete', 'regenerate']);

const copied = ref(false);
const expanded = ref(false);
const isUser = computed(() => props.message.role === 'user');
const isProcess = computed(() => props.message.role === 'process');
const hasContent = computed(() => !!String(props.message.content || '').trim());
const displaySpeaker = computed(() => props.message.speaker || (isUser.value ? '我' : '产品总监'));
const clock = computed(() => {
  const ts = props.message.ts;
  if (!ts) return '';
  const date = new Date(ts);
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
});
const processSummary = computed(() => {
  const steps = props.message.steps || [];
  const last = steps[steps.length - 1];
  if (!last) return '';
  return `最近：${last.title}${last.detail ? ` · ${String(last.detail).slice(0, 48)}` : ''}`;
});
const streamingText = computed(() => (props.streaming && props.streaming.text) || '');
const streamingReasoning = computed(() => (props.streaming && props.streaming.reasoning) || '');
const streamingActive = computed(() => !!(props.streaming && props.streaming.active));
const showStreaming = computed(() => !!(props.streaming && (streamingActive.value || streamingText.value || streamingReasoning.value || props.streaming.error)));
const streamTitle = computed(() => thinkingTitle(streamingReasoning.value || streamingText.value, props.pendingLabel));

const actionMeta = {
  copy: { title: '复制', icon: 'copy' },
  quote: { title: '引用', icon: 'doc' },
  retry: { title: '重试（重新生成这条回复）', icon: 'refresh' },
  regenerate: { title: '重新生成', icon: 'refresh' },
  delete: { title: '删除', icon: 'close' },
};

const runAction = (name) => {
  if (name === 'copy') {
    const text = String(props.message.content || '');
    if (window.soloBridge && window.soloBridge.clipboardWrite) window.soloBridge.clipboardWrite(text);
    else if (navigator.clipboard) navigator.clipboard.writeText(text);
    copied.value = true;
    emit('copy', props.message);
    setTimeout(() => { copied.value = false; }, 1200);
    return;
  }
  emit(name, props.message);
};
</script>

<template>
  <div v-if="isProcess" class="chat-msg chat-msg--process" data-role="process">
    <button type="button" class="chat-process-toggle" @click="expanded = !expanded">
      <span class="chat-process-title"><SoloIcon name="sparkle" :size="12" /> 执行过程 · {{ (message.steps || []).length }} 步</span>
      <span class="chat-process-summary">{{ processSummary }}</span>
      <SoloIcon :name="expanded ? 'chevronDown' : 'chevronRight'" :size="10" />
    </button>
    <div v-if="expanded" class="chat-process-steps">
      <div v-for="(step, index) in message.steps" :key="index" class="chat-process-step">
        <span class="chat-step-kind">{{ step.kind }}</span>
        <span class="chat-step-title">{{ step.title }}</span>
        <span class="chat-step-detail">{{ step.detail }}</span>
        <span class="chat-step-time">{{ step.time }}</span>
      </div>
    </div>
  </div>
  <div v-else class="chat-msg" :class="[isUser ? 'chat-msg--user chat-msg--self' : 'chat-msg--ai']" :data-role="isUser ? 'user' : 'agent'">
    <div v-if="message.quote" class="chat-quote">
      <span class="chat-quote-who">引用 {{ message.quote.speaker || '' }}</span>
      <span class="chat-quote-text">{{ message.quote.content }}</span>
    </div>
    <div class="chat-bubble">
      <span v-if="showSpeaker && !isUser" class="chat-speaker-pill">{{ displaySpeaker }}</span>
      <div class="chat-content">
        <template v-if="showStreaming">
          <div class="chat-stream-state">
            <span v-if="streamingActive" class="chat-spinner"></span>
            <span>{{ streamingActive ? streamTitle : (streaming.error ? '生成失败' : '已完成') }}</span>
          </div>
          <div v-if="streamingReasoning" class="chat-stream-reasoning">{{ streamingReasoning }}</div>
          <div v-if="streamingText" class="chat-stream-text">{{ streamingText }}</div>
          <div v-if="streaming.error" class="chat-stream-error">{{ streaming.error }}</div>
        </template>
        <template v-else-if="hasContent">
          <MarkdownBody v-if="!isUser" :text="message.content" />
          <div v-else class="chat-plain">{{ message.content }}</div>
        </template>
        <span v-else class="chat-plain chat-plain--empty">（空）</span>
      </div>
    </div>
    <div v-if="clock || actions.length" class="chat-msg-foot">
      <span v-if="clock" class="chat-msg-time">{{ clock }}</span>
      <div v-if="actions.length" class="chat-msg-actions">
        <button
          v-for="name in actions"
          :key="name"
          type="button"
          class="chat-action-btn"
          :title="actionMeta[name] ? actionMeta[name].title : name"
          :data-action="name"
          @click="runAction(name)"
        >
          <SoloIcon :name="name === 'copy' && copied ? 'check' : (actionMeta[name] ? actionMeta[name].icon : 'dot')" :size="11" />
        </button>
      </div>
    </div>
  </div>
</template>
