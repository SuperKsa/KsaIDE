<script setup>
// 顶部标题栏：左段（项目 TAB + 添加菜单，宽度与左列对话区同步）
// 右段（【编辑器｜任务看板｜设置】视图 TAB + 拖拽留白 + 固定三个窗口系统按钮）
import { computed, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { showContextMenu } from '@/services/contextMenu.js';
import { openModal } from '@/services/modal.js';
import SoloTabRow from '@/components/common/SoloTabRow.vue';
import SoloIconButton from '@/components/common/SoloIconButton.vue';
import NoticeModal from '@/components/modals/NoticeModal.vue';
import RemoteModal from '@/components/modals/RemoteModal.vue';

const appStore = useAppStore();

const projectTabs = computed(() => appStore.openProjectIds
  .map((id) => appStore.projects.find((project) => project.id === id))
  .filter(Boolean)
  .map((project) => ({
    id: project.id,
    title: project.name,
    icon: project.kind === 'remote' ? 'cloud' : 'folder',
    closeable: true,
  })));

const mainTabs = [
  { id: 'editor', title: '编辑器', icon: 'editor', closeable: false },
  { id: 'board', title: '任务看板', icon: 'board', closeable: false },
  { id: 'settings', title: '设置', icon: 'settings', closeable: true },
];

const showError = (title, error) => {
  openModal({
    title,
    component: NoticeModal,
    props: { lines: [error.message || String(error)], actions: [{ label: '知道了', kind: 'primary' }] },
  });
};
const catchError = (title) => (error) => showError(title, error);

const onSelectProject = (id) => appStore.switchProject(id).catch(catchError('切换项目失败'));
const onProjectContext = (tab, event) => {
  showContextMenu({
    x: event.clientX,
    y: event.clientY,
    items: [
      { label: '关闭当前', onClick: () => appStore.closeProject(tab.id).catch(catchError('关闭项目失败')) },
      {
        label: '关闭其他',
        disabled: appStore.openProjectIds.length <= 1,
        onClick: () => appStore.closeOthers(tab.id).catch(catchError('关闭项目失败')),
      },
    ],
  });
};

const openRemoteModal = (initial = {}) => {
  openModal({ title: '连接远程主机', width: 480, component: RemoteModal, props: { initial } });
};

const onCreateProject = (event) => {
  const node = event.currentTarget || event.target;
  const rect = node.getBoundingClientRect();
  const recentItems = appStore.recentProjects.length
    ? appStore.recentProjects.map((project) => ({
      label: project.name,
      shortcut: project.kind === 'remote' ? `${project.user}@${project.host}` : project.root,
      onClick: () => {
        if (project.kind === 'remote') {
          if (appStore.openProjectIds.includes(project.id)) appStore.switchProject(project.id).catch(catchError('切换项目失败'));
          else openRemoteModal({ ...project, authType: project.authType || 'password' });
        } else {
          appStore.openLocalPath(project.root).catch(catchError('打开项目失败'));
        }
      },
    }))
    : [{ label: '暂无最近项目', disabled: true }];
  showContextMenu({
    x: rect.left,
    y: rect.bottom + 2,
    items: [
      { label: '打开文件夹', icon: 'folder', onClick: () => appStore.openLocalFolder().catch(catchError('打开文件夹失败')) },
      { label: '连接远程主机', icon: 'cloud', onClick: () => openRemoteModal() },
      { separator: true },
      { type: 'label', label: '最近' },
      ...recentItems,
    ],
  });
};

const minimizeWindow = () => window.soloBridge.windowMinimize();
const maximizeWindow = () => window.soloBridge.windowMaximize();
const closeWindow = () => window.soloBridge.windowClose();

// 系统任务栏/窗口标题跟随当前项目名
watch(
  () => (appStore.activeProject ? appStore.activeProject.name : 'SoloStudio'),
  (title) => { document.title = title; },
  { immediate: true }
);
</script>

<template>
  <header class="titlebar">
    <div class="titlebar-left">
      <SoloTabRow
        direction="horizontal"
        class-name="titlebar-projects"
        variant="title"
        :tabs="projectTabs"
        :active-id="appStore.activeProjectId"
        :show-create="true"
        create-icon="plus"
        create-title="添加项目"
        @select="onSelectProject"
        @reorder="(from, to) => appStore.reorderProjects(from, to)"
        @contextmenu="onProjectContext"
        @create="onCreateProject"
      />
    </div>
    <div class="titlebar-right">
      <SoloTabRow
        direction="horizontal"
        class-name="right-main-tabs"
        variant="title"
        :tabs="mainTabs"
        :active-id="appStore.rightMainView"
        @select="appStore.setRightMainView"
        @close="(id) => { if (id === 'settings') appStore.setRightMainView('editor'); }"
      />
      <div class="titlebar-drag-fill"></div>
      <div class="window-controls">
        <SoloIconButton icon="minimize" title="最小化" @click="minimizeWindow" />
        <SoloIconButton icon="maximize" title="最大化 / 还原" @click="maximizeWindow" />
        <SoloIconButton icon="close" title="关闭" class-name="window-btn--close" @click="closeWindow" />
      </div>
    </div>
  </header>
</template>
