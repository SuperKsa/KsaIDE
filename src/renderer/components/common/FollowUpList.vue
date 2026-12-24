<script setup>
// 后续计划列表（公共小组件）：默认勾选、取消变灰、底部补充、指针拖动排序（ghost 跟手 + placeholder 占位 + FLIP 挤占动画）
import { nextTick, reactive, ref, watch } from 'vue';
import SoloButton from './SoloButton.vue';

const props = defineProps({
  items: { type: Array, default: () => [] },
  hint: { type: String, default: '' },
});
const emit = defineEmits(['update:items', 'cancel']);

const listEl = ref(null);
const localItems = ref(props.items.map((item) => ({ ...item })));
const newFollow = ref('');
const dragState = reactive({ active: false, ghost: null, itemEl: null, startY: 0, fromIndex: -1, currentIndex: -1, moved: false });
let originalItems = [];

watch(
  () => props.items,
  (next) => {
    if (!dragState.active) localItems.value = (next || []).map((item) => ({ ...item }));
  }
);

const emitItems = () => emit('update:items', localItems.value.map((item) => ({ ...item })));

// 取消后续计划：直接清空并通知父级持久化清除，整块后续计划从卡片消失
const cancelFollowUps = () => {
  localItems.value = [];
  emitItems();
  emit('cancel');
};

const toggleFollowUp = (item) => {
  item.checked = !item.checked;
  emitItems();
};

const addFollowUp = () => {
  const text = newFollow.value.trim();
  if (!text) return;
  localItems.value = [...localItems.value, { id: `fp-${Date.now().toString(36)}`, text, checked: true }];
  newFollow.value = '';
  emitItems();
};

const itemNodes = () => Array.from(listEl.value ? listEl.value.querySelectorAll('.task-followup') : []);

// FLIP：重排后让其余行从旧位置平滑滑到新位置（挤占动画）
const animateFlip = (prevRects, nodes) => {
  nodes.forEach((node) => {
    const id = node.dataset.fuid;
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
  itemNodes().forEach((node) => prevRects.set(node.dataset.fuid, node.getBoundingClientRect()));
  const next = [...localItems.value];
  const [moved] = next.splice(dragState.currentIndex, 1);
  next.splice(targetIndex, 0, moved);
  dragState.currentIndex = targetIndex;
  dragState.moved = true;
  localItems.value = next;
  await nextTick();
  animateFlip(prevRects, itemNodes().filter((node) => node !== dragState.itemEl));
};

const onPointerDown = (event, index) => {
  if (event.button !== 0) return;
  if (event.target.closest('.task-followup-check') || event.target.closest('button') || event.target.closest('input')) return;
  const itemEl = event.currentTarget;
  const startY = event.clientY;
  const startIndex = index;
  let started = false;
  originalItems = localItems.value.map((item) => ({ ...item }));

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
      node.classList.remove('task-followup--placeholder');
      node.style.transition = '';
      node.style.transform = '';
    });
    document.body.classList.remove('is-dragging-followup');
    dragState.active = false;
    dragState.itemEl = null;
    dragState.fromIndex = -1;
    dragState.currentIndex = -1;
    if (cancel && started) {
      localItems.value = originalItems;
      emitItems();
    } else if (started && dragState.moved) {
      emitItems();
    }
    dragState.moved = false;
  };

  const onMove = async (moveEvent) => {
    const dy = moveEvent.clientY - startY;
    if (!started && Math.abs(dy) < 4) return;
    if (!started) {
      started = true;
      dragState.active = true;
      dragState.itemEl = itemEl;
      dragState.startY = startY;
      dragState.fromIndex = startIndex;
      dragState.currentIndex = startIndex;
      dragState.moved = false;
      const rect = itemEl.getBoundingClientRect();
      const ghost = itemEl.cloneNode(true);
      ghost.classList.add('task-followup--ghost');
      ghost.style.width = `${rect.width}px`;
      ghost.style.left = `${rect.left}px`;
      ghost.style.top = `${rect.top}px`;
      document.body.appendChild(ghost);
      dragState.ghost = ghost;
      itemEl.classList.add('task-followup--placeholder');
      document.body.classList.add('is-dragging-followup');
    }
    if (dragState.ghost) dragState.ghost.style.transform = `translateY(${moveEvent.clientY - startY}px)`;
    const nodes = itemNodes();
    let target = 0;
    nodes.forEach((node) => {
      if (node === itemEl) return;
      const rect = node.getBoundingClientRect();
      if (moveEvent.clientY > rect.top + rect.height / 2) target += 1;
    });
    target = Math.max(0, Math.min(localItems.value.length - 1, target));
    moveTo(target);
  };

  const onUp = () => cleanup(false);
  const onCancel = () => cleanup(true);
  const onKey = (keyEvent) => {
    if (keyEvent.key === 'Escape') cleanup(true);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey);
};
</script>

<template>
  <div class="task-followups">
    <div class="task-followups-head">
      <div class="task-field-title">后续计划（可调整执行顺序）</div>
      <button type="button" class="task-followups-cancel" title="清除后续计划" @click="cancelFollowUps">取消</button>
    </div>
    <ul ref="listEl" class="task-followup-list">
      <li
        v-for="(item, index) in localItems"
        :key="item.id"
        class="task-followup"
        :class="{ 'task-followup--unchecked': !item.checked }"
        :data-fuid="item.id"
        @pointerdown="onPointerDown($event, index)"
      >
        <span class="task-followup-drag" title="拖动调整顺序">⋮⋮</span>
        <button
          type="button"
          class="task-followup-check"
          :title="item.checked ? '点击取消执行' : '点击恢复执行'"
          @click="toggleFollowUp(item)"
        >{{ item.checked ? '☑' : '☐' }}</button>
        <span class="task-followup-text">{{ item.text }}</span>
      </li>
    </ul>
    <div class="task-followup-add">
      <input
        v-model="newFollow"
        class="task-followup-input"
        placeholder="补充后续计划…"
        @keydown.enter.prevent="addFollowUp"
      />
      <SoloButton label="添加" @click="addFollowUp" />
    </div>
    <div class="task-followup-hint">{{ props.hint || '可拖动调整执行顺序，取消勾选表示暂不执行；可在底部补充后续计划。' }}</div>
  </div>
</template>
