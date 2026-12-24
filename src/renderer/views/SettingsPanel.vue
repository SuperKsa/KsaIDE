<script setup>
// 设置视图（右侧顶部【设置】TAB）：左导航（模型 / 编辑器设置）+ 内容页
// 模型页：用户自定义模型（添加/编辑/删除/启停）；编辑器设置页：配色 / 快捷键 / 换行 / 字号
import { computed, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { useEditorSettingsStore } from '@/stores/editorSettingsStore.js';
import { openModal } from '@/services/modal.js';
import SoloTabRow from '@/components/common/SoloTabRow.vue';
import SoloIcon from '@/components/common/SoloIcon.vue';
import SoloButton from '@/components/common/SoloButton.vue';
import ModelDialog from '@/components/modals/ModelDialog.vue';
import NoticeModal from '@/components/modals/NoticeModal.vue';

const appStore = useAppStore();
const editorSettings = useEditorSettingsStore();

const providers = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', label: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1' },
  { id: 'qwen', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { id: 'zhipu', label: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'custom', label: '自定义', baseUrl: '' },
];
const providerLabel = (id) => (providers.find((item) => item.id === id) || { label: id }).label;

const themes = [
  { id: 'soloDark', name: '暗色（默认）', desc: '#1e1e1e 编辑区 · 贴合整体暗色界面', swatches: ['#1e1e1e', '#d4d4d4', '#2fbf6f', '#79b8ff'] },
  { id: 'soloHighContrast', name: '高对比暗色', desc: '纯黑底 + 高亮前景，暗光环境更清晰', swatches: ['#0b0b0c', '#f5f5f5', '#4ade80', '#ffd166'] },
  { id: 'monokai', name: 'Monokai', desc: '经典深灰底 + 粉紫黄配色', swatches: ['#272822', '#f8f8f2', '#a6e22e', '#f92672'] },
  { id: 'soloLight', name: '亮色', desc: '浅色底 + 深色文字', swatches: ['#ffffff', '#1f2328', '#1a7f37', '#0969da'] },
];
const keymaps = [
  { id: 'vscode', name: 'VS Code 风格', desc: 'Ctrl+D 复制行 · Ctrl+Shift+K 删除行 · Shift+Alt+F 格式化' },
  { id: 'jetbrains', name: 'JetBrains 风格', desc: 'Ctrl+D 复制当前行 · Ctrl+Y 删除行 · Ctrl+Alt+L 格式化' },
];

const navTabs = [
  { id: 'models', title: '模型', icon: 'sparkle' },
  { id: 'editor', title: '编辑器设置', icon: 'editor' },
];

const visible = computed(() => appStore.rightMainView === 'settings');
const models = computed(() => appStore.models);

const openModelDialog = (model) => {
  openModal({
    title: model ? '编辑模型' : '添加模型',
    width: 540,
    className: 'model-dialog-overlay',
    panelClass: 'model-dialog',
    component: ModelDialog,
    props: { model: model || null },
  });
};

const confirmDelete = (model) => {
  openModal({
    title: '删除模型',
    component: NoticeModal,
    props: {
      lines: [`确认删除模型「${model.displayName || model.model}」？`],
      actions: [
        { label: '取消' },
        { label: '删除', kind: 'danger', onClick: () => appStore.deleteModel(model.id).catch((error) => console.error(error)) },
      ],
    },
  });
};

const toggleModel = (model) => {
  appStore.toggleModel(model.id).catch((error) => console.error(error));
};

// 发送框【添加模型】/ 设置页跳转：递增 tick 打开新增弹层
watch(
  () => appStore.settingsModelDialogTick,
  (tick, previous) => {
    if (tick > 0 && tick !== previous) openModelDialog(null);
  }
);
</script>

<template>
  <section class="settings-view" :class="{ 'settings-view--visible': visible }">
    <nav class="settings-nav">
      <SoloTabRow
        direction="vertical"
        class-name="settings-nav-tabs"
        variant="nav"
        :tabs="navTabs"
        :active-id="appStore.settingsSection"
        @select="appStore.setSettingsSection"
      />
    </nav>
    <div class="settings-content">
      <!-- 模型管理页 -->
      <div class="settings-page settings-page--models" :class="{ 'settings-page--hidden': !visible || appStore.settingsSection !== 'models' }">
        <div class="settings-head">
          <h2 class="settings-title">模型</h2>
          <div class="settings-subhead">
            <div class="settings-subtitle">模型管理</div>
            <SoloButton label="添加模型" icon="plus" @click="openModelDialog(null)" />
          </div>
          <div class="settings-desc">配置 API key 添加更多可用模型；发送框只显示这里启用的模型。</div>
        </div>
        <div class="model-table">
          <div class="model-row model-row--head">
            <span class="model-col-name">模型</span>
            <span class="model-col-provider">服务商</span>
            <span class="model-col-ops">操作</span>
          </div>
          <div class="model-group-row">
            <span class="model-group-chevron">▾</span>
            <span>自定义</span>
          </div>
          <div v-if="!models.length" class="model-empty">暂无自定义模型：点击「添加模型」配置服务商与 API Key。</div>
          <div v-for="model in models" :key="model.id" class="model-row" :data-model-id="model.id">
            <div class="model-col-name">
              <span class="model-name">{{ model.displayName || model.model }}</span>
              <span class="model-id">{{ model.model }}</span>
            </div>
            <span class="model-col-provider">{{ providerLabel(model.provider) }}</span>
            <div class="model-col-ops">
              <button type="button" class="model-op-btn" title="编辑模型" @click="openModelDialog(model)">
                <SoloIcon name="edit" :size="11" />
              </button>
              <button type="button" class="model-op-btn model-op-btn--danger" title="删除模型" @click="confirmDelete(model)">
                <SoloIcon name="close" :size="10" />
              </button>
              <button
                type="button"
                class="switch"
                :class="{ 'switch--on': model.enabled !== false }"
                :title="model.enabled !== false ? '点击禁用' : '点击启用'"
                @click="toggleModel(model)"
              ></button>
            </div>
          </div>
        </div>
      </div>

      <!-- 编辑器设置页 -->
      <div class="settings-page settings-page--editor" :class="{ 'settings-page--hidden': !visible || appStore.settingsSection !== 'editor' }">
        <div class="settings-head">
          <h2 class="settings-title">编辑器设置</h2>
          <div class="settings-desc">代码配色、快捷键系统、换行与字号修改后立即生效并持久化。</div>
        </div>
        <div class="settings-section">
          <div class="settings-section-title">代码配色</div>
          <div class="settings-section-desc">选择编辑器语法高亮与背景配色</div>
          <div class="theme-grid">
            <button
              v-for="theme in themes"
              :key="theme.id"
              type="button"
              class="theme-card"
              :class="{ 'theme-card--active': editorSettings.theme === theme.id }"
              :data-theme-id="theme.id"
              @click="editorSettings.setTheme(theme.id)"
            >
              <div class="theme-swatches">
                <span v-for="color in theme.swatches" :key="color" class="theme-swatch" :style="{ background: color }"></span>
              </div>
              <div class="theme-name">{{ theme.name }}</div>
              <div class="theme-desc">{{ theme.desc }}</div>
            </button>
          </div>
        </div>
        <div class="settings-section">
          <div class="settings-section-title">快捷键系统</div>
          <div class="settings-section-desc">切换编辑器内按键映射风格</div>
          <div class="keymap-list">
            <button
              v-for="item in keymaps"
              :key="item.id"
              type="button"
              class="keymap-card"
              :class="{ 'keymap-card--active': editorSettings.keymap === item.id }"
              :data-keymap-id="item.id"
              @click="editorSettings.setKeymap(item.id)"
            >
              <span class="radio-dot" :class="{ 'radio-dot--on': editorSettings.keymap === item.id }"></span>
              <span class="keymap-info">
                <span class="keymap-name">{{ item.name }}</span>
                <span class="keymap-desc">{{ item.desc }}</span>
              </span>
            </button>
          </div>
        </div>
        <div class="settings-section">
          <div class="settings-section-title">编辑行为</div>
          <div class="settings-row">
            <span class="settings-row-label">自动换行</span>
            <span class="settings-row-hint">长行自动折行显示（默认开启）</span>
            <button
              type="button"
              class="switch"
              :class="{ 'switch--on': editorSettings.wordWrap }"
              :title="editorSettings.wordWrap ? '点击关闭自动换行' : '点击开启自动换行'"
              @click="editorSettings.toggleWordWrap()"
            ></button>
          </div>
          <div class="settings-row">
            <span class="settings-row-label">编辑器字号</span>
            <span class="settings-row-hint">Ctrl+滚轮在编辑器内缩放同一设置</span>
            <div class="size-ctrl">
              <button type="button" class="size-btn" @click="editorSettings.adjustFontSize(-1)">−</button>
              <span class="size-value">{{ editorSettings.fontSize }}px</span>
              <button type="button" class="size-btn" @click="editorSettings.adjustFontSize(1)">+</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
