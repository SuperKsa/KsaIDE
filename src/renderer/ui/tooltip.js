// 轻量 tooltip：悬停延迟浮现，全局单实例，用于 iconButton / 新建钮等无文字控件
(function () {
  const ui = window.soloUi;
  let tipEl = null;
  let hoverTimer = null;

  const ensureTip = () => {
    if (!tipEl) {
      tipEl = ui.el('div', 'solo-tooltip');
      document.body.appendChild(tipEl);
    }
    return tipEl;
  };

  const hide = () => {
    clearTimeout(hoverTimer);
    if (tipEl) tipEl.style.display = 'none';
  };

  ui.attachTooltip = (target, text) => {
    target.addEventListener('mouseenter', () => {
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => {
        const tip = ensureTip();
        tip.textContent = text;
        tip.style.display = 'block';
        const rect = target.getBoundingClientRect();
        tip.style.left = `${rect.left}px`;
        tip.style.top = `${rect.bottom + 4}px`;
        // 贴近右边界时回收，避免溢出窗口
        const tipRect = tip.getBoundingClientRect();
        if (tipRect.right > window.innerWidth - 4) {
          tip.style.left = `${window.innerWidth - tipRect.width - 4}px`;
        }
      }, 400);
    });
    target.addEventListener('mouseleave', hide);
    target.addEventListener('mousedown', hide);
  };
})();
