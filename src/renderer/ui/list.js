// 消息列表控件：卡片流，收起/展开用图标（箭头）不用文字按钮，选中高亮
(function () {
  const ui = window.soloUi;

  // items 元素结构：{ id, title, badge:{text,kind}, metaText, collapsed, selected, body(节点|函数) }
  ui.createList = ({ className = '', onToggle = null, onSelect = null } = {}) => {
    const el = ui.el('div', `solo-list ${className}`.trim());

    const setItems = (items) => {
      el.innerHTML = '';
      items.forEach((item) => {
        const card = ui.el('div', 'solo-card');
        if (item.collapsed) card.classList.add('solo-card--collapsed');
        if (item.selected) card.classList.add('solo-card--selected');

        const headEl = ui.el('div', 'solo-card-head');
        const toggleEl = ui.el('button', 'solo-card-toggle');
        toggleEl.appendChild(ui.icon(item.collapsed ? ui.icons.chevronRight : ui.icons.chevronDown, 10));
        toggleEl.title = item.collapsed ? '展开' : '收起';
        toggleEl.addEventListener('click', (event) => {
          event.stopPropagation();
          if (onToggle) onToggle(item.id, !item.collapsed);
        });
        headEl.appendChild(toggleEl);
        headEl.appendChild(ui.el('span', 'solo-card-title', item.title));
        if (item.badge) {
          headEl.appendChild(ui.el('span', `solo-badge solo-badge--${item.badge.kind}`, item.badge.text));
        }
        card.appendChild(headEl);

        if (item.metaText) card.appendChild(ui.el('div', 'solo-card-meta', item.metaText));

        const bodyEl = ui.el('div', 'solo-card-body');
        bodyEl.appendChild(typeof item.body === 'function' ? item.body() : item.body);
        card.appendChild(bodyEl);

        card.addEventListener('click', () => {
          if (onSelect) onSelect(item.id);
        });
        el.appendChild(card);
      });
    };

    return { el, setItems };
  };
})();
