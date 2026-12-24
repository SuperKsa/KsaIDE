<script setup>
// 统一标签行组件（全软件所有 TAB 共用，替代旧 ui.createTabRow）
// 横向/纵向、图标/文字/关闭钮、拖动排序（ghost 跟手 + FLIP 挤占动画）
// 事件：select(id) / close(id) / reorder(from,to) / contextmenu(tab,event,index) / doubleclick(tab,index) / create(event)
import { computed, nextTick, ref, watch } from 'vue';
import SoloIcon from './SoloIcon.vue';
import SoloFileIcon from './SoloFileIcon.vue';

const props = defineProps({
  direction: { type: String, default: 'horizontal' },
  className: { type: String, default: '' },
  variant: { type: String, default: '' },
  tabs: { type: Array, default: () => [] },
  activeId: { type: [String, Number], default: null },
  showCreate: { type: Boolean, default: false },
  createIcon: { type: String, default: 'plus' },
  createTitle: { type: String, default: '新建' },
});
const emit = defineEmits(['select', 'close', 'reorder', 'contextmenu', 'doubleclick', 'create']);

const axis = computed(() => (props.direction === 'vertical' ? 'y' : 'x'));
const rootClasses = computed(() => [
  'solo-tabrow',
  { 'solo-tabrow--vertical': props.direction === 'vertical' },
  props.variant ? `solo-tabrow--${props.variant}` : '',
  props.className,
]);
const rowEl = ref(null);
const displayTabs = ref([]);
const dragTabId = ref(null);
const dragActive = ref(false);
let suppressClickUntil = 0;

const tabNodes = () => Array.from(rowEl.value ? rowEl.value.querySelectorAll('.solo-tab') : []);

// 通用 FLIP：记录旧位置，重排后让节点从旧位置平滑滑到新位置（挤占动画）
function animateFlip(prevRects, nodes, dir) {
  nodes.forEach((node) => {
    const id = node.dataset.tabId;
    const prev = prevRects.get(id);
    if (!prev) return;
    const next = node.getBoundingClientRect();
    const dx = dir === 'x' ? prev.left - next.left : 0;
    const dy = dir === 'y' ? prev.top - next.top : 0;
    if (!dx && !dy) return;
    node.style.transition = 'none';
    node.style.transform = `translate(${dx}px, ${dy}px)`;
    requestAnimationFrame(() => {
      node.style.transition = 'transform 0.18s ease';
      node.style.transform = '';
    });
  });
}

watch(
  () => props.tabs,
  async (tabs) => {
    if (dragActive.value) return;
    const prevRects = new Map();
    if (rowEl.value) tabNodes().forEach((node) => prevRects.set(node.dataset.tabId, node.getBoundingClientRect()));
    displayTabs.value = (tabs || []).map((tab) => ({ ...tab }));
    if (prevRects.size) {
      await nextTick();
      animateFlip(prevRects, tabNodes(), axis.value);
    }
  },
  { immediate: true }
);

const onTabClick = (tab) => {
  if (Date.now() < suppressClickUntil) return;
  emit('select', tab.id);
};

const onPointerDown = (downEvent, tab, index) => {
  if (downEvent.button !== 0) return;
  if (downEvent.target.closest('.solo-tab-close') || downEvent.target.closest('.solo-tab-create')) return;
  const tabEl = downEvent.currentTarget;
  const dir = axis.value;
  const startPos = dir === 'x' ? downEvent.clientX : downEvent.clientY;
  const originRect = tabEl.getBoundingClientRect();
  const startIndex = index;
  const startOrder = displayTabs.value.map((item) => item.id);
  let dragging = false;
  let ghost = null;
  let currentIndex = index;

  const cleanup = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey);
    if (ghost) ghost.remove();
    dragActive.value = false;
    dragTabId.value = null;
    tabNodes().forEach((node) => { node.style.transition = ''; node.style.transform = ''; });
  };

  // 依据指针坐标与当前标签中点计算目标位，并更新本地顺序（带 FLIP 动画）
  const movePlaceholder = async (pointerPos) => {
    const others = tabNodes().filter((node) => node.dataset.tabId !== String(tab.id));
    let target = 0;
    others.forEach((node) => {
      const rect = node.getBoundingClientRect();
      const center = dir === 'x' ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
      if (pointerPos > center) target += 1;
    });
    target = Math.max(0, Math.min(displayTabs.value.length - 1, target));
    if (target === currentIndex) return;
    const prevRects = new Map();
    tabNodes().forEach((node) => prevRects.set(node.dataset.tabId, node.getBoundingClientRect()));
    const next = [...displayTabs.value];
    const [moved] = next.splice(currentIndex, 1);
    next.splice(target, 0, moved);
    currentIndex = target;
    displayTabs.value = next;
    await nextTick();
    animateFlip(prevRects, tabNodes().filter((node) => node.dataset.tabId !== String(tab.id)), dir);
  };

  const onMove = (moveEvent) => {
    const pos = dir === 'x' ? moveEvent.clientX : moveEvent.clientY;
    const delta = pos - startPos;
    if (!dragging && Math.abs(delta) > 5) {
      dragging = true;
      dragActive.value = true;
      dragTabId.value = tab.id;
      ghost = tabEl.cloneNode(true);
      ghost.classList.add('solo-tab--ghost');
      ghost.dataset.tabId = '';
      ghost.style.width = `${originRect.width}px`;
      ghost.style.height = `${originRect.height}px`;
      ghost.style.left = `${originRect.left}px`;
      ghost.style.top = `${originRect.top}px`;
      document.body.appendChild(ghost);
    }
    if (!dragging) return;
    ghost.style.transform = dir === 'x'
      ? `translate(${moveEvent.clientX - startPos}px, 0)`
      : `translate(0, ${moveEvent.clientY - startPos}px)`;
    movePlaceholder(pos);
  };

  const onUp = () => {
    const moved = dragging;
    const finalIndex = currentIndex;
    cleanup();
    if (!moved) return; // 未拖动：交给 click 选中
    suppressClickUntil = Date.now() + 80;
    if (finalIndex !== startIndex) emit('reorder', startIndex, finalIndex);
  };

  const onCancel = async () => {
    if (!dragging) { cleanup(); return; }
    const prevRects = new Map();
    tabNodes().forEach((node) => prevRects.set(node.dataset.tabId, node.getBoundingClientRect()));
    displayTabs.value = startOrder
      .map((id) => displayTabs.value.find((item) => item.id === id))
      .filter(Boolean);
    currentIndex = startIndex;
    cleanup();
    await nextTick();
    animateFlip(prevRects, tabNodes(), dir);
  };

  const onKey = (keyEvent) => {
    if (keyEvent.key === 'Escape') onCancel();
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey);
};
</script>

<template>
  <div ref="rowEl" :class="rootClasses">
    <div
      v-for="(tab, index) in displayTabs"
      :key="tab.id"
      class="solo-tab"
      :class="{
        'solo-tab--active': tab.id === activeId,
        'solo-tab--pinned': tab.pinned,
        'solo-tab--dragging': dragTabId === tab.id,
      }"
      :data-tab-id="String(tab.id)"
      @pointerdown="onPointerDown($event, tab, index)"
      @click="onTabClick(tab, index)"
      @dblclick="emit('doubleclick', tab, index)"
      @contextmenu.prevent="emit('contextmenu', tab, $event, index)"
    >
      <SoloFileIcon v-if="tab.fileIcon" class="solo-tab-icon" :name="tab.title" :size="12" />
      <SoloIcon v-else-if="tab.icon" class="solo-tab-icon" :name="tab.icon" :size="12" />
      <span class="solo-tab-title">{{ tab.title }}</span>
      <span v-if="tab.badge" class="solo-tab-badge">{{ tab.badge }}</span>
      <SoloIcon v-if="tab.pinned" name="pin" :size="10" />
      <button
        v-else-if="tab.closeable"
        type="button"
        class="solo-tab-close"
        :title="`关闭 ${tab.title}`"
        @pointerdown.stop
        @click.stop="emit('close', tab.id)"
      >
        <SoloIcon name="close" :size="9" />
      </button>
    </div>
    <button
      v-if="showCreate"
      type="button"
      class="solo-tab-create"
      :title="createTitle || undefined"
      @click.stop="emit('create', $event)"
    >
      <SoloIcon :name="createIcon" :size="10" />
    </button>
  </div>
</template>
