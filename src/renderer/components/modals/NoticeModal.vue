<script setup>
// 通用提示 / 确认弹窗：多行文本 + 动作按钮（点击先关窗再执行回调）
import SoloButton from '../common/SoloButton.vue';

const props = defineProps({
  lines: { type: Array, default: () => [] },
  actions: { type: Array, default: () => [] },
});
const emit = defineEmits(['close']);

const click = (action) => {
  emit('close');
  if (action && action.onClick) return action.onClick();
  return undefined;
};
</script>

<template>
  <div class="solo-modal-body">
    <div v-for="(line, index) in props.lines" :key="index" class="solo-modal-line">{{ line }}</div>
  </div>
  <div v-if="props.actions && props.actions.length" class="solo-modal-footer">
    <SoloButton
      v-for="(action, index) in props.actions"
      :key="index"
      :label="action.label"
      :kind="action.kind || 'default'"
      @click="click(action)"
    />
  </div>
</template>
