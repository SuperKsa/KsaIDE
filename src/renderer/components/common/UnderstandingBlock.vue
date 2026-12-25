<script setup>
// 理解复述块：无“总监理解”小标题，正文直接展示；点击内容就地切换为编辑框；重新生成为图标按钮。
// 刷新/重生期间展示真实流式思考与动态回答（来自 appStore.streams）。
import { computed, ref, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import SoloIcon from './SoloIcon.vue';
import { thinkingTitle } from '@/lib/thinking.js';

const props = defineProps({
  missionId: { type: String, required: true },
  understanding: { type: Object, default: () => ({ lines: [] }) },
});

const appStore = useAppStore();
const editing = ref(false);
const draft = ref('');
const saving = ref(false);
const errorMsg = ref('');

const lines = computed(() => props.understanding.lines || []);
const pending = computed(() => !!props.understanding.pending);
const stream = computed(() => {
  if (!props.missionId) return null;
  return appStore.streams[`understanding:${props.missionId}`] || appStore.streams[`refresh:${props.missionId}`] || null;
});
const streamText = computed(() => String((stream.value && stream.value.text) || ''));
const streamReasoning = computed(() => String((stream.value && stream.value.reasoning) || ''));
const pendingTitle = computed(() => thinkingTitle(streamReasoning.value || streamText.value, '正在整理需求理解'));

watch(() => props.missionId, () => {
  editing.value = false;
  errorMsg.value = '';
});

const startEdit = () => {
  if (pending.value) return;
  draft.value = lines.value.join('\n');
  editing.value = true;
  errorMsg.value = '';
};

const cancelEdit = () => {
  editing.value = false;
  errorMsg.value = '';
};

const save = async () => {
  const next = draft.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!next.length) {
    errorMsg.value = '理解内容不能为空';
    return;
  }
  saving.value = true;
  errorMsg.value = '';
  try {
    await appStore.saveUnderstanding(props.missionId, next);
    editing.value = false;
  } catch (error) {
    errorMsg.value = error.message || '保存失败';
  } finally {
    saving.value = false;
  }
};

const regenerate = async () => {
  if (pending.value) return;
  errorMsg.value = '';
  try {
    await appStore.regenerateUnderstanding(props.missionId);
  } catch (error) {
    errorMsg.value = error.message || '重新生成失败';
  }
};
</script>

<template>
  <div class="task-understanding">
    <!-- 编辑态：点击内容后切换为编辑框 + 保存/取消 -->
    <div v-if="editing" class="task-understanding-editor">
      <textarea
        v-model="draft"
        class="task-understanding-input"
        rows="5"
        placeholder="用几行文字描述你对任务的理解…"
      ></textarea>
      <div class="task-understanding-edit-actions">
        <button type="button" class="task-understanding-action task-understanding-save" :disabled="saving" @click="save">
          {{ saving ? '保存中…' : '保存理解' }}
        </button>
        <button type="button" class="task-understanding-action" :disabled="saving" @click="cancelEdit">取消</button>
        <span v-if="errorMsg" class="task-understanding-error">{{ errorMsg }}</span>
      </div>
    </div>

    <!-- 展示态：点击正文直接进入编辑；重新生成为图标按钮 -->
    <template v-else>
      <div v-if="pending" class="task-understanding-pending">
        <span class="task-pending-dots"><i></i><i></i><i></i></span>{{ pendingTitle }}
      </div>
      <div v-if="pending && (streamReasoning || streamText)" class="task-understanding-stream">
        <div v-if="streamReasoning" class="task-stream-reasoning">{{ streamReasoning.slice(-600) }}</div>
        <div v-if="streamText" class="task-stream-answer">{{ streamText.slice(-400) }}</div>
      </div>
      <div
        v-for="(line, index) in lines"
        :key="index"
        class="task-understanding-line task-understanding-line--editable"
        title="点击编辑理解"
        @click="startEdit"
      >{{ line }}</div>
      <div class="task-understanding-tools">
        <button
          type="button"
          class="task-understanding-icon-btn task-understanding-regenerate"
          :disabled="pending"
          title="重新生成理解"
          aria-label="重新生成理解"
          @click.stop="regenerate"
        >
          <SoloIcon name="refresh" :size="13" />
        </button>
      </div>
      <div v-if="errorMsg" class="task-understanding-error">{{ errorMsg }}</div>
    </template>
  </div>
</template>
