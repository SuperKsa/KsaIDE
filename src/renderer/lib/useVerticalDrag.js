// 垂直列表指针拖拽重排的统一交互：移动超过阈值生成 ghost 跟手，原行变 placeholder，
// 经过相邻行中点时实时重排，并用 FLIP 动画让其余行平滑让位；Esc 取消还原。
// 同时服务“后续启动建议”和“工作安排计划项”，避免两份复制的拖拽实现。
import { nextTick, reactive } from 'vue';

export function useVerticalDrag(options) {
  const {
    listRef,
    getItems,
    commitItems,
    idAttr = 'data-drag-id',
    excludeSelector = 'button, input, select, textarea, a, [data-no-drag]',
    ghostClass = 'drag-ghost',
    placeholderClass = 'drag-placeholder',
    bodyClass = 'is-dragging-list',
    onDragEnd = null,
  } = options;

  const dragState = reactive({
    active: false,
    ghost: null,
    itemEl: null,
    startY: 0,
    fromIndex: -1,
    currentIndex: -1,
    moved: false,
  });
  let originalItems = [];

  const itemNodes = () => (listRef.value ? Array.from(listRef.value.querySelectorAll(`[${idAttr}]`)) : []);

  // FLIP：重排后记录旧位置的节点从旧坐标平移到新坐标，形成挤占动画
  const animateFlip = (prevRects, nodes) => {
    nodes.forEach((node) => {
      const id = node.getAttribute(idAttr);
      const prev = prevRects.get(id);
      if (!prev) return;
      const next = node.getBoundingClientRect();
      const dy = prev.top - next.top;
      if (!dy) return;
      node.style.transition = 'none';
      node.style.transform = `translateY(${dy}px)`;
      requestAnimationFrame(() => {
        node.style.transition = 'transform 0.18s ease';
        node.style.transform = '';
      });
    });
  };

  const moveTo = async (targetIndex) => {
    if (targetIndex === dragState.currentIndex) return;
    const prevRects = new Map();
    itemNodes().forEach((node) => prevRects.set(node.getAttribute(idAttr), node.getBoundingClientRect()));
    const next = [...getItems()];
    const [moved] = next.splice(dragState.currentIndex, 1);
    next.splice(targetIndex, 0, moved);
    dragState.currentIndex = targetIndex;
    dragState.moved = true;
    commitItems(next);
    await nextTick();
    animateFlip(prevRects, itemNodes().filter((node) => node !== dragState.itemEl));
  };

  const cleanup = (cancel) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey);
    if (dragState.ghost) {
      dragState.ghost.remove();
      dragState.ghost = null;
    }
    itemNodes().forEach((node) => {
      node.classList.remove(placeholderClass);
      node.style.transition = '';
      node.style.transform = '';
    });
    document.body.classList.remove(bodyClass);
    dragState.active = false;
    dragState.itemEl = null;
    dragState.fromIndex = -1;
    dragState.currentIndex = -1;
    const moved = dragState.moved;
    if (cancel && moved) commitItems(originalItems);
    dragState.moved = false;
    // 正常松手且发生过重排：通知组件把最终顺序落库（拖拽过程中只更新本地）
    if (!cancel && moved && typeof onDragEnd === 'function') onDragEnd(getItems());
  };

  const onMove = async (moveEvent) => {
    const dy = moveEvent.clientY - dragState.startY;
    if (!dragState.active) {
      if (Math.abs(dy) < 4) return;
      dragState.active = true;
      const itemEl = dragState.itemEl;
      const rect = itemEl.getBoundingClientRect();
      const ghost = itemEl.cloneNode(true);
      ghost.classList.add(ghostClass);
      ghost.style.width = `${rect.width}px`;
      ghost.style.left = `${rect.left}px`;
      ghost.style.top = `${rect.top}px`;
      document.body.appendChild(ghost);
      dragState.ghost = ghost;
      itemEl.classList.add(placeholderClass);
      document.body.classList.add(bodyClass);
    }
    if (dragState.ghost) dragState.ghost.style.transform = `translateY(${moveEvent.clientY - dragState.startY}px)`;
    const nodes = itemNodes();
    let target = 0;
    nodes.forEach((node) => {
      if (node === dragState.itemEl) return;
      const rect = node.getBoundingClientRect();
      if (moveEvent.clientY > rect.top + rect.height / 2) target += 1;
    });
    target = Math.max(0, Math.min(getItems().length - 1, target));
    moveTo(target);
  };

  const onUp = () => cleanup(false);
  const onCancel = () => cleanup(true);
  const onKey = (keyEvent) => {
    if (keyEvent.key === 'Escape') cleanup(true);
  };

  // 绑定到每一行的 pointerdown；index 为行在当前 items 中的下标
  const onPointerDown = (event, index) => {
    if (event.button !== 0) return;
    if (event.target.closest(excludeSelector)) return;
    dragState.itemEl = event.currentTarget;
    dragState.startY = event.clientY;
    dragState.fromIndex = index;
    dragState.currentIndex = index;
    dragState.moved = false;
    originalItems = getItems().map((item) => ({ ...item }));
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
  };

  return { dragState, onPointerDown };
}
