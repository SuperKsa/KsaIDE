<script setup>
// 文字按钮：可选左侧图标，kind = default / primary / danger
import SoloIcon from './SoloIcon.vue';

defineProps({
  label: { type: String, default: '' },
  icon: { type: String, default: '' },
  kind: { type: String, default: 'default' },
  title: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
});
defineEmits(['click']);
</script>

<template>
  <button
    type="button"
    :class="['solo-btn', `solo-btn--${kind}`]"
    :title="title || undefined"
    :disabled="disabled"
    @click="$emit('click', $event)"
  >
    <SoloIcon v-if="icon" :name="icon" />
    <span class="solo-btn-text">{{ label }}</span>
  </button>
</template>
