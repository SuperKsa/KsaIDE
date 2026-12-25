<script setup>
// 公共任务卡片组件（主卡片 / 子卡片行 / 任务看板详情共用）
// 字段驱动：传入的结构化字段存在即展示，不存在即不展示
// 主卡片保持实时活动状态：总监理解随沟通实时更新；只展示当前待答问题；最终交付与产出物分区清晰
import { computed, ref, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import SoloIcon from './SoloIcon.vue';
import SoloFileIcon from './SoloFileIcon.vue';
import SoloButton from './SoloButton.vue';
import TaskSteps from './TaskSteps.vue';
import FollowUpList from './FollowUpList.vue';
import UnderstandingBlock from './UnderstandingBlock.vue';
import WorkPlanBlock from './WorkPlanBlock.vue';
import QaInput from './QaInput.vue';
import { thinkingTitle } from '@/lib/thinking.js';

defineOptions({ name: 'TaskCard' });
const appStore = useAppStore();

const props = defineProps({
  card: { type: Object, required: true },
  level: { type: String, default: 'main' }, // main | sub
  embedded: { type: Boolean, default: false }, // 右侧任务看板中复用
  detail: { type: Boolean, default: false }, // 任务看板详情页：展开显示执行步骤
  rootId: { type: String, default: '' }, // 子卡片所属主卡片 id（用于看板打开子任务详情）
  interactive: { type: Boolean, default: false }, // 真实主卡片：点击选项/自定义回答提交到后端
});

const emit = defineEmits(['open-detail', 'open-subtask', 'open-doc', 'open-meeting', 'answer', 'fork', 'resume']);

const followUps = ref([]);
const copyLabel = ref('复制');
const artifactsExpanded = ref(false);
const customText = ref('');
const submittingQuestion = ref(false);
const isSub = () => props.level === 'sub';

// 头部时间压缩为「12-25 00:16」，把宽度留给标题，避免窄栏下标题被截断
const shortTime = computed(() => {
  const raw = props.card.timeText || '';
  const match = raw.match(/(\d{2}-\d{2})(?:\s*\([^)]*\))?\s+(\d{2}:\d{2})$/);
  return match ? `${match[1]} ${match[2]}` : raw;
});

// 复核结论可能自带“总监复核：”前缀，避免与标签重复出现
const reviewerText = computed(() => String((props.card.delivery && props.card.delivery.reviewer) || '').replace(/^总监复核[:：]\s*/, ''));

// 已确认的工作安排与子任务合并展示：计划项直接带实时状态，不再重复列一遍岗位行
const subtaskByPlanId = computed(() => new Map(
  (props.card.subtasks || []).filter((sub) => sub.planItemId).map((sub) => [sub.planItemId, sub])
));
const workPlan = computed(() => {
  if (!props.card.plan) return null;
  return {
    ...props.card.plan,
    items: (props.card.plan.items || []).map((item) => {
      const sub = subtaskByPlanId.value.get(item.id);
      return sub
        ? { ...item, subtask: sub, taskStatusText: sub.statusText, taskStatusTone: sub.statusTone, taskTimeText: sub.timeText }
        : { ...item };
    }),
  };
});
const looseSubtasks = computed(() => (props.card.subtasks || []).filter((sub) => (
  !sub.planItemId || !props.card.plan || !(props.card.plan.items || []).some((item) => item.id === sub.planItemId)
)));
const openPlanSubtask = (subtask) => emit('open-subtask', { rootId: props.rootId || props.card.id, subtask });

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
// 卡片级流式思考/回答（工作安排、复核、会议召集与会议发言）：可见动态内容，标题随思考内容更新
const activeStream = computed(() => {
  if (!props.card || props.card.statusKey === 'clarifying') return null;
  const list = Object.values(appStore.streams).filter((stream) => (
    (stream.targetId === props.card.id && ['mission', 'refresh', 'understanding'].includes(stream.scope))
    || (props.card.meetingId && stream.targetId === props.card.meetingId && stream.scope === 'meeting')
  ));
  return list.find((stream) => stream.active) || null;
});
const activeTitle = computed(() => {
  const stream = activeStream.value;
  return thinkingTitle(
    (stream && (stream.reasoning || stream.text)) || '',
    (stream && stream.label) || props.card.thinkingText || '正在分析',
  );
});
// 会议入口：会议一旦启动即可点击查看过程，并实时显示最新发言；结束后显示结论
const meetingVisible = computed(() => {
  const card = props.card;
  if (!card || !card.meetingId) return false;
  return !!(card.meetingConclusion || card.meetingLatest || card.statusKey === 'meeting' || card.meetingStatus);
});
const meetingText = computed(() => {
  const card = props.card;
  if (card.meetingConclusion) return card.meetingConclusion;
  const latest = card.meetingLatest;
  if (latest) return `${latest.speaker || '成员'}：${latest.content || ''}`;
  return card.statusKey === 'meeting' ? '会议讨论进行中，点击查看会议过程' : '';
});
const tailText = (text, length = 420) => {
  const value = String(text || '').trim();
  return value.length > length ? `…${value.slice(-length)}` : value;
};

// 岗位卡片第三行：该岗位最新动作（思考中 / 查看文件 / 写入文件 等），让用户直观感受到岗位在干活
const subtaskActionText = computed(() => {
  const card = props.card;
  if (card.latestAction && (card.status === 'running' || card.status === 'paused' || card.status === 'done')) {
    const action = card.latestAction;
    return `${action.title}${action.detail ? ` · ${action.detail}` : ''}`;
  }
  if (card.status === 'done') return card.resultSummary || '已完成交付';
  if (card.status === 'running') return '正在准备执行…';
  if (card.status === 'paused') return card.pausedReason ? `已暂停 · ${card.pausedReason}` : '已暂停，可继续';
  return '等待开始';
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
      <span v-if="shortTime" class="mission-time task-card-time">{{ shortTime }}</span>
      <span
        v-if="props.card.statusText"
        class="mission-status task-card-status"
        :class="statusClass()"
      >{{ props.card.statusText }}</span>
      <!-- 用户停止/暂停后：标题栏右上角显示绿色图标+文字【继续运行】，点击继续任务 -->
      <button
        v-if="props.card.canResume"
        type="button"
        class="task-resume-btn"
        title="继续运行当前任务"
        @click.stop="emit('resume', props.card.id)"
      >
        <SoloIcon name="play" :size="10" /> 继续运行
      </button>
      <span v-if="!props.detail" class="mission-open task-card-open">
        <SoloIcon name="chevronRight" :size="12" />
      </span>
    </div>

    <!-- 岗位卡片（子任务行）：三行结构——标题状态 / 任务说明（岗位名胶囊+无左边距）/ 最新动作 -->
    <template v-if="isSub() && !props.detail">
      <div class="subtask-line subtask-line--desc">
        <span class="subtask-role-pill">{{ props.card.roleLabel }}</span>
        <span class="subtask-desc-text">{{ props.card.detail || '等待产品总监补充任务说明' }}</span>
      </div>
      <div class="subtask-line subtask-line--action" :class="{ 'subtask-line--running': props.card.status === 'running' }">
        <span class="subtask-action-dot" :class="`subtask-action-dot--${props.card.status || 'pending'}`"></span>
        <span class="subtask-action-text">{{ subtaskActionText }}</span>
      </div>
    </template>

    <!-- 主卡片 / 任务看板详情：展示完整字段内容 -->
    <template v-if="!isSub() || props.detail">
      <!-- 理解复述：无小标题，可就地编辑/重新生成；长文文档统一归到产出物 -->
      <UnderstandingBlock
        v-if="hasUnderstanding"
        :mission-id="props.card.id"
        :understanding="understanding"
      />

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
            <QaInput
              v-model="customText"
              placeholder="也可以直接补充你的想法，按 Enter 发送（Shift+Enter 换行）"
              @send="submitCustom"
            />
          </div>
        </div>
      </div>

      <!-- 会议入口：会议启动后即可点击查看讨论过程，实时展示最新发言；结束后展示结论 -->
      <button
        v-if="meetingVisible"
        type="button"
        class="task-meeting-field"
        :title="props.card.meetingConclusion ? '查看会议讨论过程' : '查看会议实时讨论过程'"
        @click="emit('open-meeting', props.card.id)"
      >
        <span class="task-field-label">{{ props.card.meetingConclusion ? '会议结论' : '会议讨论' }}</span>
        <span class="task-meeting-text">{{ meetingText }}</span>
        <span class="task-meeting-more" aria-hidden="true">›</span>
      </button>

      <!-- 模型处理中：clarifying 阶段由理解区展示；其余阶段显示思考内容标题 + 流式片段 -->
      <div v-if="props.card.pending && props.card.statusKey !== 'clarifying' && !activeStream" class="task-pending">
        <span class="task-pending-dots"><i></i><i></i><i></i></span>
        <span class="task-pending-text">{{ props.card.thinkingText || '正在分析' }}</span>
      </div>
      <div v-if="activeStream" class="task-live-stream">
        <div class="task-pending">
          <span class="task-pending-dots"><i></i><i></i><i></i></span>
          <span class="task-pending-text">{{ activeTitle }}</span>
        </div>
        <div v-if="activeStream.reasoning" class="task-stream-reasoning">{{ tailText(activeStream.reasoning) }}</div>
        <div v-if="activeStream.text" class="task-stream-answer">{{ tailText(activeStream.text) }}</div>
        <div v-else-if="activeStream.error" class="task-stream-error">{{ activeStream.error }}</div>
      </div>

      <!-- 总监前置工作说明（子任务详情中可展示） -->
      <div v-if="props.card.detail && isSub()" class="task-subtask-detail-text">{{ props.card.detail }}</div>

      <!-- 工作安排：planning 态可拖拽/就地编辑/配岗位与依赖并确认；确认后计划项直接承载岗位状态 -->
      <WorkPlanBlock
        v-if="workPlan"
        :mission-id="props.card.id"
        :plan="workPlan"
        :editable="props.card.statusKey === 'planning'"
        :busy="!!props.card.pending"
        @open-subtask="openPlanSubtask"
      />

      <!-- 独立子任务（如完成后的变更子任务）才单独列行；已纳入计划的子任务不重复展示 -->
      <div v-if="!isSub() && looseSubtasks.length" class="task-subtasks">
        <TaskCard
          v-for="sub in looseSubtasks"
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
      <div v-if="reviewerText" class="task-reviewer">
        <span class="task-reviewer-label">复核</span>
        <span class="task-reviewer-text">{{ reviewerText }}</span>
      </div>

      <!-- 产出物：默认只显示一行汇总（文件与变更行数统计），点击展开；展开最多显示 5 条，超出滚动 -->
      <div v-if="outputList.length" class="task-artifacts">
        <button
          type="button"
          class="task-artifacts-head task-artifacts-toggle"
          :title="artifactsExpanded ? '收起产出物' : '展开产出物'"
          @click="artifactsExpanded = !artifactsExpanded"
        >
          <div class="task-field-title">产出物</div>
          <div class="task-artifact-stats">
            <span class="mission-stat-files">{{ artifactStats.files }} 个文件</span>
            <span class="mission-stat-add">+{{ artifactStats.additions }}</span>
            <span v-if="artifactStats.deletions" class="mission-stat-del">-{{ artifactStats.deletions }}</span>
          </div>
          <SoloIcon :name="artifactsExpanded ? 'chevronDown' : 'chevronRight'" :size="11" />
        </button>
        <div v-if="artifactsExpanded" class="task-output-list task-output-list--scroll">
          <button
            v-for="file in outputList"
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
      </div>

      <!-- 后续计划（剩余未执行已合并到此）：卡片最后，checkbox 默认选中，标题栏【全部启动】二次确认后按排序执行 -->
      <FollowUpList
        v-if="followUps.length"
        :items="followUps"
        :mission-id="props.card.id"
      />

      <!-- 底部动作与结束信息（耗时/消耗只在这里展示一次）；暂停时提供断点继续 -->
      <div
        v-if="(props.card.actions || []).length || props.card.endMeta"
        class="mission-done-actions task-actions"
      >
        <SoloButton
          v-for="action in props.card.actions || []"
          :key="action.id"
          class="task-action-link"
          :label="action.id === 'copy' ? copyLabel : action.label"
          :icon="action.icon"
          @click="onAction(action)"
        />
        <span v-if="props.card.endMeta" class="mission-end-meta">{{ props.card.endMeta }}</span>
      </div>
    </template>
  </div>
</template>
