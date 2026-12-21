// 模态框控件：遮罩 + 居中小窗，actions 走回调，open / close 由调用方控制
(function () {
  const ui = window.soloUi;

  // content 为字符串或节点；actions 元素结构：{ id, label, kind, onClick }
  ui.createModal = ({ title = '', content = '', actions = [], width = 420 } = {}) => {
    const overlayEl = ui.el('div', 'solo-modal-overlay');
    const modalEl = ui.el('div', 'solo-modal');
    modalEl.style.width = `${width}px`;

    const headerEl = ui.el('div', 'solo-modal-header');
    headerEl.appendChild(ui.el('span', 'solo-modal-title', title));
    const closeEl = ui.el('button', 'solo-modal-close');
    closeEl.appendChild(ui.icon(ui.icons.close, 10));
    closeEl.addEventListener('click', () => close());
    headerEl.appendChild(closeEl);

    const bodyEl = ui.el('div', 'solo-modal-body');
    bodyEl.appendChild(ui.toNode(content));

    const footerEl = ui.el('div', 'solo-modal-footer');
    actions.forEach((action) => {
      const btn = ui.createButton({
        label: action.label,
        kind: action.kind || 'default',
        onClick: () => {
          close();
          if (action.onClick) action.onClick();
        },
      });
      footerEl.appendChild(btn.el);
    });

    modalEl.append(headerEl, bodyEl);
    if (actions.length) modalEl.appendChild(footerEl);
    overlayEl.appendChild(modalEl);

    const open = () => document.body.appendChild(overlayEl);
    const close = () => overlayEl.remove();

    return { el: overlayEl, open, close };
  };
})();
