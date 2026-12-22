// 工作细节只读流（主卡片子任务展开区 / 任务看板详情共用）
// 数据源与沟通区同源：message.meta.stepKind 的步骤按步骤行渲染，其余文本走统一 Markdown
(function () {
  const ui = window.soloUi;

  const stepIconByKind = { think: 'sparkle', search: 'search', edit: 'edit', command: 'terminal', verify: 'check' };

  ui.createWorkFeed = () => {
    const el = ui.el('div', 'mission-workfeed');

    // items：消息数组（appStore.messages 过滤或 /api/missions/:id/work 返回）
    const setItems = (items) => {
      el.innerHTML = '';
      if (!items || !items.length) {
        el.appendChild(ui.el('div', 'mission-workfeed-empty', '暂无工作细节'));
        return;
      }
      items.forEach((message) => {
        const kind = message.meta && message.meta.stepKind;
        if (kind) {
          const [title, ...rest] = String(message.content || '').split(' · ');
          const row = ui.el('div', `mission-work-row mission-work-row--${kind}`);
          const iconWrap = ui.el('span', 'mission-work-icon');
          iconWrap.appendChild(ui.icon(ui.icons[stepIconByKind[kind]] || ui.icons.dot, 11));
          const main = ui.el('div', 'mission-work-main');
          main.append(
            ui.el('span', 'mission-work-title', title),
            ui.el('span', 'mission-work-detail', rest.join(' · '))
          );
          row.append(iconWrap, main);
          el.appendChild(row);
          return;
        }
        const box = ui.el('div', 'mission-work-text md-host');
        box.appendChild(ui.markdown.render(message.content || ''));
        el.appendChild(box);
      });
      el.scrollTop = el.scrollHeight;
    };

    const setLoading = (loading) => el.classList.toggle('mission-workfeed--loading', !!loading);

    return { el, setItems, setLoading };
  };
})();
