<script setup>
// 图标组件：内联 SVG（icons.js），currentColor 跟随文字颜色
import { computed } from 'vue';
import { icons } from '@/lib/icons.js';

const props = defineProps({
  name: { type: String, required: true },
  size: { type: Number, default: 12 },
});

const svg = computed(() => icons[props.name] || icons.dot);
</script>

<template>
  <span class="solo-icon" :style="{ width: `${size}px`, height: `${size}px` }" v-html="svg"></span>
</template>
