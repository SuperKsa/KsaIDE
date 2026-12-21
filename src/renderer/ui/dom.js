// DOM 构建小工具与控件库命名空间：所有控件文件共享的入口（首个加载）
window.soloUi = {};
window.soloStores = {};
window.soloViews = {};

(function () {
  const ui = window.soloUi;

  // 创建元素：标签 + 类名 + 可选文本
  ui.el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  };

  // 内联 SVG 图标容器：小尺寸下保持矢量清晰
  ui.icon = (svg, size = 12) => {
    const span = ui.el('span', 'solo-icon');
    span.style.width = `${size}px`;
    span.style.height = `${size}px`;
    span.innerHTML = svg;
    return span;
  };

  // 把字符串或节点统一转成节点，供状态栏等插槽使用
  ui.toNode = (value) => {
    if (value === null || value === undefined) return document.createComment('empty');
    if (typeof value === 'string' || typeof value === 'number') {
      return ui.el('span', 'solo-slot-text', String(value));
    }
    return value;
  };
})();
