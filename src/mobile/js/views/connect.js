// 连接页：自动发现（UDP 广播 / 页面同源）、手动地址、历史设备
(function () {
  const M = window.soloMobile;
  const { h, icon, toast } = M;

  const addressOf = (device) => `${device.host}:${device.port}`;
  const projectLabel = (device) => {
    const count = device.projectCount || (device.projects ? device.projects.length : 0);
    return count ? ` · ${count} 个项目` : '';
  };

  function deviceRow(device, ctx, options = {}) {
    const row = h('div', { class: 'device-item', onclick: () => ctx.connect(device) },
      h('div', { class: 'device-icon' }, icon('desktop')),
      h('div', { class: 'device-main' },
        h('div', { class: 'device-name', text: device.name || '桌面设备' }),
        h('div', { class: 'device-addr', text: `${addressOf(device)}${projectLabel(device)}` })),
      options.removable
        ? h('button', {
          class: 'icon-btn',
          type: 'button',
          'aria-label': '移除',
          onclick: (event) => {
            event.stopPropagation();
            M.net.removeDevice(device.id);
            ctx.rerender();
            toast('已移除该设备');
          },
        }, icon('close'))
        : icon('chevron'));
    return row;
  }

  M.views.connect = (ctx) => {
    const { state } = ctx;
    const manualInput = h('input', {
      class: 'input',
      placeholder: '192.168.1.7:7788',
      inputmode: 'url',
      autocapitalize: 'off',
      autocorrect: 'off',
    });

    const manual = () => {
      const raw = manualInput.value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      if (!raw) { toast('请输入桌面地址'); return; }
      const [host, port] = raw.split(':');
      if (!host) { toast('地址格式应为 IP:端口'); return; }
      ctx.connect(M.net.toDevice({ host, port: Number(port) || 7788 }));
    };

    manualInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') manual(); });

    const scan = h('button', {
      class: 'btn btn--primary btn--block',
      type: 'button',
      onclick: async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        button.textContent = '正在搜索局域网…';
        try {
          state.discovered = await M.net.discover();
          if (!state.discovered.length) toast('没发现桌面设备，可手动输入地址');
        } catch (error) {
          toast(`发现失败：${error.message}`);
        } finally {
          button.disabled = false;
          button.textContent = '自动发现桌面';
          ctx.rerender();
        }
      },
    }, icon('wifi'), '自动发现桌面');

    const saved = M.net.savedDevices();
    const discovered = state.discovered || [];
    const discoveredIds = new Set(discovered.map((item) => item.id));

    return h('div', { class: 'screen' },
      h('div', { class: 'hero' },
        h('div', { class: 'hero-title', text: '连接到桌面' }),
        h('div', { class: 'hero-desc', text: '手机与桌面在同一局域网即可直连：任务下发、进度追踪、产物预览全部走本机，不经过任何云端。' })),
      h('div', { class: 'section-title' }, h('span', { text: '局域网发现' })),
      scan,
      discovered.length
        ? h('div', { class: 'section-title' }, h('span', { text: '发现的桌面' }), h('span', { class: 'section-count', text: String(discovered.length) }))
        : null,
      ...discovered.map((device) => deviceRow(device, ctx)),
      h('div', { class: 'section-title' }, h('span', { text: '手动连接' })),
      h('div', { class: 'field' }, manualInput),
      h('button', { class: 'btn btn--block', type: 'button', onclick: manual }, '连接该地址'),
      saved.length ? h('div', { class: 'section-title' }, h('span', { text: '最近连接' })) : null,
      ...saved.filter((device) => !discoveredIds.has(device.id)).map((device) => deviceRow(device, ctx, { removable: true })),
      h('div', { class: 'section-title' }, h('span', { text: '连接说明' })),
      h('div', { class: 'hint' },
        '桌面端启动后在局域网固定监听 ',
        h('code', { text: 'TCP 7788' }),
        '（业务与实时流）与 ',
        h('code', { text: 'UDP 7789' }),
        '（设备发现）。也可以直接用手机浏览器打开 ',
        h('code', { text: 'http://<桌面IP>:7788/m' }),
        ' 使用同一套界面。'));
  };
})();
