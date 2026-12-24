<script setup>
// 文件树组件：彩色文件图标、单击选中/打开、双击目录展开收起、右键统一菜单
// 展开态保存在组件内部：刷新节点时保持当前展开态（仅首次加载应用节点自带的 expanded）
import { computed, ref, watch } from 'vue';
import SoloIcon from './SoloIcon.vue';
import SoloFileIcon from './SoloFileIcon.vue';
import { showContextMenu } from '@/services/contextMenu.js';

const props = defineProps({
  nodes: { type: Array, default: () => [] },
  className: { type: String, default: '' },
  menuActions: { type: Array, default: () => [] },
  onSelect: { type: Function, default: null },
  onAction: { type: Function, default: null },
  onExpandChange: { type: Function, default: null },
  onLoadChildren: { type: Function, default: null },
});

const expandedIds = ref(new Set());
const selectedId = ref(null);
const pendingLoads = ref(new Set());
const expandAllMode = ref(false);
let initialized = false;

const walkFolders = (list, visit) => {
  (list || []).forEach((node) => {
    if (node.kind !== 'folder') return;
    visit(node);
    if (node.children) walkFolders(node.children, visit);
  });
};
const findNode = (id) => {
  let found = null;
  walkFolders(props.nodes, (node) => { if (node.id === id) found = node; });
  return found;
};
const notifyExpand = () => {
  if (props.onExpandChange) props.onExpandChange({ hasExpanded: expandedIds.value.size > 0, expandedIds: [...expandedIds.value] });
};
const setExpanded = (next) => {
  expandedIds.value = new Set(next);
};

const requestLoad = async (node) => {
  if (!props.onLoadChildren || !node || node.kind !== 'folder' || node.children !== undefined || pendingLoads.value.has(node.id)) return;
  const nextPending = new Set(pendingLoads.value);
  nextPending.add(node.id);
  pendingLoads.value = nextPending;
  try {
    await Promise.resolve(props.onLoadChildren(node));
  } catch {
    /* 加载失败：下一轮刷新可重试 */
  }
  const afterPending = new Set(pendingLoads.value);
  afterPending.delete(node.id);
  pendingLoads.value = afterPending;
  setExpanded(expandedIds.value);
};
const loadExpandedMissing = () => {
  walkFolders(props.nodes, (node) => {
    if (expandedIds.value.has(node.id) && node.children === undefined) requestLoad(node);
  });
};

watch(
  () => props.nodes,
  (next) => {
    const current = new Set(expandedIds.value);
    if (!initialized) {
      initialized = true;
      walkFolders(next, (node) => { if (node.expanded) current.add(node.id); });
    }
    if (expandAllMode.value) walkFolders(next, (node) => current.add(node.id));
    setExpanded(current);
    loadExpandedMissing();
    notifyExpand();
  },
  { immediate: true }
);

const toggleExpand = (id) => {
  expandAllMode.value = false;
  const next = new Set(expandedIds.value);
  if (next.has(id)) next.delete(id);
  else {
    next.add(id);
    requestLoad(findNode(id));
  }
  setExpanded(next);
  notifyExpand();
};

const showMenu = (event, node) => {
  const items = props.menuActions
    .filter((action) => !action.visible || action.visible(node))
    .map((action) => {
      if (action.separator) return { separator: true };
      const disabled = typeof action.disabled === 'function' ? action.disabled(node) : action.disabled;
      return {
        label: action.label,
        danger: action.danger,
        disabled: !!disabled,
        onClick: () => { if (props.onAction) props.onAction(action.id, node); },
      };
    });
  showContextMenu({ x: event.clientX, y: event.clientY, items });
};

// 扁平化可见行：展开的目录后跟子行；子项尚未加载时显示加载占位
const visibleRows = computed(() => {
  const rows = [];
  const walk = (list, depth) => {
    (list || []).forEach((node) => {
      const isFolder = node.kind === 'folder';
      const expandedNow = expandedIds.value.has(node.id);
      rows.push({ type: 'node', node, depth, expanded: expandedNow, selected: node.id === selectedId.value });
      if (isFolder && expandedNow) {
        if (Array.isArray(node.children)) walk(node.children, depth + 1);
        else rows.push({ type: 'loading', node, depth: depth + 1 });
      }
    });
  };
  walk(props.nodes, 0);
  return rows;
});

const onRowClick = (node) => {
  selectedId.value = node.id;
  if (props.onSelect) props.onSelect(node);
};
const onRowDblClick = (event, node) => {
  if (node.kind !== 'folder') return;
  event.stopPropagation();
  toggleExpand(node.id);
};
const onRowContextMenu = (event, node) => {
  event.preventDefault();
  selectedId.value = node.id;
  showMenu(event, node);
};

const expandAll = () => {
  expandAllMode.value = true;
  const next = new Set(expandedIds.value);
  walkFolders(props.nodes, (node) => next.add(node.id));
  setExpanded(next);
  loadExpandedMissing();
  notifyExpand();
};
const collapseAll = () => {
  expandAllMode.value = false;
  setExpanded(new Set());
  notifyExpand();
};
const hasExpanded = () => expandedIds.value.size > 0;

defineExpose({ expandAll, collapseAll, hasExpanded });
</script>

<template>
  <div :class="['solo-tree', className]">
    <template v-for="(row, index) in visibleRows" :key="row.type === 'node' ? row.node.id : `loading-${row.node.id}`">
      <div
        v-if="row.type === 'loading'"
        class="solo-tree-row solo-tree-row--loading"
        :style="{ paddingLeft: `${4 + row.depth * 14}px` }"
      >
        <span class="solo-tree-label">加载中…</span>
      </div>
      <div
        v-else
        class="solo-tree-row"
        :class="{ 'solo-tree-row--selected': row.selected }"
        :data-node-id="row.node.id"
        :data-kind="row.node.kind"
        :style="{ paddingLeft: `${4 + row.depth * 14}px` }"
        @click="onRowClick(row.node)"
        @dblclick="onRowDblClick($event, row.node)"
        @contextmenu="onRowContextMenu($event, row.node)"
      >
        <span class="solo-tree-chevron" @click.stop="row.node.kind === 'folder' ? toggleExpand(row.node.id) : null">
          <SoloIcon v-if="row.node.kind === 'folder'" :name="row.expanded ? 'chevronDown' : 'chevronRight'" :size="9" />
        </span>
        <SoloFileIcon
          :name="row.node.label"
          :size="12"
          :folder="row.node.kind === 'folder'"
          :expanded="row.expanded"
        />
        <span class="solo-tree-label">{{ row.node.label }}</span>
      </div>
    </template>
  </div>
</template>
