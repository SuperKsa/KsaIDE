<script setup>
// 应用根组件：标题栏 + 左右两列（含左列拖拽条）+ 全局浮层（右键菜单 / 弹窗）
// 全局快捷键：Ctrl+滚轮分区缩放（编辑器内缩放字号 / 外部缩放界面）、Ctrl+W 按焦点关闭或退出确认
import { onBeforeUnmount, onMounted } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { useRightStore } from '@/stores/rightStore.js';
import { useEditorSettingsStore } from '@/stores/editorSettingsStore.js';
import { openModal } from '@/services/modal.js';
import NoticeModal from '@/components/modals/NoticeModal.vue';
import Resizer from '@/components/common/Resizer.vue';
import ContextMenuHost from '@/components/common/ContextMenuHost.vue';
import ModalHost from '@/components/common/ModalHost.vue';
import ApprovalHost from '@/components/common/ApprovalHost.vue';
import TitleBar from '@/views/TitleBar.vue';
import LeftPane from '@/views/LeftPane.vue';
import RightPane from '@/views/RightPane.vue';

const appStore = useAppStore();
const rightStore = useRightStore();
const editorSettings = useEditorSettingsStore();

const leftMin = 320;
const leftMax = () => Math.max(320, Math.min(760, window.innerWidth - 520));
const getLeftWidth = () => appStore.leftWidth;
const onResizeLeft = (width) => appStore.resizeLeft(width);

let uiZoom = 1;
// 最近一次鼠标按下的区域：Ctrl+W 以“鼠标焦点区域”为准（左列/标题栏=退出确认，右列=关闭当前文件/终端）
let lastPointerPane = '';

// —— 关闭未保存文件 / 退出确认（与壳层握手）——
const dirtyFileTitles = () => rightStore.dirtyIds.map((id) => {
  const file = rightStore.openFiles.find((item) => item.id === id);
  return file ? file.title : id;
});
const showQuitConfirm = () => {
  if (document.querySelector('.quit-confirm')) return;
  const dirty = dirtyFileTitles();
  const lines = [];
  if (dirty.length) {
    lines.push(`有 ${dirty.length} 个文件尚未保存：`);
    dirty.slice(0, 8).forEach((title) => lines.push(title));
    if (dirty.length > 8) lines.push(`…另有 ${dirty.length - 8} 个文件`);
    lines.push('退出后这些修改将丢失。');
  } else {
    lines.push('当前没有未保存的更改，确认退出 SoloStudio？');
  }
  openModal({
    title: '退出 SoloStudio',
    className: 'quit-confirm',
    component: NoticeModal,
    props: {
      lines,
      actions: [
        { label: '取消', onClick: () => window.soloBridge.cancelAppClose() },
        { label: dirty.length ? '仍然退出' : '退出', kind: 'danger', onClick: () => window.soloBridge.confirmAppClose() },
      ],
    },
  });
};

// —— Ctrl+滚轮：编辑器内缩放代码字号，外部缩放整界面 ——
const onWheel = (event) => {
  if (!(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  const target = event.target;
  if (target && target.closest && target.closest('.monaco-editor')) {
    editorSettings.adjustFontSize(event.deltaY < 0 ? 1 : -1);
    return;
  }
  const step = event.deltaY < 0 ? 0.1 : -0.1;
  uiZoom = Math.min(1.6, Math.max(0.7, Math.round((uiZoom + step) * 10) / 10));
  localStorage.setItem('solo.uiZoom', String(uiZoom));
  window.soloBridge.setZoomFactor(uiZoom);
};

// 记录鼠标所在区域（左列沟通区 / 右列编辑区 / 其他），供 Ctrl+W 判定焦点
const onPointerDown = (event) => {
  const target = event.target;
  if (!target || !target.closest) return;
  if (target.closest('.pane-right')) lastPointerPane = 'right';
  else lastPointerPane = 'left';
};

// —— Ctrl/Cmd+W：按鼠标焦点区域关闭（右列编辑器/预览关当前文件；右列终端关当前终端；左列或无焦点弹退出确认）——
const onKeydown = (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
  if (event.key !== 'w' && event.key !== 'W') return;
  event.preventDefault();
  const active = document.activeElement;
  const inEditor = active && active.closest && active.closest('.editor-host');
  const inTerminal = active && active.closest && active.closest('.terminal-section');
  const mouseInRight = lastPointerPane === 'right';
  const noPointerYet = !lastPointerPane;
  if (inTerminal && (mouseInRight || noPointerYet)) {
    rightStore.closeActiveTerminal();
    return;
  }
  if (mouseInRight || (noPointerYet && inEditor)) {
    if (appStore.rightMainView === 'editor' && rightStore.activeFileId) {
      rightStore.closeActiveFile();
      return;
    }
  }
  window.soloBridge.windowClose();
};

onMounted(() => {
  uiZoom = Math.min(1.6, Math.max(0.7, Number(localStorage.getItem('solo.uiZoom')) || 1));
  window.soloBridge.setZoomFactor(uiZoom);
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('wheel', onWheel, { passive: false, capture: true });
  window.addEventListener('keydown', onKeydown, true);
  // 主进程 close 拦截后发起的退出确认（双通道：新握手 + 旧 quitRequested）
  window.soloBridge.onAppBeforeClose(() => showQuitConfirm());
  window.soloBridge.onQuitRequested(showQuitConfirm);
  window.soloBridge.onCoreExited((payload) => {
    console.log('[renderer] 内核已退出', payload);
    appStore.markCoreExited(payload);
  });
  // 上报渲染层就绪，触发 main 补发加载前到达的 core 消息
  window.soloBridge.notifyRendererReady();
});
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', onPointerDown, true);
  window.removeEventListener('wheel', onWheel, true);
  window.removeEventListener('keydown', onKeydown, true);
});
</script>

<template>
  <TitleBar />
  <main class="workspace">
    <LeftPane />
    <Resizer
      class-name="resizer--left"
      axis="x"
      :sign="1"
      :min="leftMin"
      :max="leftMax"
      :get-value="getLeftWidth"
      :on-resize="onResizeLeft"
    />
    <RightPane />
  </main>
  <ApprovalHost />
  <ContextMenuHost />
  <ModalHost />
</template>
