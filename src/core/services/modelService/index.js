// 模型配置域服务：用户自定义 AI 模型（服务商 / 密钥 / 模型 id / 展示名 / 高级参数），持久化在 jsonStore 的 models 集合
// 不预置内置模型：发送框无可用模型时显示「配置 AI 模型」；连通性测试真实向服务商 /models 发一次请求
const providers = {
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  qwen: { label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  zhipu: { label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
  custom: { label: '自定义', baseUrl: '' },
};

function createModelService({ store, eventBus }) {
  let seq = 0;
  const echo = (value) => value;

  const all = () => {
    let rows = [];
    store.query('models', null, (result) => { rows = result; });
    return rows;
  };

  const mustFind = (id) => {
    const found = all().find((item) => item.id === id);
    if (!found) {
      const error = new Error(`模型不存在: ${id}`);
      error.status = 404;
      throw error;
    }
    return found;
  };

  // 当前选中模型（持久化在 meta 键 selectedModelId，重启后仍生效）
  let selectedId = '';
  store.get('selectedModelId', (value) => { selectedId = value || ''; });

  // 解析可用模型：指定 id 优先（需启用）→ 已选模型 → 第一个启用模型 → null
  function resolve(modelId) {
    const rows = all();
    const enabled = rows.filter((item) => item.enabled !== false);
    if (modelId) {
      const picked = rows.find((item) => item.id === modelId);
      if (picked) return picked;
    }
    const selected = enabled.find((item) => item.id === selectedId);
    if (selected) return selected;
    return enabled[0] || null;
  }

  // 清洗入参：只收白名单字段，id 缺省新建；enabled 缺省 true
  function normalize(input, existing) {
    const provider = providers[input.provider] ? input.provider : 'custom';
    const model = String(input.model || '').trim();
    if (!model) {
      const error = new Error('缺少字段: model');
      error.status = 400;
      throw error;
    }
    return {
      id: existing ? existing.id : `model-${Date.now().toString(36)}-${seq++}`,
      provider,
      baseUrl: String(input.baseUrl || (existing && existing.baseUrl) || providers[provider].baseUrl || '').trim(),
      apiKey: String(input.apiKey !== undefined ? input.apiKey : (existing && existing.apiKey) || '').trim(),
      model,
      displayName: String(input.displayName || model).trim(),
      enabled: input.enabled !== undefined ? !!input.enabled : (existing ? existing.enabled !== false : true),
      contextInput: String(input.contextInput || '').trim(),
      contextOutput: String(input.contextOutput || '').trim(),
      thinkingParam: String(input.thinkingParam || '').trim(),
      thinkingValues: Array.isArray(input.thinkingValues) ? input.thinkingValues.map((item) => String(item).trim()).filter(Boolean) : [],
      temperature: input.temperature === undefined || input.temperature === '' ? '' : String(input.temperature),
      topP: input.topP === undefined || input.topP === '' ? '' : String(input.topP),
      createdAt: existing ? existing.createdAt : Date.now(),
      updatedAt: Date.now(),
    };
  }

  return {
    providers: () => Object.entries(providers).map(([id, item]) => ({ id, ...item })),

    list(cb) {
      return cb(all().sort((a, b) => a.createdAt - b.createdAt));
    },

    // 新建或更新（带 id 且存在则更新）
    save(input, cb) {
      const existing = input.id ? all().find((item) => item.id === input.id) : null;
      const model = normalize(input, existing);
      const stored = existing
        ? store.update('models', existing.id, model, echo)
        : store.insert('models', model, echo);
      eventBus.publish('modelChanged', stored);
      return cb(stored);
    },

    remove(id, cb) {
      mustFind(id);
      store.remove('models', id, echo);
      eventBus.publish('modelChanged', { id, deleted: true });
      return cb({ id, deleted: true });
    },

    toggle(id, cb) {
      const found = mustFind(id);
      const stored = store.update('models', id, { enabled: !(found.enabled !== false), updatedAt: Date.now() }, echo);
      eventBus.publish('modelChanged', stored);
      return cb(stored);
    },

    // 选中默认模型：写 meta 键，供 AI 引擎解析；删除/停用后 resolve 自动回退
    select(id, cb) {
      mustFind(id);
      selectedId = id;
      store.set('selectedModelId', id, echo);
      eventBus.publish('modelChanged', { id, selected: true });
      return cb({ id, selected: true });
    },

    resolve,

    // 连通性测试：向服务商 /models 发起真实请求（10 秒超时），返回 { ok, status, ms, message }
    async test(id) {
      const model = mustFind(id);
      const baseUrl = String(model.baseUrl || providers[model.provider]?.baseUrl || '').replace(/\/+$/, '');
      if (!baseUrl) return { ok: false, status: 0, ms: 0, message: '缺少服务商 Base URL' };
      const startedAt = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const response = await fetch(`${baseUrl}/models`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${model.apiKey || ''}` },
          signal: controller.signal,
        });
        const ms = Date.now() - startedAt;
        return { ok: response.ok, status: response.status, ms, message: response.ok ? '连接成功' : `服务商返回 HTTP ${response.status}` };
      } catch (error) {
        const ms = Date.now() - startedAt;
        const message = error.name === 'AbortError' ? '请求超时（10 秒）' : `连接失败：${error.message}`;
        return { ok: false, status: 0, ms, message };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

module.exports = { createModelService };
