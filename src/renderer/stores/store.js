// 通用状态容器：回调式订阅，状态只存于 store 内，禁止视图用全局变量另存一份
(function () {
  const stores = window.soloStores;

  stores.createStore = (initialState) => {
    let state = { ...initialState };
    const listeners = new Set();

    return {
      get: () => state,
      // 合并式更新：set 后逐个回调通知订阅者
      set: (patch) => {
        state = { ...state, ...patch };
        listeners.forEach((listener) => listener(state));
      },
      subscribe: (listener) => {
        listeners.add(listener);
        listener(state); // 订阅即触发一次，完成首帧渲染
        return () => listeners.delete(listener);
      },
    };
  };
})();
