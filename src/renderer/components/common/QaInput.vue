<script setup>
// 公共 QA 补充输入框：无发送按钮，按 Enter 发送（Shift+Enter 换行），placeholder 明示 Enter；
// 主卡片澄清提问、后续会议与子讨论中的问答提问共用。
import { nextTick, ref, watch } from 'vue';

const props = defineProps({
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '补充你的回答，按 Enter 发送（Shift+Enter 换行）' },
  disabled: { type: Boolean, default: false },
  hint: { type: String, default: '' },
});
const emit = defineEmits(['update:modelValue', 'send']);

const inputEl = ref(null);
const text = ref(props.modelValue || '');
watch(() => props.modelValue, (value) => { if (value !== text.value) text.value = value || ''; });
const onInput = () => {
  text.value = inputEl.value ? inputEl.value.value : '';
  emit('update:modelValue', text.value);
};
const submit = () => {
  if (props.disabled) return;
  const value = text.value.trim();
  if (!value) return;
  emit('send', value);
  text.value = '';
  emit('update:modelValue', '');
};
const onKeydown = (event) => {
  if (event.key !== 'Enter') return;
  if (event.isComposing || event.keyCode === 229) return;
  if (event.shiftKey) return;
  event.preventDefault();
  submit();
};
defineExpose({ focus: () => nextTick(() => inputEl.value && inputEl.value.focus()) });
</script>

<template>
  <div class="qa-input-wrap">
    <input
      ref="inputEl"
      class="qa-input"
      :value="text"
      :placeholder="placeholder"
      :disabled="disabled"
      data-role="qa-input"
      @input="onInput"
      @keydown="onKeydown"
    />
    <div v-if="hint" class="qa-input-hint">{{ hint }}</div>
  </div>
</template>
