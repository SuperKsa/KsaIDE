# Solo Studio · 工作交接（里程碑 M2-ui：真实数据接线 + 暗色视觉基准）

日期：2026-12-21 ｜ 环境：Windows + Git Bash，Node v24.24.0，Electron 33.2.0，core 0.0.0.0:7788
范围：**仅** `src/renderer/`（stores / views 中本任务所属文件 / styles）+ `test/` 两个探针与种子辅助 + 本文档。**未改** `src/core`、`src/main`、`src/renderer/views/rightPane.js` 及右侧视图（并行 agent 开发中）；零新增依赖。

---

## 1. 文件清单

| 文件 | 行数（前→后） | 职责 |
|---|---|---|
| `stores/appStore.js` | 312 → **482** | 重构为真实数据源：启动 `GET /api/tasks`、`/api/agents`、`/api/sessions` 全量拉取；`appStore` 内订阅 `soloBridge.onCoreEvent`，`taskCreated/taskUpdated/sessionStateChanged/subtaskAdvanced` 增量拉取/合并（REST 为真值，事件只触发拉取或合并）；新增 `selectors.activeTask / mainSession`、`toggleSend`（真实 pause/resume/start）、`toggleAutoApprove/selectAgent/selectModel`、活动流条目追加；`sendState` mock 态删除（由 session.status 派生） |
| `stores/store.js` | 23（不变） | 通用订阅容器，未动 |
| `views/taskStatusRow.js` | 93 → **119** | 状态行接真数据：`任务 {progress.completed}/{progress.total} | 当前任务：{task.title}`；右侧【团队N 产出物N 终端N】分别来自 `/api/agents` 真数与 `GET /api/tasks/:id` 的 `artifacts/terminals` 字段（无字段=0，接线点已留）；上弹三组面板换真实数据源 + 空态占位行 |
| `views/sendBox.js` | 42 → **89** | 发送⇄停止真实调用：running→`POST /api/sessions/:id/pause`；否则本地追加消息 + paused→`resume`、pending→`start`；按钮态与 `session.status` 同步（running→停止/讨论中…，paused→发送/已暂停）；底栏三控件【自动批准 toggle】【Agent 选择 coder/reviewer】【模型选择 mock-fast/mock-max】 |
| `views/leftPane.js` | 57 → **58** | 消息体按 kind 挂类（`msg-body--user/agent/submeeting/activity`）供活动流样式分层；装配时向子视图传 `selectors` |
| `views/app.js` | 19 → **18** | core 事件订阅移入 appStore，此处只 `notifyRendererReady()` 触发 main 缓存补发 |
| `views/titleBar.js` | 52（不变） | 仍订阅 `state.coreLan` 显示「core 已连接 · lan」 |
| `styles/theme.css` | 369 → **384** | **§6.1 暗色令牌整体重写**：近黑背景 `#171719/#1e1e20`、细边框灰阶 `#2c2c30/#3b3b40`、单一绿色强调 `#2fbf6f`、主按钮绿/停止红；九件控件与消息活动流样式全部转暗；卡片改「动作行+内容块+弱边框分隔、无大卡片」；控件结构/选择器不变 |
| `styles/layout.css` | 239 → **279** | 暗色硬编码色号替换；新增底栏三控件样式（`.send-approve/.send-approve-dot/.send-select/.send-footer-left|right`）；上弹面板行分隔线、终端内容区、编辑占位转暗 |
| `index.html` | 37（不变） | 脚本顺序无需调整 |
| `test/m2Probe.js` | **141（新建）** | M2 白盒探针：store 订阅与 DOM 同步 + 事件→重渲染 + 底栏三控件 + 讨论 TAB 切换（见 §3.4） |
| `test/m1Probe.js` | 136（改 6 行） | 发送按钮三条断言按新语义改写（旧「mock 点击变停止」行为已废弃） |
| `docs/screenshots/m2ui-*.png` | 6 张（新建） | 验收截图（见 §3） |

renderer 合计 1818 行（含未改文件）；新增依赖 **0**。

## 2. 关键设计决策（接手必读）

1. **数据流**：`coreReady`（或顶替它的状态事件）带 `lan` → `setCoreLan` 首次到达即 `loadCore()` 全量拉一次（`coreLoaded` 保证只拉一次）；此后 `handleCoreEvent(payload)` 按事件类型分发：
   - `taskCreated` → `syncTasks(data.id)`（**新建任务即成为当前任务**）；
   - `taskUpdated` / `subtaskAdvanced` → `syncTasks()`（进度回读）；
   - `sessionStateChanged` → `mergeSession(data)`（事件实体直接合并）+ 活动流条目 + `syncTasks()`（`task.status` 镜像主 session，PM 拍板）。
   无 `lan` 时所有拉取/POST 自动跳过（core 未上线的前置条件，探针即靠此在无 core 环境下跑通）。
2. **当前任务挑选** `pickActiveTask`：指定 id（新建）优先 → running 池 → 池内 `updatedAt` 最大者。保证重启/新实例加载持久化数据时「联调任务A」这类最新推进的任务成为状态行当前项。
3. **主会话选择器** `selectors.mainSession`：本任务 sessions 中 running → paused → pending → 第一条 → null（单任务单主会话语义）。
4. **发送⇄停止语义**：`toggleSend(text)`——running→`POST …/pause`（紧急暂停，**不消费输入**）；否则先把 text 追加进当前讨论（本地 discussion），再按状态 `paused→resume` / `pending→start`（pending 走 start 是状态机唯一合法迁移，避免 409）；无会话/终态会话只落消息不发命令。
5. **活动流条目**：`sessionStateChanged` → `activityLabels`（会话已创建/已启动/已暂停/已完成/失败/已停止）→ 以 `{kind:'activity', title:动作行, badge:core}` 落入**当前项目当前讨论**的 messages（M4 讨论室落地后迁移 discussionHub，数据结构已按 message 模型对齐）。
6. **产出物/终端接线点**：`taskDetail = GET /api/tasks/:id`，视图按 `taskDetail.id === activeTaskId` 计数 `artifacts/terminals` 字段，字段缺失恒 0（面板显示「M5/M3 接入端点后展示」占位行）；M3/M5 补端点后无需改结构。
7. **底栏三控件**：`autoApprove / selectedAgent / selectedModel` 存 store，选项为 mock（Agent=coder/reviewer，模型=mock-fast/mock-max），M5 接真实配置。
8. **暗色主题**：只动令牌与配色，TAB/面板/上弹衔接等结构一律不动（§6.1：截图只决定配色、密度、控件质感）；强调色仅绿色一处（激活 TAB 顶线、分段高亮、primary 按钮、活动流圆点）。
9. **中文 curl**：Git Bash `-d` 传中文会乱码（M2core §4.5 已知问题），本次用 `--data-binary @UTF-8 文件` 规避；验收字面命令照跑过一次留证（见 §3.2）。

## 3. 验收证据（真实执行，原文照贴）

### 3.1 整包启动（验收 1）

`export PATH=… && npx electron . > m2ui-run.log 2>&1`（unsandboxed）：

```
[main] core-host 已拉起 pid=41876
[main] 转发 core 消息 channel=coreReady
[core] coreReady lan=http://192.168.0.103:7788 pid=41876
[core] lanServer 监听 http://0.0.0.0:7788 → http://192.168.0.103:7788
（其后 22 条「转发 core 消息 channel=coreReady」= 联调期间的 taskCreated/sessionStateChanged/subtaskAdvanced 事件流）
$ grep -c -i error m2ui-run.log   → 0
（截图运行 m2ui-shot1/2/3.log 的 grep -c -i error 均为 0）
$ curl -s http://127.0.0.1:7788/api/ping
{"ok":true,"lan":"http://192.168.0.103:7788"}
```

### 3.2 联调证明（验收 2）：状态行数据真实来自 core

**① 验收字面命令照跑**（已知会乱码，留证）：

```
$ curl -X POST http://127.0.0.1:7788/api/tasks -H "Content-Type: application/json" -d '{"title":"联调任务A"}'
{"id":"task-mxwxqwdw-0","title":"��������A","status":"pending",...}   ← Git Bash 中文乱码（M2core 已记录）
```

**② UTF-8 文件版完整联调链（curl 逐段原文）**：

```
=== POST /api/tasks  --data-binary @m2-task-a.json
{"id":"task-mxwxsg7k-2","title":"联调任务A","status":"pending","progress":{"completed":0,"total":0}}
=== POST /api/sessions  {taskId:task-mxwxsg7k-2, goal:联调任务A}
{"id":"session-mxwxshta-4","taskId":"task-mxwxsg7k-2","status":"pending","goal":"联调任务A",...}
=== POST /api/sessions/session-mxwxshta-4/start
{"id":"session-mxwxshta-4",...,"status":"running",...}
=== POST /api/subtasks ×5 → subtask-mxwxsj3a-5 … subtask-mxwxskxz-9
=== POST /api/subtasks/{1,2,3}/advance  → status:"completed" ×3
=== POST /api/agents ×2
{"id":"agent-mxwxsmj0-10","name":"开发","role":"coder","status":"idle"}
{"id":"agent-mxwxsmva-11","name":"评审","role":"reviewer","status":"idle"}
=== GET /api/tasks（回读）
task-mxwxsg7k-2 | 联调任务A | running | 3/5        ← 状态行数据源
=== GET /api/agents（回读）
[架构师(reviewer), 开发(coder), 评审(reviewer)]     ← 团队段数据源（3 个）
=== GET /api/sessions（回读）
session-mxwxshta-4 | task-mxwxsg7k-2 | running      ← 发送⇄停止按钮数据源
```

**③ 截图（`SOLO_SCREENSHOT=1` 复用 M1 截图逻辑，出图后改名归档）**：

- `docs/screenshots/m2ui-task-running.png`（1280x800）可辨认：暗色高密度主题；状态行 **`任务 3/5 | 当前任务：联调任务A`** + 右侧 **`团队3 | 产出物0 | 终端0`**；发送框按钮为红色 **停止**（讨论中…）、底栏【自动批准 toggle】【Agent · coder】【mock-fast】；标题栏 `core 已连接 · http://192.168.0.103:7788`；
- `docs/screenshots/m2ui-popup.png`：点【团队3】上弹面板铺满左列、与状态行无缝、无阴影，**团队 · 3 人**＝架构师/开发/评审（role 映射 评审/开发/评审、状态 待命）——真实 `/api/agents` 数据。

### 3.3 停止按钮链路（验收 3）：curl pause → 发送态；curl resume → 停止态

截图运行中（renderer 活着实例）执行 curl，事件经 core→main→renderer 转发：

```
=== shot2 运行中：curl -X POST /api/sessions/session-mxwxshta-4/pause
{"id":"session-mxwxshta-4",...,"status":"paused",...}
   → docs/screenshots/m2ui-session-paused.png
     消息区出现活动流条目「会话已暂停 ●会话 session-mxwxshta-4 · 目标：联调任务A」（badge=core）；
     按钮变绿色【发送】、状态字「已暂停」；状态行仍 任务 3/5 联调任务A

=== shot3 运行中：curl -X POST /api/sessions/session-mxwxshta-4/resume
{"id":"session-mxwxshta-4",...,"status":"running",...}
   → docs/screenshots/m2ui-session-resumed.png
     活动流条目「会话已启动」；按钮恢复红色【停止】、状态字「讨论中…」
```

补证：`m2ui-session-paused-popup.png`、`m2ui-session-resumed-popup.png`（各自运行的上弹补拍）。

### 3.4 白盒探针（验收 4）

```
$ npx electron test/m2Probe.js   （exit=0）
PASS 首帧状态行 0/0 / 首帧发送态就绪
PASS 状态行 3/5 且当前任务来自快照 / 团队段=agents 真数 2 / 产出物·终端段=0
PASS mainSession 选择器选中 s1 / running→按钮停止态
PASS 上弹面板打开 / 团队面板 2 行 / 再点收起
PASS paused→按钮发送态+已暂停 / 活动流条目：会话已暂停
PASS 再启动→按钮恢复停止态 / 活动流条目：会话已启动
PASS 用户消息本地追加
PASS 自动批准初始关 / 点击开+store 同步 / Agent 选择同步 store / 模型选择同步 store
PASS store.set 驱动上弹 DOM / store.set 收起上弹
PASS 讨论 TAB 切换 / 切回主讨论消息仍在
PASS 卡片收起 / 卡片展开
探针完成：25/25 通过

$ npx electron test/m1Probe.js   （exit=0，M1 回归）
探针完成：33/33 通过
```

探针即「事件→重渲染」断言：直接调 `actions.handleCoreEvent({event:'sessionStateChanged',…})` 后，按钮态/状态字/活动流条目/分段计数全部随 store 订阅同步更新（拉取路径在无 core 地址时按前置条件跳过，真实拉取由 §3.2/3.3 截图证明）。

### 3.5 行数与清场（验收 5）

```
$ wc -l src/main/*.js src/core/*.js src/core/*/*.js
   97 src/main/index.js
   11 src/main/ipcChannels.js
   24 src/main/preload.js
   45 src/core/index.js
   25 src/core/eventBus/index.js
   66 src/core/jsonStore/index.js
  202 src/core/lanServer/index.js
  179 src/core/taskOrchestrator/index.js
  649 total
```

**本任务未动 src/main / src/core（mtime 与内容双重证据）**：`src/core/index.js` mtime 15:14:22、`lanServer/index.js` mtime 15:13:39，均为**并行 M3 agent** 本会话期间写入（新增 fileService/gitService/terminalHost/systemMonitor 四个域服务的装配与 `/api/file、/api/git、/api/terminals、/api/system/monitor` 路由，`src/core/services/*` 按 PM 规则不计入内核行数）；本任务全部编辑落在 15:03–15:08 的 renderer/test 文件（§1 清单）。原 573 基线被并行开发推进为 649，**内核 ≤900 红线仍满足**，需 PM/架构师按当前基线复核。`src/renderer/views/rightPane.js`（mtime 14:14）亦未触碰。

**清场（只杀自己启动的 PID）**：

```
（启动前 tasklist：0 个 electron，故本任务期间所有 electron 均为自己启动）
$ taskkill //PID 40244 //T //F          ← R1 主进程（子进程 34284/44568/35616/41876 随树终止）
成功: 已终止 "electron.exe" 的进程，PID 为 34284 / 44568 / 35616 / 41876 / 40244
$ curl http://127.0.0.1:7788/api/ping → 7788 已释放
（三轮 SOLO_SCREENSHOT 运行均自行 app.exit(0) 退出）
$ tasklist //FI "IMAGENAME eq electron.exe" → 空（无残留，未动并行 agent 进程）
```

运行日志：`m2ui-run.log`、`m2ui-shot1/2/3.log`（*.log 已 gitignore）。

## 4. 遗留项 / 下一步

1. **乱码任务 `task-mxwxqwdw-0`**（字面 curl 产物）留在 store.json：无 DELETE 路由，不影响状态行（activeTask 不选它）；如需清理等 M4+ 开删除接口。
2. **core 行数 649（并行 agent 所致，非 573）**：见 §3.5，需按并行开发后的基线复核 900 红线。
3. **活动条目落「当前讨论」**：core 任务是全局的，多项目/多讨论切换时条目落在事件发生时的当前讨论；M4 discussionHub 落地后迁移为按 sessionId 归档。
4. **产出物/终端计数恒 0**：等 M3/M5 给 `GET /api/tasks/:id` 的 artifacts/terminals（或独立端点）字段；接线点在 `taskStatusRow.js` 的 `detail` 判断处。
5. **底栏三控件为 mock 选项**（Agent=coder/reviewer、模型=mock-fast/mock-max、自动批准仅本地态），M5 接真实审批/模型配置。
6. **taskDetail 竞态**：快速切换任务时旧详情可能短暂串显，现由视图 `detail.id === activeTaskId` 兜底，未做请求取消（YAGNI，等真实多任务高频切换再评估）。
7. `m1Probe.js` 发送断言已按新语义改写；`SOLO_SCREENSHOT` 截图文件名仍为 m1-*（main 不可改），出图后改名归档为 m2ui-*。
8. M3 右列（rightPane/Monaco/终端/文件树接 `/api/file、/api/git`）由并行 agent 进行中，与本任务无文件交集。
