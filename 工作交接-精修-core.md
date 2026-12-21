# 工作交接 · 第 6 轮精修（CORE：后端服务与 API）

> 依据：`精修接口契约.md` §2（CORE 契约全文）；复刻技术方案 §9（用户需求）与 §4（工程铁律）。
> 本轮零新增依赖；仅改动 CORE 拥有文件；`src/main`、`src/renderer`、`test/*`、`docs/*` 未动。
> 验收脚本与原始输出保存在临时目录 `C:/Users/cr180/AppData/Local/Temp/solo-core-eval/`（evidence.sh / evidence-out.txt / unitTest.js），下文原文照贴。

## 1. 文件清单

### 修改（7）
| 文件 | 变更 |
|---|---|
| `src/core/jsonStore/index.js` | `SOLO_DATA_DIR` 环境变量覆盖数据目录（缺省仍是 `solo-studio/data`） |
| `src/core/services/fileService/index.js` | `createFileService({ eventBus })`；`project.json` 走 `SOLO_DATA_DIR`；`write(..., options.source)` 写快照（每 path 最近 50 条，独立 `snapshots.json` 原子写）；新增 `timeline` / `snapshot` / `raw`（媒体 Content-Type 表）；广播 `fileSnapshotRecorded` |
| `src/core/services/discussionHub/directorPolicy.js` | 优先级：开会关键词 → 遇难题关键词 → 原需求关键词；会议回复 `收到，召集会议讨论：<主题>` / `遇到难题，召集会议讨论突破：<主题>`，`kind:'meeting'`，默认 roles `['产品总监','架构师','UI 设计师','测试工程师']`；原需求回复保留 `【理解确认】`/`【子会议分配】`、`kind:'submeeting'` |
| `src/core/services/discussionHub/index.js` | submeeting 增 `kind`；会议模拟节拍（~800ms，按 roles 顺序发言 → 产品总监收敛结论 → `ended`）；新增 `pause` / `resume`；`speak` 允许 `paused`、`ended` 409，并广播 `submeetingUpdated`；`conclude` 允许 `open`/`paused` 并停表；普通 submeeting 的 convene/speak/conclude 也广播 `submeetingUpdated`；`insertMessage` 保存 `meta`；新增 `logAgentStep` |
| `src/core/services/agentRuntime/index.js` | 每个执行单元按进度产出 5 步（think/search/edit/command/verify），开始 `running` / 完成 `done` 各广播一次 `agentStep`；pause/stop 不再推进；completed 时最终步 `done` |
| `src/core/index.js` | 装配 `outlineService`；`createFileService({ eventBus })`；订阅 `agentStep`（`done` → `discussionHub.logAgentStep`）；`stateEvents` 追加 `submeetingUpdated`、`agentStep`、`fileSnapshotRecorded` |
| `src/core/lanServer/index.js` | `respond` 支持 `result.raw = { contentType, buffer }`；新增 `rawGet`；新路由：`GET /api/file/outline`、`/api/file/timeline`、`/api/file/snapshot/:id`、`/api/file/raw`、`POST /api/submeetings/:id/pause`、`/resume`；`POST /api/file` 透传 `source` |

### 新增（outlineService，11 个文件，均为自研零依赖词法级解析器，单文件 ≤ ~200 行）
| 文件 | 行数 | 职责 |
|---|---|---|
| `src/core/services/outlineService/index.js` | 48 | 服务入口 `createOutlineService().outline(path, cb)`：扩展名分派、404/400 翻译、不支持类型 `items: []` |
| `src/core/services/outlineService/jsLexer.js` | 149 | JS/TS 词法扫描：注释/引号字符串/模板字符串（含 `${}` 嵌套）/正则/多字符运算符，带 line/col/offset |
| `src/core/services/outlineService/jsTokens.js` | 182 | token 工具：doc 注释提取、括号配对、泛型跳过、签名/类型片段读取、初始化表达式（箭头/函数表达式）分类 |
| `src/core/services/outlineService/jsParser.js` | 201 | JS/TS 顶层声明：function/class/interface/type/enum/export 前缀；支持 IIFE 包装体下钻（renderer 脚本可出大纲） |
| `src/core/services/outlineService/jsMembers.js` | 174 | 类/接口成员（method/property，含修饰词、装饰器、get/set、箭头字段）与枚举成员 |
| `src/core/services/outlineService/jsVariables.js` | 97 | const/let/var：多声明项切分、箭头/函数表达式识别、无分号 ASI 边界 |
| `src/core/services/outlineService/jsonParser.js` | 65 | JSON 对象键（容器栈判定「对象内期待键 + 冒号」） |
| `src/core/services/outlineService/cssParser.js` | 89 | CSS 选择器（跳过注释/字符串；`@` 规则仅作容器；`endLine` 闭合括号行） |
| `src/core/services/outlineService/htmlParser.js` | 91 | HTML id 属性（跳过注释、引号内文本、script/style 内容；detail=标签名） |
| `src/core/services/outlineService/mdParser.js` | 35 | Markdown ATX 标题（跳过 ``` / ~~~ 围栏代码块） |
| `src/core/services/outlineService/pyParser.js` | 162 | Python def/class/method（注释/三引号词法、缩进归属、参数与返回注解、docstring） |

## 2. 关键设计说明（接手必读）

- **数据目录隔离**：`jsonStore` 与 `fileService` 都读 `process.env.SOLO_DATA_DIR`（缺省 `solo-studio/data`）；快照存 `SOLO_DATA_DIR/snapshots.json`（独立文件，临时文件 + rename 原子写），不写 `store.json`。`fork` 默认继承环境变量，main 无需改。
- **快照**：`write(file, content, cb, options = {})` 写盘成功后记录 `{ id, path, ts, source, size, content }`；同 path 仅保留最近 50 条；成功后 `eventBus.publish('fileSnapshotRecorded', { path, snapshot: { id, ts, source, size } })`；返回结构仍为 `{ path, bytes }`。`timeline` 按 ts 倒序（同 ts 用写入顺序倒序），`preview` 为内容前 80 字符；`snapshot(id)` 缺失 404。
- **raw**：`fileService.raw` 仅按扩展名表给 Content-Type（未登记回退 `application/octet-stream`）；`lanServer.respond` 见 `result.raw` 时 `writeHead(200, { 'Content-Type', 'Content-Length', ...cors })` + `end(buffer)`，缺失/出错仍是 JSON 404。
- **会议状态机**：`status: open|paused|ended`；模拟定时器在 `discussionHub` 内存 Map（`submeetingId → { id, index, timer }`）。`pause` 清定时器保留 `index` 与已发言；`resume` 置 open 并重新 arm；`conclude`（open/paused 均可）清定时器并写 `conclusion`、`ended`，广播 `submeetingUpdated` + `submeetingConcluded`。全部角色发言完毕后追加产品总监 `role:'director'` 收敛发言（`会议结论：…`）并结束。`speak` 允许 open/paused、ended 409；`pause` 非 open 409、`resume` 非 paused 409。`listSubmeetings` 去掉 transcript（含 kind/status/conclusion/roles）；`getSubmeeting` 全量；旧数据无 kind 时读取补 `'submeeting'`。
- **agent 步骤**：`progress` 每跨 20% 边界：当前步 `done` + 下一步 `running`；完成 tick 传 `advanceSteps(unit, 100)` 保证最终步 `done`（即使 progress 因空子任务为 NaN）。事件 payload 即步骤对象 `{ id, taskId, agentId, title, kind, detail, status, ts }`（每次发布刷新 ts）。`core/index.js` 仅对 `status === 'done'` 调 `discussionHub.logAgentStep` 落默认讨论消息（`speaker:'core'`、`meta:{ stepKind, agentId, taskId, status:'done' }`），消息照常走 `messageSent`。
- **既有行为保持**：`speak(submeetingId, input, cb)` 签名/返回未变；`runTeam` 响应结构未变；`fileService.write` 返回未变；`directorPolicy` 原需求类回复仍含 `【理解确认】`/`【子会议分配】`（m4Probe 断言）；`lanServer` 既有路由逐条保留。
- **内核红线**：`src/core/index.js` 78 行、`lanServer` 311 行（其余内核文件未动），合计 **844 ≤ 900**（余 56 行）。

## 3. 验收证据（真实执行，原文照贴）

环境：`SOLO_DATA_DIR=C:/Users/cr180/AppData/Local/Temp/solo-core-eval2 node src/core/index.js`（独立进程，非 Electron），`B=http://127.0.0.1:<port>`。以下为 `evidence.sh` 输出原文。

```text
[core] pid=862 port=7788 data=C:/Users/cr180/AppData/Local/Temp/solo-core-eval2
[core] coreReady lan=http://192.168.0.103:7788 pid=32580
[core] lanServer 监听 http://0.0.0.0:7788 → http://192.168.0.103:7788
DEFAULT_DISCUSSION=discussion-mxxhr23p-0

########## 1. 大纲 GET /api/file/outline
$ curl -s -G "$B/api/file/outline" --data-urlencode "path=D:/JOB/KsaIDE2/solo-studio/src/core/services/discussionHub/directorPolicy.js"
{"path":"d:/JOB/KsaIDE2/solo-studio/src/core/services/discussionHub/directorPolicy.js","items":[{"name":"needKeywords","kind":"const","line":6,"column":1,"endLine":6,"detail":"= ['需求', '希望', '想要', '要做', '开发', '实现', '功能', '优化', '…","doc":"需求类消息关键词：命中才触发总监响应，闲聊不骚扰用户（\"不要任何小事都来骚扰用户\"）"},{"name":"meetingKeywords","kind":"const","line":9,"column":1,"endLine":9,"detail":"= ['开会', '会议室', '开个会', '开个讨论会', '会议', '碰一下', '对齐一下']","doc":"会议关键词：用户直接要求开会/讨论；meeting 大小写不敏感单独判断"},{"name":"problemKeywords","kind":"const","line":12,"column":1,"endLine":12,"detail":"= ['卡住', '难题', '解决不了', '无法推进', '遇到问题', '无法突破', '推进不下…","doc":"遇难题关键词：产品总监遇到卡点无法突破时召集会议讨论"},{"name":"meetingRoles","kind":"const","line":15,"column":1,"endLine":15,"detail":"= ['产品总监', '架构师', 'UI 设计师', '测试工程师']","doc":"会议默认参与角色（按发言顺序）"},{"name":"rolePlans","kind":"const","line":18,"column":1,"endLine":22,"detail":"= [ { match: ['界面', 'UI', 'ui', '视觉', '样式', '布局', '设…","doc":"角色分配表：按消息主题匹配参与角色，表外组合走默认拆解席位"},{"name":"defaultPlan","kind":"const","line":23,"column":1,"endLine":23,"detail":"= { topic: '需求拆解', roles: ['产品总监', '架构师', '开发工程师'] }","doc":""},{"name":"brief","kind":"function","line":26,"column":1,"endLine":26,"detail":"(content)","doc":"主题摘要：长消息截断到 40 字（总监回复与会议标题共用）"},{"name":"directorPolicy","kind":"function","line":28,"column":1,"endLine":66,"detail":"(message)","doc":""}]}
$ curl -s -G "$B/api/file/outline" --data-urlencode "path=D:/JOB/KsaIDE2/solo-studio/nope.js"  # 缺失 → 404
{"error":"ENOENT: no such file or directory, open 'd:\\JOB\\KsaIDE2\\solo-studio\\nope.js'"} HTTP 404
$ curl -s -G "$B/api/file/outline" --data-urlencode "path=D:/JOB/KsaIDE2/solo-studio/build/icons/icon-128.png"  # 不支持类型 → items []
{"path":"d:/JOB/KsaIDE2/solo-studio/build/icons/icon-128.png","items":[]}
--- 多语言样本（json/css/html/md/py/ts，临时文件）
a.ts: [{"name":"UserView","kind":"interface","line":2,"column":1,"endLine":6,"detail":"","doc":"用户视图"},{"name":"id","kind":"property","line":3,"column":3,"endLine":3,"detail":"number","doc":""},{"name":"greet","kind":"method","line":5,"column":3,"endLine":5,"detail":"(msg: string) => void","doc":"问候"},{"name":"Handler","kind":"type","line":7,"column":1,"endLine":7,"detail":"(req: Request) => Promise<void>","doc":""},{"name":"Level","kind":"enum","line":8,"column":1,"endLine":8,"detail":"","doc":""},{"name":"Low","kind":"property","line":8,"column":21,"endLine":8,"detail":"= 1","doc":""},{"name":"High","kind":"property","line":8,"column":30,"endLine":8,"detail":"= 2","doc":""},{"name":"createSendBox","kind":"function","line":10,"column":1,"endLine":12,"detail":"(opts: Options) => object","doc":"创建发送框"},{"name":"SessionManager","kind":"class","line":13,"column":1,"endLine":16,"detail":"","doc":""},{"name":"create","kind":"method","line":15,"column":3,"endLine":15,"detail":"(name: string) => void","doc":"新建会话"}]
a.py: [{"name":"Greeter","kind":"class","line":1,"column":1,"endLine":5,"detail":"(Base)","doc":"问候器"},{"name":"hello","kind":"method","line":3,"column":5,"endLine":5,"detail":"(self, name: str) -> str","doc":"打招呼"},{"name":"top","kind":"function","line":7,"column":1,"endLine":8,"detail":"(a, b=1)","doc":""}]
a.html: [{"name":"logo","kind":"id","line":3,"column":3,"detail":"img","doc":""},{"name":"main","kind":"id","line":4,"column":3,"detail":"section","doc":""},{"name":"t","kind":"id","line":4,"column":22,"detail":"span","doc":""}]
a.css: [{"name":":root","kind":"selector","line":2,"column":1,"endLine":2,"detail":"","doc":""},{"name":".btn, .btn--primary","kind":"selector","line":3,"column":1,"endLine":5,"detail":"","doc":""},{"name":".item:hover","kind":"selector","line":7,"column":3,"endLine":7,"detail":"","doc":""}]
a.json: [{"name":"name","kind":"key","line":1,"column":2,"detail":"","doc":""},{"name":"nested","kind":"key","line":1,"column":18,"detail":"","doc":""},{"name":"port","kind":"key","line":1,"column":29,"detail":"","doc":""},{"name":"items","kind":"key","line":1,"column":43,"detail":"","doc":""}]
a.md: [{"name":"标题一","kind":"heading","line":1,"column":1,"endLine":1,"detail":"","doc":""},{"name":"标题二","kind":"heading","line":6,"column":1,"endLine":6,"detail":"","doc":""}]

########## 2. 时间线 / 快照
$ curl -s -X POST "$B/api/file" -d {"path":"<tmp>/test-write.js","content":"const answer = 42;\n","source":"ai"}
{"path":"C:/Users/cr180/AppData/Local/Temp/solo-core-eval2/test-write.js","bytes":19}
$ curl -s -G "$B/api/file/timeline" --data-urlencode "path=<tmp>/test-write.js"
{"path":"C:/Users/cr180/AppData/Local/Temp/solo-core-eval2/test-write.js","items":[{"id":"snap-mxxhr5dm-0","ts":1797870631162,"source":"ai","size":19,"preview":"const answer = 42;\n"}]}
$ curl -s "$B/api/file/snapshot/snap-mxxhr5dm-0"
{"id":"snap-mxxhr5dm-0","path":"C:/Users/cr180/AppData/Local/Temp/solo-core-eval2/test-write.js","ts":1797870631162,"source":"ai","content":"const answer = 42;\n"}
$ curl -s -X POST "$B/api/file" -d {"path":"<tmp>/test-write.js","content":"const answer = 43;\nconst next = 1;\n"}  # source 缺省 user
{"path":"C:/Users/cr180/AppData/Local/Temp/solo-core-eval2/test-write.js","bytes":35}
$ curl -s -G "$B/api/file/timeline" --data-urlencode "path=<tmp>/test-write.js"  # 2 条 ts 倒序
{"path":"C:/Users/cr180/AppData/Local/Temp/solo-core-eval2/test-write.js","items":[{"id":"snap-mxxhr78s-1","ts":1797870633580,"source":"user","size":35,"preview":"const answer = 43;\nconst next = 1;\n"},{"id":"snap-mxxhr5dm-0","ts":1797870631162,"source":"ai","size":19,"preview":"const answer = 42;\n"}]}
$ curl -s "$B/api/file/snapshot/snap-nope"  # 缺失 → 404
{"error":"快照不存在: snap-nope"} HTTP 404

########## 3. 媒体原始字节 GET /api/file/raw
$ curl -s -o tmp.png -G "$B/api/file/raw" --data-urlencode "path=<...>/build/icons/icon-128.png" -w "%{content_type} %{size_download}"
image/png 464
源文件字节数=464
cmp: 字节一致
$ curl -s -G "$B/api/file/raw" --data-urlencode "path=<...>/nope.png" -w "\nHTTP %{http_code} %{content_type}"
{"error":"ENOENT: no such file or directory, open 'd:\\JOB\\KsaIDE2\\solo-studio\\nope.png'"}
HTTP 404 application/json

########## 4. 会议链路：实时 / 暂停 / 插话 / 恢复 / 结束
$ curl -s -X POST "$B/api/discussions/:id/messages" --data-binary @msg-meeting.json  # 「我们开个会讨论一下下个版本的架构」
{
 "user": {
  "id": "msg-mxxhr9va-3",
  "role": "user",
  "content": "我们开个会讨论一下下个版本的架构"
 },
 "reply": {
  "id": "msg-mxxhr9vo-5",
  "role": "director",
  "speaker": "产品总监",
  "content": "收到，召集会议讨论：我们开个会讨论一下下个版本的架构"
 },
 "submeeting": {
  "id": "submeeting-mxxhr9vg-4",
  "discussionId": "discussion-mxxhr23p-0",
  "title": "会议 · 我们开个会讨论一下下个版本的架构",
  "kind": "meeting",
  "conclusion": "",
  "status": "open",
  "roles": [
   "产品总监",
   "架构师",
   "UI 设计师",
   "测试工程师"
  ],
  "agenda": "我们开个会讨论一下下个版本的架构",
  "transcript": [],
  "createdAt": 1797870636988
 }
}
MEETING_ID=submeeting-mxxhr9vg-4
$ curl -s "$B/api/submeetings/:id"  # 0.9s 后首查
{
 "status": "open",
 "count": 3,
 "transcript": [
  "agent/产品总监：先对齐目标：围绕「我们开个会讨论一下下个版本的架构」明确范围与优先级。",
  "agent/架构师：建议拆分模块边界、控制耦合，让「我们开个会讨论一下下个版本的架构」可持续演进。",
  "agent/UI 设计师：界面保持紧凑密度与一致交互，让「我们开个会讨论一下下个版本的架构」体验连贯。"
 ]
}
$ curl -s -X POST "$B/api/submeetings/:id/pause" -d {}
{
 "status": "paused",
 "count": 4,
 "last": "测试工程师"
}
$ sleep 1.6 后回查 GET /api/submeetings/:id
{
 "status": "paused",
 "count": 4
}
$ curl -s -X POST "$B/api/submeetings/:id/speak" --data-binary @msg-speak.json  # 暂停中插话
{
 "status": "paused",
 "count": 5,
 "last": {
  "id": "utter-mxxhrfy6-10",
  "role": "user",
  "speaker": "用户",
  "content": "插话：先把会话状态持久化方案定下来",
  "ts": 1797870644862
 }
}
$ curl -s -X POST "$B/api/submeetings/:id/resume" -d {}
{
 "status": "open",
 "count": 5
}
poll1: status=ended count=6 conclusion=会议结论：围绕「我们开个会讨论一下下个版本的架构」已达成共识，按各角色分工推进落地。
最终实体：
{
 "kind": "meeting",
 "status": "ended",
 "conclusion": "会议结论：围绕「我们开个会讨论一下下个版本的架构」已达成共识，按各角色分工推进落地。",
 "transcript": [
  "agent/产品总监：先对齐目标：围绕「我们开个会讨论一下下个版本的架构」明确范围与优先级。",
  "agent/架构师：建议拆分模块边界、控制耦合，让「我们开个会讨论一下下个版本的架构」可持续演进。",
  "agent/UI 设计师：界面保持紧凑密度与一致交互，让「我们开个会讨论一下下个版本的架构」体验连贯。",
  "agent/测试工程师：验收覆盖关键路径与边界场景，确保「我们开个会讨论一下下个版本的架构」质量可控。",
  "user/用户：插话：先把会话状态持久化方案定下来",
  "director/产品总监：会议结论：围绕「我们开个会讨论一下下个版本的架构」已达成共识，按各角色分工推进落地。"
 ]
}
$ curl -s -X POST "$B/api/submeetings/:id/speak"  # ended 后插话 → 409
{"error":"子会议已结束"} HTTP 409

########## 5. 难题触发 / 原需求语义 / 普通子会议
$ 发送「当前重构推进不下去了，遇到难题需要一起讨论」
{
 "reply": "遇到难题，召集会议讨论突破：当前重构推进不下去了，遇到难题需要一起讨论",
 "submeeting": {
  "id": "submeeting-mxxhrk6k-13",
  "kind": "meeting",
  "status": "open",
  "title": "难题会议 · 当前重构推进不下去了，遇到难题需要一起讨论",
  "roles": [
   "产品总监",
   "架构师",
   "UI 设计师",
   "测试工程师"
  ]
 }
}
$ curl -s -X POST "$B/api/submeetings/:id/pause" -d {}
{
 "status": "paused",
 "count": 1
}
$ curl -s -X POST "$B/api/submeetings/:id/conclude" --data-binary @msg-conclude.json  # 手动收敛（paused → ended）
{
 "status": "ended",
 "conclusion": "专家会诊结论：把卡点拆成三步逐一突破",
 "count": 1
}
$ 发送「希望优化界面交互体验的布局」（原需求关键词，m4 语义不变）
director reply:
【理解确认】希望优化界面交互体验的布局
【子会议分配】
已召集「子会议 · 视觉与交互」，参与角色：产品总监、UI 设计师、前端开发
议题：希望优化界面交互体验的布局
（M4 规则化模拟，M5 接真 agent 后由真实总监产出）
submeeting: {"id":"submeeting-mxxhrmz2-17","kind":"submeeting","title":"子会议 · 视觉与交互","status":"open","roles":["产品总监","UI 设计师","前端开发"]}
$ curl -s -X POST "$B/api/submeetings/:id/speak"
{"status":"open","count":1,"last":{"id":"utter-mxxhro9p-19","role":"agent","speaker":"UI designer","content":"layout first","ts":1797870655645}}
$ curl -s -X POST "$B/api/submeetings/:id/conclude" --data-binary @msg-subconclude.json
{"status":"ended","conclusion":"子会议结论：先做布局再补交互"}
$ curl -s "$B/api/discussions/:id/submeetings"  # 列表不含 transcript，含 kind/status/conclusion/roles
[
 {
  "id": "submeeting-mxxhr9vg-4",
  "kind": "meeting",
  "status": "ended",
  "conclusion": "会议结论：围绕「我们开个会讨论一下下个版本的架构」已达成共识，按各角色分工推进落地。",
  "roles": ["产品总监", "架构师", "UI 设计师", "测试工程师"],
  "hasTranscript": false
 },
 {
  "id": "submeeting-mxxhrk6k-13",
  "kind": "meeting",
  "status": "ended",
  "conclusion": "专家会诊结论：把卡点拆成三步逐一突破",
  "roles": ["产品总监", "架构师", "UI 设计师", "测试工程师"],
  "hasTranscript": false
 },
 {
  "id": "submeeting-mxxhrmz2-17",
  "kind": "submeeting",
  "status": "ended",
  "conclusion": "子会议结论：先做布局再补交互",
  "roles": ["产品总监", "UI 设计师", "前端开发"],
  "hasTranscript": false
 }
]
$ curl -s "$B/api/events?limit=200"  # 事件统计
{"discussionCreated":1,"taskCreated":1,"sessionStateChanged":2,"messageSent":8,"taskUpdated":4,"subtaskAdvanced":3,"lanListening":1,"fileSnapshotRecorded":2,"submeetingConvened":3,"submeetingUpdated":16,"submeetingConcluded":3}
submeetingUpdated last payload keys: id,discussionId,title,kind,conclusion,status,roles,agenda,transcript,createdAt

########## 6. 团队执行 runTeam（3 agent 并行 + agentStep 交错 + 默认讨论步骤消息）
=== 28. 建任务 + 3 子任务 + 3 Agent
{
 "taskId": "task-mxxhrqwk-4",
 "sessionId": "session-mxxhrqwk-5",
 "subtasks": ["subtask-mxxhrqxq-6", "subtask-mxxhrqyc-7", "subtask-mxxhrqyv-8"],
 "agents": ["阿构(架构师) agent-mxxhrqzb-9", "小前(前端开发) agent-mxxhrqzl-10", "阿测(测试工程师) agent-mxxhrqzy-11"]
}
=== 29. POST runTeam → HTTP 202
{"taskId":"task-mxxhrqwk-4","state":"running","agents":[{"taskId":"task-mxxhrqwk-4","agentId":"agent-mxxhrqzb-9","subtaskIds":["subtask-mxxhrqxq-6"],"status":"running","progress":0},{"taskId":"task-mxxhrqwk-4","agentId":"agent-mxxhrqzl-10","subtaskIds":["subtask-mxxhrqyc-7"],"status":"running","progress":0},{"taskId":"task-mxxhrqwk-4","agentId":"agent-mxxhrqzy-11","subtaskIds":["subtask-mxxhrqyv-8"],"status":"running","progress":0}]}
=== 30. 收口：轮询 3.4s state=finished
{"taskId":"task-mxxhrqwk-4","state":"finished","agents":[{"taskId":"task-mxxhrqwk-4","agentId":"agent-mxxhrqzb-9","subtaskIds":["subtask-mxxhrqxq-6"],"status":"completed","progress":100,"name":"阿构","role":"架构师"},{"taskId":"task-mxxhrqwk-4","agentId":"agent-mxxhrqzl-10","subtaskIds":["subtask-mxxhrqyc-7"],"status":"completed","progress":100,"name":"小前","role":"前端开发"},{"taskId":"task-mxxhrqwk-4","agentId":"agent-mxxhrqzy-11","subtaskIds":["subtask-mxxhrqyv-8"],"status":"completed","progress":100,"name":"阿测","role":"测试工程师"}]}
任务最终：status=completed progress={"completed":3,"total":3}
=== 31. /api/events 中 agentStep 事件数 = 30
交错序列（agent:kind:status）:
阿构:think:running → 小前:think:running → 阿测:think:running → 小前:think:done → 小前:search:running → 阿测:think:done → 阿测:search:running → 阿构:think:done → 阿构:search:running → 阿测:search:done → 阿测:edit:running → 小前:search:done → 小前:edit:running → 阿测:edit:done → 阿测:command:running → 阿测:command:done → 阿测:verify:running → 阿构:search:done → 阿构:edit:running → 小前:edit:done → 小前:command:running → 阿测:verify:done → 小前:command:done → 小前:verify:running → 阿构:edit:done → 阿构:command:running → 小前:verify:done → 阿构:command:done → 阿构:verify:running → 阿构:verify:done
首条 step payload: {"id":"step-mxxhrr0p-0","taskId":"task-mxxhrqwk-4","agentId":"agent-mxxhrqzb-9","title":"理解任务","kind":"think","detail":"分析「精修验收任务：团队执行」的目标与约束","status":"running","ts":1797870659209}
edit step 样本: {"id":"step-mxxhrr0q-12","taskId":"task-mxxhrqwk-4","agentId":"agent-mxxhrqzy-11","title":"编辑文件","kind":"edit","detail":"修改 src/renderer/ui/panel.js（+25 -2）","status":"done","ts":1797870660065}
前 12 条覆盖 agent 数 = 3
=== 32. 默认讨论消息流：speaker=core 且带 meta.stepKind 的步骤消息数 = 15
{"id":"msg-mxxhrrce-22","role":"agent","speaker":"core","content":"理解任务 · 分析「精修验收任务：团队执行」的目标与约束","meta":{"stepKind":"think","agentId":"agent-mxxhrqzl-10","taskId":"task-mxxhrqwk-4","status":"done"}}
{"id":"msg-mxxhrrcl-23","role":"agent","speaker":"core","content":"理解任务 · 分析「精修验收任务：团队执行」的目标与约束","meta":{"stepKind":"think","agentId":"agent-mxxhrqzy-11","taskId":"task-mxxhrqwk-4","status":"done"}}
{"id":"msg-mxxhrri2-24","role":"agent","speaker":"core","content":"理解任务 · 分析「精修验收任务：团队执行」的目标与约束","meta":{"stepKind":"think","agentId":"agent-mxxhrqzb-9","taskId":"task-mxxhrqwk-4","status":"done"}}
{"id":"msg-mxxhrrig-25","role":"agent","speaker":"core","content":"检索相关代码 · 在项目中检索相关代码，覆盖 1 个子任务","meta":{"stepKind":"search","agentId":"agent-mxxhrqzy-11","taskId":"task-mxxhrqwk-4","status":"done"}}
{"id":"msg-mxxhrro2-26","role":"agent","speaker":"core","content":"检索相关代码 · 在项目中检索相关代码，覆盖 1 个子任务","meta":{"stepKind":"search","agentId":"agent-mxxhrqzl-10","taskId":"task-mxxhrqwk-4","status":"done"}}
步骤种类覆盖 = think, search, edit, command, verify

########## 7. 内核行数 / SOLO_DATA_DIR 隔离 / 清场
   97 src/main/index.js
   11 src/main/ipcChannels.js
   24 src/main/preload.js
   78 src/core/index.js
   25 src/core/eventBus/index.js
  311 src/core/lanServer/index.js
   86 src/core/jsonStore/index.js
  212 src/core/taskOrchestrator/index.js
  844 total
--- SOLO_DATA_DIR 目录内容
project.json store.json snapshots.json test-write.js tmp.png ...（均在临时目录）
--- solo-studio/data 是否有 snapshots.json（应无）
0
--- solo-studio/data/store.json 修改时间（应为隔离前旧文件）
2026-12-21 23:31:22.983259300 +0800 d:/JOB/KsaIDE2/solo-studio/data/store.json
port 7788 已释放（无残留）
DONE
```

### 3.1 补充白盒验证（`unitTest.js`，独立进程 + 独立 `SOLO_DATA_DIR`，原文）
```text
=== A. 快照 50 条上限
timeline items = 50 | 最新 preview = "line 54" | source = user | 最旧 preview = "line 5"
被淘汰快照读取 → 404 快照不存在: snap-mxxhq07d-5
fileSnapshotRecorded 触发次数 = 56 | snapshots.json 条数 = 50
=== B. pause 期间 agentStep 不再推进
pause 后计数 = 1 → 1.3s 后 = 1 （未推进）
暂停时步骤进度： think
resume 后直至 finished：agentStep 总数 = 10 | done 事件 = 5 | 序列 = think:running,think:done,search:running,search:done,edit:running,edit:done,command:running,command:done,verify:running,verify:done
最终步：{"kind":"verify","status":"done","detail":"自检改动与任务目标一致"}
最终 detail 样本：分析「步骤联调任务」的目标与约束 | 在项目中检索相关代码，覆盖 2 个子任务
=== C. stop 后 agentStep 不再推进
stop 后计数 = 1 → 1.2s 后 = 1 （未推进）
stop 后团队 state = stopped | 任务状态 = stopped
```

### 3.2 行数核对（`wc -l`）
- 内核骨架（红线 ≤ 900）：**844**（main 3 件 132 + core 五件 712）
  - `src/main/index.js` 97、`src/main/ipcChannels.js` 11、`src/main/preload.js` 24
  - `src/core/index.js` 78、`src/core/eventBus/index.js` 25、`src/core/lanServer/index.js` 311、`src/core/jsonStore/index.js` 86、`src/core/taskOrchestrator/index.js` 212
- 业务服务（不计红线）：`outlineService/*` 1293（11 文件）、`fileService/index.js` 179、`discussionHub/index.js` 345、`discussionHub/directorPolicy.js` 68、`agentRuntime/index.js` 215

### 3.3 清场
- 独立 core 进程已退出，`netstat` 核对 7788/7890/7910 无监听；未启动 Electron；`solo-studio/data` 未写入（`store.json` 仍为 12-21 23:31 旧文件，无 `snapshots.json`）。

## 4. 遗留项 / 注意

1. **`test/m2~m5Probe.js` 未改未跑**（契约要求由验收阶段统一更新）。兼容性人工核对：`directorPolicy` 原需求回复格式未变、`speak` 签名/返回未变、`runTeam`/`listTeam`/`fileService.write` 响应结构未变、`lanServer` 旧路由未删；新增事件（`submeetingUpdated`/`agentStep`/`fileSnapshotRecorded`）与消息 `meta:null` 字段对旧探针应为加法兼容。
2. **会议定时器为进程内存态**：core 进程重启后，处于 `open` 的会议不会自动续跑（可手动 `conclude`；产品主链路中会议在数秒内结束，风险低）。若后续需要跨重启续跑，可把 `run.index` 落到 submeeting 实体。
3. **快照存储**：`snapshots.json` 保存完整内容（每 path 最近 50 条），未做压缩/大文件上限；极端大文件多次保存会增大磁盘占用。
4. **解析器边界（文档已注明）**：CSS 逗号选择器作为一个 selector 项；HTML 仅提取 `id` 属性；Markdown 仅 ATX `#` 标题（setext 标题忽略）；JS 仅顶层/导出声明与被 IIFE 包裹的顶层声明，块内（if/function 内）声明不产出；JSON 无 `endLine`（契约允许缺省）。
5. 前端 RIGHT/LEFT 需按契约消费：`GET /api/file/outline`、`/timeline`、`/snapshot/:id`、`/raw`、`POST /api/submeetings/:id/{pause,resume,speak,conclude}`；事件 `submeetingUpdated`（payload 为完整子会议实体含 transcript）、`agentStep`、`fileSnapshotRecorded` 均已在 `src/core/index.js` 的 `stateEvents` 转发。
