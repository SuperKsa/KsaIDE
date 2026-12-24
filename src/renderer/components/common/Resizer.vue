<script setup>
// 分栏拖拽条：mousedown 记起点 → window mousemove 实时改尺寸 → mouseup 收口
// sign：拖动方向系数（默认 -1 = 拖拽条在目标右侧/下方，向左/上拖增大；左列右缘拖拽条用 +1，向右拖增大）
import { ref } from 'vue';

const props = defineProps({
  className: { type: String, default: '' },
  axis: { type: String, default: 'x' },
  sign: { type: Number, default: -1 },
  min: { type: Number, default: 0 },
  max: { type: [Number, Function], default: 99999 },
  getValue: { type: Function, required: true },
  onResize: { type: Function, required: true },
});

const active = ref(false);

const onDown = (downEvent) => {
  if (downEvent.button !== 0) return;
  downEvent.preventDefault(); // 拖拽期间不触发文本选中
  const startPos = props.axis === 'x' ? downEvent.clientX : downEvent.clientY;
  const startValue = props.getValue();
  active.value = true;
  document.body.classList.add('is-resizing');

  const onMove = (moveEvent) => {
    const pos = props.axis === 'x' ? moveEvent.clientX : moveEvent.clientY;
    const limitMax = typeof props.max === 'function' ? props.max() : props.max;
    const next = Math.min(limitMax, Math.max(props.min, startValue + props.sign * (pos - startPos)));
    props.onResize(next);
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    active.value = false;
    document.body.classList.remove('is-resizing');
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
};
</script>

<template>
  <div :class="['resizer', className, { 'resizer--active': active }]" :data-axis="axis" @mousedown="onDown"></div>
</template>
