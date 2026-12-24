// 渲染层入口（electron-vite + Vue 3 + Pinia）
// 前端只经 api/client.js 访问 core 后端的 REST/SSE；状态集中在 Pinia stores；界面由 .vue 组件树渲染
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import './styles/theme.css';
import './styles/layout.css';
import './styles/right.css';
import './styles/controls.css';
import './styles/mission.css';
import './styles/taskcard.css';
import 'xterm/css/xterm.css';
import { useAppStore } from './stores/appStore.js';
import { useRightStore, mediaKind } from './stores/rightStore.js';
import { useEditorSettingsStore } from './stores/editorSettingsStore.js';
import { closeContextMenu } from './services/contextMenu.js';
import { resolve as resolveComment } from './lib/commentHover.js';

const app = createApp(App);
const pinia = createPinia();
app.use(pinia);

const appStore = useAppStore(pinia);
const rightStore = useRightStore(pinia);
const editorSettings = useEditorSettingsStore(pinia);

// core 事件经 main 转发：事件只驱动 Pinia store 增量拉取/合并，真值始终是 REST
window.soloBridge.onCoreEvent((payload) => appStore.handleCoreEvent(payload));

// 内核就绪看门狗：12s 内没收到 coreReady 地址即转超时态，视图出错误态与【重试连接】
setTimeout(() => {
  if (appStore.coreStatus === 'connecting' && !appStore.coreLan) appStore.coreStatus = 'timeout';
}, 12000);

app.mount('#app');

// 白盒探针/调试兼容出口：由入口层显式暴露；业务代码内部不使用（组件只经 import 使用 store/API）
const snapshotOf = (store, getterKeys = []) => () => {
  const snap = { ...store.$state };
  getterKeys.forEach((key) => { snap[key] = store[key]; });
  return snap;
};
window.soloApp = {
  stores: {
    appStore: {
      store: {
        get: snapshotOf(appStore, [
          'activeTask', 'mainSession', 'activeMission', 'missionBusy',
          'visibleDiscussions', 'activeDiscussion', 'currentMessages', 'currentSubmeetings',
          'activeSubmeeting', 'enabledModels', 'selectedModelInfo', 'boardMission', 'currentMission', 'boardMissions',
        ]),
      },
      actions: appStore,
      selectors: {
        activeTask: () => appStore.activeTask,
        mainSession: () => appStore.mainSession,
        activeMission: () => appStore.activeMission,
        missionBusy: () => appStore.missionBusy,
        visibleDiscussions: () => appStore.visibleDiscussions,
        activeDiscussion: () => appStore.activeDiscussion,
        currentMessages: () => appStore.currentMessages,
        currentSubmeetings: () => appStore.currentSubmeetings,
        activeSubmeeting: () => appStore.activeSubmeeting,
        enabledModels: () => appStore.enabledModels,
        selectedModelInfo: () => appStore.selectedModelInfo,
        boardMission: () => appStore.boardMission,
        currentMission: () => appStore.currentMission,
        boardMissions: () => appStore.boardMissions,
      },
    },
    rightStore: {
      store: { get: snapshotOf(rightStore) },
      actions: rightStore,
      mediaKind,
    },
    editorSettings: {
      store: { get: snapshotOf(editorSettings) },
      actions: editorSettings,
    },
  },
  ui: {
    closeContextMenu,
    commentHover: { resolve: resolveComment },
  },
};
