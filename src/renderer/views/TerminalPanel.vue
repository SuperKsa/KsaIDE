<script setup>
// 终端区：xterm 实例 + SSE 输出流 + 输入回传（每终端一份，视图私有缓存不进 store）
// SSE 断开由 EventSource 自动重连；终端退出事件到达即关流；终端区高度拖拽变化时重新 fit
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { useRightStore } from '@/stores/rightStore.js';

const rightStore = useRightStore();
const mountEl = ref(null);
const entries = new Map(); // 终端 id → { term, fitAddon, es, host }
let activeId = null;
let prevHeight = 0;
let stopWatch = null;

const ensureEntry = (id) => {
  if (entries.has(id)) return entries.get(id);
  const term = new Terminal({
    fontSize: 12,
    fontFamily: 'Consolas, "Courier New", monospace',
    cursorBlink: true,
    scrollback: 5000,
    theme: { background: '#252526', foreground: '#d4d4d4', cursor: '#aeafad', selectionBackground: '#264f78' },
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  const host = document.createElement('div');
  host.className = 'terminal-xterm';
  term.open(host);
  term.onData((data) => rightStore.sendInput(id, data));
  term.onResize(({ cols, rows }) => rightStore.sendResize(id, cols, rows));
  host.addEventListener('click', () => term.focus());

  // SSE：输出即推，晚订阅先回放缓冲（提示符不丢）
  const es = new EventSource(`${rightStore.lan}/api/terminals/${id}/stream`);
  es.onmessage = (event) => {
    const payload = JSON.parse(event.data);
    if (payload.type === 'output') term.write(payload.data);
    if (payload.type === 'exit') es.close();
  };
  const entry = { term, fitAddon, es, host };
  entries.set(id, entry);
  return entry;
};

const release = (id) => {
  const entry = entries.get(id);
  if (!entry) return;
  entries.delete(id);
  entry.es.close();
  entry.host.remove();
  // 先让 xterm 已排期的 Viewport 刷新跑完一帧再销毁实例，避免销毁后刷新读到空 dimensions 抛错
  requestAnimationFrame(() => {
    setTimeout(() => {
      try { entry.term.dispose(); } catch { /* 实例已释放 */ }
    }, 0);
  });
};

const fitActive = () => {
  if (!activeId) return;
  const entry = entries.get(activeId);
  if (entry) entry.fitAddon.fit();
};

const sync = () => {
  const mount = mountEl.value;
  if (!mount) return;
  const liveIds = new Set(rightStore.terminals.map((terminal) => terminal.id));
  for (const id of [...entries.keys()]) {
    if (!liveIds.has(id)) release(id);
  }
  if (rightStore.terminalHeight !== prevHeight) {
    prevHeight = rightStore.terminalHeight;
    requestAnimationFrame(fitActive);
  }
  if (rightStore.activeTerminalId !== activeId) {
    activeId = rightStore.activeTerminalId;
    if (activeId) {
      const id = activeId;
      const entry = ensureEntry(id);
      if (mount.firstChild !== entry.host) mount.replaceChildren(entry.host);
      requestAnimationFrame(() => {
        if (!entries.has(id)) return;
        const live = entries.get(id);
        live.fitAddon.fit();
        live.term.focus();
      });
    } else {
      mount.replaceChildren();
    }
  }
};

onMounted(() => {
  sync();
  stopWatch = rightStore.$subscribe(() => sync(), { detached: true });
  window.addEventListener('resize', fitActive);
});

onBeforeUnmount(() => {
  if (stopWatch) stopWatch();
  window.removeEventListener('resize', fitActive);
  for (const id of [...entries.keys()]) release(id);
});
</script>

<template>
  <div ref="mountEl" class="terminal-content"></div>
</template>
