// 文件树控件：彩色文件图标、单击选中/打开、双击目录展开收起、右键统一菜单（支持分隔/禁用函数）
// 展开状态保存在控件内部：刷新 setNodes 时不丢当前展开态（首次加载才应用数据默认展开值）
(function () {
  const ui = window.soloUi;

  // nodes 元素结构：{ id, label, kind:'folder'|'file', expanded, children }
  // menuActions 元素结构：{ id, label, danger, disabled:boolean|fn(node), separator }
  ui.createTree = ({ nodes: initialNodes = [], className = '', onSelect = null, onAction = null, menuActions = [], onExpandChange = null } = {}) => {
    const el = ui.el('div', `solo-tree ${className}`.trim());
    let nodes = initialNodes;
    let selectedId = null;
    let initialized = false;
    const expandedIds = new Set();

    const walkFolders = (list, visit) => {
      list.forEach((node) => {
        if (node.kind !== 'folder') return;
        visit(node);
        if (node.children) walkFolders(node.children, visit);
      });
    };

    const applyInitialExpanded = () => {
      walkFolders(nodes, (node) => {
        if (node.expanded) expandedIds.add(node.id);
      });
    };

    const notifyExpand = () => {
      if (onExpandChange) onExpandChange({ hasExpanded: expandedIds.size > 0, expandedIds: [...expandedIds] });
    };

    const toggleExpand = (id) => {
      if (expandedIds.has(id)) expandedIds.delete(id);
      else expandedIds.add(id);
      render();
      notifyExpand();
    };

    const showMenu = (event, node) => {
      const items = menuActions
        .filter((action) => !action.visible || action.visible(node))
        .map((action) => {
          if (action.separator) return { separator: true };
          const disabled = typeof action.disabled === 'function' ? action.disabled(node) : action.disabled;
          return {
            label: action.label,
            danger: action.danger,
            disabled: !!disabled,
            onClick: () => { if (onAction) onAction(action.id, node); },
          };
        });
      ui.showContextMenu({ x: event.clientX, y: event.clientY, items });
    };

    const render = () => {
      el.innerHTML = '';
      const renderLevel = (list, depth) => {
        list.forEach((node) => {
          const isFolder = node.kind === 'folder';
          const expandedNow = expandedIds.has(node.id);
          const rowEl = ui.el('div', `solo-tree-row${node.id === selectedId ? ' solo-tree-row--selected' : ''}`);
          rowEl.dataset.nodeId = node.id;
          rowEl.dataset.kind = node.kind;
          rowEl.style.paddingLeft = `${4 + depth * 14}px`;

          const chevronEl = ui.el('span', 'solo-tree-chevron');
          if (isFolder) {
            chevronEl.appendChild(ui.icon(expandedNow ? ui.icons.chevronDown : ui.icons.chevronRight, 9));
            chevronEl.addEventListener('click', (event) => {
              event.stopPropagation();
              toggleExpand(node.id);
            });
          }
          rowEl.appendChild(chevronEl);
          rowEl.appendChild(isFolder ? ui.folderIconFor(expandedNow, 12) : ui.fileIconFor(node.label, 12));
          rowEl.appendChild(ui.el('span', 'solo-tree-label', node.label));

          rowEl.addEventListener('click', () => {
            selectedId = node.id;
            render();
            if (onSelect) onSelect(node);
          });
          rowEl.addEventListener('dblclick', (event) => {
            if (!isFolder) return;
            event.stopPropagation();
            toggleExpand(node.id);
          });
          rowEl.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            selectedId = node.id;
            showMenu(event, node);
          });
          el.appendChild(rowEl);

          if (isFolder && expandedNow && node.children) renderLevel(node.children, depth + 1);
        });
      };
      renderLevel(nodes, 0);
    };

    const expandAll = () => {
      walkFolders(nodes, (node) => expandedIds.add(node.id));
      render();
      notifyExpand();
    };
    const collapseAll = () => {
      expandedIds.clear();
      render();
      notifyExpand();
    };

    render();

    return {
      el,
      setNodes: (nextNodes) => {
        nodes = nextNodes || [];
        if (!initialized) {
          initialized = true;
          applyInitialExpanded();
        }
        render();
        notifyExpand();
      },
      expandAll,
      collapseAll,
      hasExpanded: () => expandedIds.size > 0,
      expandedIds: () => [...expandedIds],
    };
  };
})();
