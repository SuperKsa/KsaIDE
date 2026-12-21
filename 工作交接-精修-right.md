# 工作交接 · 精修 RIGHT（第 6 轮右列重构）

日期：2026-12-22　范围：契约 §3 RIGHT 全部条目（含用户需求 1/2/3/6/7/8 的右列部分）
只改自己拥有的文件，未触碰 `index.html` / `ui/*` / `theme.css` / `layout.css` / `appStore.js` / `src/main` / `src/core` / 左列视图。

## 1. 文件清单（均为契约 §1 RIGHT 归属）

| 文件 | 行数 | 说明 |
|---|---:|---|
| `src/renderer/views/rightPane.js` | 148 | 右列新装配：`.right-main = [.editor-column \| .resizer--sidebar \| .right-sidebar]` + `.resizer--terminal` + `.terminal-section`；终端 TAB 在内容右侧；尺寸/侧栏 TAB/终端 TAB 渲染订阅 |
| `src/renderer/views/editorView.js` | 206 | Monaco + `.media-preview` / `.editor-empty` 三态切换（`.monaco-host` 独立宿主便于整块隐藏）；`window.soloEditor = { editor, monaco }`；大纲点击 reveal；快照还原仅 `model.setValue`（标脏不落盘）；hover provider |
| `src/renderer/views/terminalView.js` | 91 | 沿用 xterm/SSE；新增监听 `terminalHeight` 变化后 `fit` |
| `src/renderer/views/gitPanel.js` | 76 | 改造为 `.source-control-view`（分支/刷新/变更列表/差异/提交），保留 `.git-*` 类名；新增选中行高亮 |
| `src/renderer/views/explorerPanel.js` | 153 | 新建：`.sidebar-body` = `.explorer-view`（根行 + 工具栏 新建文件/新建文件夹/折叠全部/刷新 + `ui.createTree` 文件树 + 右键菜单真实动作）+ `.source-control-view`；按 `sidebarTab` 互斥显隐 |
| `src/renderer/views/resizer.js` | 35 | 新建：通用拖拽条（mousemove 实时改尺寸、min/max 限制、`resizer--active` 反馈） |
| `src/renderer/views/mediaPreview.js` | 47 | 新建：`.media-preview`（meta 文件名+类型，img/video/audio，src=`${lan}/api/file/raw?path=`） |
| `src/renderer/views/outlinePanel.js` | 71 | 新建：`.sidebar-panel[data-panel="outline"]`，头「大纲」+ 当前文件名，可折叠；`.outline-row[data-kind][data-line]` 点击 `revealLine`；空态/媒体态提示 |
| `src/renderer/views/timelinePanel.js` | 77 | 新建：`.sidebar-panel[data-panel="timeline"]`，头「时间线」+ 当前文件名；`.timeline-row[data-snapshot-id]` 时间 + 徽标（ai=「AI 修改」/ user=「用户保存」）+ 大小；点击 `previewSnapshot`；空态「还没有保存点」 |
| `src/renderer/stores/rightStore.js` | 388 | 新增 state：`sidebarTab`、`sidebarWidth`（默认 248，localStorage）、`terminalHeight`（默认 230）、`outline`、`timeline`、`previewSnapshotId`、`restoreRequest`、`revealRequest`；新增 actions：`switchSidebarTab`、`resizeSidebar(180~520)`、`resizeTerminal(120~窗口60%)`、`refreshOutline`、`refreshTimeline`、`previewSnapshot`、`revealLine`、`bindCoreEvents`；保留 `closeActiveFile()`（可关到 0）与 `closeActiveTerminal()`；`mediaKind(path)` 导出给视图 |
| `src/renderer/styles/right.css` | 475 | 全部重写：font-size 均 ≥12px；新布局/侧栏/SCM/大纲/时间线/拖拽条/媒体预览/终端右侧 TAB 样式，暗色紧凑贴 Trae 截图 |
| `test/tmp-rightProbe.js` | 330 | 临时白盒探针（验收阶段可删/转正），自身用 `SOLO_DATA_DIR` 临时目录隔离 core 数据，结束清理临时文件与数据目录 |
| `docs/screenshots/refine-right-*.png` | — | 5 张验收截图（见 §3） |

## 2. 新布局与关键 class

```
.pane-right (flex column)
├─ .right-main (flex row, flex:1)
│  ├─ .editor-column
│  │   ├─ .file-tabbar > .file-tabs（打开文件 TAB 行，已移除 git 图标按钮）
│  │   └─ .editor-host（三态：.monaco-host>Monaco / .media-preview / .editor-empty，用 .editor-host--media / --empty 切换）
│  ├─ .resizer.resizer--sidebar（4px 竖条，hover/拖动变绿；改 .right-sidebar 宽）
│  └─ .right-sidebar（默认 248px，内联 style 由 store.sidebarWidth 驱动）
│      ├─ .sidebar-tabs > .sidebar-tab[data-sidebar-tab="explorer"|"scm"]（激活态底部绿线）
│      ├─ .sidebar-body
│      │   ├─ .explorer-view（.explorer-root 根行+工具 / .explorer-tree-host 文件树）
│      │   └─ .source-control-view（gitPanel 内容）
│      └─ .sidebar-lower（高 46%，两面板平分；折叠后让位）
│          ├─ .sidebar-panel[data-panel="outline"] > .sidebar-panel-head + .sidebar-panel-body > .outline-row[data-kind][data-line]
│          └─ .sidebar-panel[data-panel="timeline"] > .sidebar-panel-head + .sidebar-panel-body > .timeline-row[data-snapshot-id]
├─ .resizer.resizer--terminal（4px 横条；改 .terminal-section 高）
└─ .terminal-section（默认 230px）
   ├─ .terminal-title（终端 / windows·CPU·内存）
   └─ .terminal-body
       ├─ .terminal-content（xterm）
       └─ .terminal-tabs（右侧垂直：.vtab/.vtab-close/.vtab-add）
```

其他行为要点：
- 侧栏 TAB 存 `rightStore.sidebarTab`；`gitOpen`/`toggleGit` 已移除；git 图标按钮已移除。
- 大纲/时间线刷新时机：`openFile`/`switchFile`/`closeFile`/`closeActiveFile`/`renameFile`/`saveFile` 成功后；另 `rightStore.bindCoreEvents()` 在 `setLan` 后只注册一次 `soloBridge.onCoreEvent`，收到 `fileSnapshotRecorded` 且 `data.path === activeFileId` 刷新 timeline。
- `previewSnapshot(id)` → `GET /api/file/snapshot/:id` → `restoreRequest{path,content,ts}` → editorView `model.setValue`，**不 POST、不落盘**，`markDirty` 自然标脏，Ctrl+S 才调用 `saveFile`。
- hover provider：`monaco.languages.registerHoverProvider(hoverLanguages, …)`，`hoverLanguages` 为 `languageByExt` 去重 + `plaintext`；按 `modelPaths`（模型→路径）反查绝对路径，按 `path+版本` 缓存 `/api/file/outline`；词法 word 精确匹配优先，其次取包含该行列范围的最内层符号；返回 markdown（kind+name / detail 代码块 / doc），不命中返回 null。
- 媒体文件打开时跳过 `GET /api/file` 文本拉取（`rightStore.mediaKind` 白名单与 fileService `/api/file/raw` 一致）。
- 注意 Monaco 0.58 的 `editor.setModel(null)` 会清空宿主 DOM；媒体态只用 CSS 隐藏 `.monaco-host`（保留模型），空态才 `setModel(null)`，重开文件 `setModel` 可正常恢复（探针已验证）。

## 3. 验收证据

### 3.1 整包 Electron 启动（unsandboxed，SOLO_DATA_DIR 临时目录）
- 命令：`SOLO_DATA_DIR="D:/JOB/KsaIDE2/solo-studio/.tmp-data-rightagent" ./node_modules/electron/dist/electron.exe .`
- `grep -i error` 计数：**0**（注：并行另有 electron 实例占用 Chromium userData 时曾出现 9 条 `cache_util_win.cc/disk_cache.cc 拒绝访问` 的 Chromium GPU cache 噪音，独占启动复测为 0）
- `curl $LAN/api/ping` → `{"ok":true,"lan":"http://192.168.0.103:7788"}`
- 结束后 `taskkill /PID <winpid> /T /F`，`ps -ef | grep electron.exe` 残留 0；临时数据目录已删除。

### 3.2 白盒探针 `test/tmp-rightProbe.js`（29/29 通过，渲染层 console 错误 0）
```
PASS core 已连接  http://192.168.0.103:7788
PASS window.soloEditor 钩子存在
PASS Monaco 挂载（.editor-host 内）  nodes=1 hostChildren=media-preview | editor-empty | monaco-host
PASS 默认侧栏宽度 248  248
PASS 默认终端高度 230  230
PASS .right-sidebar 在编辑器右侧  editor.right=1012 sidebar.left=1016
PASS .terminal-tabs 在 .terminal-content 右侧  content.right=1198 tabs.left=1198
PASS 文件 TAB 栏无 git 图标按钮
PASS 拖 .resizer--sidebar 侧栏变宽  before=248 after=308 store=308
PASS 拖 .resizer--terminal 终端变高  before=230 after=280 store=280
PASS 点源代码管理 → .source-control-view 显示、.explorer-view 隐藏  scm=true explorerHidden=true
PASS 源代码管理分支显示  分支 master
PASS 点回资源管理器恢复  explorer=flex
PASS 大纲行 ≥3  行数=7
PASS 点击大纲行编辑器跳到该行  target=5 pos=5
PASS 大纲标题右侧显示当前文件名  sendBox.js
PASS hover 文档含符号名/注释  ui → const ui= window.soloUi
PASS 时间线列表 ≥2 行  行数=2 :: 00:43:03AI 修改28B | 00:43:03AI 修改28B
PASS 时间线 source 徽标（AI 修改）  00:43:03AI 修改28B
PASS 点旧快照 → 编辑器值变为旧内容  "version-one 第一版内容\n"
PASS 还原只改模型不落盘（磁盘仍为 v2）  "version-two 第二版内容\n"
PASS 还原后 TAB 标脏
PASS Ctrl+S 后磁盘才变为旧内容  "version-one 第一版内容\n"
PASS 保存后时间线自动刷新（≥3 行）  行数=3
PASS 打开 png → .media-preview img 加载且 Monaco 隐藏  w=128 mediaClass=true monaco节点=1 hostDisplay=none 绘制矩形=0
PASS 媒体后切回文本 Monaco 恢复显示  nodes=1
PASS closeActiveFile 关到 0 → .editor-empty  openFiles=0 active=null
PASS 空态后重新打开文件 Monaco 恢复  nodes=1 hostChildren=media-preview | editor-empty | monaco-host
PASS closeActiveTerminal 关闭当前终端  1 → 1
渲染层 console 错误 0 条
RIGHT 探针完成：29/29 通过
```
- 运行：`./node_modules/electron/dist/electron.exe test/tmp-rightProbe.js`（退出码 0）
- 时间线测试用临时文件 `solo-studio/refine-right-tmp.txt`（探针内创建 → 测完 `removeFile` 删除，主进程 finish 里也兜底删除），未改项目内任何文件；快照数据落 `SOLO_DATA_DIR` 临时目录，测完删除。

### 3.3 截图（`solo-studio/docs/screenshots/`）
- `refine-right-explorer.png`：整体右列（资源管理器树 + 大纲 + 时间线 + sendBox.js 编辑区 + 右侧终端 TAB）
- `refine-right-scm.png`：源代码管理 TAB（分支 master / 变更列表 / 差异区 / 提交输入）
- `refine-right-media.png`：打开 `build/icons/icon-128.png` 显示 `.media-preview img`（128px 图标），无 Monaco
- `refine-right-timeline.png`：临时文件时间线 2 条 AI 快照，点旧快照后编辑区为旧内容且 TAB 标脏
- `refine-right-resized.png`：拖拽后尺寸（侧栏 300px / 终端 190px）

### 3.4 行数
- 内核骨架 `wc -l`：`src/main` 三件 + `src/core` 五件 = **865**（`main/index.js` 108、`ipcChannels.js` 13、`preload.js` 32、`core/index.js` 78、`eventBus/index.js` 25、`jsonStore/index.js` 86、`lanServer/index.js` 311、`taskOrchestrator/index.js` 212）。本 agent 未改动任何内核/主进程文件，865 系并行 CORE/LEFT 当前改动后的实测值（契约中 844 为并行改动前基线；≤900 红线仍满足）。
- 自己文件合计（含探针）：2097 行（明细见 §1）。

## 4. 遗留项 / 注意事项
1. 旧 `test/m3Probe.js` 中依赖「文件 TAB 栏 git 按钮 + `.git-panel--open`」的断言已不适用新 UI（本轮契约不改 `test/m2~m5Probe.js`，由验收阶段统一更新为 `.sidebar-tab[data-sidebar-tab="scm"]`）。
2. `gitPanel` 的提交/差异能力原样迁移，未新增功能；SCM 列表选中态为本视图本地状态，不持久化。
3. `sidebarWidth`/`terminalHeight` 持久化在 `localStorage`（键 `solo.sidebarWidth`/`solo.terminalHeight`），不随 `SOLO_DATA_DIR` 隔离；如需默认值验收可调 `rightStore.actions.resizeSidebar(248)/resizeTerminal(230)` 复位。
4. Ctrl+W 的焦点判断与退出确认属 LEFT（app.js）；本侧已提供稳定的 `closeActiveFile()`/`closeActiveTerminal()` 与 `.editor-empty` 空态。
5. 终端右侧 TAB 的激活强调线改为右缘（`border-right`）在 right.css 覆盖 layout.css；`layout.css` 仍保留旧左缘规则（后续清理可选，本轮不动 layout.css）。
6. 媒体 `svg` 也按图片预览（`<img>` 加载 `/api/file/raw`，Content-Type `image/svg+xml`），未提供文本编辑入口（按契约媒体扩展名清单处理）。