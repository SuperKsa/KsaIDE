<script setup>
// 后续计划（由原“后续启动建议”与“剩余未执行”合并更名）：任务结束后出现。
// 标题栏仅保留【全部启动】（二次确认后按当前排序依次启动选中的建议）；每条前面有 checkbox 默认选中，用户可取消；
// 支持拖动排序并持久化；已启动项置灰不可再选。
import { ref, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { useVerticalDrag } from '@/lib/useVerticalDrag.js';

const props = defineProps({
  items: { type: Array, default: () => [] },
  missionId: { type: String, default: '' },
});

const appStore = useAppStore();
const listEl = ref(null);
const startingAll = ref(false);
const localItems = ref(props.items.map((item) => ({ ...item })));
const checked = ref({});

const serialize = () => localItems.value.map((item) => ({
  id: item.id,
  text: item.text,
  status: item.status === 'started' ? 'started' : 'suggested',
}));

const persist = () => {
  if (!props.missionId) return Promise.resolve();
  return appStore.saveFollowUps(props.missionId, serialize()).catch((error) => {
    console.error('[FollowUpList] 保存后续计划失败:', error);
  });
};

const { dragState, onPointerDown } = useVerticalDrag({
  listRef: listEl,
  getItems: () => localItems.value,
  commitItems: (next) => { localItems.value = next; },
  idAttr: 'data-fuid',
  excludeSelector: 'button, input, select, textarea, a, label',
  ghostClass: 'task-followup--ghost',
  placeholderClass: 'task-followup--placeholder',
  bodyClass: 'is-dragging-followup',
  onDragEnd: () => persist(),
});

watch(
  () => props.items,
  (next) => {
    const rows = (next || []).map((item) => ({ ...item }));
    // 拖拽过程中以本地顺序为准，避免服务端回流打断手势
    if (!dragState.active) localItems.value = rows;
    const nextChecked = { ...checked.value };
    rows.forEach((item) => {
      if (!(item.id in nextChecked)) nextChecked[item.id] = item.status !== 'started';
      if (item.status === 'started') nextChecked[item.id] = false;
    });
    Object.keys(nextChecked).forEach((id) => {
      if (!rows.some((item) => item.id === id)) delete nextChecked[id];
    });
    checked.value = nextChecked;
  },
  { immediate: true, deep: true }
);

const toggleChecked = (item) => {
  if (item.status === 'started') return;
  checked.value = { ...checked.value, [item.id]: !checked.value[item.id] };
};

const startSelected = async () => {
  if (startingAll.value || !props.missionId) return;
  const selected = localItems.value.filter((item) => item.status !== 'started' && checked.value[item.id]);
  if (!selected.length) return;
  const confirmed = window.confirm(`确认按当前顺序启动选中的 ${selected.length} 条后续计划？`);
  if (!confirmed) return;
  startingAll.value = true;
  try {
    for (const item of selected) {
      try {
        await appStore.startFollowUp(props.missionId, item.id);
        checked.value = { ...checked.value, [item.id]: false };
      } catch (error) {
        console.error('[FollowUpList] 启动后续计划失败:', error);
      }
    }
  } finally {
    startingAll.value = false;
  }
};
</script>

<template>
  <div class="task-followups">
    <div class="task-followups-head">
      <div class="task-field-title">后续计划</div>
      <div class="task-followups-actions">
        <button
          type="button"
          class="task-followups-start-all"
          :disabled="startingAll || !localItems.some((item) => item.status !== 'started' && checked[item.id])"
          title="按当前排序依次启动选中的后续计划"
          @click="startSelected"
        >{{ startingAll ? '启动中…' : '全部启动' }}</button>
      </div>
    </div>
    <ul ref="listEl" class="task-followup-list">
      <li
        v-for="(item, index) in localItems"
        :key="item.id"
        class="task-followup"
        :class="{ 'task-followup--started': item.status === 'started', 'task-followup--unchecked': item.status !== 'started' && !checked[item.id] }"
        :data-fuid="item.id"
        @pointerdown="onPointerDown($event, index)"
      >
        <span class="task-followup-drag" title="拖动调整顺序">⋮⋮</span>
        <label class="task-followup-check" title="取消选中则本次不启动">
          <input
            type="checkbox"
            :checked="item.status === 'started' ? false : !!checked[item.id]"
            :disabled="item.status === 'started'"
            @change="toggleChecked(item)"
          />
        </label>
        <span class="task-followup-text">{{ item.text }}</span>
        <span v-if="item.status === 'started'" class="task-followup-done">已启动</span>
      </li>
    </ul>
  </div>
</template>
