# Solo Studio · 工作交接（里程碑 M2-core：任务编排 + 存储 + REST）

日期：2026-12-21 ｜ 环境：Windows + Git Bash，Node v24.24.0，Electron 33.2.0 ｜ 基线：M0（158 行）
范围：仅 `src/core/`（+ `.gitignore` 加一行）；`src/main`、`src/renderer` 未触碰（main 的增长来自并行 agent 的窗口控制通道）。

---

## 1. 文件清单（本里程碑创建/修改）

| 文件 | 行数 | 职责 |
|---|---|---|
| `src/core/jsonStore/index.js`（新建） | 66 | 自研 JSON 存储：内存态为真值 + 启动加载 + 原子写（写 `store.json.tmp` 后 `rename`）；对外仅 `get/set/insert/update/remove/query` 六个回调式出入函数，数据目录 `solo-studio/data/` |
| `src/core/taskOrchestrator/index.js`（新建） | 179 | task/session/subtask/agent 四实体 CRUD + 状态机（迁移表）+ 事件发布；操作：`createTask`（含初始 session）、`createSession`、`startSession/pauseSession/resumeSession/stopSession/failSession`、`createSubtask`、`advanceSubtask`、`createAgent`、`seedDemo`（首启种子） |
| `src/core/lanServer/index.js`（改写） | 136 | 表驱动路由分发（路径段匹配 + `:参数`），15 条路由全部 JSON 响应；保留 M0 `/api/ping`；新增 CORS 头 + OPTIONS 预检（渲染层 file:// 起页跨源读取需要） |
| `src/core/eventBus/index.js`（扩展） | 25 | 原发布/订阅不变，新增事件环形缓冲（容量 200，仅内存）与 `recent(limit, cb)`，供 `/api/events` 白盒口读取 |
| `src/core/index.js`（改写） | 35 | 装配：eventBus + jsonStore + taskOrchestrator + lanServer；4 个状态事件经现有 IPC 骨干转发给 renderer；首启种子在监听前执行 |
| `.gitignore`（+1 行） | — | 新增 `data/`（存储数据不入库） |
| `data/store.json`（运行时生成） | — | 持久化数据（已 gitignore） |

**行数核对（铁律 ≤900）**：

```
$ wc -l src/main/*.js src/core/*.js src/core/*/*.js
   97 src/main/index.js
   11 src/main/ipcChannels.js
   24 src/main/preload.js
   35 src/core/index.js
   25 src/core/eventBus/index.js
   66 src/core/jsonStore/index.js
  136 src/core/lanServer/index.js
  179 src/core/taskOrchestrator/index.js
  573 total
```

**src/main + src/core 合计 573 行 ≤ 900**（其中 core 441、main 132——main 的 132 行含并行 agent 新增的窗口控制通道，M0 基线 main 为 78 行）。

## 2. 关键设计决策（接手必读）

1. **回调同步约定**：jsonStore 内存态 + 同步落盘，所有回调**同步回传**并以 `return cb(...)` 透传——因此编排层可顺序书写、状态机非法迁移能**同步抛错**直达路由层翻译成 409。这是“非法迁移直接抛错（不做防御兜底）”能成立的前提。
2. **状态机迁移表**：`sessionMoves{start,pause,resume,stop,fail}`、`subtaskMoves{advance}`、`taskMoves{start,complete,reopen}`。表外组合 → 抛 `error.status=409` + 原因；实体缺失 → 抛 `error.status=404`；路由层 `catch` 统一翻译，无 if-else 地狱。
3. **任务状态级联**：会话 start → 任务 `pending→running`；子任务全部完成 → 任务 `completed`；任务 `completed` 后再新增子任务 → 重开为 `running`（否则会出现“3/5 却标 completed”）。会话 stop/fail **不**级联任务（多会话任务语义，见遗留项）。
4. **事件语义**（4 个事件名，payload 含实体全量）：
   - `taskCreated` / `taskUpdated`：payload = 任务实体 + 派生 `progress{completed,total}`；
   - `sessionStateChanged`：payload = 会话实体（**创建时也发布**，渲染层无需区分会话来源）；
   - `subtaskAdvanced`：payload = 子任务实体 + `taskId`（便于 UI 直接定位进度行；**创建时也发布**，因任务总数变了）。
   - 另有 M0 的 `lanListening` 也进环形缓冲。
5. **core→main→renderer 转发（受限于“不碰 src/main”）**：main 只认 `ipcChannels` 表内键名，当前 core→renderer 管道只有 `coreReady` 一条，故状态事件统一封装在该管道下发，payload 为 `{ event, data, lan }`——`lan` 字段是为了维持 coreReady 通道契约（main 按 channel 缓存补发，事件可能顶替 coreReady 被补发；渲染层 `setCoreLan(payload.lan)` 因此不会拿到 undefined）。单独 `node src/core/index.js` 起 core 时无 IPC 通道，跳过转发（`sendToMain` 内一处 `process.send` 判空）。
6. **路由表**：`routes` 数组 + `get(path, fn)` / `post(path, fields, fn)` 两个构造器；分发先按路径段匹配、路径命中再比方法（405），全未命中 404；POST 字段校验收在边界（缺字段 400）。
7. **首启种子**：`seedDemo` 读 `meta.seeded` 标记，无标记才灌入，随后 `set('seeded', true)` 落盘——重启不会重复灌入（持久化验证依赖此行为）。种子 = 1 条演示任务「演示任务：本地调试环境巡检」+ 2 个子任务 + 1 个 running session，且第 1 个子任务已推进完成（进度 1/2，供 UI 直接联调）。种子在 lanServer 监听**之前**执行，保证 main 缓存里最后一条 coreReady 仍是监听地址。

## 3. 验收证据（真实执行，原文照贴）

### 3.1 启动（单独 node 起 core）

```
$ node src/core/index.js
[core] coreReady lan=http://192.168.0.103:7788 pid=38152
[core] lanServer 监听 http://0.0.0.0:7788 → http://192.168.0.103:7788
$ curl -s http://127.0.0.1:7788/api/ping
{"ok":true,"lan":"http://192.168.0.103:7788"}
```

### 3.2 curl 完整状态机流程（最终干净跑，逐段原文）

> 说明：Git Bash 向原生 curl 传中文参数会被 shell 编码链路损坏（乱码进存储），故中文请求体用 `--data-binary @UTF-8文件` 发送；产品链路（浏览器 fetch → 服务端）中文往返已单独探针验证无损：`{"title":"中文编码探针"}` 正确入库并回显。

```
=== 1. POST /api/tasks 创建任务
{"id":"task-mxww9527-4","title":"验收任务：局域网调试","status":"pending","priority":"normal","pinned":false,"createdAt":1797834519007,"updatedAt":1797834519007,"progress":{"completed":0,"total":0}}
taskId=task-mxww9527-4

=== 2. POST /api/sessions 创建会话
{"id":"session-mxww96d9-6","taskId":"task-mxww9527-4","status":"pending","goal":"跑通状态机验收","model":"default","sandbox":"local","createdAt":1797834520701}
sessionId=session-mxww96d9-6

=== 3. POST /api/sessions/:id/start  (pending→running)
{"id":"session-mxww96d9-6","taskId":"task-mxww9527-4","status":"running","goal":"跑通状态机验收","model":"default","sandbox":"local","createdAt":1797834520701}
=== 4. POST /api/sessions/:id/pause  (running→paused)
{"id":"session-mxww96d9-6","taskId":"task-mxww9527-4","status":"paused","goal":"跑通状态机验收","model":"default","sandbox":"local","createdAt":1797834520701}
=== 5. POST /api/sessions/:id/resume (paused→running)
{"id":"session-mxww96d9-6","taskId":"task-mxww9527-4","status":"running","goal":"跑通状态机验收","model":"default","sandbox":"local","createdAt":1797834520701}
=== 6. POST /api/sessions/:id/stop   (running→stopped)
{"id":"session-mxww96d9-6","taskId":"task-mxww9527-4","status":"stopped","goal":"跑通状态机验收","model":"default","sandbox":"local","createdAt":1797834520701}

=== 7. 非法操作：对 stopped 再 pause（期望 409 + 原因）
HTTP/1.1 409 Conflict
Content-Type: application/json
Access-Control-Allow-Origin: *
Access-Control-Allow-Headers: content-type
Access-Control-Allow-Methods: GET,POST,OPTIONS
Date: Mon, 21 Dec 2026 06:28:43 GMT
Connection: keep-alive
Keep-Alive: timeout=5
Transfer-Encoding: chunked

{"error":"stopped 状态不能执行 pause"}

=== 8. 创建 5 个子任务（挂在该 session 下）
{"id":"subtask-mxww99gw-7","sessionId":"session-mxww96d9-6","title":"子任务 1","status":"pending","agentId":null,"order":1}
{"id":"subtask-mxww9axp-8","sessionId":"session-mxww96d9-6","title":"子任务 2","status":"pending","agentId":null,"order":2}
{"id":"subtask-mxww9c8j-9","sessionId":"session-mxww96d9-6","title":"子任务 3","status":"pending","agentId":null,"order":3}
{"id":"subtask-mxww9dly-10","sessionId":"session-mxww96d9-6","title":"子任务 4","status":"pending","agentId":null,"order":4}
{"id":"subtask-mxww9ex6-11","sessionId":"session-mxww96d9-6","title":"子任务 5","status":"pending","agentId":null,"order":5}

=== 9. advance 前 3 个子任务（POST /api/subtasks/:id/advance，3/5 语义）
-- advance subtask-mxww99gw-7:
{"id":"subtask-mxww99gw-7","sessionId":"session-mxww96d9-6","title":"子任务 1","status":"completed","agentId":null,"order":1}
-- advance subtask-mxww9axp-8:
{"id":"subtask-mxww9axp-8","sessionId":"session-mxww96d9-6","title":"子任务 2","status":"completed","agentId":null,"order":2}
-- advance subtask-mxww9c8j-9:
{"id":"subtask-mxww9c8j-9","sessionId":"session-mxww96d9-6","title":"子任务 3","status":"completed","agentId":null,"order":3}

=== 10. GET /api/tasks（进度 3/5，任务未误标 completed）
[{"id":"task-mxww7yw2-0","title":"演示任务：本地调试环境巡检","status":"running","priority":"normal","pinned":false,"createdAt":1797834464354,"updatedAt":1797834464410,"progress":{"completed":1,"total":2}},
 {"id":"task-mxww9527-4","title":"验收任务：局域网调试","status":"running","priority":"normal","pinned":false,"createdAt":1797834519007,"updatedAt":1797834533945,"progress":{"completed":3,"total":5}}]

=== 11. GET /api/tasks/:id
{"id":"task-mxww9527-4","title":"验收任务：局域网调试","status":"running","priority":"normal","pinned":false,"createdAt":1797834519007,"updatedAt":1797834533945,"progress":{"completed":3,"total":5}}

=== 13. GET /api/sessions / GET /api/agents / POST /api/agents
[{"id":"session-mxww7yw2-1","taskId":"task-mxww7yw2-0","status":"running","goal":"演示任务：本地调试环境巡检",...},
 {"id":"session-mxww9527-5","taskId":"task-mxww9527-4","status":"pending","goal":"验收任务：局域网调试",...},
 {"id":"session-mxww96d9-6","taskId":"task-mxww9527-4","status":"stopped","goal":"跑通状态机验收",...}]
[]
{"id":"agent-mxww9jbm-12","name":"架构师","role":"reviewer","status":"idle","avatar":""}

=== 14. 404 路由与 404 实体
HTTP/1.1 404 Not Found
...
{"error":"路由不存在: /api/nope"}
HTTP/1.1 404 Not Found
...
{"error":"session 不存在: session-not-exist"}
```

**`GET /api/events?limit=40` 事件流（原文为一条长 JSON 数组，本次 limit=40 未截断；此处按时间序摘录关键段，结构为 `[{event,data,ts},…]`）**：

```json
[{"event":"taskCreated","data":{"id":"task-mxww9527-4",...,"progress":{"completed":0,"total":0}},"ts":1797834519032},
 {"event":"sessionStateChanged","data":{"id":"session-mxww9527-5","taskId":"task-mxww9527-4","status":"pending",...},"ts":1797834519032},
 {"event":"sessionStateChanged","data":{"id":"session-mxww96d9-6",...,"status":"pending",...},"ts":1797834520706},
 {"event":"sessionStateChanged","data":{"id":"session-mxww96d9-6",...,"status":"running",...},"ts":1797834521894},
 {"event":"taskUpdated","data":{"id":"task-mxww9527-4",...,"status":"running",...,"progress":{"completed":0,"total":0}},"ts":1797834521901},
 {"event":"sessionStateChanged","data":{"id":"session-mxww96d9-6",...,"status":"paused",...},"ts":1797834522317},
 {"event":"sessionStateChanged","data":{"id":"session-mxww96d9-6",...,"status":"running",...},"ts":1797834522750},
 {"event":"sessionStateChanged","data":{"id":"session-mxww96d9-6",...,"status":"stopped",...},"ts":1797834523175},
 {"event":"subtaskAdvanced","data":{"id":"subtask-mxww99gw-7",...,"status":"pending","taskId":"task-mxww9527-4"},"ts":1797834524728},
 {"event":"taskUpdated","data":{"id":"task-mxww9527-4",...,"progress":{"completed":0,"total":1}},"ts":1797834524737},
 ...（子任务 2~5 同构，progress 依次 0/2、0/3、0/4、0/5）...
 {"event":"subtaskAdvanced","data":{"id":"subtask-mxww99gw-7",...,"status":"completed","taskId":"task-mxww9527-4"},"ts":1797834532912},
 {"event":"taskUpdated","data":{"id":"task-mxww9527-4",...,"progress":{"completed":1,"total":5}},"ts":1797834532917},
 {"event":"subtaskAdvanced","data":{"id":"subtask-mxww9axp-8",...,"status":"completed",...},"ts":1797834533432},
 {"event":"taskUpdated","data":{"id":"task-mxww9527-4",...,"progress":{"completed":2,"total":5}},"ts":1797834533438},
 {"event":"subtaskAdvanced","data":{"id":"subtask-mxww9c8j-9",...,"status":"completed",...},"ts":1797834533945},
 {"event":"taskUpdated","data":{"id":"task-mxww9527-4",...,"progress":{"completed":3,"total":5}},"ts":1797834533955}]
```

状态机四个迁移（pending→running→paused→running→stopped）、409 拒绝、进度 0/5→3/5 推进、事件流全部可对照原文复核。

### 3.3 持久化（重启 core 后数据仍在）

停掉 core（端口释放）→ 重新 `node src/core/index.js` →：

```
$ curl -s http://127.0.0.1:7788/api/tasks
[{"id":"task-mxww7yw2-0","title":"演示任务：本地调试环境巡检","status":"running",...,"progress":{"completed":1,"total":2}},
 {"id":"task-mxww9527-4","title":"验收任务：局域网调试","status":"running",...,"progress":{"completed":3,"total":5}}]

$ curl -s http://127.0.0.1:7788/api/tasks/task-mxww9527-4
{"id":"task-mxww9527-4","title":"验收任务：局域网调试","status":"running",...,"progress":{"completed":3,"total":5}}

$ curl -s http://127.0.0.1:7788/api/agents
[{"id":"agent-mxww9jbm-12","name":"架构师","role":"reviewer","status":"idle","avatar":""}]
```

三条证据：① 重启后任务/进度/会话/Agent 全在；② 种子未重复灌入（仍是 2 条任务，`meta.seeded` 生效）；③ `GET /api/events?limit=5` 只剩 `lanListening` 一条——证明事件环形缓冲是内存态（文档化的预期行为，非缺陷）。`data/store.json` 保留了全部验收数据作为可复查证据（含 3/5 进度的演示数据，UI 联调可直接看）。

### 3.4 core → main → renderer 事件转发（整包 electron 验证）

GUI 按 M0 惯例需 unsandboxed 启动 `./node_modules/.bin/electron .`，然后 curl 触发一次 `POST /api/tasks`，`electron-m2.log` 原文：

```
[main] core-host 已拉起 pid=9908
[main] 转发 core 消息 channel=coreReady          ← 启动 coreReady
[core] coreReady lan=http://192.168.0.103:7788 pid=9908
[core] lanServer 监听 http://0.0.0.0:7788 → http://192.168.0.103:7788
[main] 转发 core 消息 channel=coreReady          ← taskCreated
[main] 转发 core 消息 channel=coreReady          ← sessionStateChanged
```

即：core 状态事件 → `process.send` → main 按 `ipcChannels` 查表 → `webContents.send` 转发给 renderer（preload `onCoreEvent` 订阅的就是这条通道）。只发事件，未写任何 UI。

### 3.5 进程清场

```
$ taskkill //IM electron.exe //F
成功: 已终止 "electron.exe" 的进程，PID 为 31032 / 42408 / 37112 / 29536 / 9908
$ curl http://127.0.0.1:7788/api/ping
(7788 已释放，无 core 残留)
```

electron 5 个进程（主 + 渲染/GPU + core 子进程）全数终止；core 后台任务逐个 StopCommand 停止；启动测试前 electron 进程数为 0，故清场后同样为 0，无孤儿、未动并行 agent 的进程。运行日志留存 `core-run.log`、`electron-m2.log`（均已 gitignore）。

## 4. 遗留项 / 下一步

1. **core→renderer 事件通道**：受“不碰 src/main”约束，事件复用 `coreReady` 单管道（payload `{event,data,lan}`）。建议 M3 在 `src/main/ipcChannels.js` 增加通用 `coreEvent` 键后，core 侧一行改通道名即可解耦（改点在 `src/core/index.js` 的 `stateEvents` 转发处）。
2. **`failSession` 已实现但无 HTTP 路由**（规格的路由清单未列 `/fail`），M3 接 agentRuntime 失败上报时再开。
3. **任务状态级联策略**：会话 stop/fail 不级联任务状态（多会话任务语义）；单会话任务停止后任务仍显示 running——若产品要求“全部会话终态 → 任务 stopped/failed”，需在 M3 补一条级联规则。
4. **事件不持久化**：环形缓冲仅内存、重启清空（容量 200 条）；如需事后审计，M4+ 落讨论室消息表时再评估。
5. **Git Bash 传中文给 curl 会乱码**（shell 编码链路问题，非产品缺陷）：测试脚本请用 `--data-binary @UTF-8文件`；浏览器 fetch 不受影响（已探针验证）。
6. `GET /api/sessions` 不支持 `?taskId=` 过滤、`GET /api/agents` 无分页——按规格只做了列表；UI 需要时再加。
7. 本里程碑零新增依赖（存储全自研，未引入 SQLite/express）。
