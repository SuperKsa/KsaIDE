// 按钮控件：文字 + 可选图标，kind 取 default / primary / danger，点击走 onClick 回调
(function () {
  const ui = window.soloUi;

  ui.createButton = ({ label = '', iconName = null, kind = 'default', title = '', onClick = null } = {}) => {
    const el = ui.el('button', `solo-btn solo-btn--${kind}`);
    const textEl = ui.el('span', 'solo-btn-text', label);
    let iconEl = iconName ? ui.icon(ui.icons[iconName]) : null;
    if (iconEl) el.appendChild(iconEl);
    el.appendChild(textEl);
    if (title) ui.attachTooltip(el, title);
    if (onClick) el.addEventListener('click', (event) => onClick(event));

    return {
      el,
      setLabel: (nextLabel) => {
        textEl.textContent = nextLabel;
      },
      setIcon: (nextIconName) => {
        if (iconEl) iconEl.remove();
        iconEl = nextIconName ? ui.icon(ui.icons[nextIconName]) : null;
        if (iconEl) el.insertBefore(iconEl, textEl);
      },
      setKind: (nextKind) => {
        el.className = `solo-btn solo-btn--${nextKind}`;
      },
      setDisabled: (disabled) => {
        el.disabled = disabled;
      },
    };
  };
})();
