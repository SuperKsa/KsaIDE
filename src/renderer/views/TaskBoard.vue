<script setup>
// 任务看板（右列主视图，真实数据）：列表（显示来源会话）→ 主卡片详情 → 任务详情（子沟通区聊天 / 会议讨论聊天）
// 会议与子沟通区共用 ChatMessage + ChatComposer 公共聊天组件，与主沟通区一致的交互体验。
import { computed, nextTick, ref, watch } from 'vue';
import { useAppStore } from '@/stores/appStore.js';
import { openMissionDoc } from '@/lib/openDoc.js';
import { useSkillRoles } from '@/lib/useSkillRoles.js';
import SoloButton from '@/components/common/SoloButton.vue';
import SoloIcon from '@/components/common/SoloIcon.vue';
import TaskCard from '@/components/common/TaskCard.vue';
import ChatMessage from '@/components/common/ChatMessage.vue';
import ChatComposer from '@/components/common/ChatComposer.vue';

const appStore = useAppStore();
const { roles: skillRoles } = useSkillRoles();

const statusFilters = [
  { value: 'all', label: '全部任务' },
  { value: 'active', label: '进行中' },
  { value: 'completed', label: '已完成' },
  { value: 'cancelled', label: '已取消' },
];
// 岗位筛选项由 IdeSkill 配置下发，新增岗位无需改界面代码
const roleFilters = computed(() => [
  { value: 'all', label: '全部岗位' },
  ...skillRoles.value.map((role) => ({ value: role.code, label: role.label })),
]);

const visible = computed(() => appStore.rightMainView === 'board');
const cards = computed(() => appStore.boardMissions);
const boardCard = computed(() => appStore.boardMission);
const boardSubtask = computed(() => appStore.boardSubtask);
const boardMeeting = computed(() => appStore.boardMeeting);
const showDetail = computed(() => !!boardCard.value);

const detailTitle = computed(() => {
  if (boardMeeting.value) return `会议讨论 · ${boardCard.value ? boardCard.value.title : ''}`;
  if (boardSubtask.value) return `${boardSubtask.value.badge} · ${boardSubtask.value.title}`;
  if (boardCard.value) return boardCard.value.title;
  return '主卡片详情';
});

// —————————————————— 会议讨论（群聊 + 续聊 + 发言操作 + 随时暂停）——————————————————
const meetingTranscript = computed(() => {
  const detail = boardMeeting.value && boardMeeting.value.detail;
  return detail && Array.isArray(detail.transcript) ? detail.transcript : [];
});
const meetingConclusion = computed(() => {
  const detail = boardMeeting.value && boardMeeting.value.detail;
  return (detail && detail.conclusion) || (boardCard.value && boardCard.value.meetingConclusion) || '';
});
const meetingId = computed(() => (boardCard.value && boardCard.value.meetingId) || (boardMeeting.value && boardMeeting.value.id) || '');
const meetingQuote = ref(null);
const meetingComposerText = ref('');
const meetingSending = ref(false);
const meetingError = ref('');
const meetingScrollEl = ref(null);
const meetingParticipants = computed(() => {
  const detailRoles = (boardMeeting.value && boardMeeting.value.detail && boardMeeting.value.detail.roles) || [];
  const cardRoles = (boardCard.value && boardCard.value.meetingRoles) || [];
  const source = detailRoles.length ? detailRoles : cardRoles;
  const labels = ['产品总监', ...source.map((role) => (typeof role === 'string' ? role : (role && role.label)))].filter(Boolean);
  return [...new Set(labels)].map((label) => ({ label }));
});
const meetingStreams = computed(() => {
  const id = meetingId.value;
  if (!id) return [];
  return Object.values(appStore.streams)
    .filter((stream) => stream.scope === 'meeting' && stream.targetId === id && !stream.targetUtteranceId)
    .sort((a, b) => (a.ts || 0) - (b.ts || 0));
});
const meetingUtteranceStream = (entry) => {
  const id = meetingId.value;
  if (!id || !entry || !entry.id) return null;
  return Object.values(appStore.streams)
    .find((stream) => stream.scope === 'meeting' && stream.targetId === id && stream.targetUtteranceId === entry.id) || null;
};

// 打开会议过程详情且详情未加载时自动拉取完整 transcript
watch(
  () => [boardSubtask.value && boardSubtask.value.id, boardCard.value && boardCard.value.meetingId],
  ([subtaskId, id]) => {
    if (subtaskId === 'meeting' && id && !(appStore.meetingDetails[id] || {}).transcript) {
      appStore.loadMeetingDetail(id);
    }
  },
  { immediate: true }
);
watch(() => [meetingTranscript.value.length, meetingStreams.value.map((item) => `${item.streamId}:${(item.text || '').length}:${(item.reasoning || '').length}:${item.active}`).join(',')], async () => {
  await nextTick();
  if (meetingScrollEl.value) meetingScrollEl.value.scrollTop = meetingScrollEl.value.scrollHeight;
});
const sendMeeting = async (text) => {
  if (!meetingId.value || meetingSending.value) return;
  meetingSending.value = true;
  meetingError.value = '';
  const quote = meetingQuote.value;
  meetingQuote.value = null;
  try {
    await appStore.sendMeetingMessage(meetingId.value, text, quote);
  } catch (error) {
    meetingError.value = (error && error.message) || '发送失败';
  } finally {
    meetingSending.value = false;
  }
};
const quoteMeeting = (entry) => {
  if (!entry || !entry.content) return;
  meetingQuote.value = { speaker: entry.speaker || (entry.role === 'user' ? '我' : 'Agent'), content: String(entry.content).slice(0, 400) };
};
const regenerateMeeting = (entry) => {
  if (!meetingId.value || !entry || entry.role === 'user') return;
  appStore.regenerateMeetingUtterance(meetingId.value, entry.id).catch((error) => { meetingError.value = error.message || '重新生成失败'; });
};
const deleteMeeting = async (entry) => {
  if (!meetingId.value || !entry) return;
  const confirmed = window.confirm('确认删除这条会议发言？此操作不可撤销。');
  if (!confirmed) return;
  try {
    await appStore.deleteMeetingUtterance(meetingId.value, entry.id);
  } catch (error) {
    meetingError.value = error.message || '删除失败';
  }
};
const meetingActions = (entry) => (entry && entry.role === 'user' ? ['copy', 'quote'] : ['copy', 'quote', 'regenerate', 'delete']);

// —————————————————— 任务详情 = 子沟通区（三方聊天，第一条为总监任务说明）——————————————————
const subChatText = ref('');
const subChatQuote = ref(null);
const subChatSending = ref(false);
const subChatError = ref('');
const subChatEl = ref(null);
const subChatKey = computed(() => (boardCard.value && boardSubtask.value ? `${boardCard.value.id}:${boardSubtask.value.id}` : ''));
const subChatMessages = computed(() => (subChatKey.value ? appStore.subMessages[subChatKey.value] || [] : []));
const subChatStream = computed(() => {
  if (!boardCard.value || !boardSubtask.value) return null;
  const id = `subchat:${boardCard.value.id}:${boardSubtask.value.id}`;
  return appStore.streams[id] || null;
});
const subChatParticipants = computed(() => {
  const labels = ['产品总监', boardSubtask.value && boardSubtask.value.roleLabel].filter(Boolean);
  return [...new Set(labels)].map((label) => ({ label }));
});
watch(() => subChatKey.value, (key) => {
  subChatError.value = '';
  subChatQuote.value = null;
  if (!key || !boardCard.value || !boardSubtask.value) return;
  appStore.loadSubMessages(boardCard.value.id, boardSubtask.value.id)
    .catch((error) => { subChatError.value = error.message || '加载任务详情失败'; });
}, { immediate: true });
watch(() => [subChatMessages.value.length, subChatStream.value ? `${(subChatStream.value.text || '').length}:${(subChatStream.value.reasoning || '').length}:${subChatStream.value.active}` : ''], async () => {
  await nextTick();
  if (subChatEl.value) subChatEl.value.scrollTop = subChatEl.value.scrollHeight;
});
const sendSubChat = async (text) => {
  if (!text || subChatSending.value || !boardCard.value || !boardSubtask.value) return;
  subChatSending.value = true;
  subChatError.value = '';
  const quote = subChatQuote.value;
  subChatQuote.value = null;
  try {
    await appStore.sendSubMessage(boardCard.value.id, boardSubtask.value.id, text, quote);
  } catch (error) {
    subChatError.value = error.message || '发送失败';
  } finally {
    subChatSending.value = false;
  }
};
const quoteSub = (message) => {
  if (!message || !message.content) return;
  subChatQuote.value = {
    speaker: message.speaker || (message.role === 'user' ? '我' : (boardSubtask.value ? boardSubtask.value.roleLabel : '岗位')),
    content: String(message.content).slice(0, 400),
  };
};
const subtaskStatusText = (status) => ({ done: '已完成', running: '执行中', paused: '已暂停', pending: '待开始' }[status] || '待开始');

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

      <!-- 详情页：主卡片详情 / 任务详情（子沟通区聊天）/ 会议讨论聊天 -->
      <div class="board-page board-page--detail" :class="{ 'board-page--hidden': !showDetail }">
        <div class="board-detail-host">
          <!-- 会议讨论：群聊式聊天，结束后仍可继续发言；支持 @ 参与人、引用、删除/重新生成、随时暂停 -->
          <template v-if="boardMeeting">
            <div class="board-detail-submeta">
              <span class="board-card-session-label">来自会话</span>
              <span class="board-card-session-name">{{ boardCard ? boardCard.sourceSession : '' }}</span>
              <span v-if="boardCard" class="board-detail-parent">主卡片：{{ boardCard.title }}</span>
            </div>
            <div class="task-detail-chat" data-meeting-chat>
              <div class="chat-head">
                <div class="chat-head-title"><SoloIcon name="users" :size="12" /> 会议讨论 · {{ boardCard ? boardCard.title : '' }}</div>
                <div class="chat-head-actions">
                  <span v-if="boardCard" class="chat-head-status">{{ boardCard.statusText }}</span>
                  <button
                    v-if="boardCard && boardCard.statusKey === 'meeting'"
                    type="button"
                    class="chat-head-btn"
                    @click="appStore.pauseMission(boardCard.id)"
                  ><SoloIcon name="pause" :size="11" /> 暂停会议</button>
                  <button
                    v-if="boardCard && boardCard.statusKey === 'paused'"
                    type="button"
                    class="chat-head-btn chat-head-btn--primary"
                    @click="appStore.resumeMission(boardCard.id)"
                  ><SoloIcon name="play" :size="11" /> 继续运行</button>
                </div>
              </div>
              <div ref="meetingScrollEl" class="chat-scroll">
                <div v-if="!boardCard || !boardCard.meetingId" class="chat-empty">尚未召开需求确认会议。</div>
                <div v-else-if="!meetingTranscript.length && !meetingStreams.length" class="chat-empty">正在加载会议发言记录…</div>
                <template v-else>
                  <ChatMessage
                    v-for="entry in meetingTranscript"
                    :key="entry.id"
                    :message="entry"
                    :show-speaker="true"
                    :actions="meetingActions(entry)"
                    :streaming="meetingUtteranceStream(entry)"
                    @quote="quoteMeeting"
                    @regenerate="regenerateMeeting"
                    @delete="deleteMeeting"
                  />
                  <ChatMessage
                    v-for="stream in meetingStreams"
                    :key="stream.streamId"
                    :message="{ id: stream.streamId, role: 'agent', speaker: stream.speaker || '产品总监', content: '', ts: stream.ts }"
                    :show-speaker="true"
                    :actions="[]"
                    :streaming="stream"
                  />
                </template>
              </div>
              <div v-if="meetingConclusion" class="chat-conclusion">
                <span class="task-field-label">【会议结论】</span>
                <span class="task-meeting-text">{{ meetingConclusion }}</span>
              </div>
              <ChatComposer
                v-if="boardCard && boardCard.meetingId"
                v-model="meetingComposerText"
                :quote="meetingQuote"
                :participants="meetingParticipants"
                :sending="meetingSending"
                placeholder="继续会议讨论，@ 参与人（Enter 发送，Shift+Enter 换行）"
                @send="sendMeeting"
                @clear-quote="meetingQuote = null"
              />
              <div v-if="meetingError" class="chat-error">{{ meetingError }}</div>
            </div>
          </template>

          <!-- 任务详情 = 子沟通区：与主沟通区一样的三方聊天，第一句是产品总监发给岗位执行人的任务说明 -->
          <template v-else-if="boardSubtask">
            <div class="board-detail-submeta">
              <span class="board-card-session-label">来自会话</span>
              <span class="board-card-session-name">{{ boardCard ? boardCard.sourceSession : '' }}</span>
              <span v-if="boardCard" class="board-detail-parent">主卡片：{{ boardCard.title }}</span>
            </div>
            <div class="task-detail-chat" data-subtask-chat>
              <div class="chat-head">
                <div class="chat-head-title">
                  <span class="mission-role-badge">{{ boardSubtask.badge }}</span>
                  {{ boardSubtask.title }}
                </div>
                <div class="chat-head-actions">
                  <span class="chat-head-status" :class="`chat-head-status--${boardSubtask.status}`">{{ subtaskStatusText(boardSubtask.status) }}</span>
                </div>
              </div>
              <div ref="subChatEl" class="chat-scroll" data-subchat>
                <div v-if="!subChatMessages.length && !subChatStream" class="chat-empty">产品总监正在向 {{ boardSubtask.roleLabel }} 下发任务说明…</div>
                <ChatMessage
                  v-for="item in subChatMessages"
                  :key="item.id"
                  :message="item"
                  :show-speaker="true"
                  :actions="item.kind === 'process' ? [] : ['copy', 'quote']"
                  @quote="quoteSub"
                />
                <ChatMessage
                  v-if="subChatStream"
                  :key="subChatStream.streamId"
                  :message="{ id: subChatStream.streamId, role: 'agent', speaker: subChatStream.speaker || boardSubtask.roleLabel, content: '', ts: subChatStream.ts }"
                  :show-speaker="true"
                  :actions="[]"
                  :streaming="subChatStream"
                />
              </div>
              <ChatComposer
                v-model="subChatText"
                :quote="subChatQuote"
                :participants="subChatParticipants"
                :sending="subChatSending"
                placeholder="向岗位补充要求或提问，@ 参与人（Enter 发送，Shift+Enter 换行）"
                @send="sendSubChat"
                @clear-quote="subChatQuote = null"
              />
              <div v-if="subChatError" class="chat-error">{{ subChatError }}</div>
              <div v-if="boardSubtask.resultSummary" class="chat-result-note">
                <span class="task-field-label">岗位结论</span>
                <span>{{ boardSubtask.resultSummary }}</span>
              </div>
            </div>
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
              @fork="appStore.forkMission($event)"
            />
          </template>
        </div>
      </div>
    </div>
  </section>
</template>
