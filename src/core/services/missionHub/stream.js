// AI 流式输出通道：把模型增量（reasoning/text）按流节流发布到事件总线，供渲染层实时展示思考与回答。
// 事件：missionStream { missionId, streamId, scope, targetId, kind: 'start'|'reset'|'delta'|'done'|'error', text?, reasoning?, error? }
function createStreamHub({ eventBus, intervalMs = 60 }) {
  const buffers = new Map();

  function publish(missionId, meta, payload) {
    eventBus.publish('missionStream', { missionId, ...meta, ts: Date.now(), ...payload });
  }

  function createSource(missionId, streamId, scope, targetId = '', extraMeta = {}) {
    const meta = { streamId, scope, targetId, ...extraMeta };
    const state = { text: '', reasoning: '', timer: null, pending: '', pendingReasoning: '' };
    const flush = () => {
      if (state.timer) { clearTimeout(state.timer); state.timer = null; }
      if (!state.pending && !state.pendingReasoning) return;
      publish(missionId, meta, { kind: 'delta', text: state.pending, reasoning: state.pendingReasoning });
      state.pending = '';
      state.pendingReasoning = '';
    };
    const schedule = () => {
      if (state.timer) return;
      state.timer = setTimeout(flush, intervalMs);
    };
    return {
      open() {
        state.text = '';
        state.reasoning = '';
        state.pending = '';
        state.pendingReasoning = '';
        publish(missionId, meta, { kind: 'start', text: '', reasoning: '' });
      },
      reset() {
        flush();
        state.text = '';
        state.reasoning = '';
        publish(missionId, meta, { kind: 'reset', text: '', reasoning: '' });
      },
      onEvent(event) {
        if (!event) return;
        if (event.type === 'text' && event.delta) {
          state.text += event.delta;
          state.pending += event.delta;
          schedule();
        } else if (event.type === 'reasoning' && event.delta) {
          state.reasoning += event.delta;
          state.pendingReasoning += event.delta;
          schedule();
        }
      },
      close(extra = {}) {
        flush();
        publish(missionId, meta, { kind: 'done', text: state.text, reasoning: state.reasoning, ...extra });
      },
      fail(error) {
        flush();
        publish(missionId, meta, { kind: 'error', error: String((error && error.message) || error || '生成失败'), text: state.text, reasoning: state.reasoning });
      },
    };
  }

  return { createSource };
}

module.exports = { createStreamHub };
