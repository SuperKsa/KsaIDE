// 应用外壳：路由（hash）+ 顶栏 + 底部 TAB + SSE 实时流 + 原生通知/语音回调
(function () {
  const M = window.soloMobile;
  const { h, icon, iconButton, toast, clear } = M;

  const state = {
    device: null,
    overview: null,
    online: false,
    discovered: [],
    currentDiscussionId: '',
    draftTask: { title: '', goal: '' },
  };

  let stream = null;
  let currentView = null;
  let onlineDot = null;

  const titles = {
    tasks: '任务', task: '任务详情', chat: '会话', files: '文件',
    file: '文件预览', diff: '代码差异', settings: '设置', connect: '连接桌面',
  };

  function parseRoute() {
    const raw = location.hash.replace(/^#\/?/, '');
    const segments = raw.split('/');
    const name = segments[0] || 'tasks';
    if (name === 'task') return { name, id: decodeURIComponent(segments[1] || '') };
    if (name === 'file' || name === 'diff') return { name, path: segments.slice(1).join('/') };
    return { name };
  }

  const navigate = (hash) => { location.hash = hash; };

  async function refresh() {
    if (!state.device) return null;
    try {
      state.overview = await M.net.api('/api/mobile/overview');
      state.online = true;
    } catch (error) {
      state.online = false;
    }
    return state.overview;
  }

  async function connect(device) {
    if (!device || !device.base) { toast('设备地址无效'); return; }
    try {
      const info = await M.net.api('/api/device', {}, device.base);
      const merged = {
        ...M.net.toDevice({ ...info, host: device.host, port: device.port }),
        name: info.name || device.name,
        projects: info.projects || [],
        os: info.os,
        version: info.version,
        discoveryPort: info.discoveryPort,
        foundAt: Date.now(),
      };
      M.net.setCurrent(merged);
      state.device = merged;
      state.online = true;
      await refresh();
      startStream();
      if (!location.hash || location.hash === '#/connect') navigate('#/tasks');
      render();
      toast(`已连接 ${merged.name}`);
    } catch (error) {
      toast(`连接失败：${error.message}`);
    }
  }

  function disconnect() {
    if (stream) stream.close();
    stream = null;
    localStorage.removeItem('solo.mobile.current');
    state.device = null;
    state.overview = null;
    state.online = false;
    navigate('#/connect');
    render();
  }

  function notifyTask(entry) {
    if (!M.notifyEnabled()) return;
    if (entry.event === 'taskUpdated' && (entry.data.status === 'completed' || entry.data.status === 'stopped')) {
      M.net.notify(entry.data.status === 'completed' ? '任务已完成' : '任务已停止', entry.data.title || '');
    }
    if (entry.event === 'approvalRequested') {
      M.net.notify('需要你确认', entry.data.kind || '有一个操作等待确认');
    }
  }

  function handleEvent(entry) {
    if (entry.event === 'streamOpen' || entry.event === 'streamClosed') {
      state.online = entry.event === 'streamOpen';
      if (onlineDot) onlineDot.className = `status-dot${state.online ? ' status-dot--online' : ' status-dot--offline'}`;
      return;
    }
    notifyTask(entry);
    if (currentView && currentView.onEvent) currentView.onEvent(entry);
  }

  function startStream() {
    if (stream) stream.close();
    stream = M.net.stream(handleEvent);
  }

  const ctx = {
    state,
    navigate,
    rerender: () => render(),
    refresh,
    connect,
    disconnect,
    toast,
  };

  function topbar(route) {
    const detail = route.name === 'task' || route.name === 'file' || route.name === 'diff';
    const back = detail
      ? h('button', { class: 'icon-btn', type: 'button', 'aria-label': '返回', onclick: () => history.back() }, icon('back'))
      : null;
    onlineDot = h('span', { class: `status-dot${state.online ? ' status-dot--online' : ' status-dot--offline'}` });
    const subtitle = state.device ? state.device.name || state.device.host : '未连接';
    return h('div', { class: 'topbar' },
      back,
      h('div', { style: 'min-width:0' },
        h('div', { class: 'topbar-title', text: detail && state.overview ? titleOf(route) : titles[route.name] || 'Solo' }),
        h('div', { class: 'topbar-sub', text: detail ? subtitle : `${subtitle} · ${state.online ? '局域网直连' : '未连接'}` })),
      h('div', { class: 'topbar-actions' },
        onlineDot,
        route.name === 'connect' ? null : iconButton('refresh', async () => {
          await refresh();
          render();
          toast(state.online ? '已刷新' : '桌面暂时连不上');
        }, '刷新')));
  }

  function titleOf(route) {
    if (route.name === 'task' && state.overview) {
      const task = state.overview.tasks.find((item) => item.id === route.id);
      if (task) return task.title;
    }
    if (route.name === 'file' || route.name === 'diff') return decodeURIComponent(route.path || '').split(/[\\/]/).pop();
    return titles[route.name];
  }

  function tabbar(active) {
    const items = [
      { key: 'tasks', icon: 'tasks', label: '任务' },
      { key: 'chat', icon: 'chat', label: '会话' },
      { key: 'files', icon: 'files', label: '文件' },
      { key: 'settings', icon: 'settings', label: '设置' },
    ];
    return h('div', { class: 'tabbar' }, ...items.map((item) => h('button', {
      class: `tabbar-item${active === item.key ? ' tabbar-item--active' : ''}`,
      type: 'button',
      onclick: () => navigate(`#/${item.key}`),
    }, icon(item.icon), h('span', { text: item.label }))));
  }

  function buildView(route) {
    switch (route.name) {
      case 'connect': return M.views.connect(ctx);
      case 'task': return M.views.taskDetail(ctx, route.id);
      case 'chat': return M.views.chat(ctx);
      case 'files': return M.views.files(ctx);
      case 'file': return M.views.file(ctx, route.path);
      case 'diff': return M.views.diff(ctx, route.path);
      case 'settings': return M.views.settings(ctx);
      default: return M.views.tasks(ctx);
    }
  }

  function render() {
    const route = parseRoute();
    if (!state.device && route.name !== 'connect') { location.hash = '#/connect'; return; }
    const app = document.getElementById('app');
    clear(app);
    app.append(topbar(route));
    const view = buildView(route);
    currentView = view && view.onEvent ? view : null;
    app.append(view.el || view);
    if (!['connect', 'task', 'file', 'diff'].includes(route.name)) app.append(tabbar(route.name));
  }

  // 原生壳语音识别回调（SoloNative → evaluateJavascript 调用）
  M.onVoice = (text, error) => { if (M.onVoiceResult) M.onVoiceResult(text, error); };

  async function boot() {
    state.device = M.net.currentDevice();
    render();
    if (state.device) {
      await refresh();
      startStream();
      render();
      return;
    }
    // 网页版：页面由桌面 core 提供（/m），同源即桌面，直接自动连接
    if (/^https?:/.test(location.protocol)) {
      await connect(M.net.toDevice({ host: location.hostname, port: Number(location.port) || 7788 }));
    }
  }

  window.addEventListener('hashchange', render);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.device && !state.online) { refresh().then(render); }
  });

  boot();
})();
