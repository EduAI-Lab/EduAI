#!/usr/bin/env bash
# Usage: run.sh <base|pr2255> <cold|redis|inflight> [stop_timeout_s]
set -uo pipefail
cd "$(dirname "$0")"
TAG=$1; SCEN=$2; T=${3:-120}
export CORE_TAG=$TAG
DC="docker compose"
URL=http://127.0.0.1:3190
$DC rm -sf core >/dev/null 2>&1
$DC up -d >/dev/null 2>&1
for i in $(seq 1 120); do curl -sf -o /dev/null --max-time 2 $URL/api/health && break; sleep 1; done
$DC exec -T db psql -qU postgres -d eduai -f - < catalog.sql >/dev/null 2>&1
clients() { $DC exec -T redis redis-cli client list | grep -vc 'cmd=client' ; }
echo "[$TAG/$SCEN] healthy; redis clients before: $(clients)"
OUT=$(mktemp)
case $SCEN in
  cold) ;;
  redis)
    code=$(curl -s -o /dev/null -w '%{http_code}' -X POST $URL/api/completion -H 'Authorization: Bearer repro-service-key' \
      -H 'Content-Type: application/json' -d '{"model":"vllm:not-in-catalog","messages":[{"role":"user","content":"hi"}]}')
    echo "[$TAG/$SCEN] completion (bad model) -> $code" ;;
  inflight)
    ( s=$(date +%s%3N); curl -sN -X POST $URL/api/completion -H 'Authorization: Bearer repro-service-key' -H 'Content-Type: application/json' \
      -d '{"model":"vllm:qwen2.5-7b-instruct","streaming":true,"apiKeys":{},"systemPrompt":"You are a test.","messages":[{"role":"user","content":"hi"}]}' > "$OUT" 2>&1;
      echo "curl_exit=$? after $(( $(date +%s%3N) - s ))ms" >> "$OUT" ) &
    sleep 4; echo "[$TAG/$SCEN] streaming; bytes so far: $(wc -c < "$OUT")" ;;
esac
echo "[$TAG/$SCEN] redis clients now: $(clients)"
s=$(date +%s%3N)
$DC stop -t "$T" core >/dev/null 2>&1
el=$(( $(date +%s%3N) - s ))
ec=$(docker inspect -f '{{.State.ExitCode}}' repro2194-core-1)
echo "[$TAG/$SCEN] stop took ${el}ms, exit code $ec $( [ "$ec" = 137 ] && echo '(SIGKILLed)')"
if [ "$SCEN" = inflight ]; then sleep 1; wait; echo "[$TAG/$SCEN] client: $(grep -c . "$OUT") lines; last: $(tail -c 160 "$OUT" | tr '\n' ' ')"; fi
echo "[$TAG/$SCEN] core log tail:"; $DC logs --no-log-prefix --tail 6 core 2>&1 | sed 's/^/    /'
