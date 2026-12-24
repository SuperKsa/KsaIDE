<script setup>
// 右键菜单条目列表：只负责渲染条目与事件上抛（定位/子菜单由 ContextMenuHost 统一处理）
import SoloIcon from './SoloIcon.vue';

defineProps({ items: { type: Array, default: () => [] } });
const emit = defineEmits(['item-enter', 'item-click']);

const onEnter = (item, index, event) => emit('item-enter', { item, index, event });
const onClick = (item, event) => {
  if (item.disabled) { event.stopPropagation(); return; }
  event.stopPropagation();
  if (item.submenu) { emit('item-enter', { item, index: 0, event }); return; }
  emit('item-click', item);
};
</script>

<template>
  <template v-for="(item, index) in items" :key="index">
    <div v-if="item && item.separator" class="solo-menu-sep"></div>
    <div v-else-if="item && item.type === 'label'" class="solo-menu-label">{{ item.label }}</div>
    <div
      v-else-if="item"
      class="solo-menu-item"
      :class="{
        'solo-menu-item--danger': item.danger,
        'solo-menu-item--disabled': item.disabled,
        'solo-menu-item--has-sub': !!item.submenu,
      }"
      @mouseenter="onEnter(item, index, $event)"
      @click="onClick(item, $event)"
    >
      <span v-if="item.checked" class="solo-menu-check"><SoloIcon name="check" :size="9" /></span>
      <span v-else-if="item.icon" class="solo-menu-icon"><SoloIcon :name="item.icon" :size="11" /></span>
      <span v-else class="solo-menu-check"></span>
      <span class="solo-menu-text">{{ item.label }}</span>
      <span v-if="item.shortcut" class="solo-menu-shortcut">{{ item.shortcut }}</span>
      <span v-if="item.submenu" class="solo-menu-arrow"><SoloIcon name="chevronRight" :size="9" /></span>
    </div>
  </template>
</template>
