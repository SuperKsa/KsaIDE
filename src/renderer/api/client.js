// 前端 API 访问层：渲染层只通过这里访问 core 后端的 REST 接口（地址来自 coreReady 事件）
// 统一错误语义：requestJson 非 2xx 抛带服务端文案的 Error；postJson 兼容旧调用不抛错

export const requestJson = (base, path, options = {}) => {
  if (!base) return Promise.reject(new Error('core 尚未连接'));
  return fetch(`${base}${path}`, options).then(async (response) => {
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error || response.statusText);
      error.status = response.status;
      throw error;
    }
    return data;
  });
};

export const getJson = (base, path) => {
  if (!base) return Promise.resolve(null);
  return fetch(`${base}${path}`).then((response) => response.json());
};

const postOptions = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {}),
});

// 宽松 POST：返回解析后的 JSON（可能为 { error }），不抛错
export const postJson = (base, path, body = {}) => {
  if (!base) return Promise.resolve(null);
  return fetch(`${base}${path}`, postOptions(body)).then((response) => response.json());
};

// 严格 POST：非 2xx 抛出带服务端文案的 Error（项目/模型/主卡片等需要错误反馈的操作）
export const postStrict = (base, path, body = {}) => {
  if (!base) return Promise.reject(new Error('core 尚未连接'));
  return requestJson(base, path, postOptions(body));
};

const putOptions = (body) => ({
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body || {}),
});

// 严格 PUT：工作安排/理解复述/后续建议等整体保存，非 2xx 抛出服务端文案
export const putStrict = (base, path, body = {}) => {
  if (!base) return Promise.reject(new Error('core 尚未连接'));
  return requestJson(base, path, putOptions(body));
};
