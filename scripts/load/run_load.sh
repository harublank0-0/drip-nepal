#!/bin/bash
# T-PERF-001 (docs/11 §13): one run of the load against the containers of
# start_app.sh, with the data of seed.ts. The people and their event streams
# (streams.mjs), the measurements (sample.mjs) and k6 run on a CPU of their
# own, so they take none of the app's.
#
# It judges nothing: the numbers and the logs go to $LOAD_DIR/out, and
# check_run.mjs and summary.mjs read them afterwards, whatever k6 said.
# Usage: LOAD_DIR=<dir> K6=<binary> [RUSH=5] [MINUTES=3] scripts/load/run_load.sh
set -euo pipefail

: "${LOAD_DIR:?set LOAD_DIR to the folder make_env.sh filled}"
: "${K6:?set K6 to the binary of install_k6.sh}"
HERE=$(cd "$(dirname "$0")" && pwd)
OUT="$LOAD_DIR/out"
LOAD_CPU=3
# The jobs of the last orders are worked after the load; the backlog is judged then.
SETTLE_S=45

sql() { docker exec load-postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres -d dripnepal_test -c "$1"; }

sampler=""
holder=""
stop() {
  for pid in $sampler $holder; do kill -TERM "$pid" 2>/dev/null || true; done
}
trap stop EXIT

date +%s%3N > "$LOAD_DIR/started_ms"
taskset -c "$LOAD_CPU" node "$HERE/sample.mjs" &
sampler=$!
taskset -c "$LOAD_CPU" node --env-file="$LOAD_DIR/accounts.env" "$HERE/streams.mjs" &
holder=$!

ready=""
for _ in $(seq 1 180); do
  kill -0 "$holder" 2>/dev/null || break
  if curl -fsS -o /dev/null http://127.0.0.1:3400/people 2>/dev/null; then
    ready=yes
    break
  fi
  sleep 1
done
if [ -z "$ready" ]; then
  echo "::error::T-PERF-001: the people of the test did not sign in and open their streams"
  docker logs load-web > "$OUT/web.log" 2>&1
  exit 1
fi

# From here on the counters of the statements and the tables are the load's own.
sql 'CREATE SCHEMA IF NOT EXISTS load_stats'
sql 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements SCHEMA load_stats'
sql 'SELECT load_stats.pg_stat_statements_reset(), pg_stat_reset()' >/dev/null

code=0
taskset -c "$LOAD_CPU" "$K6" run --quiet --no-usage-report \
  --console-output "$OUT/k6_console.log" \
  -e BASE_URL=http://127.0.0.1:3333 \
  -e PEOPLE_URL=http://127.0.0.1:3400/people \
  -e SEED_FILE="$LOAD_DIR/seed.json" \
  -e SUMMARY_FILE="$OUT/k6_summary.json" \
  -e RUSH="${RUSH:-5}" -e MINUTES="${MINUTES:-3}" \
  "$HERE/../../tests/load/main.js" || code=$?
echo "$code" > "$OUT/k6_exit"

kill -TERM "$holder" 2>/dev/null || true
wait "$holder" || true
holder=""
sleep "$SETTLE_S"
kill -TERM "$sampler" 2>/dev/null || true
wait "$sampler" || true
sampler=""

for name in web worker postgres; do
  docker logs "load-$name" > "$OUT/$name.log" 2>&1
  # Only the state: the whole answer holds the container's environment, with its keys.
  docker inspect --format \
    '{"name":{{json .Name}},"restarts":{{.RestartCount}},"state":{{json .State}}}' "load-$name"
done > "$OUT/containers.jsonl"
echo "T-PERF-001: the load has run; k6 ended with $code"
