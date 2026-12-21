// 统一右键菜单/上弹菜单控件：子菜单、禁用、危险色、勾选、快捷键提示、边缘回收、点击外/Esc/滚动关闭
// 元素结构：{ id, label, icon(svg), shortcut, danger, disabled, checked, separator, type:'label', submenu:[items], onClick }
(function () {
  const ui = window.soloUi;

  let activeMenu = null; // { root, submenus: Element[], close }

  const closeMenus = () => {
    if (!activeMenu) return;
    activeMenu.submenus.forEach((node) => node.remove());
    activeMenu.root.remove();
    activeMenu.close();
    activeMenu = null;
  };

  const clampPosition = (root, x, y) => {
    root.style.left = `${Math.max(4, Math.min(x, window.innerWidth - 8))}px`;
    root.style.top = `${Math.max(4, Math.min(y, window.innerHeight - 8))}px`;
    const rect = root.getBoundingClientRect();
    if (rect.right > window.innerWidth - 4) root.style.left = `${Math.max(4, window.innerWidth - rect.width - 4)}px`;
    if (rect.bottom > window.innerHeight - 4) root.style.top = `${Math.max(4, window.innerHeight - rect.height - 4)}px`;
  };

  ui.showContextMenu = ({ x = 0, y = 0, items = [] }) => {
    closeMenus();
    const submenus = [];
    let closeHandlers = [];

    const closeAll = () => closeMenus();

    const buildMenu = (menuItems, level) => {
      const menuEl = ui.el('div', `solo-menu${level > 0 ? ' solo-menu--sub' : ''}`);
      menuItems.forEach((item) => {
        if (!item) return;
        if (item.separator) {
          menuEl.appendChild(ui.el('div', 'solo-menu-sep'));
          return;
        }
        if (item.type === 'label') {
          menuEl.appendChild(ui.el('div', 'solo-menu-label', item.label));
          return;
        }
        const row = ui.el('div', `solo-menu-item${item.danger ? ' solo-menu-item--danger' : ''}${item.disabled ? ' solo-menu-item--disabled' : ''}${item.submenu ? ' solo-menu-item--has-sub' : ''}`);
        if (item.checked) {
          const check = ui.el('span', 'solo-menu-check');
          check.appendChild(ui.icon(ui.icons.check, 9));
          row.appendChild(check);
        } else if (item.icon) {
          const iconEl = ui.el('span', 'solo-menu-icon');
          iconEl.appendChild(ui.icon(item.icon, 11));
          row.appendChild(iconEl);
        } else {
          row.appendChild(ui.el('span', 'solo-menu-check'));
        }
        row.appendChild(ui.el('span', 'solo-menu-text', item.label));
        if (item.shortcut) row.appendChild(ui.el('span', 'solo-menu-shortcut', item.shortcut));
        if (item.submenu) {
          const arrow = ui.el('span', 'solo-menu-arrow');
          arrow.appendChild(ui.icon(ui.icons.chevronRight, 9));
          row.appendChild(arrow);
        }
        if (item.disabled) {
          row.addEventListener('click', (event) => event.stopPropagation());
        } else if (item.submenu) {
          let childMenu = null;
          const openSub = () => {
            if (childMenu) return;
            // 收起同级其他子菜单
            while (submenus.length > level) submenus.pop().remove();
            childMenu = buildMenu(item.submenu, level + 1);
            document.body.appendChild(childMenu);
            submenus.push(childMenu);
            const rect = row.getBoundingClientRect();
            const childRect = childMenu.getBoundingClientRect();
            const openRight = rect.right + childRect.width <= window.innerWidth - 4;
            childMenu.style.left = `${openRight ? rect.right - 2 : rect.left - childRect.width + 2}px`;
            childMenu.style.top = `${Math.max(4, Math.min(rect.top - 3, window.innerHeight - childRect.height - 4))}px`;
          };
          row.addEventListener('mouseenter', openSub);
          row.addEventListener('click', (event) => {
            event.stopPropagation();
            openSub();
          });
        } else {
          row.addEventListener('mouseenter', () => {
            if (level === 0) {
              while (submenus.length) submenus.pop().remove();
            }
          });
          row.addEventListener('click', (event) => {
            event.stopPropagation();
            closeAll();
            if (item.onClick) item.onClick();
          });
        }
        menuEl.appendChild(row);
      });
      return menuEl;
    };

    const root = buildMenu(items, 0);
    document.body.appendChild(root);
    clampPosition(root, x, y);

    const onDocClick = (event) => {
      if (!activeMenu) return;
      if (activeMenu.root.contains(event.target)) return;
      if (activeMenu.submenus.some((node) => node.contains(event.target))) return;
      closeAll();
    };
    const onKey = (event) => { if (event.key === 'Escape') closeAll(); };
    const onScroll = () => closeAll();
    // 延迟一帧绑定全局关闭，避免触发本次右键/点击的同一次事件立即关闭菜单
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', onDocClick, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', onScroll);
    }, 0);
    activeMenu = {
      root,
      submenus,
      close: () => {
        clearTimeout(timer);
        document.removeEventListener('mousedown', onDocClick, true);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', onScroll);
      },
    };
    return { el: root, close: closeAll };
  };

  ui.closeContextMenu = closeMenus;
})();
