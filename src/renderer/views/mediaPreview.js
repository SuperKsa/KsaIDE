// 媒体预览视图：图片 / 音视频走 /api/file/raw 原始字节，不进 Monaco
// 挂在 .editor-host 内，显隐由 editor-host--media 类控制；媒体类型判定在 rightStore.mediaKind
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  const typeLabels = { image: '图片', video: '视频', audio: '音频' };

  views.createMediaPreview = ({ mount }) => {
    const el = ui.el('div', 'media-preview');
    const meta = ui.el('div', 'media-preview-meta');
    const nameEl = ui.el('span', 'media-preview-name');
    const typeEl = ui.el('span', 'media-preview-type');
    meta.append(ui.icon(ui.icons.image, 14), nameEl, typeEl);
    const stage = ui.el('div', 'media-preview-stage');
    el.append(meta, stage);
    mount.appendChild(el);

    let shownKey = null; // 同一路径+同一 lan 不重建节点，避免 store 高频通知引起来回重载

    const clear = () => {
      if (!shownKey) return;
      shownKey = null;
      stage.replaceChildren();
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
      node.src = src;
      stage.replaceChildren(node);
    };

    return { el, show, clear };
  };
})();
