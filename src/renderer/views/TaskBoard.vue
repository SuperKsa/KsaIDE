<script setup>
// 任务看板（右列主视图，真实数据）：列表（显示来源会话）→ 主卡片详情 → 子任务详情
// 详情视图隐藏筛选条件【返回看板】放到标题栏右侧；主卡片/子卡片内容直接复用公共 TaskCard
import { computed, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { openMissionDoc } from '@/lib/openDoc.js';
import SoloButton from '@/components/common/SoloButton.vue';
import TaskCard from '@/components/common/TaskCard.vue';

const appStore = useAppStore();

const statusFilters = [
  { value: 'all', label: '全部任务' },
  { value: 'active', label: '进行中' },
  { value: 'completed', label: '已完成' },
  { value: 'cancelled', label: '已取消' },
];
const roleFilters = [
  { value: 'all', label: '全部岗位' },
  { value: 'director', label: '总监' },
  { value: 'research', label: '调研' },
  { value: 'design', label: '设计' },
  { value: 'frontend', label: '前端' },
  { value: 'backend', label: '后端' },
  { value: 'testing', label: '测试' },
  { value: 'environment', label: '环境' },
];

const visible = computed(() => appStore.rightMainView === 'board');
const cards = computed(() => appStore.boardMissions);
const boardCard = computed(() => appStore.boardMission);
const boardSubtask = computed(() => appStore.boardSubtask);
const boardMeeting = computed(() => appStore.boardMeeting);
const showDetail = computed(() => !!boardCard.value);

const detailTitle = computed(() => {
  if (boardMeeting.value) return `会议讨论过程 · ${boardCard.value ? boardCard.value.title : ''}`;
  if (boardSubtask.value) return `${boardSubtask.value.badge} · ${boardSubtask.value.title}`;
  if (boardCard.value) return boardCard.value.title;
  return '主卡片详情';
});

// 会议讨论过程：群聊式发言记录（数据来自子会议 transcript）
const meetingTranscript = computed(() => {
  const detail = boardMeeting.value && boardMeeting.value.detail;
  return detail && Array.isArray(detail.transcript) ? detail.transcript : [];
});
const meetingConclusion = computed(() => {
  const detail = boardMeeting.value && boardMeeting.value.detail;
  return (detail && detail.conclusion) || (boardCard.value && boardCard.value.meetingConclusion) || '';
});
const meetClock = (ts) => {
  if (!ts) return '';
  const date = new Date(ts);
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

// 打开会议过程详情且详情未加载时自动拉取完整 transcript
watch(
  () => [appStore.boardSubtaskId, boardCard.value && boardCard.value.meetingId],
  ([subtaskId, meetingId]) => {
    if (subtaskId === 'meeting' && meetingId && !(appStore.meetingDetails[meetingId] || {}).transcript) {
      appStore.loadMeetingDetail(meetingId);
    }
  },
  { immediate: true }
);

const briefOf = (card) => {
  if (card.understanding && (card.understanding.lines || []).length) return card.understanding.lines[0];
  if (card.meetingConclusion) return card.meetingConclusion;
  return '';
};
const progressOf = (card) => {
  const subs = card.subtasks || [];
  if (!subs.length) return card.statusKey === 'clarifying' ? '等待需求确认' : '暂无子任务';
  const done = subs.filter((sub) => sub.status === 'done').length;
  const paused = subs.filter((sub) => sub.status === 'paused').length;
  return `子任务 ${done}/${subs.length}${paused ? ` · 待继续 ${paused}` : ''}`;
};
const rolesOf = (card) => {
  const labels = [];
  (card.roles || []).forEach((role) => {
    if (role && role.label && !labels.includes(role.label)) labels.push(role.label);
  });
  if (!labels.length) {
    (card.subtasks || []).forEach((sub) => {
      if (sub.roleLabel && !labels.includes(sub.roleLabel)) labels.push(sub.roleLabel);
    });
  }
  return labels.slice(0, 6);
};
const statusClass = (card) => `task-tone--${card.statusTone || 'idle'}`;

const openSubtaskFromCard = ({ rootId, subtask }) => {
  appStore.openMissionInBoard(rootId || (boardCard.value && boardCard.value.id), subtask.id);
};
</script>

<template>
  <section class="task-board-view" :class="{ 'task-board-view--visible': visible }">
    <header class="task-board-header">
      <div class="task-board-top">
        <div class="task-board-title">{{ showDetail ? detailTitle : '任务看板' }}</div>
        <SoloButton
          v-if="showDetail"
          class="board-back-btn"
          label="返回看板"
          icon="chevronRight"
          @click="appStore.backBoardList()"
        />
      </div>
      <div v-show="!showDetail" class="task-board-filters">
        <div class="board-filter-group board-filter-group--status">
          <button
            v-for="filter in statusFilters"
            :key="filter.value"
            type="button"
            class="board-chip"
            :class="{ 'board-chip--active': appStore.boardStatusFilter === filter.value }"
            @click="appStore.setBoardFilter('status', filter.value)"
          >{{ filter.label }}</button>
        </div>
        <div class="board-filter-group board-filter-group--role">
          <button
            v-for="filter in roleFilters"
            :key="filter.value"
            type="button"
            class="board-chip board-chip--role"
            :class="{ 'board-chip--active': appStore.boardRoleFilter === filter.value }"
            @click="appStore.setBoardFilter('role', filter.value)"
          >{{ filter.label }}</button>
        </div>
      </div>
    </header>

    <div class="task-board-content">
      <!-- 列表页 -->
      <div class="board-page board-page--list" :class="{ 'board-page--hidden': showDetail }">
        <div class="board-list">
          <button
            v-for="card in cards"
            :key="card.id"
            type="button"
            class="board-card-row"
            :data-mid="card.id"
            @click="appStore.openMissionInBoard(card.id)"
          >
            <div class="board-card-top">
              <span v-if="card.badge" class="mission-role-badge">{{ card.badge }}</span>
              <span class="board-card-title">{{ card.title }}</span>
              <span class="mission-status task-card-status" :class="statusClass(card)">{{ card.statusText }}</span>
            </div>
            <div class="board-card-brief">{{ briefOf(card) }}</div>
            <div class="board-card-meta">
              <span class="board-card-progress">{{ progressOf(card) }}</span>
              <span v-for="role in rolesOf(card)" :key="role" class="board-card-role">{{ role }}</span>
              <span class="board-card-time">{{ card.timeText }}</span>
            </div>
            <div class="board-card-session">
              <span class="board-card-session-label">来自会话</span>
              <span class="board-card-session-name">{{ card.sourceSession }}</span>
            </div>
          </button>
        </div>
        <div class="board-empty" :style="{ display: cards.length ? 'none' : 'block' }">
          <div class="board-empty-title">当前筛选下暂无主卡片</div>
          <div class="board-empty-hint">调整上方状态/岗位筛选，或在左侧沟通区发送新的需求</div>
        </div>
      </div>

      <!-- 详情页：主卡片详情 / 子任务详情（隐藏筛选，返回按钮在标题栏右侧） -->
      <div class="board-page board-page--detail" :class="{ 'board-page--hidden': !showDetail }">
        <div class="board-detail-host">
          <!-- 会议讨论过程：作为子任务卡片详情展示，群聊式发言记录 -->
          <template v-if="boardMeeting">
            <div class="board-detail-submeta">
              <span class="board-card-session-label">来自会话</span>
              <span class="board-card-session-name">{{ boardCard ? boardCard.sourceSession : '' }}</span>
              <span v-if="boardCard" class="board-detail-parent">主卡片：{{ boardCard.title }}</span>
            </div>
            <div class="solo-card task-card task-card--detail meeting-detail">
              <div class="meeting-detail-head">
                <span class="task-field-label">会议讨论过程</span>
                <span v-if="boardCard" class="meeting-detail-title">{{ boardCard.title }}</span>
              </div>
              <div v-if="!boardCard || !boardCard.meetingId" class="meeting-detail-empty">尚未召开需求确认会议。</div>
              <div v-else-if="!meetingTranscript.length" class="meeting-detail-empty">正在加载会议发言记录…</div>
              <div v-else class="meeting-chat">
                <div
                  v-for="entry in meetingTranscript"
                  :key="entry.id"
                  class="meeting-msg"
                  :class="{ 'meeting-msg--self': entry.role === 'user' }"
                >
                  <div class="meeting-msg-meta">
                    <span class="meeting-msg-speaker">{{ entry.speaker || (entry.role === 'user' ? '我' : 'Agent') }}</span>
                    <span class="meeting-msg-time">{{ meetClock(entry.ts) }}</span>
                  </div>
                  <div class="meeting-msg-bubble">{{ entry.content }}</div>
                </div>
              </div>
              <div v-if="meetingConclusion" class="meeting-detail-conclusion">
                <span class="task-field-label">【会议结论】</span>
                <span class="task-meeting-text">{{ meetingConclusion }}</span>
              </div>
            </div>
          </template>
          <template v-else-if="boardSubtask">
            <div class="board-detail-submeta">
              <span class="board-card-session-label">来自会话</span>
              <span class="board-card-session-name">{{ boardCard ? boardCard.sourceSession : '' }}</span>
              <span v-if="boardCard" class="board-detail-parent">主卡片：{{ boardCard.title }}</span>
            </div>
            <TaskCard
              :card="boardSubtask"
              level="sub"
              :detail="true"
              :root-id="boardCard ? boardCard.id : ''"
              @open-doc="openMissionDoc($event)"
            />
          </template>
          <template v-else-if="boardCard">
            <div class="board-detail-submeta">
              <span class="board-card-session-label">来自会话</span>
              <span class="board-card-session-name">{{ boardCard.sourceSession }}</span>
            </div>
            <TaskCard
              :card="boardCard"
              level="main"
              :detail="true"
              :embedded="true"
              @open-subtask="openSubtaskFromCard($event)"
              @open-doc="openMissionDoc($event)"
              @open-meeting="appStore.openMissionMeeting(boardCard.id)"
              @resume="appStore.resumeMission($event)"
              @cancel-followups="appStore.cancelMissionFollowUps($event)"
              @fork="appStore.forkMission($event)"
            />
          </template>
        </div>
      </div>
    </div>
  </section>
</template>
