// 图标按钮：仅图标无文字，自带 tooltip，点击走 onClick 回调（会阻止事件冒泡）
(function () {
  const ui = window.soloUi;

  ui.createIconButton = ({ iconName, title = '', onClick = null, className = '' } = {}) => {
    const el = ui.el('button', `solo-icon-btn ${className}`.trim());
    el.appendChild(ui.icon(ui.icons[iconName]));
    if (title) {
      el.title = title;
      ui.attachTooltip(el, title);
    }
    if (onClick) {
      el.addEventListener('click', (event) => {
        event.stopPropagation();
        onClick(event);
      });
    }

    return {
      el,
      setActive: (active) => {
        el.classList.toggle('solo-icon-btn--active', active);
      },
      setDisabled: (disabled) => {
        el.disabled = disabled;
      },
    };
  };
})();
