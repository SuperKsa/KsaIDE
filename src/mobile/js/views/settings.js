// 设置页：当前桌面、授权项目目录、已保存设备、通知开关、端口与协议说明
(function () {
  const M = window.soloMobile;
  const { h, icon, toast, fmtTime } = M;
  const notifyKey = 'solo.mobile.notify';

  M.notifyEnabled = () => localStorage.getItem(notifyKey) !== '0';

  function kv(key, value) {
    return h('div', { class: 'kv' }, h('span', { class: 'kv-key', text: key }), h('span', { class: 'kv-val', text: value || '—' }));
  }

  function projectRows(projects) {
    if (!projects.length) return h('div', { class: 'hint', text: '桌面端当前没有打开项目。' });
    return h('div', {}, ...projects.map((project) => h('div', { class: 'kv' },
      h('span', { class: 'kv-key', text: project.kind === 'remote' ? '远程' : '本地' }),
      h('span', { class: 'kv-val', text: project.root }))));
  }

  function savedRows(ctx, saved, currentId) {
    if (!saved.length) return h('div', { class: 'hint', text: '还没有保存的设备。' });
    const rows = saved.map((item) => {
      const label = h('span', { class: 'kv-key', style: 'flex:1;min-width:0;word-break:break-all', text: `${item.name || item.id} · ${item.host}:${item.port}` });
      const action = item.id === currentId
        ? h('span', { class: 'badge', text: '当前' })
        : h('button', { class: 'btn', type: 'button', onclick: () => ctx.connect(item) }, '切换');
      const remove = h('button', {
        class: 'icon-btn',
        type: 'button',
        'aria-label': '移除',
        onclick: () => { M.net.removeDevice(item.id); ctx.rerender(); toast('已移除'); },
      }, icon('close'));
      return h('div', { class: 'kv', style: 'align-items:center' }, label, action, remove);
    });
    return h('div', {}, ...rows);
  }

  M.views.settings = (ctx) => {
    const { state } = ctx;
    const device = state.device || {};
    const info = (state.overview && state.overview.device) || {};
    const projects = (state.overview && state.overview.projects) || { projects: [], activeId: null };

    const notifySwitch = h('button', {
      class: `switch${M.notifyEnabled() ? ' switch--on' : ''}`,
      type: 'button',
      'aria-label': '任务通知',
      onclick: (event) => {
        const next = !M.notifyEnabled();
        localStorage.setItem(notifyKey, next ? '1' : '0');
        event.currentTarget.classList.toggle('switch--on', next);
      },
    });

    const onlineBadge = h('span', { class: 'badge' },
      h('span', { class: `status-dot${state.online ? ' status-dot--online' : ' status-dot--offline'}` }),
      h('span', { text: state.online ? '在线' : '离线' }));

    return {
      el: h('div', { class: 'screen' },
        h('div', { class: 'section-title' }, h('span', { text: '当前桌面' })),
        h('div', { class: 'card' },
          h('div', { class: 'card-head' },
            h('div', { class: 'card-title', text: info.name || device.name || '桌面设备' }),
            onlineBadge),
          h('div', { class: 'card-meta' }, h('span', { text: device.base || '' })),
          h('div', { style: 'margin-top:10px' },
            kv('设备 ID', info.id || device.id),
            kv('HTTP 端口', String(info.port || device.port || 7788)),
            kv('发现端口', `UDP ${info.discoveryPort || 7789}`),
            kv('系统', `${info.os || device.os || '—'} · core ${info.version || device.version || '—'}`),
            kv('局域网地址', info.lan || '—'))),

        h('div', { class: 'section-title' }, h('span', { text: '可访问项目目录' })),
        h('div', { class: 'card' },
          projectRows(projects.projects),
          h('div', { class: 'hint', style: 'margin-top:8px', text: '迁移自 Trae 移动端的「文件夹级授权」：手机端只能读写这里列出的项目。' })),

        h('div', { class: 'section-title' }, h('span', { text: '已保存设备' })),
        h('div', { class: 'card' }, savedRows(ctx, M.net.savedDevices(), device.id)),

        h('div', { class: 'section-title' }, h('span', { text: '偏好' })),
        h('div', { class: 'card' },
          h('div', { class: 'switch-row' }, h('span', { text: '任务关键节点通知' }), notifySwitch),
          h('div', { class: 'switch-row' }, h('span', { text: '语音输入' }),
            h('span', { class: 'hint', text: M.net.isNative() ? '原生识别' : '浏览器识别' }))),

        h('div', { class: 'section-title' }, h('span', { text: '关于' })),
        h('div', { class: 'card' },
          kv('客户端', M.net.isNative() ? 'Android APK（原生壳 + 内置页面）' : '手机浏览器 / PWA'),
          kv('客户端版本', M.appVersion() || '—'),
          kv('发现协议', 'solo v1 · UDP 7789 probe/announce'),
          kv('业务协议', 'HTTP + SSE · TCP 7788'),
          kv('上次连接', device.foundAt ? fmtTime(device.foundAt) : '—'),
          h('div', { class: 'hint', style: 'margin-top:8px', text: '全部流量都在局域网内直连桌面，不经过任何云端服务。' })),

        h('button', {
          class: 'btn btn--block btn--danger',
          type: 'button',
          style: 'margin-top:12px',
          onclick: () => { ctx.disconnect(); toast('已断开，可在连接页重新发现'); },
        }, '断开当前桌面'),
        h('div', { class: 'hint', style: 'text-align:center;margin-top:14px', text: 'Solo 移动端 · 局域网直连版' })) };
  };
})();
