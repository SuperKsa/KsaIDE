# Solo Studio · 工作交接（里程碑 M5-ui：团队/产出物/审批接 UI + 两条 core 拍板修正）

日期：2026-12-21 ｜ 环境：Windows + Git Bash，Node v24.24.0，Electron 33.2.0 ｜ 基线：内核 786 行（M5-core 后）
范围：`src/renderer/`（appStore / taskStatusRow / sendBox / discussionStream / layout.css）+ `src/core/taskOrchestrator/index.js`、`src/core/services/approvalHub/index.js`（仅落实拍板修正的最小改动）+ `test/m5Probe.js`（新建）+ 本文件。**未改** `src/main`、`src/core/lanServer`、`src/core/services/` 下其他目录、discussionHub、右列（rightPane/rightStore/right.css/editorView/terminalView/gitPanel）；**清单外必要改动 1 行**见 §1.1。零新增依赖。

---

## 1. 文件清单

### 1.1 Core 拍板修正（最小 diff）

| 文件 | 行数（前→后） | 改动 |
|---|---|---|
| `src/core/taskOrchestrator/index.js` | 190→**212** | ① `taskMoves` 加 `stop:{pending\|running→stopped}` 边、`start` 加 `stopped→running`（级联后可重开）；② **级联落点** `moveSession` 的 `stop` 分支调新增 `markTaskStopped(taskId)`（事件照发，见 §2.1）；③ `markTaskRunning` 对 `completed` 任务抛 **409「任务已完成，禁止重复启动团队执行: <id>」**（拍板 2，同时删掉原 completed→running 静默重开）；④ 新增 `markTaskStopped`（表外状态无边即不动）并导出 |
| `src/core/services/approvalHub/index.js` | 80→**91** | 拍板 3：构造处注入 `store`——启动回读 `meta.autoApproval` 与 `approvals` 集合；`request`（pending 与 auto 两路）、`decide`、`setAuto` 每次变更即落盘；`decisionHandlers` 仍为内存态（回调不进实体、不落盘） |
| `src/core/index.js` | 72→72（改 1 行） | **清单外必要改动**：`createApprovalHub({ eventBus })` → `{ eventBus, store }`——拍板要求审批/auto 持久化到 jsonStore，而装配层原本不给 approvalHub 传 store；jsonStore 是整仓单实例内存态，approvalHub 自建实例会与编排层互相覆盖整文件，必须注入共享实例。除该行外本文件零改动 |

### 1.2 渲染层（`src/renderer/`）

| 文件 | 行数（前→后） | 职责 |
|---|---|---|
| `stores/appStore.js` | 506→**630** | 新增状态 `subtasks`（taskId→子任务 map，runTeam plan 来源）、`teamState`、`artifacts`、`terminals`、`approvals`、`teamError`；取数口 `syncTeam/syncArtifacts/syncTerminals/syncApprovals/syncAgents`（core 未上线即跳过）+ `backfillSubtasks`（启动扫 `/api/events?limit=200` 回填）；`loadCore` 追加审批/开关/终端/回填；`handleCoreEvent` 追加 agentStarted/Progress/Finished→syncTeam、artifactRegistered→syncArtifacts、approvalRequested/Decided/AutoApproved→syncApprovals、subtaskAdvanced→mergeSubtask；`togglePopup` 打开分段即回读该 TAB 真数；动作 `startTeam`（子任务按 agent 轮转成 plan，409 文案进 `teamError`）、`pauseTeam/resumeTeam/stopTeam`（主会话语义）、`decideApproval`、`createAgent`（名单回读完成后再选中，修过一次竞态）、`toggleAutoApprove`（本地翻转 + POST `/api/approvals/auto`，回执为准） |
| `views/taskStatusRow.js` | 119→**195** | 三 TAB 全接真：**团队**=主档计数 + 执行状态列表（名/角色/进度条/状态徽标，`teamState` 并联主档，未启动显示待命）+ **底部动作区**【启动团队执行】→ 执行中变【紧急暂停】【停止】、挂起变【恢复执行】【停止】、`teamError` 失败文案行；**产出物**=图标+标题+kind+路径；**终端**=点击收面板→`rightStore.switchTerminal` + `.terminal-section--flash` 高亮 1.2s |
| `views/sendBox.js` | 89→**142** | Agent 下拉接 `/api/agents` 真名单（`coreLoaded` 后整体替换，未上线保留占位——m2Probe 无 core 环境依赖此行为）+ 末尾「**+**」→ 模态建 `{name, role}`；自动批准 toggle 原有 DOM 接到真动作；模型保留 mock 两档 |
| `views/discussionStream.js` | 193→**246** | 消息活动流合流第三类卡片：**审批卡片**（`kind + payload 摘要 + 【批准】【拒绝】`，点击即 POST `/api/approvals/:id/decide`；已决显示结果徽标 `已批准` 绿 ok / `已拒绝` 红 danger），按 ts 与消息/子会议混排，挂 `data-item-id` 供探针按实体定位 |
| `styles/layout.css` | 418→**500** | 团队进度条/角色/徽标色、团队底部动作区（含 `.solo-btn[hidden]` 压制）、产出物行图标、终端高亮 keyframes、审批卡按钮、`.solo-badge--danger`（拒绝红）、新建 Agent 按钮与模态表单 |

### 1.3 测试与文档

```
test/m5Probe.js          420（新建）M5-ui 验收探针：fork 真 core + 真 preload，44 项断言 + 6 张代拍截图
工作交接-M5ui.md         本文
运行日志（gitignore）：m5-round1.log / m5-round1b.log / m5-shot.log（SOLO_SCREENSHOT 整包）、
                      m5-round2b.log（整包联调轮）、m5-curl.log（curl 链路原文）、m5-probe*.log（探针）、
                      m5-persist.log（持久化）、m5-coreA/B.log、m5-m4probe.log、m5-m2probe.log
```

## 2. 关键设计决策（接手必读）

1. **级联 stopped 的触发点（拍板 1）**：`agentRuntime` 属禁改清单，而它是**订阅** `sessionStateChanged` 做 stopAll 的——session stop 就是执行单元终止的唯一入口，两者时序等价。故级联落在 `taskOrchestrator.moveSession('stop')`：先发 `sessionStateChanged`（此刻 agentRuntime 已把全部单元置终态、发完 `agentFinished`），再 `markTaskStopped` 发 `taskUpdated`——**事件照发、顺序正确、agentRuntime 零改动**。`taskMoves.stop` 不含 `completed` 边：已完成任务停会话不会被改写。
2. **409 落点（拍板 2）**：`runTeam` 在会话非 pending 时必经 `markTaskRunning`，completed 即抛 409（文案见 §1.1）；UI 侧把 `result.error` 写进 `teamError` 渲染在团队面板底部。pending 会话 + completed 任务的组合实际不可达（任务完成必经 runTeam 启动过会话），见遗留 1。
3. **runTeam 的 plan 来源**：lanServer 无 `GET /api/subtasks` 路由（且 lanServer 非本里程碑文件），子任务经 `subtaskAdvanced` 事件（create 与 advance 同构 payload，带 taskId）入 `state.subtasks` map，启动时再扫 `/api/events?limit=200` 回填 renderer 就绪前的存量；plan = 当前任务子任务按 `i % agentCount` 轮转分组，空组剔除。
4. **三 TAB 取数策略**：REST 为真值——打开分段即回读（`togglePopup`）+ 事件增量（agent* / artifactRegistered / approval*）；终端池无事件（`terminalCreated` 未进 core 转发表），靠开面板时拉取保持新鲜。团队**计数**用主档 `/api/agents`，**执行状态**用 `/api/tasks/:id/agents`（两者并联展示）。
5. **审批卡片是全局的**：审批实体不带 discussionId，卡片进当前讨论活动流（ts 合流）；重启后已决/pending 都会再出现——持久化的直接可视化证明。
6. **Agent 下拉的占位策略**：`coreLoaded` 为 false（首帧 / m2Probe 无 core）保留 coder/reviewer 占位选项，上线后整体换真名单；新建 Agent 要**等 `syncAgents` 回读完成**再写 `selectedAgent`，否则会被“名单未到即纠偏到首项”的逻辑重置（首跑探针抓到过，已修）。
7. **截图贴底**：消息流“切换贴底、原位保持滚动”是产品行为，探针在截图前与捕获瞬间（双 RAF 内）贴底消息流，否则裁决后的二次回读会把新卡片滚出画面（首跑审批已决图踩过，已修）。

## 3. 验收证据（真实执行，原文照贴）

### 3.1 整包 electron（验收 1，unsandboxed，`grep -i error` = 0）

```
$ SOLO_SCREENSHOT=1 npx electron . > m5-shot.log
[main] core-host 已拉起 pid=...
[core] lanServer 监听 http://0.0.0.0:7788 → http://192.168.0.103:7788
[main] 截图已保存 …\docs\screenshots\m1-layout.png 尺寸=1280x800 字节=121003
[main] 截图已保存 …\docs\screenshots\m1-popup.png 字节=120072
$ grep -c -i error m5-shot.log   → 0
四份整包日志 error 计数：m5-round1.log:0  m5-round1b.log:0  m5-shot.log:0  m5-round2b.log:0
```

（`m1-popup.png` 为清库后首轮 `SOLO_SCREENSHOT` 图，团队面板 3 人真数据行 +【启动团队执行】；`m5-shot.log` 为**终版代码**重拍。）

### 3.2 curl 联调链路（验收 2，全文见 `m5-curl.log`；请求体全 ASCII，规避 Git Bash 中文乱码）

**建任务 + 子任务 + 3 agent + runTeam：**

```
=== 1. POST /api/tasks
{"id":"task-mxx5p2hc-4","title":"M5-ui curl task","status":"pending",...,"progress":{"completed":0,"total":0}}
=== 2. GET /api/sessions → sessionId=session-mxx5p2hc-5
=== 3. POST /api/subtasks ×5（subtask-mxx5p48t-6 … subtask-mxx5p8k7-10）
=== 4. POST /api/agents ×3
{"id":"agent-mxx5p9p7-11","name":"frontend-1","role":"coder","status":"idle"}
{"id":"agent-mxx5pa2f-12","name":"backend-1","role":"coder","status":"idle"}
{"id":"agent-mxx5pafq-13","name":"tester-1","role":"tester","status":"idle"}
=== 5. POST /api/tasks/:id/runTeam → HTTP 202
{"taskId":"task-mxx5p2hc-4","state":"running","agents":[
 {…,"agentId":"agent-mxx5p9p7-11","subtaskIds":["subtask-mxx5p48t-6","subtask-mxx5p7gp-9"],"status":"running","progress":0},
 {…,"agentId":"agent-mxx5pa2f-12","subtaskIds":["subtask-mxx5p5am-7","subtask-mxx5p8k7-10"],"status":"running","progress":0},
 {…,"agentId":"agent-mxx5pafq-13","subtaskIds":["subtask-mxx5p6do-8"],"status":"running","progress":0}]}
   ← plan=子任务按 agent 轮转 2/2/1
=== 6. 轮询 GET /api/tasks/:id/agents ×3（同一快照 3 agent 同时 running = 并行证明）
state=running | frontend-1:running:32% | backend-1:running:25% | tester-1:running:59%
state=running | frontend-1:running:97% | backend-1:running:75% | tester-1:completed:100%
state=finished | frontend-1:completed:100% | backend-1:completed:100% | tester-1:completed:100%
```

**暂停/恢复/停止 + 级联（T1 团队跑得太快已在暂停前收口，补 T3 六子任务轮，同日志）：**

```
=== 10. 建 T3（task-mxx5qhy7-14，6 子任务）→ runTeam HTTP 202 → 立即 pause
state=paused | frontend-1:paused:21% | backend-1:paused:25% | tester-1:paused:33%
挂起进度=21/25/33 → 1.5s后=21/25/33 （冻结 ✓）
=== 11. resume → state=running | frontend-1:running:57% | backend-1:running:69% | tester-1:running:91%
=== 12. stop → session {"id":"session-mxx5qhy7-15",…,"status":"stopped"}
state=stopped | frontend-1:stopped:77% | backend-1:stopped:94% | tester-1:completed:100%
--- GET /api/tasks 终态（级联证明）：
task-mxx5p2hc-4 | M5-ui curl task | completed | {"completed":5,"total":5}
task-mxx5qhy7-14 | M5-ui cascade task | stopped | {"completed":0,"total":6}   ← 拍板：stop 级联任务 stopped
=== 13. 对 completed 任务重复 runTeam → 409（PM 拍板）
HTTP 409
{"error":"任务已完成，禁止重复启动团队执行: task-mxx5p2hc-4"}
=== 14. 审批链路
POST /api/approvals → {"id":"approval-mxx5r0me-0","kind":"fileWrite","payload":{"path":"src/new.js"},"status":"pending","source":"user"}
GET  /api/approvals?status=pending → [同上]
POST /api/approvals/approval-mxx5r0me-0/decide {"approved":true} → {"status":"approved",…,"decidedAt":1797850471635}
GET  /api/approvals?status=approved → [同上]
=== 15. auto 开关
GET before {"enabled":false} → POST {"enabled":true} → GET after {"enabled":true}
auto 下新审批直接 approved: {"id":"approval-mxx5r48d-1",…,"status":"approved","source":"auto"}
```

**UI 侧同链路（`m5-probe4.log`，探针内 REST 前置 + 真实点击，原文）：**

```
[m5] POST /api/tasks -> {"id":"task-mxx61gs0-7","title":"M5-ui team task",…} [200]
[m5] POST /api/subtasks ×9 -> subtask-mxx61gti-9 …（plan 来源经 subtaskAdvanced 事件入 store）
[m5] 点击【启动团队执行】→ teamState running；【紧急暂停】→ paused×3（进度冻结 10/14/11==10/14/11）
     →【恢复执行】→ running →【停止】→ teamState stopped
[m5] GET /api/tasks → M5-ui team task | stopped | {"completed":0,"total":9}   ← UI 链路的级联证明
[m5] POST /api/tasks/task-mxx61kjr-19/runTeam -> {"error":"任务已完成，禁止重复启动团队执行: task-mxx61kjr-19"} [409]
     （UI 同验：切到 completed 任务点【启动团队执行】→ .team-error 面板渲染同一文案）
[m5] POST /api/approvals -> pending → UI 卡片【批准】→ 已批准绿徽标；第二条【拒绝】→ 已拒绝红徽标
[m5] GET /api/approvals/auto before=false → 点【自动批准】→ after=true（真请求 + store 同步）
```

### 3.3 持久化（拍板 3，`m5-persist.log`，两次重启全新 core 进程）

```
--- 【重启1】新 core 进程（探针进程已退出）读盘：
GET /api/approvals/auto = {"enabled":true}          ← 探针里 UI 打开的非默认值，重启仍在
任务：M5-ui team task | stopped | {"completed":0,"total":9}
      M5-ui done task  | completed | {"completed":1,"total":1}
造 pending 审批 approval-mxx62pz7-0（auto 关→建→开回 true，终值 true）
--- 【重启2】再起一个全新 core 进程：
GET /api/approvals/auto = {"enabled":true}           ← 仍在
GET /api/approvals?status=pending = [{"id":"approval-mxx62pz7-0","kind":"fileWrite","payload":{"path":"persist/pending.js"},"status":"pending","source":"user"}]   ← pending 审批重启仍在
任务三行同上（stopped / completed 均在）
重启后对 completed 任务 runTeam → HTTP 409 {"error":"任务已完成，禁止重复启动团队执行: task-mxx61kjr-19"}
```

### 3.4 截图（验收 3，`docs/screenshots/`；`SOLO_SCREENSHOT=1` 整包两图 + 探针代拍六图——main 固定截图脚本不可改，沿 M4 先例由探针在真实 renderer + fork 真 core 上代拍）

| 文件 | 内容（人工辨认） |
|---|---|
| `m1-layout.png` / `m1-popup.png` | `SOLO_SCREENSHOT=1` 整包两图；popup 图：**上弹三 TAB 真数据**——团队 · 3 人（frontend-1/backend-1/tester-1 行 + 进度条 + 待命徽标）+【启动团队执行】，状态行 任务 x/y｜团队3 产出物0 终端3 |
| `m5-team-running.png` | **3 agent 并行进度**：三行进度条 + 运行中 17%/15%/16% 绿徽标 + 底部【紧急暂停】【停止】，段计数 团队3 产出物0 终端1 |
| `m5-team-paused.png` | **紧急暂停全挂起**：挂起 10%/14%/11% 黄徽标（进度冻结）+ 底部【恢复执行】【停止】 |
| `m5-artifacts-tab.png` | 产出物 TAB：图标+标题+kind+路径两行（M5-ui report/report、m5ui.md/docs/m5ui.md/file），段计数 产出物2 |
| `m5-terminals-tab.png` | 终端 TAB：GET /api/terminals 真数行（终端1 + cwd），段计数 终端1 |
| `m5-approval-card.png` | **审批卡片（待决）**：审批 · fileWrite + 待审批黄徽标 + `fileWrite：path=m5ui/target.js` 摘要 +【批准】【拒绝】按钮 |
| `m5-approval-decided.png` | **审批卡片（已决）**：同一卡片转 已批准 绿徽标 |

### 3.5 白盒探针（验收 4）

```
$ ./node_modules/electron/dist/electron.exe test/m5Probe.js   （exit=0，m5-probe4.log）
PASS 团队主档真名单 ≥3 / store 主档与 /api/agents 对齐 / 子任务事件回流入 store（plan 来源）数量=9
PASS 上弹面板打开·团队 TAB / 团队 TAB 行数=主档真数 3 / 行含 agent 名+角色+进度条
PASS 启动前按钮=启动团队执行 / 启动按钮可用 / 点击启动→teamState running
PASS 执行中按钮=紧急暂停/停止 / 多 agent 并行 running 3（3 agent 并行）/ 进度条持续推进 0/0/0→7/10/8
PASS 紧急暂停→全挂起 / 挂起按钮=恢复执行/停止 / 挂起进度冻结 10/14/11==10/14/11
PASS 恢复执行→继续 running / 停止→团队收口 stopped / 级联：任务 status=stopped / 收口后按钮回到启动团队执行
PASS 产出物 TAB 打开 / 产出物列表真数+标题+kind+路径 / 产出物段计数=REST 真数 产出物2
PASS 终端 TAB 打开 / 终端列表=GET /api/terminals 真数 / 终端段计数 / 点终端行→收起面板+终端区高亮 / 点终端行→切换右列终端
PASS 审批卡片进消息活动流 / 卡片含批准/拒绝按钮+kind 摘要 / 批准后结果徽标 已批准 / 批准徽标为绿色 ok 类 / 拒绝后结果徽标 已拒绝（红）
PASS 自动批准 toggle 发真请求 before=false after=true / toggle 后 store 同步
PASS 新建 Agent 模态弹出 / 新建 Agent 入册 +1 / 下拉出现新 Agent 并被选中 Agent · m5-probe-agent(tester)
PASS 单子任务 runTeam 202 / 任务跑到 completed / completed 重复 runTeam → 409 / 409 文案明确
PASS completed 任务 UI 启动按钮可用 / UI 启动 completed 任务→面板 409 文案 / 409 文案渲染进面板
渲染层 console 错误 0 条
M5-ui 探针完成：44/44 通过（exit=0；连续多轮复跑全绿，含截图轮）

$ ./node_modules/electron/dist/electron.exe test/m4Probe.js   （exit=0，M4 回归）
M4 探针完成：30/30 通过；渲染层 console 错误 0 条

$ ./node_modules/electron/dist/electron.exe test/m2Probe.js   （exit=0，M2 回归）
探针完成：18/18 通过
```

探针覆盖 ≥15 项要求：三 TAB 计数与真数（≥6 项）、runTeam 按钮态流转 启动→暂停→恢复→停止（≥7 项）、审批卡片交互（5 项）、auto toggle 真请求（2 项）、新建 Agent（3 项）、409 REST+UI（6 项）。

### 3.6 行数（验收 5，铁律 ≤900）

```
$ wc -l src/main/*.js src/core/index.js src/core/eventBus/index.js src/core/jsonStore/index.js src/core/lanServer/index.js src/core/taskOrchestrator/index.js
   97 src/main/index.js
   11 src/main/ipcChannels.js
   24 src/main/preload.js
   72 src/core/index.js
   25 src/core/eventBus/index.js
   73 src/core/jsonStore/index.js
  294 src/core/lanServer/index.js
  212 src/core/taskOrchestrator/index.js
  808 total
```

**内核骨架 808 行 ≤ 900**（M5-core 后 786 → 本里程碑 +22，全部在 taskOrchestrator：拍板级联与 409）。services 全目录 948 行（approvalHub 80→91 为拍板持久化；业务层不计内核红线）。

### 3.7 进程清场（验收 6，只杀自己启动的 PID）

- 启动前 `tasklist //FI "IMAGENAME eq electron.exe"` = 0（无他人 electron）；全部轮次 electron 均按 PID 树 `taskkill /PID <pid> /T /F` 清理（根 PID 依次 32292 / 40160 等，均为本里程碑所起）；
- SOLO_SCREENSHOT 轮自行 `app.exit(0)`；探针轮自行 `finish()` + `coreHost.kill()`；core A/B 两个后台 node 按各自 command_id 停止；
- **终态：electron 进程 0，7788/7890 已释放；全程未用 `//IM` 全杀，未动并行 agent 的 node 进程。**

## 4. 遗留项 / 下一步（M6）

1. **pending 会话 + completed 任务的 runTeam 不 409**：该路径 agentRuntime 先 `startSession`（不经 `markTaskRunning`）。实际不可达（任务完成必经 runTeam 把会话拉起过），要绝对保证需动 agentRuntime（禁改）或 lanServer——建议 M6 一并收口。
2. **session `failed` 不级联任务**：拍板只覆盖 stop；fail 后任务可能停在 running 假态（沿 M2 遗留口径）。若产品要 fail→task failed，需要任务状态机加边。
3. **`POST /api/agents` 无事件**：直发 REST 建的 agent，UI 靠开面板/回读才刷新（探针用 `loadCore()` 对齐）；建议 M6 在 stateEvents 补 `agentCreated`。同理 `terminalCreated` 未进转发表（终端计数靠开面板回读）、auto 开关变更无事件（REST 侧改开关 renderer 靠回执拉齐，见探针归一逻辑）。
4. **审批卡片是全局的**（不区分讨论/任务）：持久化后历史审批每次启动都进活动流；若要按任务过滤，审批实体需带 taskId/discussionId。
5. **runTeam plan 依赖事件环**：子任务回填靠 `/api/events`（环 200 条）+ live 事件；高频执行会把旧 `挤出` 环——真要严格可加 `GET /api/subtasks?sessionId=`（动 lanServer，非本里程碑授权）。
6. **模型选择仍 mock 两档**（真模型属后续）；团队执行仍是 M5-core 的模拟内核（setTimeout 节拍），M6 换真实 LLM/工具只动 agentRuntime 内两个函数，事件契约不变。
7. **数据**：`data/store.json` 为本轮验收终态（探针任务/审批/auto=true）；另有轮次备份 `store.json.pre-m5ui`（原始数据）与 `store.json.m5ui-round1/2/3`（中间轮），均 gitignored，可按需清理。
8. `test/m1Probe.js` 仍为 M3 遗留失效（右列 mock 断言），本里程碑未动；m2Probe 18 项、m4Probe 30 项已回归全绿。
