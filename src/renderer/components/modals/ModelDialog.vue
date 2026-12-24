<script setup>
// 模型编辑弹窗：服务商 / Base URL / API 密钥（显隐）/ 模型 / 展示名称 / 高级配置 / 连通性测试
// 输入值在保存/测试时直接读取 DOM（兼容程序化赋值），展示名称计数走 input 事件
import { computed, nextTick, onMounted, ref } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import SoloButton from '../common/SoloButton.vue';

const props = defineProps({ model: { type: Object, default: null } });
const emit = defineEmits(['close']);
const appStore = useAppStore();

const providers = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  { id: 'qwen', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'custom', label: '自定义', baseUrl: '' },
];

const editing = computed(() => !!props.model);
const provider = ref(props.model ? props.model.provider : 'deepseek');
const keyVisible = ref(false);
const nameLength = ref((props.model && props.model.displayName) ? props.model.displayName.length : 0);
const thinkingValues = ref(props.model && Array.isArray(props.model.thinkingValues) ? [...props.model.thinkingValues] : []);
const statusText = ref('');
const statusClass = ref('');

const providerEl = ref(null);
const baseUrlEl = ref(null);
const apiKeyEl = ref(null);
const modelIdEl = ref(null);
const displayNameEl = ref(null);
const contextInputEl = ref(null);
const contextOutputEl = ref(null);
const thinkingParamEl = ref(null);
const thinkingInputEl = ref(null);
const temperatureEl = ref(null);
const topPEl = ref(null);

const showBaseUrl = computed(() => provider.value === 'custom');

const onProviderChange = () => {
  provider.value = providerEl.value.value;
  if (!editing.value && provider.value !== 'custom' && baseUrlEl.value) {
    baseUrlEl.value.value = (providers.find((item) => item.id === provider.value) || {}).baseUrl || '';
  }
};

const addThinkingValue = () => {
  if (!thinkingInputEl.value) return;
  const value = thinkingInputEl.value.value.trim();
  if (!value) return;
  if (!thinkingValues.value.includes(value)) thinkingValues.value = [...thinkingValues.value, value];
  thinkingInputEl.value.value = '';
};
const removeThinkingValue = (index) => {
  const next = [...thinkingValues.value];
  next.splice(index, 1);
  thinkingValues.value = next;
};

const setStatus = (text, className = '') => {
  statusText.value = text;
  statusClass.value = className;
};

const runTest = () => {
  setStatus('');
  if (!editing.value) {
    setStatus('请先保存模型，再进行连通性测试');
    return;
  }
  setStatus('测试中…');
  appStore.testModel(props.model.id)
    .then((result) => {
      setStatus(
        `${result.message || (result.ok ? '连接成功' : '连接失败')}${result.ms ? `（${result.ms}ms）` : ''}`,
        result.ok ? 'model-status--ok' : 'model-status--fail'
      );
    })
    .catch((error) => setStatus(error.message || '测试失败', 'model-status--fail'));
};

const reset = () => {
  const m = props.model;
  provider.value = m ? m.provider : 'deepseek';
  if (providerEl.value) providerEl.value.value = provider.value;
  if (baseUrlEl.value) baseUrlEl.value.value = m ? (m.baseUrl || '') : '';
  if (apiKeyEl.value) apiKeyEl.value.value = m ? (m.apiKey || '') : '';
  if (modelIdEl.value) modelIdEl.value.value = m ? (m.model || '') : '';
  if (displayNameEl.value) displayNameEl.value.value = m ? (m.displayName || '') : '';
  nameLength.value = displayNameEl.value ? displayNameEl.value.value.length : 0;
  if (contextInputEl.value) contextInputEl.value.value = m ? (m.contextInput || '') : '';
  if (contextOutputEl.value) contextOutputEl.value.value = m ? (m.contextOutput || '') : '';
  if (thinkingParamEl.value) thinkingParamEl.value.value = m ? (m.thinkingParam || '') : '';
  thinkingValues.value = m && Array.isArray(m.thinkingValues) ? [...m.thinkingValues] : [];
  if (temperatureEl.value) temperatureEl.value.value = m ? (m.temperature || '') : '';
  if (topPEl.value) topPEl.value.value = m ? (m.topP || '') : '';
  setStatus('');
  onProviderChange();
};

const save = () => {
  const valueOf = (elementRef) => (elementRef.value && elementRef.value.value ? elementRef.value.value : '');
  const payload = {
    id: editing.value ? props.model.id : undefined,
    provider: providerEl.value ? providerEl.value.value : provider.value,
    baseUrl: valueOf(baseUrlEl).trim(),
    apiKey: valueOf(apiKeyEl).trim(),
    model: valueOf(modelIdEl).trim(),
    displayName: valueOf(displayNameEl).trim() || valueOf(modelIdEl).trim(),
    contextInput: valueOf(contextInputEl).trim(),
    contextOutput: valueOf(contextOutputEl).trim(),
    thinkingParam: valueOf(thinkingParamEl).trim(),
    thinkingValues: [...thinkingValues.value],
    temperature: valueOf(temperatureEl).trim(),
    topP: valueOf(topPEl).trim(),
  };
  if (!payload.model) {
    setStatus('请填写模型 ID', 'model-status--fail');
    if (modelIdEl.value) modelIdEl.value.focus();
    return;
  }
  setStatus('保存中…');
  appStore.saveModel(payload)
    .then(() => emit('close'))
    .catch((error) => setStatus(error.message || '保存失败', 'model-status--fail'));
};

const quickSet = (elementRef, value) => {
  if (elementRef.value) elementRef.value.value = value;
};
const onDisplayNameInput = (event) => {
  nameLength.value = event.target.value.length;
};

onMounted(() => {
  nextTick(() => {
    // 非受控输入：挂载时统一回填一次，避免响应式重渲染把用户正在输入的内容覆盖为空
    reset();
    if (modelIdEl.value) modelIdEl.value.focus();
  });
});
</script>

<template>
  <div class="solo-modal-body model-form">
    <div class="model-field">
      <div class="model-label"><span class="model-required">* </span><span>服务商</span></div>
      <select ref="providerEl" class="menu-prompt-input model-select" :value="provider" @change="onProviderChange">
        <option v-for="item in providers" :key="item.id" :value="item.id">{{ item.label }}</option>
      </select>
    </div>
    <div v-show="showBaseUrl" class="model-field">
      <div class="model-label"><span>Base URL</span></div>
      <input
        ref="baseUrlEl"
        class="menu-prompt-input"
        placeholder="自定义服务商 Base URL，例如 https://example.com/v1"
      />
      <div class="model-hint">仅「自定义服务商」需要填写</div>
    </div>
    <div class="model-field">
      <div class="model-label"><span>API 密钥</span></div>
      <div class="model-key-row">
        <input
          ref="apiKeyEl"
          class="menu-prompt-input"
          :type="keyVisible ? 'text' : 'password'"
          placeholder="服务商 API Key"
        />
        <button type="button" class="model-key-toggle" @click="keyVisible = !keyVisible">{{ keyVisible ? '隐藏' : '显示' }}</button>
      </div>
    </div>
    <div class="model-field">
      <div class="model-label"><span class="model-required">* </span><span>模型</span></div>
      <input ref="modelIdEl" class="menu-prompt-input" placeholder="模型 ID，如 deepseek-v4-flash" />
    </div>
    <div class="model-field">
      <div class="model-label"><span>模型展示名称</span></div>
      <input
        ref="displayNameEl"
        class="menu-prompt-input"
        maxlength="64"
        placeholder="模型列表中展示的名称，未设置时默认显示模型 ID"
        @input="onDisplayNameInput"
      />
      <div class="model-hint">在模型列表中展示的名称，未设置时默认显示模型 ID</div>
    </div>
    <div class="model-counter-wrap">
      <div class="model-counter">{{ nameLength }}/64</div>
    </div>
    <details class="model-advanced" :open="editing">
      <summary class="model-advanced-summary">高级配置</summary>
      <div class="model-advanced-body">
        <div class="model-field">
          <div class="model-label"><span>上下文窗口（Token）</span></div>
          <div class="model-window-grid">
            <div class="model-col">
              <div class="model-hint">输入</div>
              <input ref="contextInputEl" class="menu-prompt-input" placeholder="输入上限，留空使用默认值" />
              <div class="model-quick-row">
                <button v-for="value in ['128k', '256k', '512k', '1M']" :key="value" type="button" class="model-quick" @click="quickSet(contextInputEl, value)">{{ value }}</button>
              </div>
            </div>
            <div class="model-col">
              <div class="model-hint">输出</div>
              <input ref="contextOutputEl" class="menu-prompt-input" placeholder="输出上限，留空使用默认值" />
              <div class="model-quick-row">
                <button v-for="value in ['4k', '16k', '32k', '128k']" :key="value" type="button" class="model-quick" @click="quickSet(contextOutputEl, value)">{{ value }}</button>
              </div>
            </div>
          </div>
        </div>
        <div class="model-field">
          <div class="model-label"><span>思考模式</span></div>
          <div class="model-thinking-wrap">
            <input ref="thinkingParamEl" class="menu-prompt-input" placeholder="参数名，例如 reasoning_effort" />
            <div class="model-tags">
              <span v-if="!thinkingValues.length" class="model-tags-empty">默认 / 关闭</span>
              <span v-for="(value, index) in thinkingValues" :key="value" class="model-tag">
                <span>{{ value }}</span>
                <button type="button" class="model-tag-remove" @click="removeThinkingValue(index)">×</button>
              </span>
            </div>
            <input ref="thinkingInputEl" class="menu-prompt-input" placeholder="输入可选值，如 low、high，回车添加" @keydown.enter.prevent="addThinkingValue" />
          </div>
          <div class="model-hint">按模型 API 文档填写思考强度参数名，下方填写模型支持的强度值，按回车添加。</div>
        </div>
        <div class="model-field">
          <div class="model-label"><span>Temperature</span></div>
          <input ref="temperatureEl" class="menu-prompt-input" placeholder="留空使用最佳配置，或输入 0～2 之间的数值" />
        </div>
        <div class="model-field">
          <div class="model-label"><span>Top P</span></div>
          <input ref="topPEl" class="menu-prompt-input" placeholder="留空使用最佳配置，或输入 0～1 之间的数值" />
        </div>
      </div>
    </details>
  </div>
  <div class="solo-modal-footer model-dialog-footer">
    <SoloButton label="连通性测试" @click="runTest" />
    <div class="model-status" :class="statusClass">{{ statusText }}</div>
    <div class="model-footer-spacer"></div>
    <SoloButton label="重置" @click="reset" />
    <SoloButton label="保存模型" kind="primary" @click="save" />
  </div>
</template>
