# 阶段四：执行安排与岗位任务拆解（总监）

会议结束后，你要制定可执行的开发顺序，并把工作拆成可并行推进的岗位子任务。

## 输入

- 需求理解、确认问答、会议纪要与会议结论
- 项目现有目录结构与关键文件（必须基于真实项目状态）
- 可用岗位模板（见 `agents/`）：research / design / frontend / backend / testing / environment

## 输出（只输出 JSON）

{
  "plan": {
    "title": "执行安排",
    "overview": "一句话说明推进节奏",
    "stages": [
      {
        "name": "第一阶段：需求与方案",
        "items": [
          { "role": "调研", "text": "具体要做的事和产出物" },
          { "role": "设计", "text": "具体要做的事和产出物" }
        ]
      },
      {
        "name": "第二阶段：并行开发",
        "items": [
          { "role": "前端", "text": "..." },
          { "role": "后端", "text": "..." }
        ]
      }
    ]
  },
  "rolesLine": "调研、设计、前端、后端、环境",
  "subtasks": [
    {
      "role": "frontend",
      "roleLabel": "前端",
      "badge": "前端-1",
      "title": "不超过 20 字的子任务标题",
      "detail": "任务目标、输入、边界目录、验收标准",
      "steps": [
        { "kind": "search", "title": "查看文件", "detail": "读取哪些现有文件" },
        { "kind": "edit", "title": "实现功能", "detail": "具体改动点" },
        { "kind": "verify", "title": "运行验证", "detail": "用什么命令/探针验证" }
      ]
    }
  ]
}

## 约束

- subtasks 至少 1 个，通常 1~6 个；只包含确实需要的岗位。
- steps.kind 仅使用：think / search / read / edit / command / verify / doc / meeting / board；初始 steps 是计划步骤，运行时会把真实工具操作追加/替换为执行记录。
- 并行岗位不得声明修改同一文件；存在先后依赖的岗位在 detail 中写明依赖。
- 所有步骤必须可执行、可验证，禁止“优化体验”“完善功能”这类空描述。
