<script setup>
// Markdown 渲染组件：块列表解析（lib/markdown.js）→ 安全 v-html + 代码块复制 + 外链系统浏览器打开
import { computed, ref } from 'vue';
import { renderBlocks } from '@/lib/markdown.js';

const props = defineProps({
  text: { type: String, default: '' },
});

const blocks = computed(() => renderBlocks(props.text));
const copiedIndex = ref(-1);

const copyBlock = (index, code) => {
  if (window.soloBridge && window.soloBridge.clipboardWrite) window.soloBridge.clipboardWrite(code);
  copiedIndex.value = index;
  setTimeout(() => { if (copiedIndex.value === index) copiedIndex.value = -1; }, 1200);
};

const onClick = (event) => {
  const link = event.target.closest('a.md-link');
  if (!link) return;
  event.preventDefault();
  const href = link.dataset.href;
  if (href && /^(https?:\/\/|mailto:)/i.test(href) && window.soloBridge.openExternal) window.soloBridge.openExternal(href);
};
</script>

<template>
  <div class="md-body" @click="onClick">
    <template v-for="(block, index) in blocks" :key="index">
      <div v-if="block.type === 'code'" class="md-code-block">
        <div class="md-code-head">
          <span class="md-code-lang">{{ block.lang || 'text' }}</span>
          <button type="button" class="md-code-copy" @click.stop="copyBlock(index, block.code)">
            {{ copiedIndex === index ? '已复制' : '复制' }}
          </button>
        </div>
        <pre class="md-code-pre"><code class="md-code">{{ block.code }}</code></pre>
      </div>
      <div v-else class="md-html" v-html="block.html"></div>
    </template>
  </div>
</template>
