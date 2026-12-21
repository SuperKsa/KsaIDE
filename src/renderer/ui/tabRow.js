// 统一标签行控件（全软件所有 TAB 共用）：横向/纵向、图标/文字/关闭钮、拖动排序（ghost 跟手 + 挤占动画）
// 回调：onSelect(id) / onClose(id) / onReorder(from,to) / onContextMenu(tab, event, index) / onDoubleClick(tab, index) / onCreate()
(function () {
  const ui = window.soloUi;

  // 通用 FLIP：记录旧位置，重排后让节点从旧位置平滑滑到新位置（挤占动画）
  function animateFlip(prevRects, nodes, axis) {
    nodes.forEach((node) => {
      const id = node.dataset.tabId;
      const prev = prevRects.get(id);
      if (!prev) return;
      const next = node.getBoundingClientRect();
      const dx = axis === 'x' ? prev.left - next.left : 0;
      const dy = axis === 'y' ? prev.top - next.top : 0;
      if (!dx && !dy) return;
      node.style.transition = 'none';
      node.style.transform = `translate(${dx}px, ${dy}px)`;
      requestAnimationFrame(() => {
        node.style.transition = 'transform 0.18s ease';
        node.style.transform = '';
      });
    });
  }

  ui.createTabRow = ({
    direction = 'horizontal',
    className = '',
    variant = '',
    tabs = [],
    activeId = null,
    showCreate = false,
    createIcon = 'plus',
    createTitle = '新建',
    onSelect = null,
    onClose = null,
    onReorder = null,
    onContextMenu = null,
    onDoubleClick = null,
    onCreate = null,
  }) => {
    const axis = direction === 'vertical' ? 'y' : 'x';
    const el = ui.el('div', `solo-tabrow ${direction === 'vertical' ? 'solo-tabrow--vertical' : ''} ${variant ? `solo-tabrow--${variant}` : ''} ${className}`.replace(/\s+/g, ' ').trim());
    let currentTabs = tabs;
    let currentActive = activeId;
    let suppressClickUntil = 0;

    const tabNodes = () => Array.from(el.querySelectorAll('.solo-tab'));

    const buildIcon = (tab) => {
      if (!tab.icon) return null;
      if (typeof tab.icon === 'string') return ui.icon(ui.icons[tab.icon] || ui.icons.file, 12);
      return tab.icon;
    };

    // 单个标签绑定拖动：拖动时实际标签作为占位留在布局流里，ghost 副本跟手，DOM 实时换位触发 FLIP 挤占
    const bindDrag = (tabEl, index) => {
      tabEl.addEventListener('pointerdown', (downEvent) => {
        if (downEvent.button !== 0) return;
        if (downEvent.target.closest('.solo-tab-close') || downEvent.target.closest('.solo-tab-create')) return;
        const startPos = axis === 'x' ? downEvent.clientX : downEvent.clientY;
        const originRect = tabEl.getBoundingClientRect();
        const startIndex = index;
        let dragging = false;
        let ghost = null;
        let currentIndex = index;

        const cleanup = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          window.removeEventListener('keydown', onKey);
          if (ghost) ghost.remove();
          tabEl.classList.remove('solo-tab--dragging');
          tabNodes().forEach((node) => { node.style.transition = ''; node.style.transform = ''; });
        };

        // 依据指针坐标与当前标签中点计算目标位，并把占位标签移到该位置（带 FLIP 动画）
        const movePlaceholder = (pointerPos) => {
          const others = tabNodes().filter((node) => node !== tabEl);
          let target = 0;
          others.forEach((node) => {
            const rect = node.getBoundingClientRect();
            const center = axis === 'x' ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
            if (pointerPos > center) target += 1;
          });
          target = Math.max(0, Math.min(currentTabs.length - 1, target));
          if (target === currentIndex) return;
          const prevRects = new Map();
          tabNodes().forEach((node) => prevRects.set(node.dataset.tabId, node.getBoundingClientRect()));
          const createNode = el.querySelector('.solo-tab-create');
          if (target >= others.length) el.insertBefore(tabEl, createNode || null);
          else el.insertBefore(tabEl, others[target]);
          currentIndex = target;
          animateFlip(prevRects, tabNodes().filter((node) => node !== tabEl), axis);
        };

        const onMove = (moveEvent) => {
          const pos = axis === 'x' ? moveEvent.clientX : moveEvent.clientY;
          const delta = pos - startPos;
          if (!dragging && Math.abs(delta) > 5) {
            dragging = true;
            ghost = tabEl.cloneNode(true);
            ghost.classList.add('solo-tab--ghost');
            ghost.dataset.tabId = '';
            ghost.style.width = `${originRect.width}px`;
            ghost.style.height = `${originRect.height}px`;
            ghost.style.left = `${originRect.left}px`;
            ghost.style.top = `${originRect.top}px`;
            document.body.appendChild(ghost);
            tabEl.classList.add('solo-tab--dragging');
          }
          if (!dragging) return;
          if (axis === 'x') ghost.style.transform = `translate(${moveEvent.clientX - startPos}px, 0)`;
          else ghost.style.transform = `translate(0, ${moveEvent.clientY - startPos}px)`;
          movePlaceholder(pos);
        };

        const onUp = () => {
          const moved = dragging;
          const finalIndex = currentIndex;
          cleanup();
          if (!moved) return; // 未拖动：交给 click 选中
          suppressClickUntil = Date.now() + 80;
          if (finalIndex !== startIndex && onReorder) onReorder(startIndex, finalIndex);
        };

        const onCancel = () => {
          if (!dragging) { cleanup(); return; }
          // 取消：占位标签放回原位置并复原动画（不触发重排回调）
          const prevRects = new Map();
          tabNodes().forEach((node) => prevRects.set(node.dataset.tabId, node.getBoundingClientRect()));
          const others = tabNodes().filter((node) => node !== tabEl);
          if (startIndex >= others.length) el.insertBefore(tabEl, el.querySelector('.solo-tab-create') || null);
          else el.insertBefore(tabEl, others[startIndex]);
          cleanup();
          animateFlip(prevRects, tabNodes(), axis);
        };

        const onKey = (keyEvent) => {
          if (keyEvent.key === 'Escape') onCancel();
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        window.addEventListener('keydown', onKey);
      });

      tabEl.addEventListener('click', () => {
        if (Date.now() < suppressClickUntil) return;
        if (onSelect) onSelect(currentTabs[index].id);
      });
      tabEl.addEventListener('dblclick', () => {
        if (onDoubleClick) onDoubleClick(currentTabs[index], index);
      });
      tabEl.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        if (onContextMenu) onContextMenu(currentTabs[index], event, index);
      });
    };

    const render = () => {
      const prevRects = new Map();
      if (el.isConnected) tabNodes().forEach((node) => prevRects.set(node.dataset.tabId, node.getBoundingClientRect()));
      el.innerHTML = '';
      currentTabs.forEach((tab, index) => {
        const tabEl = ui.el('div', `solo-tab${tab.id === currentActive ? ' solo-tab--active' : ''}${tab.pinned ? ' solo-tab--pinned' : ''}`);
        tabEl.dataset.tabId = String(tab.id);
        const iconEl = buildIcon(tab);
        if (iconEl) {
          iconEl.classList.add('solo-tab-icon');
          tabEl.appendChild(iconEl);
        }
        tabEl.appendChild(ui.el('span', 'solo-tab-title', tab.title));
        if (tab.badge) tabEl.appendChild(ui.el('span', 'solo-tab-badge', tab.badge));
        if (tab.pinned) {
          tabEl.appendChild(ui.icon(ui.icons.pin, 10));
        } else if (tab.closeable) {
          const closeEl = ui.el('button', 'solo-tab-close');
          closeEl.appendChild(ui.icon(ui.icons.close, 9));
          closeEl.title = `关闭 ${tab.title}`;
          closeEl.addEventListener('pointerdown', (event) => event.stopPropagation());
          closeEl.addEventListener('click', (event) => {
            event.stopPropagation();
            if (onClose) onClose(tab.id);
          });
          tabEl.appendChild(closeEl);
        }
        bindDrag(tabEl, index);
        el.appendChild(tabEl);
      });

      if (showCreate) {
        const createEl = ui.el('button', 'solo-tab-create');
        createEl.appendChild(ui.icon(ui.icons[createIcon] || ui.icons.plus, 10));
        if (createTitle) createEl.title = createTitle;
        createEl.addEventListener('click', (event) => {
          event.stopPropagation();
          if (onCreate) onCreate(event);
        });
        el.appendChild(createEl);
      }
      if (prevRects.size) animateFlip(prevRects, tabNodes(), axis);
    };

    render();

    return {
      el,
      setTabs: (nextTabs, nextActive) => {
        currentTabs = nextTabs || [];
        currentActive = nextActive === undefined ? currentActive : nextActive;
        render();
      },
      tabs: () => currentTabs,
    };
  };
})();
