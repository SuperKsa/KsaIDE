// 面板控件：标题栏（可挂右侧工具钮）+ 内容体，用于弹层分组与内容分区
(function () {
  const ui = window.soloUi;

  ui.createPanel = ({ title = '', className = '', tools = [] } = {}) => {
    const el = ui.el('div', `solo-panel ${className}`.trim());
    const headerEl = ui.el('div', 'solo-panel-header');
    const titleEl = ui.el('span', 'solo-panel-title', title);
    const toolsEl = ui.el('div', 'solo-panel-tools');
    tools.forEach((tool) => toolsEl.appendChild(tool.el || tool));
    headerEl.append(titleEl, toolsEl);

    const bodyEl = ui.el('div', 'solo-panel-body');
    el.append(headerEl, bodyEl);

    return {
      el,
      body: bodyEl,
      setTitle: (nextTitle) => {
        titleEl.textContent = nextTitle;
      },
      setTools: (nextTools) => {
        toolsEl.innerHTML = '';
        nextTools.forEach((tool) => toolsEl.appendChild(tool.el || tool));
      },
    };
  };
})();
