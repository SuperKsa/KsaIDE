// 自研 DOM 构造 + 线性图标 + 浮层（零依赖；用户内容一律 textContent，不拼 HTML）
(function () {
  const M = (window.soloMobile = window.soloMobile || {});
  M.views = M.views || {};

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
        else node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    for (const child of children.flat(4)) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  // 线性图标：24×24 viewBox，描边随 currentColor
  const paths = {
    tasks: 'M4 6h16M4 12h10M4 18h7',
    chat: 'M4 5h16v10H8l-4 4z',
    files: 'M4 4h6l2 3h8v13H4z',
    settings: 'M12 8.5a3.5 3.5 0 100 7 3.5 3.5 0 000-7zM4 12h2m12 0h2M12 4v2m0 12v2',
    mic: 'M12 4a3 3 0 013 3v5a3 3 0 01-6 0V7a3 3 0 013-3zM6 11a6 6 0 0012 0M12 17v3',
    send: 'M4 12l16-8-6 8 6 8z',
    back: 'M15 5l-7 7 7 7',
    refresh: 'M20 12a8 8 0 11-3-6M20 4v5h-5',
    plus: 'M12 5v14M5 12h14',
    check: 'M5 13l4 4L19 7',
    play: 'M7 5l12 7-12 7z',
    pause: 'M9 5v14M15 5v14',
    stop: 'M6 6h12v12H6z',
    search: 'M11 4a7 7 0 105 12l4 4M11 4a7 7 0 00-7 7',
    wifi: 'M4 9a12 12 0 0116 0M7 12a8 8 0 0110 0M10 15a4 4 0 014 0M12 18h.01',
    desktop: 'M4 5h16v11H4zM9 20h6',
    folder: 'M4 5h5l2 2h9v12H4z',
    doc: 'M6 3h8l4 4v14H6zM14 3v4h4',
    diff: 'M6 4v16M18 4v16M6 9h12M6 15h12',
    chevron: 'M9 6l6 6-6 6',
    close: 'M6 6l12 12M18 6L6 18',
    more: 'M6 12h.01M12 12h.01M18 12h.01',
    bolt: 'M13 3L5 14h6l-1 7 8-11h-6z',
  };

  function icon(name, extraClass) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    if (extraClass) svg.setAttribute('class', extraClass);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', paths[name] || paths.doc);
    svg.append(path);
    return svg;
  }

  function iconButton(name, onClick, label) {
    return h('button', { class: 'icon-btn', type: 'button', 'aria-label': label || name, onclick: onClick }, icon(name));
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  let toastTimer = null;
  function toast(message) {
    const existing = document.querySelector('.toast');
    if (existing) existing.remove();
    const node = h('div', { class: 'toast', text: message });
    document.body.append(node);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.remove(), 2200);
  }

  // 底部弹层：返回 { close }，点遮罩关闭
  function sheet(title, content) {
    const overlay = h('div', { class: 'overlay' });
    const panel = h('div', { class: 'sheet' },
      h('div', { class: 'sheet-title', text: title }),
      content);
    overlay.append(panel);
    overlay.addEventListener('click', (event) => { if (event.target === overlay) overlay.remove(); });
    document.body.append(overlay);
    return { close: () => overlay.remove(), node: panel };
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const date = new Date(ts);
    const now = new Date();
    const sameDay = date.toDateString() === now.toDateString();
    const pad = (n) => String(n).padStart(2, '0');
    if (sameDay) return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    return `${date.getMonth() + 1}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function timeAgo(ts) {
    if (!ts) return '';
    const diff = Date.now() - ts;
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
    return `${Math.floor(diff / 86_400_000)} 天前`;
  }

  // 状态文案与配色：与 core 任务/会话状态机一一对应
  const statusLabels = {
    pending: { text: '待操作', kind: 'pending' },
    running: { text: '进行中', kind: 'running' },
    paused: { text: '已暂停', kind: 'pending' },
    completed: { text: '已完成', kind: 'done' },
    stopped: { text: '已停止', kind: 'stopped' },
    failed: { text: '失败', kind: 'stopped' },
    idle: { text: '空闲', kind: 'done' },
  };

  function statusBadge(status) {
    const meta = statusLabels[status] || { text: status || '未知', kind: 'done' };
    return h('span', { class: `badge badge--${meta.kind}`, text: meta.text });
  }

  Object.assign(M, { h, icon, iconButton, clear, toast, sheet, fmtTime, timeAgo, statusBadge, statusLabels });
})();
