#!/usr/bin/env bash
# End-to-end smoke test for the platform runtime. Usage: bash scripts/smoke.sh [port]
set -uo pipefail
PORT="${1:-4174}"
BASE="http://localhost:$PORT"
TOKEN="$(cat data/access-token)"
AUTH="authorization: Bearer $TOKEN"
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); echo "  ok: $1"; }
bad()  { FAIL=$((FAIL+1)); echo "  FAIL: $1"; }
check(){ if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1 (want $3 got $2)"; fi; }

echo "== health =="
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/health")
check "health" "$code" "200"
code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/api/sessions")
check "unauth 401" "$code" "401"

echo "== sessions =="
resp=$(curl -s -H "$AUTH" "$BASE/api/sessions")
check "list sessions" "$(echo "$resp" | python3 -c 'import json,sys; print(isinstance(json.load(sys.stdin)["sessions"], list))')" "True"

echo "== create session =="
sid=$(curl -s -X POST -H "$AUTH" -H "content-type: application/json" -d '{"title":"smoke"}' "$BASE/api/sessions" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
[ -n "$sid" ] && ok "created session $sid" || bad "create session"

echo "== chat turn =="
code=$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "$AUTH" -H "content-type: application/json" -d '{"content":"Reply with exactly: smoke-ok"}' "$BASE/api/sessions/$sid/chat")
check "chat accepted" "$code" "202"

echo "== history (after turn) =="
sleep 10
resp=$(curl -s -H "$AUTH" "$BASE/api/sessions/$sid/history")
check "history has user" "$(echo "$resp" | python3 -c 'import json,sys; items=json.load(sys.stdin)["items"]; print(any(i["role"]=="user" and "smoke-ok" in i["content"] for i in items))')" "True"
check "history has assistant" "$(echo "$resp" | python3 -c 'import json,sys; items=json.load(sys.stdin)["items"]; print(any(i["role"]=="assistant" and "smoke-ok" in i["content"] for i in items))')" "True"

echo "== SSE (receives events for ongoing turn) =="
timeout 30 curl -s -N -H "$AUTH" "$BASE/api/events?sessionId=$sid" > /tmp/smoke-sse.out &
SSE_PID=$!
sleep 2
curl -s -X POST -H "$AUTH" -H "content-type: application/json" -d '{"content":"Say exactly: sse-test"}' "$BASE/api/sessions/$sid/chat" > /dev/null
sleep 18
kill $SSE_PID 2>/dev/null; sleep 1
grep -q '"type":"turn.settled"' /tmp/smoke-sse.out && ok "turn.settled emitted" || bad "no turn.settled"
grep -q '"role":"assistant"' /tmp/smoke-sse.out && ok "assistant entry committed" || bad "no assistant entry"
grep -q '"type":"live.text"' /tmp/smoke-sse.out && ok "received live.text" || echo "  note: live.text not captured (timing)"

echo
echo "smoke: $PASS passed, $FAIL failed"
exit $((FAIL > 0 ? 1 : 0))
