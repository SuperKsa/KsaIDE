// 彩色文件类型图标：按扩展名给出不同颜色的文件图标（文字徽标款 + 复用图标款的媒体/图片）
(function () {
  const ui = window.soloUi;

  // 字母徽标类：扩展名 → { glyph, bg, fg }（未登记扩展名走灰色默认文件图标）
  const badgeMap = {
    js: { glyph: 'JS', bg: '#f0db4f', fg: '#1b1b1d' },
    mjs: { glyph: 'JS', bg: '#f0db4f', fg: '#1b1b1d' },
    cjs: { glyph: 'JS', bg: '#f0db4f', fg: '#1b1b1d' },
    jsx: { glyph: 'JS', bg: '#f0db4f', fg: '#1b1b1d' },
    ts: { glyph: 'TS', bg: '#3178c6', fg: '#ffffff' },
    tsx: { glyph: 'TS', bg: '#3178c6', fg: '#ffffff' },
    json: { glyph: '{}', bg: '#e0a030', fg: '#1b1b1d' },
    css: { glyph: '#', bg: '#3aa8e0', fg: '#ffffff' },
    scss: { glyph: '#', bg: '#cf649a', fg: '#ffffff' },
    less: { glyph: '#', bg: '#5b8bd0', fg: '#ffffff' },
    html: { glyph: '<>', bg: '#e06c3c', fg: '#ffffff' },
    htm: { glyph: '<>', bg: '#e06c3c', fg: '#ffffff' },
    xml: { glyph: '<>', bg: '#9aa0a6', fg: '#1b1b1d' },
    vue: { glyph: 'V', bg: '#41b883', fg: '#1b1b1d' },
    md: { glyph: 'M', bg: '#4da6ff', fg: '#1b1b1d' },
    py: { glyph: 'PY', bg: '#3572a5', fg: '#ffe873' },
    go: { glyph: 'GO', bg: '#00add8', fg: '#ffffff' },
    rs: { glyph: 'RS', bg: '#dea584', fg: '#1b1b1d' },
    java: { glyph: 'J', bg: '#b07219', fg: '#ffffff' },
    c: { glyph: 'C', bg: '#555555', fg: '#ffffff' },
    h: { glyph: 'H', bg: '#a97bff', fg: '#1b1b1d' },
    cpp: { glyph: 'C+', bg: '#f34b7d', fg: '#ffffff' },
    sh: { glyph: '$', bg: '#4eaa25', fg: '#ffffff' },
    bat: { glyph: 'B', bg: '#5b8bd0', fg: '#ffffff' },
    cmd: { glyph: 'B', bg: '#5b8bd0', fg: '#ffffff' },
    ps1: { glyph: 'P', bg: '#3a6ea5', fg: '#ffffff' },
    yml: { glyph: 'Y', bg: '#cb171e', fg: '#ffffff' },
    yaml: { glyph: 'Y', bg: '#cb171e', fg: '#ffffff' },
    toml: { glyph: 'T', bg: '#9c4221', fg: '#ffffff' },
    sql: { glyph: 'DB', bg: '#336791', fg: '#ffffff' },
    txt: { glyph: 'T', bg: '#7a7a80', fg: '#ffffff' },
    log: { glyph: 'L', bg: '#8a8a90', fg: '#ffffff' },
  };

  // 媒体类：复用图标库形状，上色
  const mediaMap = {
    png: { icon: 'image', color: '#b48ead' }, jpg: { icon: 'image', color: '#b48ead' }, jpeg: { icon: 'image', color: '#b48ead' },
    gif: { icon: 'image', color: '#b48ead' }, webp: { icon: 'image', color: '#b48ead' }, bmp: { icon: 'image', color: '#b48ead' },
    svg: { icon: 'image', color: '#e5a05b' }, ico: { icon: 'image', color: '#b48ead' },
    mp4: { icon: 'video', color: '#e06c9f' }, webm: { icon: 'video', color: '#e06c9f' }, mov: { icon: 'video', color: '#e06c9f' },
    mp3: { icon: 'audio', color: '#5fb3d4' }, wav: { icon: 'audio', color: '#5fb3d4' }, ogg: { icon: 'audio', color: '#5fb3d4' }, m4a: { icon: 'audio', color: '#5fb3d4' },
  };

  const extOf = (name) => {
    const base = String(name || '').split(/[\\/]/).pop();
    const dot = base.lastIndexOf('.');
    return dot < 0 ? '' : base.slice(dot + 1).toLowerCase();
  };

  ui.fileIconFor = (name, size = 12) => {
    const ext = extOf(name);
    if (mediaMap[ext]) {
      const span = ui.icon(ui.icons[mediaMap[ext].icon] || ui.icons.file, size);
      span.classList.add('file-icon');
      span.style.color = mediaMap[ext].color;
      return span;
    }
    const badge = badgeMap[ext] || { glyph: '', bg: '#6b6b72', fg: '#ffffff' };
    const span = ui.el('span', `solo-icon file-icon file-icon--${ext || 'plain'}`);
    span.style.width = `${size}px`;
    span.style.height = `${size}px`;
    const glyph = badge.glyph
      ? `<text x="8" y="${badge.glyph.length > 2 ? 10.6 : 11}" text-anchor="middle" font-size="${badge.glyph.length > 2 ? 4.6 : badge.glyph.length > 1 ? 5.8 : 7}" font-weight="700" fill="${badge.fg}" font-family="Segoe UI, Arial, sans-serif">${badge.glyph}</text>`
      : '';
    span.innerHTML = `<svg viewBox="0 0 16 16" width="100%" height="100%"><rect x="1.4" y="1.4" width="13.2" height="13.2" rx="2.4" fill="${badge.bg}"/>${glyph}</svg>`;
    return span;
  };

  ui.folderIconFor = (expanded, size = 12) => {
    const span = ui.icon(expanded ? ui.icons.folderOpen : ui.icons.folder, size);
    span.classList.add('file-icon', 'file-icon--folder');
    span.style.color = '#dcb67a';
    return span;
  };
})();
