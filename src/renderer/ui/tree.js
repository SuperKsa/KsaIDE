// 文件树控件：单击选中高亮、文件夹展开折叠、右键弹出菜单（菜单动作走 onAction 回调）
(function () {
  const ui = window.soloUi;
  let openMenuEl = null;

  const closeMenu = () => {
    if (openMenuEl) {
      openMenuEl.remove();
      openMenuEl = null;
    }
  };
  // 全局收口：点击任意处 / Esc 关闭当前右键菜单
  document.addEventListener('click', closeMenu);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeMenu();
  });

  // nodes 元素结构：{ id, label, kind:'folder'|'file', expanded, children }
  // menuActions 元素结构：{ id, label, danger }
  ui.createTree = ({ nodes: initialNodes = [], className = '', onSelect = null, onAction = null, menuActions = [] } = {}) => {
    const el = ui.el('div', `solo-tree ${className}`.trim());
    let nodes = initialNodes;
    let selectedId = null;
    const expandedIds = new Set();
    // 用户手动点开/收起过的节点不再被数据默认值覆盖
    const toggledIds = new Set();

    const collectExpanded = (list) => {
      list.forEach((node) => {
        if (node.expanded === undefined || toggledIds.has(node.id)) return;
        if (node.expanded) expandedIds.add(node.id);
        else expandedIds.delete(node.id);
        if (node.children) collectExpanded(node.children);
      });
    };
    collectExpanded(nodes);

    const showMenu = (event, node) => {
      closeMenu();
      const menuEl = ui.el('div', 'solo-menu');
      menuActions.forEach((action) => {
        const itemEl = ui.el('div', `solo-menu-item${action.danger ? ' solo-menu-item--danger' : ''}`, action.label);
        itemEl.addEventListener('click', () => {
          closeMenu();
          if (onAction) onAction(action.id, node);
        });
        menuEl.appendChild(itemEl);
      });
      menuEl.style.left = `${event.clientX}px`;
      menuEl.style.top = `${event.clientY}px`;
      document.body.appendChild(menuEl);
      openMenuEl = menuEl;
      // 贴边回收：防止菜单溢出窗口右侧或底部
      const rect = menuEl.getBoundingClientRect();
      if (rect.right > window.innerWidth - 4) menuEl.style.left = `${window.innerWidth - rect.width - 4}px`;
      if (rect.bottom > window.innerHeight - 4) menuEl.style.top = `${window.innerHeight - rect.height - 4}px`;
    };

    const render = () => {
      el.innerHTML = '';
      const renderLevel = (list, depth) => {
        list.forEach((node) => {
          const isFolder = node.kind === 'folder';
          const expandedNow = expandedIds.has(node.id);
          const rowEl = ui.el('div', `solo-tree-row${node.id === selectedId ? ' solo-tree-row--selected' : ''}`);
          rowEl.style.paddingLeft = `${4 + depth * 14}px`;

          const chevronEl = ui.el('span', 'solo-tree-chevron');
          if (isFolder) {
            chevronEl.appendChild(ui.icon(expandedNow ? ui.icons.chevronDown : ui.icons.chevronRight, 9));
            chevronEl.addEventListener('click', (event) => {
              event.stopPropagation();
              toggledIds.add(node.id);
              if (expandedNow) expandedIds.delete(node.id);
              else expandedIds.add(node.id);
              render();
            });
          }
          rowEl.appendChild(chevronEl);
          rowEl.appendChild(ui.icon(isFolder ? ui.icons.folder : ui.icons.file, 12));
          rowEl.appendChild(ui.el('span', 'solo-tree-label', node.label));

          rowEl.addEventListener('click', () => {
            selectedId = node.id;
            render();
            if (onSelect) onSelect(node);
          });
          rowEl.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            showMenu(event, node);
          });
          el.appendChild(rowEl);

          if (isFolder && expandedNow && node.children) renderLevel(node.children, depth + 1);
        });
      };
      renderLevel(nodes, 0);
    };

    render();

    return {
      el,
      setNodes: (nextNodes) => {
        nodes = nextNodes;
        collectExpanded(nodes); // 新数据树到来时应用其展开默认值
        render();
      },
    };
  };
})();
