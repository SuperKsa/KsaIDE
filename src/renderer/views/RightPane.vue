<script setup>
// 右列装配：编辑工作区（编辑器列 + 侧栏 + 终端区）| 任务看板 | 设置视图
import { computed, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { useRightStore } from '@/stores/rightStore.js';
import { showContextMenu } from '@/services/contextMenu.js';
import { openModal } from '@/services/modal.js';
import SoloTabRow from '@/components/common/SoloTabRow.vue';
import SoloButton from '@/components/common/SoloButton.vue';
import Resizer from '@/components/common/Resizer.vue';
import NoticeModal from '@/components/modals/NoticeModal.vue';
import EditorPane from './EditorPane.vue';
import ExplorerPanel from './ExplorerPanel.vue';
import OutlinePanel from './OutlinePanel.vue';
import TimelinePanel from './TimelinePanel.vue';
import TerminalPanel from './TerminalPanel.vue';
import TaskBoard from './TaskBoard.vue';
import SettingsPanel from './SettingsPanel.vue';

const appStore = useAppStore();
const rightStore = useRightStore();

const sidebarTabs = [
  { id: 'explorer', title: '资源管理器', icon: 'folder' },
  { id: 'scm', title: '源代码管理', icon: 'git' },
];

const fileTabs = computed(() => rightStore.openFiles.map((file) => ({
  id: file.id,
  title: rightStore.dirtyIds.includes(file.id) ? `${file.title} ●` : file.title,
  fileIcon: true,
  closeable: true,
  pinned: rightStore.pinnedIds.includes(file.id),
})));

const terminalTabs = computed(() => rightStore.terminals.map((terminal) => ({
  id: terminal.id,
  title: terminal.title,
  closeable: true,
})));

const gb = (bytes) => `${Math.round(bytes / 1024 ** 3)}GB`;
const monitorText = computed(() => {
  const { cpu, memUsed, memTotal } = rightStore.monitor;
  return `windows · CPU ${cpu}% · 内存 ${gb(memUsed)}/${gb(memTotal)}`;
});

const workspaceHidden = computed(() => appStore.rightMainView === 'settings' || appStore.rightMainView === 'board');
const connecting = computed(() => appStore.coreStatus === 'connecting');
const timedOut = computed(() => appStore.coreStatus === 'timeout');

const onFileContext = (tab, event) => {
  const pinned = rightStore.pinnedIds.includes(tab.id);
  showContextMenu({
    x: event.clientX,
    y: event.clientY,
    items: [
      { label: '关闭当前', onClick: () => rightStore.closeFile(tab.id) },
      { label: '关闭其他', onClick: () => rightStore.closeOtherFiles(tab.id) },
      { separator: true },
      { label: '复制路径', icon: 'copy', onClick: () => rightStore.copyPath(tab.id) },
      { label: '复制相对路径', onClick: () => rightStore.copyRelativePath(tab.id) },
      { label: '添加到对话', onClick: () => appStore.addToComposer('fileRef', { path: tab.id, title: tab.title }) },
      { separator: true },
      { label: pinned ? '取消固定' : '固定', checked: pinned, onClick: () => rightStore.togglePin(tab.id) },
      {
        label: '打开文件位置(电脑文件夹)',
        icon: 'folderOpen',
        onClick: () => {
          if (!rightStore.revealInFileManager(tab.id)) {
            openModal({
              title: '打开文件位置',
              component: NoticeModal,
              props: { lines: ['远程项目文件位于远程主机，无法在本地资源管理器中定位。'], actions: [{ label: '知道了', kind: 'primary' }] },
            });
          }
        },
      },
    ],
  });
};

// 拖动条取值/上限函数
const getSidebarWidth = () => rightStore.sidebarWidth;
const getTerminalHeight = () => rightStore.terminalHeight;
const terminalMax = () => Math.round(window.innerHeight * 0.6);

// appStore → 右列接线：core 地址、项目切换
watch(() => appStore.coreLan, (lan) => rightStore.setLan(lan), { immediate: true });
watch(
  () => appStore.activeProject,
  (project) => {
    rightStore.setProject(project ? { id: project.id, root: project.root, kind: project.kind } : null);
  },
  { immediate: true }
);
</script>

<template>
  <section class="pane pane-right">
    <div class="right-workspace" :class="{ 'right-workspace--hidden': workspaceHidden }">
      <div class="right-main">
        <div class="editor-column">
          <div class="file-tabbar">
            <SoloTabRow
              direction="horizontal"
              class-name="file-tabs"
              variant="file"
              :tabs="fileTabs"
              :active-id="rightStore.activeFileId"
              @select="rightStore.switchFile"
              @close="rightStore.closeFile"
              @reorder="(from, to) => rightStore.reorderFiles(from, to)"
              @contextmenu="onFileContext"
            />
          </div>
          <EditorPane />
        </div>
        <Resizer
          class-name="resizer--sidebar"
          axis="x"
          :min="180"
          :max="520"
          :get-value="getSidebarWidth"
          :on-resize="rightStore.resizeSidebar"
        />
        <aside class="right-sidebar" :style="{ width: `${rightStore.sidebarWidth}px` }">
          <div class="sidebar-tabs">
            <SoloTabRow
              direction="horizontal"
              class-name="sidebar-tabrow"
              variant="line"
              :tabs="sidebarTabs"
              :active-id="rightStore.sidebarTab"
              @select="rightStore.switchSidebarTab"
            />
          </div>
          <ExplorerPanel />
          <div class="sidebar-lower">
            <OutlinePanel />
            <TimelinePanel />
          </div>
        </aside>
      </div>
      <Resizer
        class-name="resizer--terminal"
        axis="y"
        :min="120"
        :max="terminalMax"
        :get-value="getTerminalHeight"
        :on-resize="rightStore.resizeTerminal"
      />
      <div class="terminal-section" :style="{ height: `${rightStore.terminalHeight}px` }">
        <div class="solo-statusbar terminal-title">
          <div class="solo-statusbar-left">终端</div>
          <div class="solo-statusbar-right">{{ monitorText }}</div>
        </div>
        <div class="terminal-body">
          <TerminalPanel />
          <SoloTabRow
            direction="vertical"
            class-name="terminal-tabs"
            variant="terminal"
            :tabs="terminalTabs"
            :active-id="rightStore.activeTerminalId"
            :show-create="true"
            create-icon="plus"
            create-title="新建终端"
            @select="rightStore.switchTerminal"
            @close="rightStore.closeTerminal"
            @create="rightStore.createTerminal()"
          />
        </div>
      </div>
    </div>

    <TaskBoard />
    <SettingsPanel />

    <div class="core-connecting" :class="{ 'core-connecting--visible': connecting }">
      <span class="loading-spinner"></span>
      <span class="loading-text">正在连接内核…</span>
    </div>
    <div class="core-error" :class="{ 'core-error--visible': timedOut }">
      <div class="core-error-icon">!</div>
      <div class="core-error-title">内核未就绪</div>
      <div class="core-error-hint">core 子进程未上报服务地址（127.0.0.1:7788）。请确认它已启动，然后重试连接。</div>
      <SoloButton label="重试连接" kind="primary" @click="appStore.retryCore()" />
    </div>
  </section>
</template>
