#!/bin/bash
# On the server, from cron every 5 minutes: tells a chat channel what the logs of the last minutes
# hold (docs/11 §9.7). Names and counts only: an ID or a person's data never leaves the server.
#   deploy/vps/alerts.sh          # what is new since the last run
#   deploy/vps/alerts.sh --test   # one message, to see that it arrives
# A run that cannot read or send leaves its mark where it was, so the next one tells it.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"
export ENV_DIR=${ENV_DIR:-/srv/dripnepal/env}
# Compose asks for it; nothing is started here.
export APP_RELEASE=${APP_RELEASE:-alerts}
MARK=${ALERT_MARK:-$ENV_DIR/../alerted}

fail() { echo "alerts FAILED: $*" >&2; exit 1; }
url=$(sed -n "s/^ALERT_WEBHOOK_URL=//p" "$ENV_DIR/alerts.env" 2> /dev/null | tr -d "'\"")
[ -n "$url" ] || fail "ALERT_WEBHOOK_URL is empty in $ENV_DIR/alerts.env"

# The address goes in on stdin: whoever knows it can write in the channel.
send() {
  printf 'url = "%s"\n' "$url" |
    curl --config - --fail --silent --show-error --max-time 10 --retry 2 --output /dev/null \
      --header 'Content-Type: application/json' --data "{\"text\": \"DripNepal: $1\"}" ||
    fail "the message could not be sent"
}

if [ "${1:-}" = --test ]; then send "a test of the alerts"; exit; fi

exec 9> "$MARK.lock"
flock --nonblock 9 || exit 0

now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
since=$(cat "$MARK" 2> /dev/null || date -u -d '10 minutes ago' +%Y-%m-%dT%H:%M:%SZ)
[[ $since =~ ^[0-9T:Z-]{20}$ ]] || fail "$MARK does not hold a time"

lines=$(docker compose logs --no-log-prefix --no-color --since "$since" --until "$now" web worker) ||
  fail "the logs could not be read"
# "courier.booking_unknown x2, mfa_lockout x1": a name is letters, digits, dots and underscores.
names=$(grep -oE '"alert":"[a-z0-9_.]+"' <<< "$lines" | cut -d'"' -f4 | sort | uniq -c |
  awk '{ printf "%s%s x%s", sep, $2, $1; sep = ", " }') || true
errors=$(grep -E '"level":(50|60)' <<< "$lines" | grep -cv '"event":"alert"') || true
dead=$(docker compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d dripnepal_production -tAc \
  "SELECT string_agg(name || ' x' || n, ', ' ORDER BY name) FROM (
     SELECT name, count(*) AS n FROM pgboss.job
      WHERE name LIKE 'dlq.%' AND created_on >= '$since' AND created_on < '$now' GROUP BY name) AS d") ||
  fail "the queues could not be read"

text=''
[ -z "$names" ] || text="$names. "
[ -z "$dead" ] || text="${text}Jobs that gave up: $dead. "
[ "${errors:-0}" -eq 0 ] || text="${text}Other errors: $errors. "
[ -z "$text" ] || send "${text}Look in: docker logs dripnepal-web-1, dripnepal-worker-1"
echo "$now" > "$MARK"
