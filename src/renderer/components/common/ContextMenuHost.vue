<script setup>
// 统一右键菜单宿主：根菜单 + 子菜单定位/边缘回收，点击外/Esc/滚动关闭
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { contextMenuState, closeContextMenu } from '@/services/contextMenu.js';
import ContextMenuList from './ContextMenuList.vue';

const rootRef = ref(null);
const subRef = ref(null);
const pos = reactive({ left: 0, top: 0 });
const sub = reactive({ visible: false, items: [], style: {} });
let openedAt = 0;

const clampRoot = () => {
  const node = rootRef.value;
  if (!node) return;
  const rect = node.getBoundingClientRect();
  const anchor = contextMenuState.anchor;
  if (contextMenuState.placement === 'top' && anchor) {
    // 上弹菜单：贴着触发按钮上方 6px，避免遮住按钮导致误触
    pos.left = Math.max(4, Math.min(anchor.left, window.innerWidth - rect.width - 4));
    pos.top = Math.max(4, Math.min(anchor.top - rect.height - 6, window.innerHeight - rect.height - 4));
    return;
  }
  pos.left = Math.max(4, Math.min(contextMenuState.x, window.innerWidth - rect.width - 4));
  pos.top = Math.max(4, Math.min(contextMenuState.y, window.innerHeight - rect.height - 4));
};

watch(
  () => [contextMenuState.visible, contextMenuState.items, contextMenuState.x, contextMenuState.y, contextMenuState.placement],
  async () => {
    sub.visible = false;
    if (!contextMenuState.visible) return;
    openedAt = Date.now();
    pos.left = Math.max(4, contextMenuState.x);
    pos.top = Math.max(4, contextMenuState.y);
    await nextTick();
    clampRoot();
  }
);

const openSubmenu = async ({ item, event }) => {
  if (!item || item.disabled || !item.submenu) {
    if (!item || !item.submenu) sub.visible = false;
    return;
  }
  const row = event.currentTarget;
  const rect = row.getBoundingClientRect();
  sub.items = item.submenu;
  sub.visible = true;
  await nextTick();
  const childRect = subRef.value ? subRef.value.getBoundingClientRect() : { width: 150, height: sub.items.length * 26 + 8 };
  const openRight = rect.right + childRect.width <= window.innerWidth - 4;
  sub.style = {
    left: `${openRight ? rect.right - 2 : rect.left - childRect.width + 2}px`,
    top: `${Math.max(4, Math.min(rect.top - 3, window.innerHeight - childRect.height - 4))}px`,
  };
};

const onItemClick = (item) => {
  closeContextMenu();
  if (item && item.onClick) item.onClick();
};

// —— 全局关闭：点击外面 / Esc / 滚动 / 窗口尺寸变化 ——
const onDocMouseDown = (event) => {
  if (!contextMenuState.visible) return;
  if (Date.now() - openedAt < 60) return;
  if (event.target.closest && event.target.closest('.solo-menu')) return;
  closeContextMenu();
};
const onKey = (event) => {
  if (event.key === 'Escape') closeContextMenu();
};
const onScroll = () => {
  if (contextMenuState.visible) closeContextMenu();
};

onMounted(() => {
  document.addEventListener('mousedown', onDocMouseDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onScroll);
});
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMouseDown, true);
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('scroll', onScroll, true);
  window.removeEventListener('resize', onScroll);
});
</script>

<template>
  <div
    v-if="contextMenuState.visible"
    ref="rootRef"
    class="solo-menu"
    :style="{ left: `${pos.left}px`, top: `${pos.top}px` }"
    @contextmenu.prevent
  >
    <ContextMenuList :items="contextMenuState.items" @item-enter="openSubmenu" @item-click="onItemClick" />
  </div>
  <div
    v-if="sub.visible"
    ref="subRef"
    class="solo-menu solo-menu--sub"
    :style="sub.style"
    @contextmenu.prevent
  >
    <ContextMenuList :items="sub.items" @item-enter="openSubmenu" @item-click="onItemClick" />
  </div>
</template>
