// 集中式 IPC 通道常量表：main ↔ renderer 通道名的唯一来源，键名驼峰
// 约定：core 子进程消息的 channel 字段必须与本表键名一致，值为 renderer 侧实际通道名
const ipcChannels = {
  coreReady: 'solo/coreReady', // core 上线通知（core → main → renderer）
  rendererReady: 'solo/rendererReady', // 渲染层就绪（renderer → main，用于补发缓存的 core 消息）
  windowMinimize: 'solo/windowMinimize', // 窗口最小化（renderer → main）
  windowMaximize: 'solo/windowMaximize', // 窗口最大化/还原（renderer → main）
  windowClose: 'solo/windowClose', // 窗口关闭（renderer → main，主进程拦截后回发 quitRequested 走确认）
  quitRequested: 'solo/quitRequested', // 退出确认请求（main → renderer）
  windowForceClose: 'solo/windowForceClose', // 确认退出后强制关闭（renderer → main）
  pickFolder: 'solo/pickFolder', // 系统文件夹对话框（renderer → main，invoke 返回路径或 null）
  pickFiles: 'solo/pickFiles', // 系统文件对话框（renderer → main，invoke 返回路径数组）
};

module.exports = { ipcChannels };
