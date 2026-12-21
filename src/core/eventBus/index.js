// 全局事件总线：core 内模块间唯一通信通道（发布/订阅，回调式）
// 内置事件环形缓冲，供 lanServer 的 /api/events 调试白盒口读取（仅内存态，重启清空）
function createEventBus() {
  const handlersByEvent = {};
  const capacity = 200; // 只留最近 200 条，长跑不膨胀内存
  const ring = [];
  return {
    subscribe(eventName, handler) {
      (handlersByEvent[eventName] = handlersByEvent[eventName] || []).push(handler);
    },
    // 全量订阅（'*'）：手机端 SSE 实时流按事件名分派，返回退订函数
    subscribeAll(handler) {
      (handlersByEvent['*'] = handlersByEvent['*'] || []).push(handler);
      return () => {
        handlersByEvent['*'] = handlersByEvent['*'].filter((item) => item !== handler);
      };
    },
    publish(eventName, payload) {
      const entry = { event: eventName, data: payload, ts: Date.now() };
      ring.push(entry);
      if (ring.length > capacity) ring.shift();
      for (const handler of handlersByEvent[eventName] || []) {
        handler(payload);
      }
      for (const handler of handlersByEvent['*'] || []) {
        handler(entry);
      }
    },
    // 取最近 limit 条事件（调试白盒口）
    recent(limit, cb) {
      return cb(ring.slice(-limit));
    },
  };
}

module.exports = { createEventBus };
