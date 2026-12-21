// 分栏拖拽条：mousedown 记起点 → window mousemove 实时改尺寸 → mouseup 收口
// sign：拖动方向系数（默认 -1 = 拖拽条在目标右侧/下方，向左/上拖增大；左列右缘拖拽条用 +1，向右拖增大）
(function () {
  const ui = window.soloUi;
  const views = window.soloViews;

  views.createResizer = ({ className = 'resizer', axis = 'x', sign = -1, min = 0, max = 99999, getValue, onResize }) => {
    const el = ui.el('div', className);
    el.dataset.axis = axis;

    el.addEventListener('mousedown', (downEvent) => {
      if (downEvent.button !== 0) return;
      downEvent.preventDefault(); // 拖拽期间不触发文本选中
      const startPos = axis === 'x' ? downEvent.clientX : downEvent.clientY;
      const startValue = getValue();
      el.classList.add('resizer--active');
      document.body.classList.add('is-resizing');

      const onMove = (moveEvent) => {
        const pos = axis === 'x' ? moveEvent.clientX : moveEvent.clientY;
        const limitMax = typeof max === 'function' ? max() : max;
        const next = Math.min(limitMax, Math.max(min, startValue + sign * (pos - startPos)));
        onResize(next);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        el.classList.remove('resizer--active');
        document.body.classList.remove('is-resizing');
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });

    return { el };
  };
})();
