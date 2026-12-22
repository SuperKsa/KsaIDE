// 网络层：设备发现（原生 UDP 桥 / 页面同源）、设备记忆、REST、SSE、语音与通知桥
(function () {
  const M = window.soloMobile;
  const deviceKey = 'solo.mobile.devices';
  const currentKey = 'solo.mobile.current';

  const readJson = (key, fallback) => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
  };
  const writeJson = (key, value) => localStorage.setItem(key, JSON.stringify(value));

  const native = () => (window.SoloNative ? window.SoloNative : null);

  function savedDevices() {
    return readJson(deviceKey, []);
  }

  function saveDevice(device) {
    const list = savedDevices().filter((item) => item.id !== device.id);
    list.unshift(device);
    writeJson(deviceKey, list.slice(0, 8));
  }

  function removeDevice(id) {
    writeJson(deviceKey, savedDevices().filter((item) => item.id !== id));
    const current = currentDevice();
    if (current && current.id === id) localStorage.removeItem(currentKey);
  }

  function currentDevice() {
    return readJson(currentKey, null);
  }

  function setCurrent(device) {
    writeJson(currentKey, device);
    saveDevice(device);
  }

  // 发现结果 → 统一设备结构（base 为手机直连地址）
  function toDevice(payload) {
    const host = payload.host || payload.lan || '';
    const port = Number(payload.port) || Number(String(payload.lan || '').split(':').pop()) || 7788;
    return {
      id: payload.id || `desk-${host}`,
      name: payload.name || host,
      host,
      port,
      base: `http://${host}:${port}`,
      projects: payload.projects || [],
      os: payload.os || '',
      version: payload.version || '',
      discoveryPort: payload.discoveryPort || 0,
      foundAt: Date.now(),
    };
  }

  // 自动发现：APK 内走原生 UDP 广播（首次调用触发扫描，稍后读缓存）；浏览器/网页版页面同源即桌面
  async function discover() {
    const bridge = native();
    if (bridge && bridge.discover) {
      const first = JSON.parse(bridge.discover() || '[]');
      if (first.length) return first.map(toDevice);
      await new Promise((resolve) => setTimeout(resolve, 900));
      const second = JSON.parse(bridge.discover() || '[]');
      return second.map(toDevice);
    }
    if (/^https?:/.test(location.protocol)) {
      const device = toDevice({ host: location.hostname, port: Number(location.port) || 7788, name: '' });
      try {
        const info = await api('/api/device', {}, device.base);
        return [toDevice({ ...info, host: location.hostname, port: Number(location.port) || 7788 })];
      } catch {
        return [device];
      }
    }
    return [];
  }

  function timeoutSignal(ms) {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }

  // REST：base 可覆盖（连接校验时设备尚未落库）；错误取 core 的 { error } 原文
  async function api(path, options = {}, baseOverride) {
    const device = currentDevice();
    const base = baseOverride || (device && device.base) || '';
    if (!base) throw new Error('尚未连接桌面');
    const response = await fetch(`${base}${path}`, {
      method: options.method || 'GET',
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: options.timeout ? timeoutSignal(options.timeout) : undefined,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || `请求失败 ${response.status}`);
    return payload;
  }

  // 事件流：SSE 自动重连（1s → 5s 退避），onEvent 收到 { event, data, ts }
  function stream(onEvent) {
    const device = currentDevice();
    if (!device) return { close() {} };
    let source = null;
    let retryMs = 1000;
    let closed = false;
    let retryTimer = null;

    const open = () => {
      source = new EventSource(`${device.base}/api/events/stream`);
      source.onopen = () => {
        retryMs = 1000;
        onEvent({ event: 'streamOpen', data: null });
      };
      source.onmessage = (message) => {
        try { onEvent(JSON.parse(message.data)); } catch { /* 心跳/脏包忽略 */ }
      };
      source.onerror = () => {
        source.close();
        if (closed) return;
        onEvent({ event: 'streamClosed', data: null });
        retryTimer = setTimeout(open, retryMs);
        retryMs = Math.min(retryMs * 2, 5000);
      };
    };
    open();

    return {
      close() {
        closed = true;
        clearTimeout(retryTimer);
        if (source) source.close();
      },
    };
  }

  // 本地通知：APK 内走系统通知；网页版用标题闪烁兜底
  function notify(title, body) {
    const bridge = native();
    if (bridge && bridge.notify) { bridge.notify(title, body); return; }
    if (document.hidden) document.title = `● ${title}`;
  }

  // 语音输入：原生 SpeechRecognizer 优先；浏览器走 Web Speech（Chrome）
  function startVoice(onText, onState) {
    const bridge = native();
    if (bridge && bridge.startVoice) {
      M.onVoiceResult = (text, error) => {
        if (error) {
          onState && onState('error', error);
          return;
        }
        onText(text);
        onState && onState('done', '');
      };
      onState && onState('listening', '');
      bridge.startVoice();
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      onState && onState('error', '当前环境不支持语音输入');
      return;
    }
    const recognition = new Recognition();
    recognition.lang = 'zh-CN';
    recognition.interimResults = false;
    recognition.onresult = (event) => onText(event.results[0][0].transcript);
    recognition.onerror = (event) => onState && onState('error', `语音识别失败：${event.error}`);
    recognition.onend = () => onState && onState('done', '');
    onState && onState('listening', '');
    recognition.start();
  }

  M.net = {
    discover, api, stream, notify, startVoice, toDevice,
    savedDevices, saveDevice, removeDevice, currentDevice, setCurrent,
    isNative: () => !!native(),
  };

  // 客户端版本：APK 读 PackageManager 的 versionName；网页/PWA 读 index.html 的 app-version
  M.appVersion = () => {
    const bridge = native();
    if (bridge && bridge.version) {
      try { return bridge.version(); } catch { /* 桥不可用时回落页面版本 */ }
    }
    const meta = document.querySelector('meta[name="app-version"]');
    return (meta && meta.content) || '';
  };
})();
