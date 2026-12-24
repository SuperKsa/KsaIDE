<script setup>
// 图标按钮：仅图标，title 提示，点击阻止冒泡
import SoloIcon from './SoloIcon.vue';

defineProps({
  icon: { type: String, required: true },
  title: { type: String, default: '' },
  className: { type: String, default: '' },
  active: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
});
defineEmits(['click']);
</script>

<template>
  <button
    type="button"
    :class="['solo-icon-btn', className, { 'solo-icon-btn--active': active }]"
    :title="title || undefined"
    :disabled="disabled"
    @click.stop="$emit('click', $event)"
  >
    <SoloIcon :name="icon" />
  </button>
</template>
