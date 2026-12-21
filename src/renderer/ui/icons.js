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
    // —— 精修新增（左右列共用，双方只读不改本文件） ——
    chevronUp: stroke('<path d="M2.6 7.4L6 4l3.4 3.4"/>'),
    pause: '<svg viewBox="0 0 12 12" width="100%" height="100%"><rect x="2.4" y="2.2" width="2.6" height="7.6" rx="0.6" fill="currentColor"/><rect x="7" y="2.2" width="2.6" height="7.6" rx="0.6" fill="currentColor"/></svg>',
    play: '<svg viewBox="0 0 12 12" width="100%" height="100%"><path d="M3.6 2.2l5.8 3.8-5.8 3.8z" fill="currentColor"/></svg>',
    check: stroke('<path d="M2.4 6.4L4.8 8.8l4.8-5.4"/>'),
    dot: '<svg viewBox="0 0 12 12" width="100%" height="100%"><circle cx="6" cy="6" r="2.6" fill="currentColor"/></svg>',
    circle: stroke('<circle cx="6" cy="6" r="3.4"/>'),
    users: stroke('<circle cx="4.3" cy="4.2" r="1.7"/><path d="M1.5 9.6c0-1.6 1.2-2.6 2.8-2.6s2.8 1 2.8 2.6"/><circle cx="8.5" cy="4.6" r="1.3"/><path d="M7.8 7.3c1.3.1 2.4 1 2.4 2.3"/>'),
    image: stroke('<rect x="1.6" y="2.2" width="8.8" height="7.6" rx="1"/><circle cx="4.2" cy="4.6" r="1"/><path d="M2 8.8l2.8-2.4 1.8 1.6 1.4-1.2 2 1.8"/>'),
    clock: stroke('<circle cx="6" cy="6" r="4.2"/><path d="M6 3.3V6l1.8 1"/>'),
    terminal: stroke('<path d="M2 3l3 3-3 3M6.2 9h3.8"/>'),
    edit: stroke('<path d="M2 10l.6-2.4L8 2.2l1.8 1.8-5.4 5.4z"/>'),
    search: stroke('<circle cx="5.2" cy="5.2" r="3.2"/><path d="M7.6 7.6L10.2 10.2"/>'),
    sparkle: stroke('<path d="M6 1.6l1.2 3.2L10.4 6 7.2 7.2 6 10.4 4.8 7.2 1.6 6l3.2-1.2z"/>'),
    newFile: stroke('<path d="M3.2 1.6h3.6L9 3.8v6.6H3.2z"/><path d="M6 6v3M4.5 7.5h3"/>'),
    newFolder: stroke('<path d="M1.6 3.2h3l1 1.2h4.8v5.4H1.6z"/><path d="M6 6v3M4.5 7.5h3"/>'),
    // 大纲符号按 kind 上色，图标本身用圆点/方框区分
    symFunction: stroke('<path d="M4.6 10.2V3.4c0-1 .5-1.6 1.5-1.6h.8M3.2 5.4h4"/>'),
    symClass: stroke('<rect x="2" y="2" width="8" height="8" rx="1"/><path d="M4 5h4M4 7.2h2.6"/>'),
    symVariable: stroke('<path d="M2.2 3.2l2.6 5.6M6.4 3.2L3.8 8.8M6.6 8.8l2.6-5.6M7.8 6.8h2.6"/>'),
    symInterface: stroke('<rect x="2" y="2.4" width="8" height="7.2" rx="1"/><path d="M4 4.8h4M4 7h4"/>'),
  };
})();
