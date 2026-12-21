// 图标库：内联 SVG 字符串集合，currentColor 跟随文字颜色
(function () {
  const ui = window.soloUi;

  const stroke = (paths) =>
    `<svg viewBox="0 0 12 12" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;

  ui.icons = {
    plus: stroke('<path d="M6 1.8v8.4M1.8 6h8.4"/>'),
    close: stroke('<path d="M2.8 2.8l6.4 6.4M9.2 2.8L2.8 9.2"/>'),
    minimize: stroke('<path d="M2.2 8.4h7.6"/>'),
    maximize: '<svg viewBox="0 0 12 12" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.4" y="2.4" width="7.2" height="7.2"/></svg>',
    chevronRight: stroke('<path d="M4.6 2.6L8 6l-3.4 3.4"/>'),
    chevronDown: stroke('<path d="M2.6 4.6L6 8l3.4-3.4"/>'),
    send: stroke('<path d="M1.6 6h8.2M6.6 2.6L10 6l-3.4 3.4"/>'),
    stop: '<svg viewBox="0 0 12 12" width="100%" height="100%"><rect x="2.6" y="2.6" width="6.8" height="6.8" fill="currentColor"/></svg>',
    git:
      '<svg viewBox="0 0 12 12" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.2"><circle cx="3" cy="3" r="1.6"/><circle cx="3" cy="9" r="1.6"/><circle cx="9" cy="4.6" r="1.6"/><path d="M3 4.6v2.8M4.6 3h1.9a1.5 1.5 0 0 1 1.5 1.5"/></svg>',
    folder: stroke('<path d="M1.6 3.2h3l1 1.2h4.8v5.4H1.6z"/>'),
    file: stroke('<path d="M3.2 1.6h3.6L9 3.8v6.6H3.2z"/><path d="M6.6 1.6v2.4H9"/>'),
    refresh: stroke('<path d="M9.6 6a3.7 3.7 0 1 1-1.1-2.6M9.6 1.8v2.4H7.2"/>'),
  };
})();
