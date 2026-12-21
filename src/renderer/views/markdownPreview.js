// Markdown 预览视图：.md 文件默认预览模式（ui.markdown 渲染），右上角浮动【预览/编辑】按钮由 editorView 控制
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createMarkdownPreview = ({ mount }) => {
    const el = ui.el('div', 'md-preview');
    const body = ui.el('div', 'md-preview-body');
    el.appendChild(body);
    mount.appendChild(el);
    let shown = null;

    const clear = () => {
      shown = null;
      body.replaceChildren();
    };
    const show = (path, content) => {
      const key = `${path}|${content.length}`;
      if (key === shown) return;
      shown = key;
      body.replaceChildren(ui.markdown.render(content || ''));
      body.scrollTop = 0;
    };
    return { el, show, clear };
  };
})();
