// 文件树控件：彩色文件图标、单击选中/打开、双击目录展开收起、右键统一菜单（支持分隔/禁用函数）
// 展开状态保存在控件内部：刷新 setNodes 时不丢当前展开态（首次加载才应用数据默认展开值）
(function () {
  const ui = window.soloUi;

  // nodes 元素结构：{ id, label, kind:'folder'|'file', expanded, children }
  // children 省略表示尚未懒加载：展开时调用 onLoadChildren(node) 拉取该层子项
  // menuActions 元素结构：{ id, label, danger, disabled:boolean|fn(node), separator }
  ui.createTree = ({ nodes: initialNodes = [], className = '', onSelect = null, onAction = null, menuActions = [], onExpandChange = null, onLoadChildren = null } = {}) => {
    const el = ui.el('div', `solo-tree ${className}`.trim());
    let nodes = initialNodes;
    let selectedId = null;
    let initialized = false;
    let expandAllMode = false;
    const expandedIds = new Set();
    const pendingLoads = new Set();

    const walkFolders = (list, visit) => {
      (list || []).forEach((node) => {
        if (node.kind !== 'folder') return;
        visit(node);
        if (node.children) walkFolders(node.children, visit);
      });
    };
    const findNode = (id) => {
      let found = null;
      walkFolders(nodes, (node) => { if (node.id === id) found = node; });
      return found;
    };

    const applyInitialExpanded = () => {
      walkFolders(nodes, (node) => {
        if (node.expanded) expandedIds.add(node.id);
      });
    };

    const notifyExpand = () => {
      if (onExpandChange) onExpandChange({ hasExpanded: expandedIds.size > 0, expandedIds: [...expandedIds] });
    };

    // 懒加载：仅请求尚未加载子项的展开目录（同一 id 防重入）
    const requestLoad = (node) => {
      if (!onLoadChildren || !node || node.kind !== 'folder' || node.children !== undefined || pendingLoads.has(node.id)) return;
      pendingLoads.add(node.id);
      Promise.resolve(onLoadChildren(node))
        .catch(() => {})
        .then(() => {
          pendingLoads.delete(node.id);
          render();
        });
    };
    const loadExpandedMissing = () => {
      walkFolders(nodes, (node) => {
        if (expandedIds.has(node.id) && node.children === undefined) requestLoad(node);
      });
    };

    const toggleExpand = (id) => {
      expandAllMode = false;
      if (expandedIds.has(id)) {
        expandedIds.delete(id);
      } else {
        expandedIds.add(id);
        requestLoad(findNode(id));
      }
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

          if (isFolder && expandedNow) {
            if (node.children) renderLevel(node.children, depth + 1);
            else {
              const loadingRow = ui.el('div', 'solo-tree-row solo-tree-row--loading');
              loadingRow.style.paddingLeft = `${4 + (depth + 1) * 14}px`;
              loadingRow.appendChild(ui.el('span', 'solo-tree-label', '加载中…'));
              el.appendChild(loadingRow);
            }
          }
        });
      };
      renderLevel(nodes, 0);
    };

    const expandAll = () => {
      expandAllMode = true;
      walkFolders(nodes, (node) => expandedIds.add(node.id));
      render();
      loadExpandedMissing();
      notifyExpand();
    };
    const collapseAll = () => {
      expandAllMode = false;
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
        if (expandAllMode) walkFolders(nodes, (node) => expandedIds.add(node.id));
        render();
        loadExpandedMissing();
        notifyExpand();
      },
      expandAll,
      collapseAll,
      hasExpanded: () => expandedIds.size > 0,
      expandedIds: () => [...expandedIds],
    };
  };
})();
