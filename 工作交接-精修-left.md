# 工作交接 · 第 6 轮精修（LEFT：左列对话区 / 会议卡片 / 发送框 / 字号 / Ctrl+W）

> 依据：`精修接口契约.md` §0/§1/§2.5/§2.6/§4 全文；`复刻技术方案.md` §9 用户需求第 4/5/6/9/10 条。
> 零新增依赖；只改动 LEFT 所有权文件（未碰 `index.html`、`ui/*`、右列文件、`src/core/**`、`docs/*`、`test/m*`）。
> 并行说明：自测期间 RIGHT 已并发完成右列重构，探针基于当时右列（`rightStore.actions.closeActiveFile/closeActiveTerminal`、`.editor-host` Monaco、`.terminal-section` xterm）验证通过，未出现瞬时异常。

## 1. 文件清单

### 修改（10）
| 文件 | 变更 |
|---|---|
| `src/main/ipcChannels.js` | 新增 `quitRequested`（main→renderer）、`windowForceClose`（renderer→main）通道常量 |
| `src/main/preload.js` | 暴露 `onQuitRequested(handler)`、`windowForceClose()` |
| `src/main/index.js` | `allowClose` 关闭闸；`mainWindow.on('close')` 未放行时 `preventDefault()` + 发 `quitRequested`；`windowClose` 走 close 拦截；`windowForceClose` 置放行并关闭；`SOLO_SCREENSHOT` 的 `app.exit(0)` 保持原样 |
| `src/renderer/stores/appStore.js` | 新增 `mergeSubmeeting` 合并器；`syncSubmeetings` 回读保留旧 transcript 并对会议/详情/首见子会议补拉详情；`submeetingUpdated` 事件 → 合并 payload + `syncSubmeetings` + `syncSubmeeting`；新增 actions `pauseMeeting` / `resumeMeeting` / `speakMeeting`；旧 `speakSubmeeting` 委托 `speakMeeting` |
| `src/renderer/views/discussionStream.js` | 重写为 Trae 风格消息流：自定义 DOM 对账（按实体 id 复用 + 原地更新）；用户右对齐 `.msg-user-bubble`（悬停撤回/编辑重发 + 右键菜单 + 撤回占位与重编辑）；AI/总监/agent `.ai-card`/`.ai-head`/`.ai-body`（director `【段】` 结构化排版）；core 步骤消息 `.step-row[data-step-kind]` + 连续步骤折叠组 `.step-group`；旧 core 活动消息 `.activity-card` muted 活动行；审批 `.approval-card`；子会议/会议接入 `views.createMeetingCard` |
| `src/renderer/views/sendBox.js` | 按 Trae 发送框重排：`.send-box` 圆角外框 + `.send-input`（placeholder `@ 添加上下文，/ 使用命令和技能`）+ 单行 `.send-footer`：左 `+` / 自动审批胶囊 / Agent 胶囊（真名单+新建）/ 右 模型胶囊（mock 两档 + `Max` 徽标）/ `.send-btn` 上箭头·红色方块停止；移除 `.send-state`；保留 `toggleSend/toggleAutoApprove/selectAgent/createAgent/selectModel` 回调 |
| `src/renderer/views/app.js` | 新增 `showQuitConfirm()`（`.solo-modal` 标题「退出 SoloStudio」/ 按钮「取消」「退出」→ `windowForceClose()`，overlay 加 `.quit-confirm` 防重复）；订阅 `onQuitRequested`；window capture `Ctrl/Cmd+W`：`.editor-host` → `closeActiveFile()`、`.terminal-section` → `closeActiveTerminal()`、其余 → 退出确认 |
| `src/renderer/views/submeetingDetail.js` | 状态映射 open/paused/ended（进行中/已暂停/已结束），标题按 kind 区分「会议 / 子会议」；保留插话/收敛/返回能力 |
| `src/renderer/styles/theme.css` | 全界面最小字号 12px：`.solo-panel-header`、`.solo-card-meta`、`.solo-tooltip`、`.solo-badge`（10→12）、`.msg-body--activity::before`（8→12）等 |
| `src/renderer/styles/layout.css` | 全界面最小字号 12px（`.core-status`/`.stream-empty`/`.msg-reditact`/`.submeeting-*`/`.detail-*`/`.task-popup-state`/`.terminal-title`/`.team-role`(10→12)/`.team-error` 等）；重写发送框样式（`.send-box/.send-footer/.send-field/.send-btn` 等，nowrap + overflow hidden + 压缩省略）；新增 Trae 风格对话区 / 步骤组 / 审批卡片 / `.run-card` 会议卡片全套暗色高密度样式 |

### 新增（3）
| 文件 | 行数 | 职责 |
|---|---|---|
| `src/renderer/views/meetingCard.js` | 169 | 覆盖占位：`views.createMeetingCard({ actions })` 返回 `{ el, update }`；`.run-card[data-submeeting-id][data-kind][data-status]`；头（图标+标题+状态徽标+折叠+查看详情）+ 参与行 + transcript（按 id 前缀追加，输入框持久不丢焦点/草稿）+ 尾条 + `.run-card-conclusion` + `.run-card-actions`（暂停讨论/恢复讨论、`.run-card-input` + 插话，Enter 发送，发送即清空） |
| `test/tmp-leftProbe.js` | 432 | 临时验收探针（仿 m4Probe 结构，镜像 main 的 close 拦截与 IPC 通道）；产出 `docs/screenshots/refine-chat-*.png`；验收阶段可转正或删除 |
| `工作交接-精修-left.md` | — | 本文件 |

## 2. 风格逆向结论摘要（Trae 前端资源只读）

来源：`.../out/vs/workbench/workbench.desktop.main.solo-lite-slim.css`、`.../node_modules/@byted-icube/solo-lite/dist/*.css`（`3927`、`1337`、`249`、`6596`）。

- **暗色 token**：`--bg-bg-base-default:#171717`、`--bg-bg-base-secondary:#262626`、`--bg-bg-overlay-l2:hsla(0,0%,83%,.06)`、`--bg-bg-hover:hsla(0,0%,83%,.04)`、`--border-border-neutral-l1/l2:hsla(0,0%,90%,.1/.16)`、`--text-text-default:#e5e5e5`、`--text-text-secondary:#a1a1a1`、`--text-text-tertiary:#737373`。→ 左列底色取 `#18181a`，卡片 `#1c1c1f`，次级面板 `#202024`，弱分隔 `#26262a`。
- **用户消息气泡**：`.user-message__text-box` 背景 `var(--bg-bg-overlay-l2)`、`border-radius: var(--chat-radius-lg,16px)`、`max-width: min(75%,560px)`，`align-items: flex-end` 右对齐；→ `.msg-user-bubble` 背景 `#2a2a2e`、圆角 14px、最大 84%、右对齐；悬停操作行（撤回/编辑重发）+ 右键菜单。
- **AI 消息块**：无大边框，头部小图标（绿底方块）+ 名称 + 时间，正文 `pre-wrap`；→ `.ai-card` / `.ai-head` / `.ai-avatar` 绿底方块 + `.ai-body`；director 的 `【理解确认】/【子会议分配】` 按行排版、段标题加粗。
- **步骤/思考活动行**：Trae 对话区为「动作行 + 内容块 + 弱边框分隔」，步骤折叠提示（「已执行 N 条命令 >」）+ 命令行，muted 次要色；→ 连续步骤折叠组 `.step-group-head`「已执行 N 个步骤」+ 折叠箭头，步骤行 `.step-row[data-step-kind]` 图标映射 `think=sparkle / search=search / edit=edit / command=terminal / verify=check`，标题 + detail 摘要 + 状态点，点击展开完整 `.step-detail`；旧 core 活动消息降为 `.activity-row` muted 行。
- **发送框**：`.chat-input-v2-editor-part` 圆角容器（12px）；输入区 `padding:12px 16px 0`；工具栏 `.chat-input-v2-editor-part-lower-content{flex-wrap:nowrap;gap:4px}`；发送按钮 `.chat-input-v2-send-button{width:28px;min-width:28px;height:28px;border-radius:8px;background:var(--bg-bg-brand)}` 上箭头；模型名 + `Max` 徽标 + 下拉箭头。→ 在 420px 左列内用 `.send-box` 圆角 10px 外框 + 上输入区 + 单行底栏：`flex-wrap:nowrap; overflow:hidden`，左/右组 `min-width:0`、控件 `flex:none`，`.send-state` 彻底移除，窄宽度下 Agent/模型下拉文本压缩省略但绝不换行/竖排。

## 3. 验收证据（真实执行）

### 3.1 整包 electron 启动日志（`SOLO_DATA_DIR=<临时目录>`，UNSANDBOXED）

命令：`powershell Start-Process electron.exe '.' -WorkingDirectory solo-studio`（环境变量 `SOLO_DATA_DIR=D:\JOB\KsaIDE2\solo-studio\.tmp-data-left-app2`，8s 后 `taskkill /PID <自身PID> /T /F`；临时数据目录已清理）。
输出原文（`left-app-out.log`，stderr 为空）：

```text
[main] core-host 已拉起 pid=19980
[main] 转发 core 消息 channel=coreReady   （×14 条初始化事件）
[core] coreReady lan=http://192.168.0.103:7788 pid=19980
[core] lanServer 监听 http://0.0.0.0:7788 → http://192.168.0.103:7788
```

`grep -ci error left-app-out.log left-app-err.log` → `0 / 0`；结束后 `tasklist /FI "IMAGENAME eq electron.exe"` 无残留。

### 3.2 探针输出（`test/tmp-leftProbe.js`，`SOLO_DATA_DIR=...\.tmp-data-left-probe4`，退出码 0）

```text
PASS 发送框 placeholder 复刻 Trae  @ 添加上下文，/ 使用命令和技能
PASS 旧会话活动消息以 muted 活动行展示  会话已创建会话 session-mxxi9kn8-1 · 目标：演示任务：本地调试环境巡检00:
PASS 发送框发送用户消息进当前讨论  msg-mxxi9mlk-4
PASS 用户消息右对齐气泡 .msg-user-bubble  right=407 listRight=419
PASS 悬停操作含撤回/编辑重发  
PASS 总监回复以 AI 块 .ai-card/.ai-head 展示  收到，召集会议讨论：我们开个会讨论一下登录模块
PASS 会议卡片 .run-card[data-kind="meeting"] 出现  id=submeeting-mxxi9mlo-5
PASS 会议卡片 transcript 实时增长 ≥2 条  数量=2
PASS 会议卡片含暂停按钮 + 插话框 + 查看详情入口  utt=2
PASS 点「暂停讨论」→ 状态徽标已暂停  已暂停
PASS 暂停后 1.5s transcript 不再增长  2 -> 2
PASS 插话后 transcript 出现用户发言（高亮）  我
PASS 插话发送后输入框清空  
PASS 暂停态出现「恢复讨论」按钮  
PASS 点「恢复讨论」→ 状态回讨论中  
PASS 恢复后 transcript 继续增长  3 -> 4
PASS 会议收敛 → .run-card-conclusion 结论出现  结论：会议结论：围绕「我们开个会讨论一下登录模块」已达成共识，按各角色分工推进落地。
PASS 点「查看详情」进入左列详情态  会议：会议 · 我们开个会讨论一下登录模块
PASS 团队执行 → 对话流 .step-row ≥3 条  数量=3 kinds=think/search/edit
PASS 步骤类型可见（think/search/edit/command/verify）  think/search/edit/command/verify
PASS 连续步骤折叠组头「已执行 N 个步骤」  已执行 5 个步骤
PASS 点击步骤行展开完整 detail  分析「左列探针团队执行」的目标与约束
PASS 点击组头折叠连续步骤  
PASS 对话流三类块同屏存在（气泡/AI/步骤/会议卡片）  steps=5
PASS 发送框底栏单行（flex-wrap nowrap 且高度 ≤36）  height=34 wrap=nowrap
PASS 底栏无竖排/折行子元素（无 .send-state、无高控件）  tall=0 state=0 maxH=26 kids=27
PASS 底栏控件齐备（+ / 自动审批 / Agent / 模型 / 发送）  数量=6
PASS running → 发送按钮切停止态（红色）  state=stop title=停止（暂停讨论）
PASS 点停止 → 按钮恢复发送态  state=send
PASS 停止动作不消费输入内容  草稿不应被停止动作消费
PASS 全界面可见元素 computed fontSize ≥12px  遍历通过
PASS 右列编辑器就绪（openFiles ≥1）  files=1
PASS Ctrl+W 焦点在编辑器 → openFiles 减少 1  before=1 after=0 focus=true
PASS Ctrl+W 焦点在终端 → terminals 减少 1  before=2 after=1 focus=true
PASS Ctrl+W 无焦点区 → 退出确认 .solo-modal 出现  退出 SoloStudio当前没有可关闭的窗口区域，确认退出 SoloStudio？取消退出
PASS 退出确认防重复（仅 1 个 .quit-confirm）  数量=1
PASS 点「取消」关闭退出确认  
PASS 标题栏关闭按钮 → 出现同一退出确认弹窗  退出 SoloStudio
PASS 标题栏关闭确认点取消后关闭  
渲染层 console 错误 0 条
LEFT 探针完成：39/39 通过
```

完整日志（含截图保存记录与渲染层 `[left]` 标记）见 `solo-studio/left-probe.log`（`.gitignore` 忽略 `*.log`）。

### 3.3 截图（`solo-studio/docs/screenshots/`）

| 文件 | 内容 |
|---|---|
| `refine-chat-stream.png` | 对话区整体：会话活动行 / 用户右对齐气泡 / 总监 AI 块 / 会议卡片（折叠态）/ 5 条步骤行（think/search/edit/command/verify）/ 单行发送框 |
| `refine-chat-meeting.png` | 会议进行中卡片：状态徽标「讨论中」、实时 transcript 2 条、参与角色、「暂停讨论」按钮、`.run-card-input` + 「插话」按钮、「查看详情」入口 |
| `refine-chat-sendbox.png` | 发送框正常态：`+` / 自动审批 / Agent 胶囊 / DeepSeek-V4.1-Flash + `Max` / 绿色上箭头；单行无换行竖排 |
| `refine-chat-sendbox-stop.png` | 发送框停止态：session running 时按钮变红色方块停止；输入框草稿保留不被停止动作消费 |
| `refine-chat-quit-confirm.png` | 退出确认 `.solo-modal`：标题「退出 SoloStudio」+ 取消/退出按钮 |

### 3.4 内核骨架行数（`wc -l`，≤900）

```text
108 src/main/index.js
 13 src/main/ipcChannels.js
 32 src/main/preload.js
 78 src/core/index.js
 25 src/core/eventBus/index.js
311 src/core/lanServer/index.js
 86 src/core/jsonStore/index.js
212 src/core/taskOrchestrator/index.js
865 total
```

- main 三件 = 108+13+32 = 153；core 五件 = 78+25+311+86+212 = 712；合计 **865 ≤ 900**（CORE 交付时 844，LEFT 增量 +21：main +11 / ipcChannels +2 / preload +8）。
- LEFT 自有文件行数：`discussionStream.js` 371、`meetingCard.js` 169、`sendBox.js` 161、`leftPane.js` 67（未改）、`taskStatusRow.js` 195（未改）、`submeetingDetail.js` 104、`app.js` 57、`titleBar.js` 52（未改）、`appStore.js` 667、`theme.css` 385、`layout.css` 890、`test/tmp-leftProbe.js` 432。

## 4. 关键实现说明（接手必读）

- **消息流对账**：`discussionStream.js` 维护 `cards: Map<id, entry>`；消息/审批内容指纹变化才替换节点，子会议/会议卡片复用 `createMeetingCard` 实例并调 `update()`（transcript 只追加、输入框/焦点/草稿不丢）；每次 store 变更按顺序插入（已就位不移动），采样 `scrollHeight/scrollTop` 实现「切换讨论/贴底跟随，否则保持阅读位置」。
- **步骤分组**：连续 `speaker==='core' && meta.stepKind` 消息合并为一个 `.step-group`（组键=首条消息 id，折叠态记在 `collapsedGroups` Set）；组头「已执行 N 个步骤」点击折叠/展开整组，单条 `.step-row` 点击展开 `.step-detail`（通过 list 容器事件委托，重建不丢交互）。
- **状态徽标**：`.run-badge--open` 绿「讨论中」/ `.run-badge--paused` 黄「已暂停」/ `.run-badge--ended` 灰「已结束」；`.run-card[data-status]` 同步状态，探针按此断言。
- **会议卡片操作**：`pauseMeeting/resumeMeeting` POST 后直接用响应实体 `mergeSubmeeting`（立刻反映状态，事件再兜底刷新）；`speakMeeting` POST 带 `{content}`，响应合并 + `syncSubmeeting`；输入框发送即清空、Enter 发送 / Shift+Enter 换行；ended 时操作区隐藏、输入禁用，结论行显示。
- **退出确认**：`main` 的 close 拦截对所有关闭入口生效（标题栏关闭按钮 → `windowClose` → `mainWindow.close()` → preventDefault + `quitRequested`）；renderer `showQuitConfirm` 用 `.quit-confirm` 判重；「退出」按钮调 `windowForceClose()`，主进程置 `allowClose=true` 后 `close()` → `window-all-closed` → `app.quit()`。`SOLO_SCREENSHOT=1` 的 `app.exit(0)` 不受 close 拦截影响。
- **Ctrl+W**：捕获阶段监听，`preventDefault()` 后优先判断 `document.activeElement.closest('.editor-host')` / `.closest('.terminal-section')`，否则弹退出确认；模态内 Ctrl+W 走退出确认（契约允许，判重不叠加）。
- **字号**：`theme.css`/`layout.css` 无 <12px 声明；JS 无内联 font-size（仅右列 Monaco/xterm options `fontSize:12`，非 LEFT 文件）；探针遍历所有可见元素 computed fontSize 通过（跳过 svg 与 display:none/零尺寸节点）。

## 5. 遗留项 / 备注

1. `test/tmp-leftProbe.js` 为临时探针，按契约留待验收阶段转正或删除；`test/m2~m5Probe.js` 本轮未改（其中 m2/m4/m5 对 `.send-state`、旧 `.solo-card-title` 消息卡、发送按钮文字「发送/停止」的断言已不适用于新 UI，需验收阶段按 §5 统一更新——新 UI 以 `.send-btn[data-state]`、`.msg-user-bubble`/`.ai-card`、`.step-row`、`.run-card` 为准）。
2. 会议/子会议详情态（`submeetingDetail.js`）未单独放暂停/恢复按钮，暂停/插话主入口在会议卡片 `.run-card`（详情态仍可插话/收敛，状态徽标支持已暂停）；如需详情态也能暂停可后续追加。
3. 发送框模型仍为 mock 两档（`mock-fast` / `mock-max` 展示为 `DeepSeek-V4.1-Flash` / `DeepSeek-V4.1-Max` + 常显 `Max` 小徽标），真模型接入属后续里程碑。
4. 左列宽度固定 420px，发送框底栏在窄宽度下 Agent/模型文本会省略截断（`text-overflow: ellipsis`），但绝不换行/竖排（探针以底栏 height=34、maxH=26、无 `.send-state` 验证）。
5. 试跑期间清理了自建临时数据目录（`.tmp-data-left-probe*`/`.tmp-data-left-app*`）与所有自己启动的 electron/core 进程；未触碰 `solo-studio/data`。
