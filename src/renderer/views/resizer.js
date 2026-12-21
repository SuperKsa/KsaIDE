// 分栏拖拽条：mousedown 记起点 → window mousemove 实时改尺寸 → mouseup 收口
// 拖拽条位于目标区域左侧（x 轴）或上方（y 轴），向内拖为增大尺寸，故 value = startValue - delta
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createResizer = ({ className = 'resizer', axis = 'x', min, max, getValue, onResize }) => {
    const el = ui.el('div', className);
    el.dataset.axis = axis;

    el.addEventListener('mousedown', (downEvent) => {
      if (downEvent.button !== 0) return;
      downEvent.preventDefault(); // 拖拽期间不触发文本选中
      const startPos = axis === 'x' ? downEvent.clientX : downEvent.clientY;
      const startValue = getValue();
      el.classList.add('resizer--active');

      const onMove = (moveEvent) => {
        const pos = axis === 'x' ? moveEvent.clientX : moveEvent.clientY;
        const limitMax = typeof max === 'function' ? max() : max;
        const next = Math.min(limitMax, Math.max(min, startValue - (pos - startPos)));
        onResize(next);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        el.classList.remove('resizer--active');
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    return { el };
  };
})();
