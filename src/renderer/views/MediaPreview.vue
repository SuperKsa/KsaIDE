<script setup>
// 媒体预览：图片 / 音视频走 /api/file/raw 原始字节；容器可聚焦（Ctrl+W 焦点判定仍落在 .editor-host 内）
import { computed, nextTick, ref, watch } from 'vue';
import { useRightStore, mediaKind as mediaKindOf } from '@/stores/rightStore.js';
import SoloIcon from '@/components/common/SoloIcon.vue';

const props = defineProps({
  path: { type: String, default: '' },
  lan: { type: String, default: '' },
});
const rightStore = useRightStore();
const rootEl = ref(null);
const loaded = ref(false);

const typeLabels = { image: '图片', video: '视频', audio: '音频' };
const kind = computed(() => (props.path ? mediaKindOf(props.path) : null));
const name = computed(() => String(props.path || '').split(/[\\/]/).pop());
const extLabel = computed(() => {
  const n = name.value;
  return n.slice(n.lastIndexOf('.') + 1).toUpperCase();
});
const typeText = computed(() => `${typeLabels[kind.value] || ''} · ${extLabel.value}`);
const src = computed(() => (props.lan && props.path ? `${props.lan}/api/file/raw?path=${encodeURIComponent(props.path)}` : ''));

const settle = () => {
  loaded.value = true;
  rightStore.finishFileLoading(props.path);
};
const focusSelf = () => {
  if (rootEl.value) rootEl.value.focus();
};

watch(
  () => [props.path, props.lan],
  async () => {
    loaded.value = false;
    await nextTick();
    focusSelf();
  },
  { immediate: true }
);
</script>

<template>
  <div ref="rootEl" class="media-preview" tabindex="-1" @mousedown="focusSelf">
    <div class="media-preview-meta">
      <SoloIcon name="image" :size="14" />
      <span class="media-preview-name">{{ name }}</span>
      <span class="media-preview-type">{{ typeText }}</span>
    </div>
    <div class="media-preview-stage">
      <img v-if="kind === 'image'" :key="src" :src="src" :alt="name" @load="settle" @error="settle" />
      <video v-else-if="kind === 'video'" :key="src" :src="src" controls @loadeddata="settle" @error="settle"></video>
      <audio v-else-if="kind === 'audio'" :key="src" :src="src" controls @loadeddata="settle" @error="settle"></audio>
      <div class="media-preview-loading" :hidden="loaded">
        <span class="loading-spinner"></span>
        <span class="loading-text">正在加载预览…</span>
      </div>
    </div>
  </div>
</template>
