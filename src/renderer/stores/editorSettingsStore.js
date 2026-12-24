// 编辑器设置仓（Pinia + localStorage 持久化）：代码配色主题 / 快捷键系统 / 自动换行 / 字号
// EditorPane（应用设置）、SettingsPanel（修改设置）、App（Ctrl+滚轮缩放）共享同一份状态
import { defineStore } from 'pinia';

const defaults = { theme: 'soloDark', keymap: 'vscode', wordWrap: true, fontSize: 12 };
let saved = {};
try {
  saved = JSON.parse(localStorage.getItem('solo.editorSettings') || '{}');
} catch {
  saved = {};
}

export const useEditorSettingsStore = defineStore('editorSettings', {
  state: () => ({ ...defaults, ...saved }),

  actions: {
    persist() {
      localStorage.setItem('solo.editorSettings', JSON.stringify({
        theme: this.theme,
        keymap: this.keymap,
        wordWrap: this.wordWrap,
        fontSize: this.fontSize,
      }));
    },
    set(patch) {
      this.$patch(patch);
      this.persist();
    },
    setTheme(theme) { this.set({ theme }); },
    setKeymap(keymap) { this.set({ keymap }); },
    toggleWordWrap() { this.set({ wordWrap: !this.wordWrap }); },
    setFontSize(size) {
      const next = Math.max(10, Math.min(28, Math.round(Number(size) || 12)));
      this.set({ fontSize: next });
    },
    adjustFontSize(delta) {
      this.setFontSize(this.fontSize + delta);
    },
  },
});
