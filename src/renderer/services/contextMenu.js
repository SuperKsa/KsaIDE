// 统一右键菜单 / 上弹菜单服务：组件只调用 showContextMenu，由 ContextMenuHost.vue 统一渲染与定位
import { reactive } from 'vue';

export const contextMenuState = reactive({
  visible: false,
  x: 0,
  y: 0,
  items: [],
});

export function showContextMenu({ x = 0, y = 0, items = [] } = {}) {
  contextMenuState.items = items;
  contextMenuState.x = x;
  contextMenuState.y = y;
  contextMenuState.visible = true;
}

export function closeContextMenu() {
  contextMenuState.visible = false;
  contextMenuState.items = [];
}
