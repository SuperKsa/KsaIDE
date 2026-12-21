#!/bin/bash
# M5-core 验收链路：并行执行 → 完成推进 → 暂停/恢复/终止 → 审批 → 产出物 → 事件证据
# 前置：node src/core/index.js 已在 7788 监听；输出即 工作交接-M5core.md 的 curl 原文来源
# 说明：Git Bash 直传中文给 curl 会乱码，故请求体一律 ASCII（中文只出现在本脚本的回显标签里）
export PATH="/c/Users/cr180/.local/share/node24:$PATH"
B=http://127.0.0.1:7788
CT='content-type: application/json'

# 从 stdin 的 JSON 里取字段（node 解析，避免 shell 手搓 JSON）
field() { node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const o=JSON.parse(d);console.log($1)})"; }

echo "=== 1. POST /api/tasks 建任务"
curl -s -X POST $B/api/tasks -H "$CT" -d '{"title":"M5 team acceptance"}'
echo
TASK=$(curl -s $B/api/tasks | field "o.find(t=>t.title==='M5 team acceptance').id")
echo "taskId=$TASK"
SESSION=$(curl -s $B/api/sessions | field "o.find(s=>s.taskId==='$TASK').id")
echo "sessionId=$SESSION"

echo "=== 2. POST /api/subtasks ×5"
S_IDS=()
for i in 1 2 3 4 5; do
  RESP=$(curl -s -X POST $B/api/subtasks -H "$CT" -d "{\"sessionId\":\"$SESSION\",\"title\":\"subtask $i\"}")
  echo "$RESP"
  S_IDS+=("$(echo "$RESP" | field 'o.id')")
done

echo "=== 3. POST /api/agents ×3（团队角色走既有 role 字段：coder/tester）"
A_IDS=()
for spec in 'frontend-1:coder' 'backend-1:coder' 'tester-1:tester'; do
  NAME="${spec%%:*}"; ROLE="${spec##*:}"
  RESP=$(curl -s -X POST $B/api/agents -H "$CT" -d "{\"name\":\"$NAME\",\"role\":\"$ROLE\"}")
  echo "$RESP"
  A_IDS+=("$(echo "$RESP" | field 'o.id')")
done

PLAN="{\"plan\":[{\"agentId\":\"${A_IDS[0]}\",\"subtaskIds\":[\"${S_IDS[0]}\",\"${S_IDS[1]}\"]},{\"agentId\":\"${A_IDS[1]}\",\"subtaskIds\":[\"${S_IDS[2]}\",\"${S_IDS[3]}\"]},{\"agentId\":\"${A_IDS[2]}\",\"subtaskIds\":[\"${S_IDS[4]}\"]}]}"
echo "plan=$PLAN"

echo "=== 4. POST /api/tasks/:id/runTeam（期望 202 立即返回）"
curl -s -i -X POST $B/api/tasks/$TASK/runTeam -H "$CT" -d "$PLAN"
echo

echo "=== 5. 轮询 GET /api/tasks/:id/agents（并行证明：同一快照里至少两个 running）"
for i in 1 2 3 4 5; do
  curl -s $B/api/tasks/$TASK/agents
  echo
  sleep 0.2
done

echo "=== 6. 等待全部完成 → 任务进度推进"
for i in $(seq 1 50); do
  ST=$(curl -s $B/api/tasks/$TASK/agents | field 'o.state')
  if [ "$ST" = "finished" ]; then break; fi
  sleep 0.3
done
curl -s $B/api/tasks/$TASK/agents
echo
curl -s $B/api/tasks/$TASK
echo

echo "=== 7. 第二轮 runTeam + 中途 pause（执行挂起）→ resume → stop（终止）"
curl -s -X POST $B/api/tasks/$TASK/runTeam -H "$CT" -d "$PLAN"
echo
curl -s $B/api/tasks/$TASK/agents
echo
curl -s -X POST $B/api/sessions/$SESSION/pause
echo
curl -s $B/api/tasks/$TASK/agents
echo
curl -s $B/api/tasks/$TASK
echo
sleep 1.5
echo "--- 挂起 1.5 秒后再查（progress 应冻结不变）"
curl -s $B/api/tasks/$TASK/agents
echo
curl -s -X POST $B/api/sessions/$SESSION/resume
echo
sleep 0.4
curl -s $B/api/tasks/$TASK/agents
echo
curl -s -X POST $B/api/sessions/$SESSION/stop
echo
curl -s $B/api/tasks/$TASK/agents
echo

echo "=== 8. 审批链路：request → pending → decide → approved"
curl -s -X POST $B/api/approvals -H "$CT" -d '{"kind":"fileWrite","payload":{"path":"src/new.js"}}'
echo
AP=$(curl -s "$B/api/approvals?status=pending" | field "o[o.length-1].id")
echo "approvalId=$AP"
curl -s "$B/api/approvals?status=pending"
echo
curl -s -X POST $B/api/approvals/$AP/decide -H "$CT" -d '{"approved":true}'
echo
curl -s "$B/api/approvals?status=approved"
echo

echo "=== 9. autoApproval 开启 → request 直接 auto-approved"
curl -s -X POST $B/api/approvals/auto -H "$CT" -d '{"enabled":true}'
echo
curl -s -X POST $B/api/approvals -H "$CT" -d '{"kind":"link","payload":{"url":"http://example.com"}}'
echo
curl -s -X POST $B/api/approvals/auto -H "$CT" -d '{"enabled":false}'
echo
curl -s $B/api/approvals/auto
echo

echo "=== 10. 产出物登记 + 列表"
curl -s -X POST $B/api/artifacts -H "$CT" -d "{\"taskId\":\"$TASK\",\"kind\":\"file\",\"path\":\"src/core/services/agentRuntime/index.js\"}"
echo
curl -s -X POST $B/api/artifacts -H "$CT" -d "{\"taskId\":\"$TASK\",\"kind\":\"report\",\"title\":\"M5 acceptance report\"}"
echo
curl -s "$B/api/artifacts?taskId=$TASK"
echo

echo "=== 11. GET /api/events 环形缓冲：agentStarted×3 交错（并行证据）"
curl -s "$B/api/events?limit=300" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const ev=JSON.parse(d).filter(e=>e.event.startsWith('agent'));for(const e of ev.slice(0,40))console.log(e.ts,e.event,e.data.agentId,'status='+e.data.status,'progress='+e.data.progress)})"

echo "=== 12. 非法路径抽查"
curl -s -i -X POST $B/api/tasks/$TASK/runTeam -H "$CT" -d '{"plan":[]}'
echo
curl -s -i -X POST $B/api/approvals/no-such/decide -H "$CT" -d '{"approved":true}'
echo
echo "TASK=$TASK SESSION=$SESSION"
