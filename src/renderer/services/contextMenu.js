// 统一右键菜单 / 上弹菜单服务：组件只调用 showContextMenu，由 ContextMenuHost.vue 统一渲染与定位
// placement: 'top' 时按 anchor 矩形把菜单整体放到触发按钮上方，避免遮挡按钮造成误触
import { reactive } from 'vue';

export const contextMenuState = reactive({
  visible: false,
  x: 0,
  y: 0,
  placement: 'cursor',
  anchor: null,
  items: [],
});

export function showContextMenu({ x = 0, y = 0, items = [], placement = 'cursor', anchor = null } = {}) {
  contextMenuState.items = items;
  contextMenuState.x = x;
  contextMenuState.y = y;
  contextMenuState.placement = placement;
  contextMenuState.anchor = anchor;
  contextMenuState.visible = true;
}

export function closeContextMenu() {
  contextMenuState.visible = false;
  contextMenuState.items = [];
  contextMenuState.placement = 'cursor';
  contextMenuState.anchor = null;
}
