<script setup>
// 彩色文件类型图标：按扩展名显示字母徽标 / 媒体图标；文件夹走 folder 模式
import { computed } from 'vue';
import { icons } from '@/lib/icons.js';
import { mediaMap, extOf, badgeSvg } from '@/lib/fileIcons.js';

const props = defineProps({
  name: { type: String, default: '' },
  size: { type: Number, default: 12 },
  folder: { type: Boolean, default: false },
  expanded: { type: Boolean, default: false },
});

const spec = computed(() => {
  if (props.folder) {
    return { folder: true, svg: props.expanded ? icons.folderOpen : icons.folder, color: '#dcb67a', extClass: 'file-icon--folder' };
  }
  const ext = extOf(props.name);
  if (mediaMap[ext]) {
    const media = mediaMap[ext];
    return { svg: icons[media.icon] || icons.file, color: media.color, extClass: '' };
  }
  return { svg: badgeSvg(ext), color: '', extClass: `file-icon--${ext || 'plain'}` };
});
</script>

<template>
  <span
    class="solo-icon file-icon"
    :class="spec.extClass"
    :style="{ width: `${size}px`, height: `${size}px`, color: spec.color || undefined }"
    v-html="spec.svg"
  ></span>
</template>
