// 标签行控件：选中切换、横向拖动换位、可选关闭钮与新建钮，全部回调式对外
// 拖动用 window 级 pointer 监听（不依赖 pointer capture），选中走 click，两者互斥
(function () {
  const ui = window.soloUi;

  ui.createTabRow = ({
    tabs = [],
    activeId = null,
    showCreate = false,
    createTitle = '新建',
    className = '',
    onSelect = null,
    onClose = null,
    onCreate = null,
    onReorder = null,
  }) => {
    const el = ui.el('div', `solo-tabrow ${className}`.trim());
    let currentTabs = tabs;
    let currentActive = activeId;

    const bindDrag = (tabEl, index) => {
      let startX = null;
      let dragging = false;
      let suppressClick = false;

      tabEl.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        startX = event.clientX;
        dragging = false;
        suppressClick = false;

        const onMove = (moveEvent) => {
          const dx = moveEvent.clientX - startX;
          if (!dragging && Math.abs(dx) > 4) dragging = true;
          if (dragging) tabEl.style.transform = `translateX(${dx}px)`;
        };
        const onUp = (upEvent) => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          const dx = upEvent.clientX - startX;
          startX = null;
          tabEl.style.transform = '';
          if (!dragging) return; // 未拖动：选中交给随后的 click
          suppressClick = true;
          // 依据松手瞬间的标签中心落点，计算应移动到的目标位
          const rect = tabEl.getBoundingClientRect();
          const center = rect.left + rect.width / 2 + dx;
          let target = 0;
          Array.from(el.querySelectorAll('.solo-tab')).forEach((node, i) => {
            if (center >= node.getBoundingClientRect().left) target = i;
          });
          if (target !== index && onReorder) onReorder(index, target);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });

      tabEl.addEventListener('click', () => {
        if (suppressClick) {
          suppressClick = false;
          return;
        }
        if (onSelect) onSelect(currentTabs[index].id);
      });
    };

    const render = () => {
      el.innerHTML = '';
      currentTabs.forEach((tab, index) => {
        const tabEl = ui.el('div', `solo-tab${tab.id === currentActive ? ' solo-tab--active' : ''}`);
        tabEl.appendChild(ui.el('span', 'solo-tab-title', tab.title));
        if (tab.closeable) {
          const closeEl = ui.el('button', 'solo-tab-close');
          closeEl.appendChild(ui.icon(ui.icons.close, 9));
          closeEl.title = `关闭 ${tab.title}`;
          // 关闭钮不参与拖动与选中：拦截其 pointerdown 冒泡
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
        createEl.appendChild(ui.icon(ui.icons.plus, 10));
        ui.attachTooltip(createEl, createTitle);
        createEl.addEventListener('click', () => {
          if (onCreate) onCreate();
        });
        el.appendChild(createEl);
      }
    };

    render();

    return {
      el,
      setTabs: (nextTabs, nextActive) => {
        currentTabs = nextTabs;
        currentActive = nextActive;
        render();
      },
    };
  };
})();
