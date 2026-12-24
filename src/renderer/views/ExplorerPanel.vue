<script setup>
// 资源管理器侧栏主体：.explorer-view（根行 + 文件树 + 右键菜单）与 GitPanel 互斥显隐
// 双击目录展开收起（SoloTree 内置）、彩色图标、折叠/展开两态按钮、刷新保持展开态
import { computed, ref } from 'vue';
import { useRightStore } from '@/stores/rightStore.js';
import { useAppStore } from '@/stores/appStore.js';
import { openModal } from '@/services/modal.js';
import SoloIcon from '@/components/common/SoloIcon.vue';
import SoloIconButton from '@/components/common/SoloIconButton.vue';
import SoloTree from '@/components/common/SoloTree.vue';
import PromptModal from '@/components/modals/PromptModal.vue';
import NoticeModal from '@/components/modals/NoticeModal.vue';
import GitPanel from './GitPanel.vue';

const rightStore = useRightStore();
const appStore = useAppStore();

const treeRef = ref(null);
const rootCollapsed = ref(false);
const hasExpanded = ref(false);

const root = computed(() => rightStore.tree[0] || null);
const treeNodes = computed(() => (root.value ? root.value.children || [] : []));
const rootLabel = computed(() => (root.value ? root.value.label : '未打开项目'));
const treeLoadingVisible = computed(() => !!rightStore.treeLoading && !rightStore.tree.length);
const toggleTitle = computed(() => (hasExpanded.value ? '折叠全部' : '展开全部'));
const toggleIcon = computed(() => (hasExpanded.value ? 'chevronUp' : 'chevronDown'));
const showExplorer = computed(() => rightStore.sidebarTab === 'explorer');

const sepLocal = () => rightStore.pathSep || '\\';
const joinPath = (dir, name) => (dir.endsWith('/') || dir.endsWith('\\') ? `${dir}${name}` : `${dir}${sepLocal()}${name}`);
const parentOf = (target) => {
  const normalized = target.replace(/[\\/]+$/, '');
  const index = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'));
  if (index <= 0) return normalized.slice(0, 1) || normalized;
  return normalized.slice(0, index);
};
const rootId = () => (rightStore.tree[0] && rightStore.tree[0].id) || '';

const promptName = (title, initial, done) => {
  openModal({
    title,
    component: PromptModal,
    props: { initial, inputClass: 'menu-prompt-input', confirmLabel: '确定', onSubmit: done },
  });
};

const confirmRemove = (node) => {
  openModal({
    title: '删除',
    component: NoticeModal,
    props: {
      lines: [`确认删除 ${node.kind === 'folder' ? '文件夹' : '文件'}「${node.label}」？此操作不可恢复。`],
      actions: [
        { label: '取消' },
        { label: '删除', kind: 'danger', onClick: () => rightStore.removeFile(node.id) },
      ],
    },
  });
};

const showRemoteNotice = () => {
  openModal({
    title: '打开文件位置',
    component: NoticeModal,
    props: { lines: ['远程项目文件位于远程主机，无法在本地资源管理器中定位。'], actions: [{ label: '知道了', kind: 'primary' }] },
  });
};

const menuAction = (actionId, node) => {
  const isRoot = node.id === rootId();
  switch (actionId) {
    case 'open':
      rightStore.openFile(node.id, node.label);
      break;
    case 'copyPath':
      rightStore.copyPath(node.id);
      break;
    case 'copyRelative':
      rightStore.copyRelativePath(node.id);
      break;
    case 'addToChat':
      appStore.addToComposer('pathRef', { path: node.id, name: node.label });
      break;
    case 'reveal':
      if (!rightStore.revealInFileManager(node.id)) showRemoteNotice();
      break;
    case 'newFile':
    case 'newFolder': {
      const dir = node.kind === 'folder' ? node.id : parentOf(node.id);
      const isDir = actionId === 'newFolder';
      promptName(isDir ? '新建文件夹' : '新建文件', '', (name) => rightStore.createEntry(joinPath(dir, name), isDir ? 'dir' : 'file'));
      break;
    }
    case 'rename':
      if (isRoot) return;
      promptName('重命名', node.label, (name) => rightStore.renameFile(node.id, joinPath(parentOf(node.id), name)));
      break;
    case 'delete':
      if (isRoot) return;
      confirmRemove(node);
      break;
    default:
  }
};

const menuActions = [
  { id: 'open', label: '打开' },
  { id: 'newFile', label: '新建文件' },
  { id: 'newFolder', label: '新建文件夹' },
  { id: 'rename', label: '重命名', disabled: (node) => node.id === rootId() },
  { id: 'delete', label: '删除', danger: true, disabled: (node) => node.id === rootId() },
  { separator: true },
  { id: 'copyPath', label: '复制路径' },
  { id: 'copyRelative', label: '复制相对路径' },
  { id: 'addToChat', label: '添加到对话' },
  { id: 'reveal', label: '打开文件位置（电脑文件夹）' },
];

const onSelect = (node) => {
  if (node.kind === 'file') rightStore.openFile(node.id, node.label);
};
const onExpandChange = (payload) => {
  hasExpanded.value = !!payload.hasExpanded;
};
const onLoadChildren = (node) => rightStore.loadFolder(node.id);

const onToggleExpand = (event) => {
  event.stopPropagation();
  if (!treeRef.value) return;
  if (treeRef.value.hasExpanded()) treeRef.value.collapseAll();
  else treeRef.value.expandAll();
  hasExpanded.value = treeRef.value.hasExpanded();
};

const newFileInRoot = () => promptName('新建文件', '', (name) => rightStore.createEntry(joinPath(rootId(), name), 'file'));
const newFolderInRoot = () => promptName('新建文件夹', '', (name) => rightStore.createEntry(joinPath(rootId(), name), 'dir'));

const toggleRoot = () => {
  rootCollapsed.value = !rootCollapsed.value;
};
</script>

<template>
  <div class="sidebar-body">
    <div class="explorer-view" :class="{ 'explorer-view--hidden': !showExplorer }">
      <div class="explorer-root">
        <span class="explorer-root-chevron" @click="toggleRoot">
          <SoloIcon :name="rootCollapsed ? 'chevronRight' : 'chevronDown'" :size="10" />
        </span>
        <span class="explorer-root-label">{{ rootLabel }}</span>
        <div class="explorer-tools">
          <SoloIconButton icon="newFile" title="新建文件" @click="newFileInRoot" />
          <SoloIconButton icon="newFolder" title="新建文件夹" @click="newFolderInRoot" />
          <button type="button" class="solo-icon-btn explorer-toggle-btn" :title="toggleTitle" @click="onToggleExpand">
            <span class="explorer-toggle-icon"><SoloIcon :name="toggleIcon" :size="12" /></span>
          </button>
          <SoloIconButton icon="refresh" title="刷新" @click="rightStore.refreshTree()" />
        </div>
      </div>
      <div class="explorer-tree-host" :class="{ 'explorer-tree-host--collapsed': rootCollapsed }">
        <SoloTree
          ref="treeRef"
          class-name="file-tree explorer-tree"
          :nodes="treeNodes"
          :menu-actions="menuActions"
          :on-select="onSelect"
          :on-action="menuAction"
          :on-expand-change="onExpandChange"
          :on-load-children="onLoadChildren"
        />
      </div>
      <div class="explorer-loading" :class="{ 'explorer-loading--visible': treeLoadingVisible }">正在加载目录…</div>
    </div>
    <GitPanel :class="{ 'source-control-view--hidden': showExplorer }" />
  </div>
</template>
