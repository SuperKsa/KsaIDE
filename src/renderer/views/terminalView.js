// 终端区视图：xterm 实例 + SSE 输出流 + 输入回传（每终端一份，视图私有缓存不进 store）
// SSE 断开由 EventSource 自动重连；终端退出事件到达即关流；终端区高度拖拽变化时重新 fit
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createTerminalView = ({ store, actions, mount }) => {
    const entries = new Map(); // 终端 id → { term, fitAddon, es, host }
    let activeId = null;
    let prevHeight = 0;

    const ensureEntry = (id) => {
      if (entries.has(id)) return entries.get(id);

      const term = new window.Terminal({
        fontSize: 12,
        fontFamily: 'Consolas, "Courier New", monospace',
        cursorBlink: true,
        scrollback: 5000,
        theme: { background: '#252526', foreground: '#d4d4d4', cursor: '#aeafad', selectionBackground: '#264f78' },
      });
      const fitAddon = new window.FitAddon.FitAddon();
      term.loadAddon(fitAddon);
      const host = ui.el('div', 'terminal-xterm');
      term.open(host);
      term.onData((data) => actions.sendInput(id, data));
      term.onResize(({ cols, rows }) => actions.sendResize(id, cols, rows));
      host.addEventListener('click', () => term.focus());

      // SSE：输出即推，晚订阅先回放缓冲（提示符不丢）
      const es = new EventSource(`${store.get().lan}/api/terminals/${id}/stream`);
      es.onmessage = (event) => {
        const payload = JSON.parse(event.data);
        if (payload.type === 'output') term.write(payload.data);
        if (payload.type === 'exit') es.close(); // 终端已关闭，停止重连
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
      // 先让 xterm 已排期的 Viewport 刷新跑完一帧再销毁实例：避免销毁后刷新读到空 dimensions 抛错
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

    window.addEventListener('resize', fitActive);

    store.subscribe((state) => {
      const liveIds = new Set(state.terminals.map((terminal) => terminal.id));
      for (const id of [...entries.keys()]) {
        if (!liveIds.has(id)) release(id); // 被关闭的终端：断流 + 释放 xterm
      }

      // 终端区拖拽改高：下一帧等布局落定后再 fit，行列跟上新尺寸
      if (state.terminalHeight !== prevHeight) {
        prevHeight = state.terminalHeight;
        requestAnimationFrame(fitActive);
      }

      if (state.activeTerminalId !== activeId) {
        activeId = state.activeTerminalId;
        if (activeId) {
          const id = activeId;
          const entry = ensureEntry(id);
          if (mount.firstChild !== entry.host) mount.replaceChildren(entry.host);
          // 挂载后才有尺寸，再 fit（首帧行列与窗口变化都靠它）
          requestAnimationFrame(() => {
            if (!entries.has(id)) return; // 首帧前终端已被关闭，不再对已释放实例 fit
            const live = entries.get(id);
            live.fitAddon.fit();
            live.term.focus();
          });
        } else {
          mount.replaceChildren();
        }
      }
    });
  };
})();
