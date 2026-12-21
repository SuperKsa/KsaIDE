// 媒体预览视图：图片 / 音视频走 /api/file/raw 原始字节，不进 Monaco
// 预览容器可聚焦（点击/加载后聚焦）：Ctrl+W 焦点判定仍落在 .editor-host 内，关闭当前文件不失效
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const typeLabels = { image: '图片', video: '视频', audio: '音频' };

  views.createMediaPreview = ({ mount, onSettled = null }) => {
    const el = ui.el('div', 'media-preview');
    el.tabIndex = -1;
    const meta = ui.el('div', 'media-preview-meta');
    const nameEl = ui.el('span', 'media-preview-name');
    const typeEl = ui.el('span', 'media-preview-type');
    meta.append(ui.icon(ui.icons.image, 14), nameEl, typeEl);
    const stage = ui.el('div', 'media-preview-stage');
    const loadingEl = ui.el('div', 'media-preview-loading');
    loadingEl.append(ui.el('span', 'loading-spinner'), ui.el('span', 'loading-text', '正在加载预览…'));
    stage.appendChild(loadingEl);
    el.append(meta, stage);
    el.addEventListener('mousedown', () => el.focus());
    mount.appendChild(el);

    let shownKey = null;

    const clear = () => {
      if (!shownKey) return;
      shownKey = null;
      stage.replaceChildren(loadingEl);
    };

    const show = (path, lan) => {
      const key = `${path}|${lan}`;
      if (key === shownKey) return;
      shownKey = key;
      const kind = window.soloStores.rightStore.mediaKind(path);
      const name = path.split(/[\\/]/).pop();
      const ext = name.slice(name.lastIndexOf('.') + 1).toUpperCase();
      nameEl.textContent = name;
      typeEl.textContent = `${typeLabels[kind]} · ${ext}`;
      const src = `${lan}/api/file/raw?path=${encodeURIComponent(path)}`;
      const tag = kind === 'image' ? 'img' : kind;
      const node = document.createElement(tag);
      if (kind === 'image') node.alt = name;
      else node.controls = true;
      loadingEl.hidden = false;
      node.addEventListener('load', () => {
        loadingEl.hidden = true;
        if (onSettled) onSettled(path);
      });
      node.addEventListener('loadeddata', () => {
        loadingEl.hidden = true;
        if (onSettled) onSettled(path);
      });
      node.addEventListener('error', () => {
        loadingEl.hidden = true;
        if (onSettled) onSettled(path);
      });
      node.src = src;
      stage.replaceChildren(node, loadingEl);
      el.focus();
    };

    return { el, show, clear };
  };
})();
