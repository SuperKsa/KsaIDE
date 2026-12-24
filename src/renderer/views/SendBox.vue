<script setup>
// 发送框（富文本 contenteditable）：仅纯文本 + 预定义命令 chip + 引用块 chip，不支持图片/HTML（粘贴过滤）
// 顶部拖拽条改高；Enter 发送 / Shift+Enter 换行；左下角 + 菜单；模型选择弹层底部【添加模型】
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { useRightStore } from '@/stores/rightStore.js';
import { showContextMenu } from '@/services/contextMenu.js';
import { openModal } from '@/services/modal.js';
import SoloIcon from '@/components/common/SoloIcon.vue';
import AgentModal from '@/components/modals/AgentModal.vue';

const appStore = useAppStore();
const rightStore = useRightStore();

const commandItems = [
  { token: '/side-chat', label: 'Side Chat' },
  { token: '/spec', label: 'Spec' },
  { token: '/plan', label: 'Plan' },
  { token: '/goal', label: 'Goal' },
];
const providerLabels = { deepseek: 'DeepSeek', openai: 'OpenAI', anthropic: 'Anthropic', qwen: '通义千问', zhipu: '智谱 GLM', custom: '自定义' };
const arrowUpSvg =
  '<svg viewBox="0 0 12 12" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10V2.2M2.4 5.8L6 2.2l3.6 3.6"/></svg>';
const fileName = (target) => String(target || '').split(/[\\/]/).pop();

const richEl = ref(null);
const modelTriggerEl = ref(null);
const modelPopoverEl = ref(null);
const richHeight = ref(Number(localStorage.getItem('solo.sendHeight')) || 46);
const resizing = ref(false);
const modelPopover = reactive({ visible: false, left: 0, top: 0 });
const consumedComposerIds = new Set();

const agents = computed(() => appStore.agents);
const agentOptions = computed(() => (agents.value.length
  ? agents.value.map((agent) => ({ id: agent.id, label: `Agent · ${agent.name}(${agent.role})` }))
  : [{
    id: '',
    label: appStore.coreStatus === 'ready' ? '暂无 Agent' : (appStore.coreStatus === 'timeout' ? '内核未就绪' : '正在连接内核…'),
  }]));
const selectedModel = computed(() => appStore.selectedModelInfo);
const enabledModels = computed(() => appStore.enabledModels);
// 停止/发送态只认当前讨论主卡片的真实工作状态（旧 tasks/sessions 子系统的残留 running 不得影响此按钮）
const running = computed(() => !!appStore.missionBusy);

// —— 选区 / 光标工具（contenteditable 富文本框由本组件命令式维护内部节点）——
const ensureSelectionInRich = () => {
  const rich = richEl.value;
  const selection = window.getSelection();
  if (!rich || !selection) return null;
  if (selection.rangeCount) {
    const range = selection.getRangeAt(0);
    if (rich.contains(range.commonAncestorContainer)) return range;
  }
  const range = document.createRange();
  range.selectNodeContents(rich);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
  return range;
};
const placeCaret = (node, after) => {
  const range = document.createRange();
  if (after) range.setStartAfter(node);
  else range.setStartBefore(node);
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
};
const appendAtCaret = (node, trailingBr) => {
  const rich = richEl.value;
  const range = ensureSelectionInRich();
  if (range) {
    range.deleteContents();
    range.insertNode(node);
    if (trailingBr) {
      const br = document.createElement('br');
      node.parentNode.insertBefore(br, node.nextSibling);
      placeCaret(br, true);
      return;
    }
    placeCaret(node, true);
    return;
  }
  rich.appendChild(node);
  if (trailingBr) rich.appendChild(document.createElement('br'));
};
const insertTextAtCaret = (text) => {
  const range = ensureSelectionInRich();
  if (!range) return;
  range.deleteContents();
  const node = document.createTextNode(text);
  range.insertNode(node);
  placeCaret(node, true);
};
const insertLineBreak = () => {
  const range = ensureSelectionInRich();
  if (!range) return;
  range.deleteContents();
  const br = document.createElement('br');
  range.insertNode(br);
  placeCaret(br, true);
};
const insertPlainText = (text) => {
  String(text).split('\n').forEach((line, index) => {
    if (index > 0) insertLineBreak();
    if (line) insertTextAtCaret(line);
  });
};
const makeRemovableChip = (className, text) => {
  const chip = document.createElement('span');
  chip.className = `send-chip ${className}`;
  chip.contentEditable = 'false';
  const label = document.createElement('span');
  label.className = 'send-chip-text';
  label.textContent = text;
  const removeBtn = document.createElement('button');
  removeBtn.className = 'send-chip-remove';
  removeBtn.type = 'button';
  removeBtn.textContent = '×';
  removeBtn.addEventListener('mousedown', (event) => event.preventDefault());
  removeBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    chip.remove();
  });
  chip.append(label, removeBtn);
  return chip;
};
const insertCommandChip = (token, label) => {
  const chip = makeRemovableChip('send-chip--command', label || token);
  chip.dataset.kind = 'command';
  chip.dataset.token = token;
  appendAtCaret(chip, true);
  if (richEl.value) richEl.value.focus();
};
const insertRefChip = (token, label) => {
  const chip = makeRemovableChip('send-chip--ref', label || token);
  chip.dataset.kind = 'ref';
  chip.dataset.token = token;
  appendAtCaret(chip, true);
  if (richEl.value) richEl.value.focus();
};
const insertAttachmentChip = (name) => {
  const chip = makeRemovableChip('send-chip--attachment', `附件：${name}`);
  chip.dataset.kind = 'attachment';
  chip.dataset.token = `[附件] ${name}`;
  appendAtCaret(chip, true);
  if (richEl.value) richEl.value.focus();
};
// 引用样式块：展示来源 + 摘要 + 删除钮；序列化为 "> 行"
const insertQuote = (text, source = '选中内容') => {
  const rich = richEl.value;
  if (!rich) return;
  const quote = document.createElement('div');
  quote.className = 'send-quote';
  quote.contentEditable = 'false';
  quote.dataset.kind = 'quote';
  quote.dataset.text = text;
  const head = document.createElement('div');
  head.className = 'send-quote-head';
  const label = document.createElement('span');
  label.className = 'send-quote-label';
  label.textContent = `引用 · ${source}`;
  const removeBtn = document.createElement('button');
  removeBtn.className = 'send-quote-remove';
  removeBtn.type = 'button';
  removeBtn.textContent = '×';
  removeBtn.addEventListener('mousedown', (event) => event.preventDefault());
  removeBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    quote.remove();
  });
  head.append(label, removeBtn);
  const preview = document.createElement('div');
  preview.className = 'send-quote-text';
  preview.textContent = text.length > 220 ? `${text.slice(0, 220)}…` : text;
  quote.append(head, preview);
  const selection = window.getSelection();
  const inRich = selection && selection.rangeCount && rich.contains(selection.getRangeAt(0).commonAncestorContainer);
  if (inRich) {
    const range = selection.getRangeAt(0);
    let block = range.startContainer;
    while (block && block !== rich && !(block.parentNode === rich)) block = block.parentNode;
    if (block && block !== rich && block.classList && block.classList.contains('send-quote')) rich.insertBefore(quote, block.nextSibling);
    else rich.appendChild(quote);
  } else {
    rich.appendChild(quote);
  }
  const br = document.createElement('br');
  rich.insertBefore(br, quote.nextSibling);
  placeCaret(br, true);
  rich.focus();
};

// 序列化输入内容为纯文本（引用 → "> 行"，chip → 原始 token）
const serialize = () => {
  const rich = richEl.value;
  if (!rich) return '';
  let out = '';
  const walk = (parent) => {
    Array.from(parent.childNodes).forEach((node) => {
      if (node.nodeType === 3) { out += node.textContent; return; }
      if (node.nodeType !== 1) return;
      if (node.tagName === 'BR') { out += '\n'; return; }
      if (node.classList.contains('send-quote')) {
        const raw = node.dataset.text || '';
        out += `${raw.split('\n').map((line) => `> ${line}`).join('\n')}\n`;
        return;
      }
      if (node.classList.contains('send-chip')) {
        out += node.dataset.token || node.textContent;
        return;
      }
      if (node.tagName === 'DIV' || node.tagName === 'P') {
        if (out && !out.endsWith('\n')) out += '\n';
        walk(node);
        return;
      }
      walk(node);
    });
  };
  walk(rich);
  return out.replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
};
const clearInput = () => {
  if (richEl.value) {
    richEl.value.replaceChildren();
    richEl.value.dataset.empty = '1';
  }
};
const updateEmpty = () => {
  if (richEl.value) richEl.value.dataset.empty = serialize() ? '0' : '1';
};
const submit = () => {
  const content = serialize();
  if (!content) return;
  appStore.sendComposerMessage(content);
  clearInput();
};

const onKeydown = (event) => {
  if (event.key !== 'Enter') return;
  if (event.isComposing || event.keyCode === 229) return; // 输入法组合态不发送
  if (event.shiftKey) {
    event.preventDefault();
    insertLineBreak();
    return;
  }
  event.preventDefault();
  submit();
};
const onPaste = (event) => {
  event.preventDefault();
  const text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
  if (text) insertPlainText(text);
};

// —— 外部插入队列（选中文字 / 编辑器选区 / 文件引用 / 命令）——
const processComposer = () => {
  const pending = appStore.composerQueue.filter((item) => !consumedComposerIds.has(item.id));
  if (!pending.length) return;
  pending.forEach((item) => {
    consumedComposerIds.add(item.id);
    if (item.kind === 'quote') insertQuote(String(item.payload.text || ''), item.payload.source || '选中内容');
    else if (item.kind === 'command') insertCommandChip(item.payload.token, item.payload.label);
    else if (item.kind === 'pathRef' || item.kind === 'fileRef') {
      const token = item.payload.path ? `@${rightStore.relativePath(item.payload.path)}` : `@${item.payload.token || ''}`;
      insertRefChip(token, token);
    } else if (item.kind === 'attachment') insertAttachmentChip(fileName(item.payload.path || item.payload.name));
  });
  appStore.consumeComposer(pending.map((item) => item.id));
  if (richEl.value) richEl.value.focus();
};
watch(() => appStore.composerQueue, processComposer);

// —— 顶部拖拽改高 ——
const onResizeDown = (downEvent) => {
  if (downEvent.button !== 0) return;
  downEvent.preventDefault();
  const startY = downEvent.clientY;
  const startHeight = richHeight.value;
  resizing.value = true;
  const onMove = (moveEvent) => {
    const limitMax = Math.round(window.innerHeight * 0.45);
    richHeight.value = Math.min(limitMax, Math.max(46, startHeight + (startY - moveEvent.clientY)));
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    resizing.value = false;
    localStorage.setItem('solo.sendHeight', String(richHeight.value));
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
};

// —— 左下角 + 菜单 ——
const commandSubmenu = () => commandItems.map((item) => ({
  label: item.label,
  onClick: () => insertCommandChip(item.token, item.label),
}));
const openPlusMenu = (event) => {
  const rect = (event.currentTarget || event.target).getBoundingClientRect();
  const openFiles = rightStore.openFiles;
  const refItems = openFiles.length
    ? openFiles.map((file) => {
      const rel = rightStore.relativePath(file.id);
      return { label: file.title, onClick: () => insertRefChip(`@${rel}`, `@${rel}`) };
    })
    : [{ label: '暂无打开的文件', disabled: true }];
  refItems.push({ separator: true });
  refItems.push({ label: '项目根目录', onClick: () => insertRefChip('@.', '@.') });
  showContextMenu({
    x: rect.left,
    y: rect.top - 4,
    items: [
      { label: '使用 @ 引用上下文', icon: 'at', submenu: refItems },
      { label: '使用 / 调用命令和技能', icon: 'command', submenu: commandSubmenu() },
      {
        label: '上传附件',
        icon: 'upload',
        onClick: () => {
          Promise.resolve(window.soloBridge.pickFiles()).then((files) => {
            (files || []).forEach((file) => insertAttachmentChip(fileName(file)));
          });
        },
      },
      { separator: true },
      { label: '命令', icon: 'command', submenu: commandSubmenu() },
      { label: '插件', icon: 'plugin', submenu: [{ label: '暂无已安装插件', disabled: true }] },
      { label: '技能', icon: 'sparkle', submenu: [{ label: '暂无可用技能', disabled: true }] },
      { label: '飞书文档', icon: 'doc', submenu: [{ label: '未连接飞书文档', disabled: true }] },
    ],
  });
};

// —— Agent 下拉 / 新建 ——
const openAgentModal = () => {
  openModal({ title: '新建 Agent', component: AgentModal });
};

// —— 模型弹层 ——
const closeModelPopover = () => {
  modelPopover.visible = false;
  document.removeEventListener('mousedown', onPopoverOutside, true);
  document.removeEventListener('keydown', onPopoverKey, true);
};
const onPopoverOutside = (event) => {
  if (modelPopoverEl.value && modelPopoverEl.value.contains(event.target)) return;
  if (modelTriggerEl.value && modelTriggerEl.value.contains(event.target)) return;
  closeModelPopover();
};
const onPopoverKey = (event) => {
  if (event.key === 'Escape') closeModelPopover();
};
const openModelPopover = async () => {
  if (modelPopover.visible) { closeModelPopover(); return; }
  modelPopover.visible = true;
  await nextTick();
  const trigger = modelTriggerEl.value;
  const pop = modelPopoverEl.value;
  if (!trigger || !pop) return;
  const rect = trigger.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  let left = rect.right - popRect.width;
  left = Math.max(6, Math.min(left, window.innerWidth - popRect.width - 6));
  let top = rect.top - popRect.height - 6;
  if (top < 6) top = Math.min(window.innerHeight - popRect.height - 6, rect.bottom + 6);
  modelPopover.left = left;
  modelPopover.top = top;
  setTimeout(() => {
    document.addEventListener('mousedown', onPopoverOutside, true);
    document.addEventListener('keydown', onPopoverKey, true);
  }, 0);
};
const chooseModel = (model) => {
  appStore.selectModel(model.id);
  closeModelPopover();
};
const openAddModel = () => {
  closeModelPopover();
  appStore.openSettings('models', { addModel: true });
};

// —— 发送 / 停止 ——
const onSendClick = () => {
  if (running.value) {
    appStore.stopActiveMission(); // 停止：暂停当前主卡片并保留断点，不消费输入内容
    return;
  }
  submit();
};

// 当前选中的 Agent 失效时落到首个可用 Agent
watch(
  agents,
  (list) => {
    if (list.length && !list.some((agent) => agent.id === appStore.selectedAgent)) {
      appStore.selectAgent(list[0].id);
    }
  },
  { immediate: true }
);
watch(
  () => appStore.composerQueue,
  () => processComposer()
);
onMounted(() => {
  processComposer();
});
onBeforeUnmount(() => {
  closeModelPopover();
});
</script>

<template>
  <div class="send-box">
    <div
      class="send-resize-handle"
      :class="{ 'send-resize-handle--active': resizing }"
      title="向上拖动调整输入框高度"
      @mousedown="onResizeDown"
    ></div>
    <div
      ref="richEl"
      class="send-rich"
      contenteditable="true"
      spellcheck="false"
      data-placeholder="@ 添加上下文，/ 使用命令和技能"
      data-role="send-input"
      :style="{ height: `${richHeight}px` }"
      @keydown="onKeydown"
      @paste="onPaste"
      @drop.prevent
      @input="updateEmpty"
    ></div>
    <div class="send-footer">
      <div class="send-footer-left">
        <button type="button" class="send-attach" title="更多" @click="openPlusMenu">
          <SoloIcon name="plus" :size="12" />
        </button>
        <button
          type="button"
          class="send-approve"
          :class="{ 'send-approve--on': appStore.autoApprove }"
          title="自动批准开关"
          @click="appStore.toggleAutoApprove()"
        >
          <span class="send-approve-dot"></span>
          <span class="send-approve-label">自动审批</span>
          <SoloIcon name="chevronDown" :size="9" />
        </button>
        <div class="send-field send-field--agent">
          <span class="send-field-icon"><SoloIcon name="users" :size="11" /></span>
          <select
            class="send-select send-agent-select"
            :disabled="!agents.length"
            :value="appStore.selectedAgent"
            @change="appStore.selectAgent($event.target.value)"
          >
            <option v-for="option in agentOptions" :key="`${option.id}:${option.label}`" :value="option.id">{{ option.label }}</option>
          </select>
          <span class="send-field-chevron"><SoloIcon name="chevronDown" :size="9" /></span>
        </div>
        <button type="button" class="send-add-agent" title="新建 Agent" @click="openAgentModal">
          <SoloIcon name="plus" :size="11" />
        </button>
      </div>
      <div class="send-footer-right">
        <div class="send-field send-field--model">
          <button
            ref="modelTriggerEl"
            type="button"
            class="model-trigger"
            :class="{ 'model-trigger--unset': !selectedModel }"
            @click="openModelPopover"
          >
            <span class="model-trigger-text">{{ selectedModel ? selectedModel.displayName : '配置AI模型' }}</span>
            <SoloIcon name="chevronDown" :size="9" />
          </button>
        </div>
        <button
          type="button"
          class="send-btn"
          :class="{ 'send-btn--running': running }"
          :data-state="running ? 'stop' : 'send'"
          :title="running ? '停止（暂停讨论）' : '发送'"
          :aria-label="running ? '停止' : '发送'"
          @click="onSendClick"
        >
          <span v-if="!running" class="send-btn-icon" v-html="arrowUpSvg"></span>
          <span v-else class="send-btn-icon"><SoloIcon name="stop" :size="12" /></span>
        </button>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="modelPopover.visible"
        ref="modelPopoverEl"
        class="model-popover"
        :style="{ left: `${modelPopover.left}px`, top: `${modelPopover.top}px` }"
      >
        <div class="model-popover-list">
          <div v-if="!enabledModels.length" class="model-popover-empty">暂无已配置模型</div>
          <button
            v-for="model in enabledModels"
            :key="model.id"
            type="button"
            class="model-popover-item"
            @click="chooseModel(model)"
          >
            <span class="model-popover-info">
              <span class="model-popover-name">{{ model.displayName || model.model }}</span>
              <span class="model-popover-provider">{{ providerLabels[model.provider] || model.provider }}</span>
            </span>
            <SoloIcon v-if="model.id === appStore.selectedModel" name="check" :size="11" />
          </button>
        </div>
        <div class="model-popover-sep"></div>
        <button type="button" class="model-popover-add" @click="openAddModel">
          <SoloIcon name="plus" :size="11" />
          <span>添加模型</span>
        </button>
      </div>
    </Teleport>
  </div>
</template>
