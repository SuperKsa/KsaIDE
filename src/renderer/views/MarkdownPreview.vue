<script setup>
// Markdown 预览：.md 文件默认预览模式，右上角【预览/编辑】按钮由 EditorPane 控制
import { nextTick, ref, watch } from 'vue';
import MarkdownBody from '@/components/common/MarkdownBody.vue';

const props = defineProps({
  path: { type: String, default: '' },
  content: { type: String, default: '' },
});
const bodyEl = ref(null);

watch(
  () => [props.path, props.content],
  async () => {
    await nextTick();
    if (bodyEl.value) bodyEl.value.scrollTop = 0;
  }
);
</script>

<template>
  <div class="md-preview">
    <div ref="bodyEl" class="md-preview-body">
      <MarkdownBody :text="content || ''" />
    </div>
  </div>
</template>
