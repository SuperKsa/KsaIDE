# Solo Studio · 工作交接（里程碑 M5-core：多 Agent 并行运行时 + 审批 + 产出物）

日期：2026-12-21 ｜ 环境：Windows + Git Bash，Node v24.24.0 ｜ 基线：内核 651 行（M3）
范围：仅 core 层——`src/core/services/{agentRuntime,approvalHub,artifactStore}/`（新建）、`src/core/index.js`（装配追加）、`src/core/lanServer/index.js`（路由追加）、`src/core/taskOrchestrator/index.js`（仅追加 `markTaskRunning`，见 §2.1）、`test/m5Acceptance.sh`（新建）。**未写任何 UI**；`src/main`、`src/renderer`、discussionHub 及 services 下其他目录未触碰（`core/index.js`、`lanServer` 中同时可见 M4 discussionHub agent 的并行改动，非本里程碑产出）。

---

## 1. 文件清单

| 文件 | 行数 | 职责 |
|---|---|---|
| `src/core/services/agentRuntime/index.js`（新建） | 164 | 多 Agent 并行执行内核：`runTeam(taskId, plan, cb)` 按 `[{agentId, subtaskIds}]` 分组，每 agent 一个异步执行单元**并行**推进；`listTeam(taskId, cb)` 返回各 agent 执行状态（并联主档 name/role）。**模拟执行：setTimeout 200ms 节拍、每子任务模拟 1-3 秒工作量 + 进度回调（注释标明：模拟执行，M6 后接真实 LLM/工具）**。状态机 `unitMoves{pause,resume,stop}` 表驱动；订阅 `sessionStateChanged` 实现全局紧急暂停（paused→挂起 / running→恢复 / stopped\|failed→终止，单会话语义全局生效）；全部单元 completed → 按 plan 汇总 `advanceSubtask` 推进进度 |
| `src/core/services/approvalHub/index.js`（新建） | 80 | 审批中心：`request(kind, payload, onResult, cb)` → pending（事件 `approvalRequested`）；`decide(id, approved, cb)` → approved/denied（事件 `approvalDecided`，结果回调发起方）；autoApproval 开启时 request 直接 auto-approved（事件 `approvalAutoApproved`，`source:'auto'`）；状态机 `approvalMoves{approve,deny}`，非法 409 / 缺失 404 |
| `src/core/services/artifactStore/index.js`（新建） | 33 | 产出物：任务级登记（kind: `file\|link\|report`，path/title），经 jsonStore `artifacts` 集合持久化；`list(taskId, cb)` 按任务过滤；登记事件 `artifactRegistered` |
| `src/core/index.js`（改） | 72 | 装配追加：三服务接入（store 提升为装配层共享实例）；`stateEvents` 转发表追加 7 个 M5 事件（agentStarted/Progress/Finished、approvalRequested/Decided/AutoApproved、artifactRegistered），M5-ui 经既有 coreReady 单管道即可收 |
| `src/core/lanServer/index.js`（改） | 294 | 表驱动追加 8 条路由（见 §2.2），解构三服务；既有路由全部未动 |
| `src/core/taskOrchestrator/index.js`（改） | 190 | **仅追加** `markTaskRunning(taskId, cb)`（+11 行，含注释）并导出——runTeam 启动时把任务态拉到 running 的镜像联动，见 §2.1 |
| `test/m5Acceptance.sh`（新建） | 125 | 验收链路脚本（curl 原文输出，本文件 §3 的证据来源） |
| `工作交接-M5core.md` | — | 本文件 |

**行数（铁律 ≤900，`wc -l` 原文）**：

```
$ wc -l src/main/*.js src/core/index.js src/core/eventBus/index.js src/core/jsonStore/index.js src/core/lanServer/index.js src/core/taskOrchestrator/index.js
   97 src/main/index.js
   11 src/main/ipcChannels.js
   24 src/main/preload.js
   72 src/core/index.js
   25 src/core/eventBus/index.js
   73 src/core/jsonStore/index.js
  294 src/core/lanServer/index.js
  190 src/core/taskOrchestrator/index.js
  786 total
```

**内核骨架 786 行 ≤ 900**（该计数为单一口径：含 M3 基线 651 + M4 discussionHub 并行改动〔jsonStore +7、core/index、lanServer 讨论路由 ~40〕+ 本里程碑 M5 追加〔core/index ~15、lanServer ~50、taskOrchestrator +11〕）。

**services 总行数单列**：

```
$ find src/core/services -name '*.js' | xargs wc -l
  33 src/core/services/artifactStore/index.js        ← M5
  37 src/core/services/discussionHub/directorPolicy.js  (M4)
  40 src/core/services/systemMonitor/index.js
  80 src/core/services/approvalHub/index.js          ← M5
  98 src/core/services/gitService/index.js
 102 src/core/services/fileService/index.js
 135 src/core/services/terminalHost/index.js
 164 src/core/services/agentRuntime/index.js         ← M5
 248 src/core/services/discussionHub/index.js        (M4)
 937 total
```

本里程碑三个服务合计 **277 行**；services 全目录 937 行（业务层不计内核红线）。

## 2. 关键设计决策（接手必读）

### 2.1 与 taskOrchestrator 的联动（授权范围内最小改动）

- **runTeam 启动**：取任务（缺失 404）→ 校验 plan 内 agent 在册（缺失 404）→ 主会话 `pending` 则 `startSession`（级联任务 pending→running）；否则调**新增的** `markTaskRunning`：按既有任务迁移表选边（pending→running、completed→running 重开，表外状态无边即不动）。`markTaskRunning` 是本次对 taskOrchestrator 的唯一改动。
- **全部 agent 完成**：agentRuntime 调既有 `advanceSubtask` 逐条推进 → `subtaskAdvanced`/`taskUpdated` 事件 → 5/5 时任务按状态机转 `completed`。重复 runTeam 撞上已完成子任务时状态机抛 409，按表语义跳过该条（已实测不崩溃，见 §3.10）。
- **紧急暂停**：不新增路由——agentRuntime 订阅 `sessionStateChanged`（事件总线既有的编排层出口），`paused`→挂起全部执行单元、`running`→恢复、`stopped/failed`→终止。遵守 PM 拍板的单会话语义：暂停即全局，不区分触发会话。
- 任务态在 session stop 后**不**回退（沿用 M2 规则：会话终态不级联任务），故验收第二轮结束后任务为 `running 5/5`，属预期组合。

### 2.2 路由（表驱动追加，既有 40+ 条未动）

| 方法 | 路由 | 说明 |
|---|---|---|
| POST | `/api/tasks/:id/runTeam` | body `{plan}`，**202 立即返回**执行摘要；plan 空/缺失 400 |
| GET | `/api/tasks/:id/agents` | 各 agent 执行状态 `{taskId, state, agents[]}`；显式 `path:` 声明 + 任务缺失 404（`:id` 落到实体校验，与 `GET /api/tasks/:id` 同语义） |
| GET | `/api/approvals?status=` | pending/approved/denied 过滤，缺省全量 |
| POST | `/api/approvals` | body `{kind, payload}` 发起审批 |
| POST | `/api/approvals/:id/decide` | body `{approved}` 布尔，false 合法（手写路由避开真值校验） |
| GET/POST | `/api/approvals/auto` | 开关：GET 回 `{enabled}`，POST body `{enabled}`（布尔，手写路由） |
| GET | `/api/artifacts?taskId=` | 产出物列表 |
| POST | `/api/artifacts` | body `{taskId, kind, path?, title?}` 登记 |

- `/api/agents` 保持原样；**未新增 team 角色字段**——`agent.role` 本就是自由文本，coder/reviewer/tester 直接走既有 `POST /api/agents`（验收用 coder×2 + tester×1 即证）。
- 事件共 11 个进 core→renderer 转发表（M2 的 4 个 + M4 的 5 个 + M5 的 7 个中有重叠计数以文件为准），仍走 coreReady 单管道（M0 限制未解除）。

### 2.3 服务内部

- 执行单元 = `{team, taskId, agentId, subtaskIds, status, total, remaining, progress, timer}`；`agentStarted/agentProgress/agentFinished` 统一 payload：`{taskId, agentId, subtaskIds, status, progress}`（规格必带字段齐）。
- 团队状态由单元派生：有 paused→`paused`、有 running→`running`、全终态用收口写入的 `finished/stopped`；`listTeam` 只回该任务**最近一次** runTeam。
- 审批与发起方回调按 id 存在独立回调表，不进实体、不落盘；审批仅内存态（规格未要求持久化，见遗留 1）。
- 产出物走 jsonStore `artifacts` 集合（M4 已给 jsonStore 加惰性建仓，正好复用），原子落盘。

## 3. 验收证据（真实执行，原文照贴）

脚本：`bash test/m5Acceptance.sh`（输出曾被 `tee | head -100` 截断，步骤 12 手动补跑，原文一并收录）。请求体全 ASCII（Git Bash 直传中文给 curl 会乱码，M2 已记录的环境问题）。

### 3.1 建任务 + 5 子任务 + 3 agent + runTeam（202）

```
=== 1. POST /api/tasks 建任务
{"id":"task-mxx0p1rf-0","title":"M5 team acceptance","status":"pending",...,"progress":{"completed":0,"total":0}}
taskId=task-mxx0p1rf-0
sessionId=session-mxx0p1rf-1
=== 2. POST /api/subtasks ×5
{"id":"subtask-mxx0p3bp-2","sessionId":"session-mxx0p1rf-1","title":"subtask 1","status":"pending",...}
...（subtask 2~5 同构，order 1~5）
=== 3. POST /api/agents ×3
{"id":"agent-mxx0p81p-7","name":"frontend-1","role":"coder","status":"idle","avatar":""}
{"id":"agent-mxx0p953-8","name":"backend-1","role":"coder","status":"idle","avatar":""}
{"id":"agent-mxx0pa3e-9","name":"tester-1","role":"tester","status":"idle","avatar":""}

=== 4. POST /api/tasks/:id/runTeam（202 立即返回）
HTTP/1.1 202 Accepted
Content-Type: application/json
...
{"taskId":"task-mxx0p1rf-0","state":"running","agents":[{"taskId":"task-mxx0p1rf-0","agentId":"agent-mxx0p81p-7","subtaskIds":["subtask-mxx0p3bp-2","subtask-mxx0p490-3"],"status":"running","progress":0},{"taskId":"task-mxx0p1rf-0","agentId":"agent-mxx0p953-8","subtaskIds":["subtask-mxx0p559-4","subtask-mxx0p5zx-5"],"status":"running","progress":0},{"taskId":"task-mxx0p1rf-0","agentId":"agent-mxx0pa3e-9","subtaskIds":["subtask-mxx0p6xs-6"],"status":"running","progress":0}]}
```

plan 分组：frontend-1 ← [子任务1,2]、backend-1 ← [子任务3,4]、tester-1 ← [子任务5]。

### 3.2 并行证明：同一快照至少两个 agent 同时 running

```
=== 5. 轮询 GET /api/tasks/:id/agents
{"taskId":"task-mxx0p1rf-0","state":"running","agents":[
  {...,"agentId":"agent-mxx0p81p-7","status":"running","progress":13,"name":"frontend-1","role":"coder"},
  {...,"agentId":"agent-mxx0p953-8","status":"running","progress":9,"name":"backend-1","role":"coder"},
  {...,"agentId":"agent-mxx0pa3e-9","status":"running","progress":14,"name":"tester-1","role":"tester"}]}
{"...progress":40 / 27 / 42 均 running...}
{"...progress":67 / 45 / 70 均 running...}
```

三轮快照均为 **3 个 agent 同时 running**（进度各自独立推进，速率不同），远超“至少两个”要求。

### 3.3 全部完成 → 进度推进、任务状态正确

```
=== 6. 等待全部完成
{"taskId":"task-mxx0p1rf-0","state":"finished","agents":[
  {...,"agentId":"agent-mxx0p81p-7","status":"completed","progress":100,...},
  {...,"agentId":"agent-mxx0p953-8","status":"completed","progress":100,...},
  {...,"agentId":"agent-mxx0pa3e-9","status":"completed","progress":100,...}]}
{"id":"task-mxx0p1rf-0","title":"M5 team acceptance","status":"completed",...,"progress":{"completed":5,"total":5}}
```

收口事件序（`/api/events`，原文）：最后一个 `agentFinished`（1797841996446）后 **8ms** 内连发 5 条推进——

```
1797841994824 agentFinished agent-mxx0pa3e-9 status=completed progress=100
1797841995027 agentFinished agent-mxx0p81p-7 status=completed progress=100
1797841996446 agentFinished agent-mxx0p953-8 status=completed progress=100
1797841996454 subtaskAdvanced subtask 1 completed
1797841996470 subtaskAdvanced subtask 2 completed
1797841996486 subtaskAdvanced subtask 3 completed
1797841996505 subtaskAdvanced subtask 4 completed
1797841996521 subtaskAdvanced subtask 5 completed
```

### 3.4 中途 pause（执行挂起、状态不变）→ resume → stop 终止

第二轮 runTeam 后：

```
=== 7. pause
{"id":"session-mxx0p1rf-1","taskId":"task-mxx0p1rf-0","status":"paused",...}
{"taskId":"task-mxx0p1rf-0","state":"paused","agents":[
  {...,"status":"paused","progress":38,"name":"frontend-1"},
  {...,"status":"paused","progress":20,"name":"backend-1"},
  {...,"status":"paused","progress":58,"name":"tester-1"}]}
{"id":"task-mxx0p1rf-0",...,"status":"running",...,"progress":{"completed":5,"total":5}}   ← 任务状态不变

--- 挂起 1.5 秒后再查（progress 冻结不变）
{"taskId":"task-mxx0p1rf-0","state":"paused","agents":[
  {...,"status":"paused","progress":38}, {...,"status":"paused","progress":20}, {...,"status":"paused","progress":58}]}
                                                          ← 38/20/58 与挂起前逐字相同

=== resume
{"id":"session-mxx0p1rf-1",...,"status":"running",...}
{"taskId":"task-mxx0p1rf-0","state":"running","agents":[
  {...,"status":"running","progress":76,...}, {...,"status":"running","progress":41,...},
  {...,"status":"completed","progress":100,...}]}           ← 恢复后续跑

=== stop
{"id":"session-mxx0p1rf-1",...,"status":"stopped",...}
{"taskId":"task-mxx0p1rf-0","state":"stopped","agents":[
  {...,"status":"stopped","progress":91,...}, {...,"status":"stopped","progress":49,...},
  {...,"status":"completed","progress":100,...}]}           ← 终止，未收口不推进
```

事件侧同证（挂起窗口 1797841999901→1797842003383 内无任何 agentProgress）：

```
1797841999872 agentProgress ... status=running progress=38 / 20 / 58
1797841999901 agentProgress ... status=paused  progress=38 / 20 / 58
（挂起 3.48 秒零事件）
1797842003383 agentProgress ... status=running progress=38 / 20 / 58   ← 恢复后续跑
1797842004209 agentFinished agent-mxx0pa3e-9 status=completed progress=100
1797842004939 agentFinished agent-mxx0p81p-7 status=stopped progress=91
1797842004939 agentFinished agent-mxx0p953-8 status=stopped progress=49
```

### 3.5 /api/events 环形缓冲：agentStarted×3 交错（并行证据）

```
$ curl -s "http://127.0.0.1:7788/api/events?limit=300"
1797841991739 agentStarted agent-mxx0p81p-7 status=running progress=0
1797841991739 agentStarted agent-mxx0p953-8 status=running progress=0
1797841991739 agentStarted agent-mxx0pa3e-9 status=running progress=0
1797841991953 agentProgress agent-mxx0p81p-7 status=running progress=7
1797841991953 agentProgress agent-mxx0p953-8 status=running progress=4
1797841991953 agentProgress agent-mxx0pa3e-9 status=running progress=7
1797841992159 agentProgress ... progress=13 / 9 / 14
1797841992361 agentProgress ... progress=20 / 13 / 21
（此后每个节拍三条 progress 交错，三个 agent 同节拍并行推进）
```

三个 `agentStarted` 同毫秒连发（并行启动），随后各 agent 的 progress 在同一时间戳上**交错出现**——环形缓冲内的并行铁证。第二轮另有 `agentStarted×3`（1797841998843）同构。

### 3.6 审批链路：request → pending → decide → approved

```
=== 8. POST /api/approvals
{"id":"approval-mxx0plxw-0","kind":"fileWrite","payload":{"path":"src/new.js"},"ts":1797842005844,"status":"pending","source":"user"}
=== GET /api/approvals?status=pending
[{"id":"approval-mxx0plxw-0",...,"status":"pending","source":"user"}]
=== POST /api/approvals/approval-mxx0plxw-0/decide {"approved":true}
{"id":"approval-mxx0plxw-0",...,"status":"approved","source":"user","decidedAt":1797842007604}
=== GET /api/approvals?status=approved
[{"id":"approval-mxx0plxw-0",...,"status":"approved","source":"user","decidedAt":1797842007604}]
```

### 3.7 autoApproval 开启 → request 直接 auto-approved

```
=== 9. POST /api/approvals/auto {"enabled":true}
{"enabled":true}
=== POST /api/approvals {"kind":"link","payload":{"url":"http://example.com"}}
{"id":"approval-mxx0pp2k-1","kind":"link","payload":{"url":"http://example.com"},"ts":1797842009900,"status":"approved","source":"auto"}
=== 关闭回读
{"enabled":false}
{"enabled":false}
```

`source:"auto"` 与人工 `source:"user"` 可区分；事件 `approvalAutoApproved` 已进环形缓冲。

### 3.8 产出物登记 + 列表

```
=== 10. POST /api/artifacts ×2 + GET ?taskId=
{"id":"artifact-mxx0pq60-0","taskId":"task-mxx0p1rf-0","kind":"file","path":"src/core/services/agentRuntime/index.js","ts":1797842011320}
{"id":"artifact-mxx0pqis-1","taskId":"task-mxx0p1rf-0","kind":"report","title":"M5 acceptance report","ts":1797842011780}
[{"id":"artifact-mxx0pq60-0",...,"kind":"file","path":"src/core/services/agentRuntime/index.js",...},
 {"id":"artifact-mxx0pqis-1",...,"kind":"report","title":"M5 acceptance report",...}]
```

### 3.9 错误路径与状态码（手动补跑）

```
$ curl -s -o /dev/null -w "%{http_code}" ...
emptyPlan=400 noApproval=404 redecide=409 noTask=404 noAgent=404

{"error":"缺少字段: plan（[{agentId, subtaskIds}] 非空数组）"}     ← 400
{"error":"approval 不存在: no-such"}                              ← 404
{"error":"approved 状态不能执行 approve"}                          ← 409（重复裁决被状态机拒绝）
{"error":"task 不存在: task-not-exist"}                            ← 404
{"error":"agent 不存在: agent-not-exist"}                          ← 404（plan 引用未在册 agent）
```

### 3.10 `:id` 取参加固取证（针对评审反馈“The route has no :id parameter”）

> 说明：该报错字符串在本仓库（源码/文档/测试）全量检索**不存在**，无法定位其产生方；两条路由的行为取证如下——`:id` 均真实完成参数替换与实体校验：

```
GET /api/tasks/task-mxx0p1rf-0/agents -> 200        ← 真实任务取参成功
GET /api/tasks/task-bogus/agents      -> 404 {"error":"task 不存在: task-bogus"}   ← :id 落到实体校验
POST /api/tasks/task-bogus/runTeam    -> 404 {"error":"task 不存在: task-bogus"}
POST /api/tasks/task-mxx0p1rf-0/runTeam -> 202
{"taskId":"task-mxx0p1rf-0","state":"running","agents":[...]}      ← 202 回显的就是 :id 替换后的任务
```

同步做的加固：`GET /api/tasks/:id/agents` 从 `get()` 简写改为**显式 `path:` 对象声明**（与 `GET /api/tasks/:id` 同风格），并在 `listTeam` 入口加 `getTask` 存在性校验（缺失 404，`:id` 不再对未知任务回 idle 空态）。`POST /api/tasks/:id/runTeam` 原本即显式 `path:` + `params.id` 取参，未改。

### 3.11 持久化（重启 core 后任务/产出物仍在）

停掉 core（7788 释放）→ 重新 `node src/core/index.js` →：

```
$ curl -s http://127.0.0.1:7788/api/tasks
task-mxww7yw2-0 演示任务：本地调试环境巡检 running {"completed":1,"total":2}
task-mxww9527-4 验收任务：局域网调试 running {"completed":3,"total":5}
task-mxwwckvn-0 转发验证任务 pending {"completed":0,"total":0}
task-mxwxqwdw-0 （并行 agent 的任务） pending {"completed":0,"total":0}
task-mxwxsg7k-2 联调任务A running {"completed":3,"total":5}
task-mxx0p1rf-0 M5 team acceptance running {"completed":5,"total":5}    ← 本里程碑验收任务，进度仍在

$ curl -s "http://127.0.0.1:7788/api/artifacts?taskId=task-mxx0p1rf-0"
[{"id":"artifact-mxx0pq60-0",...,"kind":"file","path":"src/core/services/agentRuntime/index.js",...},
 {"id":"artifact-mxx0pqis-1",...,"kind":"report","title":"M5 acceptance report",...}]   ← 产出物仍在

$ curl -s "http://127.0.0.1:7788/api/approvals"
[]     ← 审批为内存态，重启清空（文档化预期，见遗留 1）
```

三条结论：① 任务/进度/产出物经 jsonStore 原子落盘，重启全在；② 种子未重复灌入（`meta.seeded` 生效）；③ 审批列表清空符合内存态设计。

重启后还顺带实测了**重复 runTeam 的 409 跳过路径**：对已完成子任务再次 runTeam，单元跑完后 `advanceSubtask` 抛 409 被按表语义跳过，`GET /api/ping` 正常、进程未崩，团队状态正常收口 `finished`。

### 3.12 进程清场

```
$ （StopCommand 停掉本里程碑起的两个 core 后台任务）
$ curl -s -m 2 http://127.0.0.1:7788/api/ping
7788 已释放（无 core 残留）
$ curl -s -m 2 http://127.0.0.1:7890/api/ping
{"ok":true,"lan":"http://192.168.0.103:7890"}     ← 并行 agent 的 core 实例，非本次进程，未动
```

本里程碑只起过 2 个 core 进程（均落 7788），已全部停止；未起 electron；node 残留进程均为并行 agent 所有，未触碰。日志留存 `m5-core-run.log`、`m5-core-run2.log`、`m5-acceptance.log`（均已 gitignore）。

## 4. 遗留项 / 下一步

1. **审批与 autoApproval 开关仅内存态**：重启清空（规格只要求任务/产出物持久化）。若 M5-ui 需跨重启保留，改为 jsonStore meta 键即可（approvalHub 注入 store，~3 行）。
2. **agent 主档 `status` 恒为 idle**：执行态以 `GET /api/tasks/:id/agents` 为准；若团队 TAB 要主档同色，需 orchestrator 开 `updateAgent`（超出本次“task.status 镜像联动”授权）。
3. **任务终态组合**：runTeam 会把 completed 任务重开为 running（`markTaskRunning` 按规格“若非 running 即拉起”），session stop 按 M2 规则不级联任务——验收结束态 `running 5/5` 是两条既有规则的交集；若产品要求 stop 后任务回 `stopped`，需在 orchestrator 补级联（同 M2 遗留 3）。
4. **重复 runTeam 语义**：已完成子任务推进时 409 跳过（已实测不崩）；若要“重跑即重置子任务”，需产品拍板状态机新迁移边。
5. **模拟执行内核可替换**：`startUnit/scheduleUnit` 内是 setTimeout 节拍（200ms，每子任务 1-3 秒）；M6 接真实 LLM/工具只换这两个函数，事件契约（agentStarted/Progress/Finished + payload 字段）与状态机不变。
6. **core→renderer 单管道未解耦**：M5 的 7 个事件仍封在 `coreReady` 通道下发（沿用 M2 遗留 1 的口径），M5-ui 按 `payload.event` 分发即可；建议 M6 前在 `src/main/ipcChannels.js` 开通用 `coreEvent` 键（改点仅 core/index.js 转发处一行）。
7. Git Bash 直传中文给 curl 仍乱码（环境问题，非产品缺陷）；验收请求体全 ASCII。
8. 本里程碑零新增依赖；未触碰 `src/main`、`src/renderer`、discussionHub 及 services 下其他目录。
