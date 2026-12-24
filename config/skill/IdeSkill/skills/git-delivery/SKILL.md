---
name: git-delivery
description: 检查工作区变更、确认交付范围与提交信息；不擅自提交或推送。
---

# Git 交付

## 规则

1. 用 `git_status` 查看工作区状态，区分本次改动与用户已有改动。
2. 用 `git_diff` 核对本次交付涉及的文件与关键差异，产出物统计以真实差异为准。
3. 未经用户明确要求，不执行 `git commit`、`git push`、`git reset`、`git checkout` 等写操作。
4. 不提交密钥、模型 API Key、个人配置或临时调试文件。
5. 交付说明中列出真实改动的文件路径与验证方式。
