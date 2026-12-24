// 模型接入适配器：默认实现 OpenAI 兼容协议（chat/completions），支持流式 SSE、工具调用、深度思考字段与用量统计
// 协议参数全部来自 IdeSkill providers 配置；不依赖第三方 SDK，使用 Node 内置 fetch
const DEFAULT_PROVIDER = 'openai-compatible';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 解析数值型高级参数：空串/非法值不传，避免服务商报错
function parseNumber(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : undefined;
}

// 解析思维链开关值：'true'/'false' 转布尔，其余保留字符串语义
function parseFlag(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

function createAbort(timeoutMs, external) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('模型请求超时')), timeoutMs || 120000);
  const onAbort = () => controller.abort(external && external.reason);
  if (external) {
    if (external.aborted) controller.abort(external.reason);
    else external.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (external) external.removeEventListener('abort', onAbort);
    },
  };
}

function buildUrl(modelConfig, providerConfig) {
  const base = String(modelConfig.baseUrl || providerConfig.baseUrl || '').replace(/\/+$/, '');
  if (!base) throw new Error('模型缺少 Base URL');
  const endpoint = providerConfig.endpoint || '/chat/completions';
  return `${base}${endpoint}`;
}

function buildBody(modelConfig, providerConfig, { messages, tools, stream, temperature, maxTokens }) {
  const body = {
    model: modelConfig.model,
    messages,
    stream: !!stream,
  };
  if (stream && providerConfig.request && providerConfig.request.streamOptions) {
    body.stream_options = providerConfig.request.streamOptions;
  }
  if (Array.isArray(tools) && tools.length) {
    body.tools = tools;
    const choice = providerConfig.request && providerConfig.request.toolChoice;
    if (choice) body.tool_choice = choice;
  }
  const temp = parseNumber(temperature !== undefined ? temperature : modelConfig.temperature);
  if (temp !== undefined) body.temperature = temp;
  const topP = parseNumber(modelConfig.topP);
  if (topP !== undefined) body.top_p = topP;
  if (maxTokens) body.max_tokens = maxTokens;
  // 服务商特有思考开关（如 enable_thinking）
  if (modelConfig.thinkingParam && Array.isArray(modelConfig.thinkingValues) && modelConfig.thinkingValues.length) {
    body[modelConfig.thinkingParam] = parseFlag(modelConfig.thinkingValues[0]);
  }
  return body;
}

function normalizeToolCalls(list) {
  return (list || []).map((item) => ({
    id: item.id || `call-${Math.random().toString(36).slice(2, 10)}`,
    name: (item.function && item.function.name) || item.name || '',
    arguments: (item.function && item.function.arguments) || item.arguments || '',
  }));
}

// 单次 HTTP 请求：成功返回响应；网络/服务端错误抛带 status 的 Error
async function sendRequest(url, modelConfig, providerConfig, body, signal) {
  const headers = { 'Content-Type': 'application/json', ...(providerConfig.request && providerConfig.request.defaultHeaders) };
  if (modelConfig.apiKey) {
    const auth = providerConfig.auth || { header: 'Authorization', prefix: 'Bearer ' };
    headers[auth.header || 'Authorization'] = `${auth.prefix || ''}${modelConfig.apiKey}`;
  }
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    const error = new Error(`模型服务返回 HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`);
    error.status = response.status;
    throw error;
  }
  return response;
}

// 读取 SSE 流并累积文本 / 思维链 / 工具调用分片
async function consumeStream(response, providerConfig, onEvent) {
  const sse = providerConfig.sse || {};
  const contentField = sse.contentField || 'content';
  const reasoningFields = sse.reasoningFields || ['reasoning_content', 'reasoning'];
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  const toolCalls = [];
  const toolMap = new Map();
  let finishReason = '';
  let usage = { prompt: 0, completion: 0, total: 0 };
  let streamError = null;

  const handleData = (payload) => {
    if (!payload || typeof payload !== 'object') return;
    if (payload.usage) {
      usage = {
        prompt: payload.usage.prompt_tokens || payload.usage.promptTokens || 0,
        completion: payload.usage.completion_tokens || payload.usage.completionTokens || 0,
        total: payload.usage.total_tokens || payload.usage.totalTokens || 0,
      };
    }
    if (payload.error) {
      streamError = new Error(payload.error.message || '模型流式返回错误');
      return;
    }
    const choice = payload.choices && payload.choices[0];
    if (!choice) return;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta || choice.message || {};
    if (delta[contentField]) {
      content += delta[contentField];
      if (onEvent) onEvent({ type: 'text', delta: delta[contentField] });
    }
    for (const field of reasoningFields) {
      if (delta[field]) {
        reasoning += delta[field];
        if (onEvent) onEvent({ type: 'reasoning', delta: delta[field] });
        break;
      }
    }
    if (Array.isArray(delta.tool_calls)) {
      delta.tool_calls.forEach((part, position) => {
        const index = part.index !== undefined ? part.index : position;
        if (!toolMap.has(index)) toolMap.set(index, { id: '', name: '', arguments: '' });
        const slot = toolMap.get(index);
        if (part.id) slot.id = part.id;
        if (part.function && part.function.name) slot.name += part.function.name;
        if (part.function && part.function.arguments) {
          slot.arguments += part.function.arguments;
          if (onEvent) onEvent({ type: 'tool_call_delta', index, name: slot.name, delta: part.function.arguments });
        }
      });
    }
  };

  const handleLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(':')) return;
    if (!line.startsWith(sse.dataPrefix || 'data:')) return;
    const data = line.slice((sse.dataPrefix || 'data:').length).trim();
    if (!data || data === (sse.doneMarker || '[DONE]')) return;
    try {
      handleData(JSON.parse(data));
    } catch {
      // 忽略非 JSON 心跳/注释行
    }
  };

  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    lines.forEach(handleLine);
  }
  if (buffer.trim()) handleLine(buffer);
  if (streamError) throw streamError;

  // 按 index 顺序汇总工具调用
  [...toolMap.keys()].sort((a, b) => a - b).forEach((index) => toolCalls.push(toolMap.get(index)));
  return {
    content,
    reasoning,
    toolCalls: normalizeToolCalls(toolCalls),
    finishReason,
    usage,
  };
}

// 非流式兜底：部分服务商/网关不支持 SSE 时一次返回完整 JSON
async function consumeJson(response) {
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error.message || '模型返回错误');
  const choice = payload.choices && payload.choices[0];
  const message = (choice && choice.message) || {};
  const toolCalls = normalizeToolCalls(message.tool_calls);
  const usage = payload.usage || {};
  return {
    content: message.content || '',
    reasoning: message.reasoning_content || message.reasoning || '',
    toolCalls,
    finishReason: (choice && choice.finish_reason) || '',
    usage: {
      prompt: usage.prompt_tokens || 0,
      completion: usage.completion_tokens || 0,
      total: usage.total_tokens || 0,
    },
  };
}

function createLlmClient({ skillConfig } = {}) {
  const resolveProvider = (modelConfig) => {
    const id = (skillConfig && skillConfig.protocol) || DEFAULT_PROVIDER;
    const fromConfig = skillConfig ? skillConfig.provider(id) : null;
    const resolved = fromConfig || {
      endpoint: '/chat/completions',
      auth: { header: 'Authorization', prefix: 'Bearer ' },
      request: { streamOptions: { includeUsage: true }, toolChoice: 'auto' },
      sse: { dataPrefix: 'data:', doneMarker: '[DONE]', contentField: 'content', reasoningFields: ['reasoning_content', 'reasoning'] },
      resilience: { timeoutMs: 120000, maxRetries: 1, retryOnStatus: [429, 500, 502, 503, 504], fallbackNonStream: true },
    };
    return { ...resolved, ...modelConfig.providerConfig };
  };

  // 统一入口：返回完整结果，过程中通过 onEvent 推送 text / reasoning / tool_call_delta
  async function chat({ model: modelConfig, messages, tools, temperature, maxTokens, stream = true, onEvent, signal } = {}) {
    if (!modelConfig) throw new Error('未配置可用模型');
    if (!modelConfig.model) throw new Error('模型缺少 model 字段');
    const provider = resolveProvider(modelConfig);
    const url = buildUrl(modelConfig, provider);
    const resilience = provider.resilience || {};
    const maxRetries = resilience.maxRetries !== undefined ? resilience.maxRetries : 1;
    let attempt = 0;
    let lastError = null;
    const startedAt = Date.now();
    const messageChars = (messages || []).reduce((sum, item) => sum + String(item.content || '').length, 0);
    console.log(`[whitebox][llm] 请求 model=${modelConfig.model} stream=${!!stream} messages=${(messages || []).length} chars=${messageChars} tools=${(tools || []).length} maxTokens=${maxTokens || 0}`);

    while (attempt <= maxRetries) {
      const abort = createAbort(resilience.timeoutMs || 120000, signal);
      try {
        let body = buildBody(modelConfig, provider, { messages, tools, stream, temperature, maxTokens });
        let response;
        try {
          response = await sendRequest(url, modelConfig, provider, body, abort.signal);
        } catch (error) {
          // 个别服务商不识别 stream_options：去掉后立即重试一次
          if (stream && body.stream_options && error.status === 400) {
            body = { ...body };
            delete body.stream_options;
            response = await sendRequest(url, modelConfig, provider, body, abort.signal);
          } else {
            throw error;
          }
        }
        if (!stream) {
          const jsonResult = fillEstimatedUsage(await consumeJson(response), messageChars);
          logResult(jsonResult, Date.now() - startedAt, attempt);
          return jsonResult;
        }
        try {
          const streamResult = fillEstimatedUsage(await consumeStream(response, provider, onEvent), messageChars);
          logResult(streamResult, Date.now() - startedAt, attempt);
          return streamResult;
        } catch (streamError) {
          const timedOut = streamError.name === 'AbortError' || /超时/.test(streamError.message || '');
          // 流中断且未产出任何内容：可回退非流式再取一次完整结果；超时/主动取消不再回退，交给外层重试
          if (!timedOut && resilience.fallbackNonStream && !streamError.status) {
            console.log(`[whitebox][llm] 流式失败，回退非流式：${streamError.message}`);
            const fallbackBody = buildBody(modelConfig, provider, { messages, tools, stream: false, temperature, maxTokens });
            const fallbackResponse = await sendRequest(url, modelConfig, provider, fallbackBody, abort.signal);
            const fallbackResult = fillEstimatedUsage(await consumeJson(fallbackResponse), messageChars);
            logResult(fallbackResult, Date.now() - startedAt, attempt);
            return fallbackResult;
          }
          throw streamError;
        }
      } catch (error) {
        lastError = error;
        const retryable = error.status === undefined || (resilience.retryOnStatus || []).includes(error.status);
        console.log(`[whitebox][llm] 请求失败 attempt=${attempt} status=${error.status || 0} retryable=${retryable} error=${error.message}`);
        if (attempt >= maxRetries || !retryable || (signal && signal.aborted)) break;
        attempt += 1;
        await sleep(400 * attempt);
      } finally {
        abort.cleanup();
      }
    }
    throw lastError || new Error('模型请求失败');
  }

  // 部分本地推理服务（如 llama.cpp 流式）不返回 usage：按字符估算一次，避免卡片 Token 统计为 0
  function fillEstimatedUsage(result, messageChars) {
    if (result && result.usage && result.usage.total > 0) return result;
    const prompt = Math.ceil((messageChars || 0) / 3.5);
    const completion = Math.ceil((String(result.content || '').length + String(result.reasoning || '').length) / 3.5);
    return { ...result, usage: { prompt, completion, total: prompt + completion, estimated: true } };
  }

  // 响应摘要日志：只打印长度/工具名/用量，不打印完整内容，避免日志污染
  function logResult(result, ms, attempt) {
    const toolNames = (result.toolCalls || []).map((call) => call.name).join(',') || '-';
    const usage = result.usage || {};
    console.log(`[whitebox][llm] 响应 ms=${ms} attempt=${attempt} content=${(result.content || '').length} reasoning=${(result.reasoning || '').length} toolCalls=[${toolNames}] finish=${result.finishReason || '-'} tokens=${usage.total || 0}`);
  }

  return { chat };
}

module.exports = { createLlmClient };
