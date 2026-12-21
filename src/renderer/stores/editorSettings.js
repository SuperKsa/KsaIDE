// 编辑器设置仓（localStorage 持久化）：代码配色主题 / 快捷键系统 / 自动换行 / 字号
// editorView（应用设置）、settingsPanel（修改设置）、app（整界面缩放）共享同一份状态
(function () {
  const stores = window.soloStores;
  const defaults = { theme: 'soloDark', keymap: 'vscode', wordWrap: true, fontSize: 12 };
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem('solo.editorSettings') || '{}');
  } catch {
    saved = {};
  }
  const store = stores.createStore({ ...defaults, ...saved });

  const persist = () => {
    const state = store.get();
    localStorage.setItem('solo.editorSettings', JSON.stringify({
      theme: state.theme, keymap: state.keymap, wordWrap: state.wordWrap, fontSize: state.fontSize,
    }));
  };

  const actions = {
    set(patch) {
      store.set(patch);
      persist();
    },
    setTheme(theme) { actions.set({ theme }); },
    setKeymap(keymap) { actions.set({ keymap }); },
    toggleWordWrap() { actions.set({ wordWrap: !store.get().wordWrap }); },
    setFontSize(size) {
      const next = Math.max(10, Math.min(28, Math.round(Number(size) || 12)));
      actions.set({ fontSize: next });
    },
    adjustFontSize(delta) {
      actions.setFontSize(store.get().fontSize + delta);
    },
  };

  stores.editorSettings = { store, actions };
})();
