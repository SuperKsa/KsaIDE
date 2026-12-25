<script setup>
// 工作安排块：战略级决策视图——只呈现与就地编辑「岗位 + 标题 + 说明」，不提供岗位切换与前置依赖切换。
// 可编辑态点击标题/说明/目标就地修改；拖拽排序；确认按钮放在标题行右侧。
import { nextTick, ref, watch } from 'vue';
import SoloButton from './SoloButton.vue';
import { useAppStore } from '@/stores/appStore.js';
import { useVerticalDrag } from '@/lib/useVerticalDrag.js';

const props = defineProps({
  missionId: { type: String, required: true },
  plan: { type: Object, required: true },
  editable: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['open-subtask']);

const appStore = useAppStore();
const listEl = ref(null);
const overviewInput = ref(null);
const localItems = ref([]);
const localOverview = ref('');
const saving = ref(false);
const confirming = ref(false);
const errorMsg = ref('');
const editingField = ref(null); // { itemId, field: 'title' | 'detail' }
const fieldDraft = ref('');
const editingOverview = ref(false);
const overviewDraft = ref('');

let persistQueue = Promise.resolve();
let pendingSaves = 0;
let lastSaveFailed = false;

const cloneItems = (items) => (items || []).map((item) => ({ ...item, dependsOn: [...(item.dependsOn || [])] }));

const syncFromProps = () => {
  localItems.value = cloneItems(props.plan && props.plan.items);
  localOverview.value = (props.plan && props.plan.overview) || '';
};

const persist = () => {
  const payload = { overview: localOverview.value, items: cloneItems(localItems.value) };
  pendingSaves += 1;
  const run = async () => {
    saving.value = true;
    try {
      await appStore.saveWorkPlan(props.missionId, payload);
      lastSaveFailed = false;
      errorMsg.value = '';
    } catch (error) {
      lastSaveFailed = true;
      errorMsg.value = error.message || '工作安排保存失败';
      if (props.editable) syncFromProps();
    } finally {
      saving.value = false;
      pendingSaves -= 1;
      if (pendingSaves === 0) {
        nextTick(() => { if (!dragState.active) syncFromProps(); });
      }
    }
  };
  persistQueue = persistQueue.then(run, run);
  return persistQueue;
};

const { dragState, onPointerDown } = useVerticalDrag({
  listRef: listEl,
  getItems: () => localItems.value,
  commitItems: (next) => { localItems.value = next; },
  idAttr: 'data-piid',
  ghostClass: 'work-plan-item--ghost',
  placeholderClass: 'work-plan-item--placeholder',
  bodyClass: 'is-dragging-work-plan',
  onDragEnd: () => { persist(); },
});

watch(() => props.plan, () => {
  if (dragState.active || pendingSaves > 0) return;
  syncFromProps();
}, { immediate: true });

watch(() => props.editable, (editable) => {
  if (!editable) {
    errorMsg.value = '';
    editingField.value = null;
    editingOverview.value = false;
  }
});

// 只有握住拖拽柄才进入排序，避免点击标题/说明时误触发拖拽
const onRowPointerDown = (event, index) => {
  if (!props.editable || !event.target.closest('.work-plan-drag')) return;
  onPointerDown(event, index);
};

const focusInline = () => {
  nextTick(() => {
    const el = listEl.value && listEl.value.querySelector('.work-plan-inline-input');
    if (!el) return;
    el.focus();
    if (typeof el.select === 'function' && el.tagName === 'INPUT') el.select();
  });
};

const isEditing = (item, field) => !!editingField.value
  && editingField.value.itemId === item.id && editingField.value.field === field;

const startEditField = (item, field) => {
  if (!props.editable) return;
  editingOverview.value = false;
  editingField.value = { itemId: item.id, field };
  fieldDraft.value = item[field] || '';
  focusInline();
};

const commitField = () => {
  if (!editingField.value) return;
  const { itemId, field } = editingField.value;
  const item = localItems.value.find((candidate) => candidate.id === itemId);
  const value = fieldDraft.value.trim();
  editingField.value = null;
  if (!item) return;
  if (field === 'title' && !value) return; // 标题不允许清空，取消即还原
  if ((item[field] || '') === value) return;
  item[field] = value;
  persist();
};

const cancelField = () => {
  editingField.value = null;
};

const onFieldKeydown = (event, field) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    cancelField();
    return;
  }
  if (event.key !== 'Enter') return;
  if (field === 'detail' && !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  commitField();
};

const startEditOverview = () => {
  if (!props.editable) return;
  editingField.value = null;
  overviewDraft.value = localOverview.value;
  editingOverview.value = true;
  nextTick(() => {
    const el = overviewInput.value;
    if (el && typeof el.focus === 'function') el.focus();
  });
};

const commitOverview = () => {
  if (!editingOverview.value) return;
  editingOverview.value = false;
  const value = overviewDraft.value.trim();
  if (value === localOverview.value) return;
  localOverview.value = value;
  persist();
};

const cancelOverview = () => {
  editingOverview.value = false;
};

// 已确认计划项第三行：该岗位最新动作，让用户直观看到岗位在干活
const actionText = (subtask) => {
  if (!subtask) return '';
  if (subtask.latestAction && ['running', 'paused', 'done'].includes(subtask.status)) {
    const action = subtask.latestAction;
    return `${action.title}${action.detail ? ` · ${action.detail}` : ''}`;
  }
  if (subtask.status === 'done') return subtask.resultSummary || '已完成交付';
  if (subtask.status === 'running') return '正在准备执行…';
  if (subtask.status === 'paused') return subtask.pausedReason ? `已暂停 · ${subtask.pausedReason}` : '已暂停，可继续';
  return '等待开始';
};

const confirm = async () => {
  if (confirming.value || props.busy) return;
  confirming.value = true;
  errorMsg.value = '';
  editingField.value = null;
  editingOverview.value = false;
  try {
    await persist();
    if (lastSaveFailed) throw new Error(errorMsg.value || '工作安排保存失败');
    await appStore.confirmWorkPlan(props.missionId);
  } catch (error) {
    errorMsg.value = error.message || '确认失败';
  } finally {
    confirming.value = false;
  }
};
</script>

<template>
  <div class="task-plan work-plan">
    <div class="task-plan-head work-plan-head">
      <div class="work-plan-head-left">
        <span class="task-field-title">工作安排</span>
        <span v-if="editable" class="work-plan-meta">{{ localItems.length }} 项</span>
      </div>
      <SoloButton
        v-if="editable"
        class="work-plan-confirm"
        label="确认并开始"
        title="确认工作安排，开始执行"
        kind="primary"
        :disabled="busy || confirming"
        @click="confirm"
      />
    </div>

    <div v-if="editable || localOverview" class="task-plan-overview work-plan-overview">
      <template v-if="editingOverview">
        <input
          ref="overviewInput"
          v-model="overviewDraft"
          class="work-plan-overview-input"
          placeholder="一句话说明目标与交付结果"
          @blur="commitOverview"
          @keydown.enter.prevent="commitOverview"
          @keydown.esc.prevent="cancelOverview"
        />
      </template>
      <button
        v-else-if="editable"
        type="button"
        class="work-plan-overview-text work-plan-overview-trigger"
        :class="{ 'is-empty': !localOverview }"
        title="点击修改目标说明"
        @click.stop="startEditOverview"
      >{{ localOverview || '添加目标说明…' }}</button>
      <span v-else class="work-plan-overview-text">{{ localOverview }}</span>
    </div>

    <ul ref="listEl" class="work-plan-list">
      <li
        v-for="(item, index) in localItems"
        :key="item.id"
        class="task-plan-item work-plan-item"
        :class="{ 'work-plan-item--editable': editable, 'work-plan-item--clickable': !editable && !!item.subtask }"
        :data-piid="item.id"
        :role="!editable && item.subtask ? 'button' : null"
        :tabindex="!editable && item.subtask ? 0 : null"
        @pointerdown="onRowPointerDown($event, index)"
        @click="!editable && item.subtask ? emit('open-subtask', item.subtask) : null"
        @keydown.enter.prevent="!editable && item.subtask ? emit('open-subtask', item.subtask) : null"
      >
        <span v-if="editable" class="work-plan-drag" title="拖动调整顺序">⋮⋮</span>

        <span class="task-role-tag work-plan-role">{{ item.roleLabel || item.role }}</span>

        <input
          v-if="isEditing(item, 'title')"
          v-model="fieldDraft"
          class="work-plan-inline-input work-plan-title-input"
          @blur="commitField"
          @keydown="onFieldKeydown($event, 'title')"
        />
        <button
          v-else-if="editable"
          type="button"
          class="task-plan-text work-plan-title work-plan-title-trigger"
          title="点击修改标题"
          @click.stop="startEditField(item, 'title')"
        >{{ item.title }}</button>
        <span v-else class="task-plan-text work-plan-title">{{ item.title }}</span>

        <span v-if="!editable && item.taskStatusText" class="work-plan-task-meta">
          <span v-if="item.taskTimeText" class="work-plan-task-time">{{ item.taskTimeText }}</span>
          <span class="work-plan-task-status" :class="`task-tone--${item.taskStatusTone || 'idle'}`">{{ item.taskStatusText }}</span>
          <span class="work-plan-task-open" aria-hidden="true">›</span>
        </span>

        <div class="work-plan-detail-line">
          <textarea
            v-if="isEditing(item, 'detail')"
            v-model="fieldDraft"
            class="work-plan-inline-input work-plan-detail-input"
            rows="2"
            @blur="commitField"
            @keydown="onFieldKeydown($event, 'detail')"
          ></textarea>
          <button
            v-else-if="editable"
            type="button"
            class="work-plan-detail-text work-plan-detail-trigger"
            :class="{ 'is-empty': !item.detail }"
            title="点击修改职责与说明"
            @click.stop="startEditField(item, 'detail')"
          >{{ item.detail || '点击补充说明…' }}</button>
          <span v-else class="work-plan-detail-text">{{ item.detail }}</span>
        </div>
        <div
          v-if="!editable && item.subtask"
          class="work-plan-action-line"
          :class="{ 'work-plan-action-line--running': item.subtask.status === 'running' }"
        >
          <span class="subtask-action-dot" :class="`subtask-action-dot--${item.subtask.status || 'pending'}`"></span>
          <span class="work-plan-action-text">{{ actionText(item.subtask) }}</span>
        </div>
      </li>
    </ul>

    <div v-if="errorMsg" class="work-plan-error">{{ errorMsg }}</div>
  </div>
</template>
