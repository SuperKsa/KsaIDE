<script setup>
// 公共聊天输入框：主沟通区子对话/会议/任务详情共用（配合 ChatMessage）；支持引用条、@ 参与人、Enter 发送、Shift+Enter 换行
import { computed, nextTick, ref } from 'vue';
import SoloIcon from './SoloIcon.vue';

const props = defineProps({
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '输入消息，Enter 发送，Shift+Enter 换行' },
  disabled: { type: Boolean, default: false },
  sending: { type: Boolean, default: false },
  sendLabel: { type: String, default: '发送' },
  quote: { type: Object, default: null }, // { speaker, content }
  participants: { type: Array, default: () => [] }, // [{ label, code }]
});
const emit = defineEmits(['update:modelValue', 'send', 'clear-quote']);

const inputEl = ref(null);
const text = ref(props.modelValue || '');
const mentionOpen = ref(false);
const mentionFilter = ref('');
const activeIndex = ref(0);
const mentionTokenStart = ref(-1);

const filtered = computed(() => {
  const keyword = mentionFilter.value.trim().toLowerCase();
  const list = (props.participants || []).filter((item) => item && item.label);
  if (!keyword) return list;
  return list.filter((item) => item.label.toLowerCase().includes(keyword) || String(item.code || '').toLowerCase().includes(keyword));
});

const emitValue = () => {
  emit('update:modelValue', text.value);
};
const resize = () => {
  const el = inputEl.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(140, Math.max(38, el.scrollHeight))}px`;
};
const onInput = () => {
  const el = inputEl.value;
  text.value = el ? el.value : text.value;
  emitValue();
  resize();
  const caret = el ? el.selectionStart : text.value.length;
  const before = text.value.slice(0, caret);
  const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
  if (match && props.participants.length) {
    mentionOpen.value = true;
    mentionFilter.value = match[1] || '';
    mentionTokenStart.value = caret - match[0].length + (match[0].startsWith('@') ? 0 : 1);
    activeIndex.value = 0;
  } else {
    mentionOpen.value = false;
  }
};
const insertMention = (label) => {
  const el = inputEl.value;
  const caret = el ? el.selectionStart : text.value.length;
  const start = mentionTokenStart.value >= 0 ? mentionTokenStart.value : caret;
  const before = text.value.slice(0, start);
  const after = text.value.slice(caret);
  text.value = `${before}@${label} ${after}`;
  mentionOpen.value = false;
  emitValue();
  nextTick(() => {
    if (!el) return;
    const pos = before.length + label.length + 2;
    el.focus();
    el.setSelectionRange(pos, pos);
    resize();
  });
};
const openMention = () => {
  if (!props.participants.length) return;
  mentionOpen.value = true;
  mentionFilter.value = '';
  mentionTokenStart.value = text.value.length;
  activeIndex.value = 0;
  nextTick(() => inputEl.value && inputEl.value.focus());
};
const onKeydown = (event) => {
  if (mentionOpen.value && filtered.value.length) {
    if (event.key === 'ArrowDown') { event.preventDefault(); activeIndex.value = (activeIndex.value + 1) % filtered.value.length; return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); activeIndex.value = (activeIndex.value - 1 + filtered.value.length) % filtered.value.length; return; }
    if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); insertMention(filtered.value[activeIndex.value].label); return; }
    if (event.key === 'Escape') { mentionOpen.value = false; return; }
  }
  if (event.key !== 'Enter') return;
  if (event.isComposing || event.keyCode === 229) return;
  if (event.shiftKey) return;
  event.preventDefault();
  submit();
};
const submit = () => {
  if (props.disabled) return;
  const value = text.value.trim();
  if (!value) return;
  emit('send', value);
  text.value = '';
  mentionOpen.value = false;
  emitValue();
  nextTick(resize);
};
const clear = () => {
  text.value = '';
  emitValue();
  nextTick(resize);
};
defineExpose({ clear, focus: () => inputEl.value && inputEl.value.focus(), setText: (value) => { text.value = value; emitValue(); nextTick(resize); } });
</script>

<template>
  <div class="chat-composer" :class="{ 'chat-composer--disabled': disabled }">
    <div v-if="quote" class="chat-composer-quote">
      <span class="chat-quote-who">引用 {{ quote.speaker || '' }}</span>
      <span class="chat-quote-text">{{ quote.content }}</span>
      <button type="button" class="chat-composer-quote-remove" title="取消引用" @click="$emit('clear-quote')">
        <SoloIcon name="close" :size="10" />
      </button>
    </div>
    <div class="chat-composer-row">
      <textarea
        ref="inputEl"
        class="chat-composer-input"
        rows="1"
        :value="text"
        :placeholder="sending ? '正在等待回复，仍可继续输入…' : placeholder"
        :disabled="disabled"
        @input="onInput"
        @keydown="onKeydown"
        @focus="resize"
      ></textarea>
      <button
        v-if="participants.length"
        type="button"
        class="chat-composer-at"
        title="@ 参与人"
        @click="openMention"
      >
        <SoloIcon name="at" :size="12" />
      </button>
      <button
        type="button"
        class="chat-composer-send"
        :disabled="disabled || !text.trim()"
        :title="sendLabel"
        @click="submit"
      >
        <SoloIcon name="send" :size="12" />
      </button>
    </div>
    <div v-if="mentionOpen && filtered.length" class="chat-mention-menu">
      <button
        v-for="(item, index) in filtered"
        :key="item.code || item.label"
        type="button"
        class="chat-mention-item"
        :class="{ 'chat-mention-item--active': index === activeIndex }"
        @mousedown.prevent="insertMention(item.label)"
      >@{{ item.label }}</button>
    </div>
  </div>
</template>
