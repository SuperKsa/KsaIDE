<script setup>
// 公共任务卡片组件（主卡片 / 子卡片行 / 任务看板详情共用）
// 字段驱动：传入的结构化字段存在即展示，不存在即不展示
// 主卡片保持实时活动状态：总监理解随沟通实时更新；只展示当前待答问题；最终交付与产出物分区清晰
import { computed, ref, watch } from 'vue';
import SoloIcon from './SoloIcon.vue';
import SoloFileIcon from './SoloFileIcon.vue';
import SoloButton from './SoloButton.vue';
import TaskSteps from './TaskSteps.vue';
import FollowUpList from './FollowUpList.vue';

defineOptions({ name: 'TaskCard' });

const props = defineProps({
  card: { type: Object, required: true },
  level: { type: String, default: 'main' }, // main | sub
  embedded: { type: Boolean, default: false }, // 右侧任务看板中复用
  detail: { type: Boolean, default: false }, // 任务看板详情页：展开显示执行步骤
  rootId: { type: String, default: '' }, // 子卡片所属主卡片 id（用于看板打开子任务详情）
  interactive: { type: Boolean, default: false }, // 真实主卡片：点击选项/自定义回答提交到后端
});

const emit = defineEmits(['open-detail', 'open-subtask', 'open-doc', 'open-meeting', 'answer', 'fork', 'resume', 'cancel-followups']);

const followUps = ref([]);
const copyLabel = ref('复制');
const artifactsExpanded = ref(false);
const customText = ref('');
const submittingQuestion = ref(false);
const isSub = () => props.level === 'sub';

const resetLocal = (card) => {
  followUps.value = (card.followUps || []).map((item) => ({ ...item }));
  copyLabel.value = '复制';
  artifactsExpanded.value = false;
  customText.value = '';
  submittingQuestion.value = false;
};
watch(() => props.card, (next) => resetLocal(next), { immediate: true });

const onHeadClick = () => {
  if (props.detail) return;
  if (isSub()) {
    emit('open-subtask', { rootId: props.rootId || props.card.id, subtask: props.card });
    return;
  }
  emit('open-detail', props.card.id);
};

const openDoc = (doc) => emit('open-doc', doc);

const understanding = computed(() => props.card.understanding || { label: '总监理解', lines: [] });
const hasUnderstanding = computed(() => understanding.value.pending || (understanding.value.lines || []).length > 0);

// —— 提问：只展示当前待回答的一题；已回答的问题不再显示在卡片上，理解随答案实时刷新 ——
const pendingQuestion = computed(() => props.card.pendingQuestion || null);
watch(() => (pendingQuestion.value ? pendingQuestion.value.id : ''), () => {
  customText.value = '';
  submittingQuestion.value = false;
});
const selectOption = (option) => {
  if (submittingQuestion.value || !pendingQuestion.value) return;
  submittingQuestion.value = true;
  if (props.interactive) emit('answer', { questionId: pendingQuestion.value.id, answer: option.reply || option.label, source: 'option' });
  setTimeout(() => { submittingQuestion.value = false; }, 4000);
};
const submitCustom = () => {
  const value = customText.value.trim();
  if (!value || submittingQuestion.value || !pendingQuestion.value) return;
  submittingQuestion.value = true;
  customText.value = '';
  if (props.interactive) emit('answer', { questionId: pendingQuestion.value.id, answer: value, source: 'custom' });
  setTimeout(() => { submittingQuestion.value = false; }, 4000);
};

// —— 最终交付：用户可直接使用/打开的最终成果（与过程产出物分开） ——
const finalDeliverables = computed(() => {
  const delivery = props.card.delivery;
  return delivery && Array.isArray(delivery.finalDeliverables) ? delivery.finalDeliverables : [];
});

// —— 产出物：所有输出文件（包含 .ksaIDE 长文文档与任务总结）；交付完成前归档文档也归到这里 ——
const outputList = computed(() => {
  const delivery = props.card.delivery;
  if (delivery && Array.isArray(delivery.artifacts)) return delivery.artifacts;
  return props.card.documents || [];
});
const artifactStats = computed(() => {
  const artifacts = outputList.value || [];
  const stats = props.card.stats || {};
  const files = artifacts.length || (props.card.delivery ? (stats.files || 0) : 0);
  const additions = artifacts.length
    ? artifacts.reduce((sum, file) => sum + (file.additions || 0), 0)
    : (stats.additions || 0);
  const deletions = props.card.delivery
    ? (stats.deletions || 0)
    : 0;
  return { files, additions, deletions };
});
const visibleOutputs = computed(() => (artifactsExpanded.value ? outputList.value : outputList.value.slice(0, 5)));
const hiddenOutputCount = computed(() => Math.max(0, outputList.value.length - 5));

// —— 剩余未执行：放在产出物之后，提醒用户还有未完成事项 ——
const remainingLines = computed(() => {
  const delivery = props.card.delivery;
  return delivery && Array.isArray(delivery.remaining) ? delivery.remaining : [];
});

const copySummary = () => {
  const lines = [];
  if (props.card.title) lines.push(props.card.title);
  if (props.card.understanding) lines.push(...(props.card.understanding.lines || []));
  if (props.card.meetingConclusion) lines.push(`【会议结论】${props.card.meetingConclusion}`);
  if (props.card.delivery) {
    lines.push('已完成工作：', ...(props.card.delivery.completed || []));
    lines.push('剩余未执行：', ...(props.card.delivery.remaining || []));
  }
  const text = lines.join('\n');
  if (window.soloBridge && window.soloBridge.clipboardWrite) window.soloBridge.clipboardWrite(text);
  copyLabel.value = '已复制';
  setTimeout(() => { copyLabel.value = '复制'; }, 1400);
};

const onAction = (action) => {
  if (action.id === 'copy') copySummary();
  else if (action.id === 'fork') emit('fork', props.card.id);
};
const onCancelFollowUps = () => {
  followUps.value = [];
  emit('cancel-followups', props.card.id);
};

const statusClass = () => `task-tone--${props.card.statusTone || 'idle'}`;
</script>

<template>
  <div
    class="solo-card mission-card task-card"
    :class="{ 'task-card--sub': isSub(), 'task-card--detail': props.detail, 'mission-card--board': props.embedded }"
    :data-card-id="props.card.id"
    :data-card-level="props.level"
  >
    <!-- 头部：徽标 + 标题 + 时间 + 状态 + 箭头（主卡片点击进看板详情；子任务点击进子任务详情） -->
    <div class="mission-head task-card-head" @click="onHeadClick">
      <span v-if="props.card.badge" class="mission-role-badge task-card-badge">{{ props.card.badge }}</span>
      <span class="mission-title task-card-title">{{ props.card.title }}</span>
      <span v-if="props.card.timeText" class="mission-time task-card-time">{{ props.card.timeText }}</span>
      <span
        v-if="props.card.statusText"
        class="mission-status task-card-status"
        :class="statusClass()"
      >{{ props.card.statusText }}</span>
      <span v-if="!props.detail" class="mission-open task-card-open">
        <SoloIcon name="chevronRight" :size="12" />
      </span>
    </div>

    <!-- 子任务行（主卡片列表内）：只有分割线行本身，点击进右侧看板详情；详情/主卡片才展示字段内容 -->
    <template v-if="!isSub() || props.detail">
      <!-- 总监理解：随沟通实时丰富，包括标题；长文文档统一归到产出物 -->
      <div v-if="hasUnderstanding" class="task-understanding">
        <div class="task-understanding-head">
          <span class="task-field-label">{{ understanding.label || '总监理解' }}</span>
          <span v-if="understanding.pending" class="task-understanding-pending">
            <span class="task-pending-dots"><i></i><i></i><i></i></span>正在结合你的补充更新理解…
          </span>
        </div>
        <div v-for="(line, index) in understanding.lines || []" :key="index" class="task-understanding-line">
          {{ line }}
        </div>
      </div>

      <!-- 当前待回答提问：选完即消失并刷新总监理解，不再回显已答卡片 -->
      <div v-if="pendingQuestion" class="task-question-block">
        <div class="clarify-q clarify-q--current" :data-qid="pendingQuestion.id">
          <div class="clarify-q-head">
            <div class="clarify-q-title">{{ pendingQuestion.q }}</div>
          </div>
          <div v-if="pendingQuestion.hint" class="clarify-q-hint">{{ pendingQuestion.hint }}</div>
          <div class="clarify-options">
            <button
              v-for="option in pendingQuestion.options"
              :key="option.label"
              type="button"
              class="clarify-option"
              :disabled="submittingQuestion"
              @click="selectOption(option)"
            >{{ option.label }}</button>
          </div>
          <div v-if="pendingQuestion.allowCustom && !submittingQuestion" class="clarify-custom">
            <input
              v-model="customText"
              class="clarify-input"
              placeholder="也可以直接补充你的想法…"
              @keydown.enter.prevent="submitCustom"
            />
            <SoloButton label="发送" kind="primary" @click="submitCustom" />
          </div>
        </div>
      </div>

      <!-- 会议结论：点击查看完整会议讨论过程（群聊式子任务详情） -->
      <div
        v-if="props.card.meetingConclusion"
        class="task-meeting-field"
        role="button"
        tabindex="0"
        @click="emit('open-meeting', props.card.id)"
        @keydown.enter.prevent="emit('open-meeting', props.card.id)"
      >
        <span class="task-field-label">【会议结论】</span>
        <span class="task-meeting-text">{{ props.card.meetingConclusion }}</span>
        <span class="task-meeting-more">查看讨论过程 ›</span>
      </div>

      <!-- 模型处理中：三点动画 + 当前阶段说明，避免长时间无反馈 -->
      <div v-if="props.card.pending" class="task-pending">
        <span class="task-pending-dots"><i></i><i></i><i></i></span>
        <span class="task-pending-text">{{ props.card.thinkingText || 'AI 正在处理…' }}</span>
      </div>

      <!-- 总监前置工作说明（子任务详情中可展示） -->
      <div v-if="props.card.detail && isSub()" class="task-subtask-detail-text">{{ props.card.detail }}</div>

      <!-- 执行安排：小标题 + 文字，无边框少边距 -->
      <div v-if="props.card.plan" class="task-plan">
        <div class="task-field-title">{{ props.card.plan.title || '执行安排' }}</div>
        <div v-if="props.card.plan.overview" class="task-plan-overview">{{ props.card.plan.overview }}</div>
        <div v-for="(stage, sIndex) in props.card.plan.stages || []" :key="sIndex" class="task-plan-stage">
          <div class="task-plan-stage-name">{{ stage.name }}</div>
          <div v-for="(item, iIndex) in stage.items || []" :key="iIndex" class="task-plan-item">
            <span class="task-role-tag">【{{ item.role }}】</span>
            <span class="task-plan-text">{{ item.text }}</span>
          </div>
        </div>
      </div>

      <!-- 子任务列表（主卡片内）：分割线行、无间距；点击进看板子任务详情 -->
      <div v-if="!isSub() && (props.card.subtasks || []).length" class="task-subtasks">
        <TaskCard
          v-for="sub in props.card.subtasks"
          :key="sub.id"
          :card="sub"
          level="sub"
          :root-id="props.rootId || props.card.id"
          @open-subtask="emit('open-subtask', $event)"
          @open-doc="openDoc"
        />
      </div>

      <!-- 仅任务看板详情页：展示主卡片/子任务执行步骤（左侧沟通区卡片不展开，保持重点清晰） -->
      <div v-if="props.detail && (props.card.steps || []).length" class="task-detail-panel task-detail-panel--full">
        <div class="task-detail-title">执行详情 · {{ props.card.steps.length }} 个步骤</div>
        <TaskSteps :steps="props.card.steps" />
      </div>

      <!-- 最终交付：用户真正要拿到的东西（如小游戏 HTML），与过程产出物分开 -->
      <div v-if="finalDeliverables.length" class="task-final">
        <div class="task-field-title">最终交付</div>
        <button
          v-for="file in finalDeliverables"
          :key="file.path"
          type="button"
          class="task-final-row"
          @click="openDoc(file)"
        >
          <SoloFileIcon :name="file.name" :size="14" />
          <span class="task-final-name">{{ file.name }}</span>
          <span v-if="file.summary" class="task-final-summary">{{ file.summary }}</span>
          <span class="task-final-open">打开 ›</span>
        </button>
      </div>

      <!-- 总监复核：一行结论，不抢主内容 -->
      <div v-if="props.card.delivery && props.card.delivery.reviewer" class="task-reviewer">
        <span class="task-reviewer-label">总监复核</span>
        <span class="task-reviewer-text">{{ props.card.delivery.reviewer }}</span>
      </div>

      <!-- 产出物：所有输出文件（含 .ksaIDE 文档与任务总结），标题右侧展示文件变更统计 -->
      <div v-if="outputList.length" class="task-artifacts">
        <div class="task-artifacts-head">
          <div class="task-field-title">产出物</div>
          <div class="task-artifact-stats">
            <span class="mission-stat-files">{{ artifactStats.files }} 个文件</span>
            <span class="mission-stat-add">+{{ artifactStats.additions }}</span>
            <span v-if="artifactStats.deletions" class="mission-stat-del">-{{ artifactStats.deletions }}</span>
          </div>
        </div>
        <div class="task-output-list">
          <button
            v-for="file in visibleOutputs"
            :key="file.path"
            type="button"
            class="mission-file-row task-output-row"
            @click="openDoc(file)"
          >
            <span class="mission-file-icon"><SoloFileIcon :name="file.name" :size="13" /></span>
            <span class="mission-file-name">{{ file.name }}</span>
            <span class="mission-file-path">{{ file.path }}</span>
            <span v-if="file.additions" class="mission-file-add">+{{ file.additions }}</span>
          </button>
        </div>
        <button
          v-if="hiddenOutputCount"
          type="button"
          class="task-artifacts-toggle"
          @click="artifactsExpanded = !artifactsExpanded"
        >{{ artifactsExpanded ? '收起产出物' : `展开全部产出物（还有 ${hiddenOutputCount} 个）` }}</button>
      </div>

      <!-- 剩余未执行：放在产出物之后、后续计划之前，明确提醒未完成项 -->
      <div v-if="remainingLines.length" class="task-remaining">
        <div class="task-field-title task-remaining-title">剩余未执行</div>
        <ul class="task-remaining-list">
          <li v-for="(line, index) in remainingLines" :key="index">{{ line }}</li>
        </ul>
      </div>

      <!-- 后续计划：放在卡片最后（产出物与剩余未执行之后），支持勾选、拖动、补充与取消 -->
      <FollowUpList
        v-if="followUps.length"
        :items="followUps"
        :hint="props.card.followUpHint"
        @update:items="followUps = $event"
        @cancel="onCancelFollowUps"
      />

      <!-- 底部动作与结束信息（耗时/消耗只在这里展示一次）；暂停时提供断点继续 -->
      <div
        v-if="(props.card.actions || []).length || props.card.endMeta || props.card.canResume"
        class="mission-done-actions task-actions"
      >
        <SoloButton
          v-if="props.card.canResume"
          label="继续执行"
          kind="primary"
          icon="play"
          @click="emit('resume', props.card.id)"
        />
        <SoloButton
          v-for="action in props.card.actions || []"
          :key="action.id"
          :label="action.id === 'copy' ? copyLabel : action.label"
          :icon="action.icon"
          @click="onAction(action)"
        />
        <span v-if="props.card.endMeta" class="mission-end-meta">{{ props.card.endMeta }}</span>
      </div>
    </template>
  </div>
</template>
