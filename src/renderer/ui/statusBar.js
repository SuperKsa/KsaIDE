// 状态栏控件：左侧文本插槽 + 右侧插槽（纯文本或可点击分段 TAB），用于任务状态行与终端标题栏
(function () {
  const ui = window.soloUi;

  // segments 元素结构：{ id, label }；点击走 onSegment(id)，activeId 高亮当前分段
  ui.createStatusBar = ({ className = '', left = '', right = null, segments = null, onSegment = null } = {}) => {
    const el = ui.el('div', `solo-statusbar ${className}`.trim());
    const leftEl = ui.el('div', 'solo-statusbar-left');
    const rightEl = ui.el('div', 'solo-statusbar-right');
    el.append(leftEl, rightEl);

    let currentSegments = segments;
    let currentActive = null;

    const renderSegments = () => {
      rightEl.innerHTML = '';
      if (!currentSegments) return;
      currentSegments.forEach((segment) => {
        const segEl = ui.el('button', `solo-statusbar-seg${segment.id === currentActive ? ' solo-statusbar-seg--active' : ''}`, segment.label);
        segEl.addEventListener('click', () => {
          if (onSegment) onSegment(segment.id);
        });
        rightEl.appendChild(segEl);
      });
    };

    const render = () => {
      leftEl.replaceChildren(ui.toNode(left));
      if (currentSegments) renderSegments();
      else rightEl.replaceChildren(ui.toNode(right));
    };

    render();

    return {
      el,
      setLeft: (nextLeft) => {
        leftEl.replaceChildren(ui.toNode(nextLeft));
      },
      setRight: (nextRight) => {
        rightEl.replaceChildren(ui.toNode(nextRight));
      },
      // 分段与纯文本右插槽二选一：传数组即切换为可点击分段
      setSegments: (nextSegments, activeId = null) => {
        currentSegments = nextSegments;
        currentActive = activeId;
        renderSegments();
      },
      setActiveSegment: (activeId) => {
        currentActive = activeId;
        renderSegments();
      },
    };
  };
})();
