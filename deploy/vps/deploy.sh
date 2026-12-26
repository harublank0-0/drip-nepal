#!/bin/bash
# On the server, in the git clone (/srv/dripnepal/app): build, migrate and start a commit from GitHub.
#   deploy/vps/deploy.sh               # origin/main
#   deploy/vps/deploy.sh <commit|tag>  # that one; going back is the same command
# Going back changes the code only: an older commit runs no release step, and migrations only add,
# so it works on the newer schema.
set -euo pipefail

# All of it is in main(), which bash reads whole before running: the checkout replaces this file.
main() {
cd "$(dirname "${BASH_SOURCE[0]}")"
export ENV_DIR=${ENV_DIR:-/srv/dripnepal/env}
DEPLOYED=$ENV_DIR/../deployed
# The commit whose release step last began: the database may hold its schema, whatever came after.
SCHEMA_AT=$ENV_DIR/../schema
ref=${1:-origin/main}

fail() { echo "deploy FAILED: $*" >&2; exit 1; }
# First check the commit out, then run its own copy of this script.
if [ -z "${DEPLOY_CHECKED_OUT:-}" ]; then
  changes=$(git status --porcelain) || fail "git cannot read the checkout"
  [ -z "$changes" ] || fail "the checkout has local changes"
  git fetch --quiet origin || fail "git fetch failed (network, or the deploy key?)"
  # The clone's own branches never move, so a branch name means GitHub's.
  if git rev-parse --verify --quiet "origin/$ref^{commit}" > /dev/null; then ref=origin/$ref; fi
  git rev-parse --verify --quiet "$ref^{commit}" > /dev/null || fail "'$ref' is not a commit, tag or branch"
  git cat-file -e "$ref:deploy/vps/compose.yml" 2> /dev/null || fail "'$ref' is from before deploy/vps"
  git checkout --quiet --detach "$ref"
  DEPLOY_CHECKED_OUT=1 exec bash "$PWD/deploy.sh" "$ref"
fi
APP_RELEASE=$(git rev-parse HEAD)
export APP_RELEASE

need() { # <file> <name>...: each has a value. The values are never printed.
  local file=$ENV_DIR/$1 name
  shift
  for name in "$@"; do grep -q "^$name=." "$file" || fail "$name is empty in $file"; done
}
# Compose would rewrite a "$" in an unquoted value.
for file in app.env mail.env backup.env tunnel.env; do
  ! grep -qE "^[A-Z0-9_]+=[^'].*\\$|^[A-Z0-9_]+=\\$" "$ENV_DIR/$file" ||
    fail "a value with a \$ in $ENV_DIR/$file must be in single quotes"
done
need backup.env BACKUP_S3_ENDPOINT BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY AGE_RECIPIENT BACKUP_HEARTBEAT_URL
need app.env S3_ENDPOINT S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY
need mail.env SMTP_HOST SMTP_USERNAME SMTP_PASSWORD MAIL_FROM_ADDRESS
need tunnel.env TUNNEL_TOKEN
grep -q '^//npm.pkg.github.com/:_authToken=.' "$ENV_DIR/npmrc" || fail "no token in $ENV_DIR/npmrc"
for pair in "worker.env HEARTBEAT_URL" "alerts.env ALERT_WEBHOOK_URL"; do
  read -r file name <<< "$pair"
  grep -qsE "^$name=['\"]?https://." "$ENV_DIR/$file" ||
    echo "WARNING: no https address for $name in $ENV_DIR/$file: nobody is told when something breaks (deploy/vps/README.md)" >&2
done
# A server that was set up before it had this file runs without a heartbeat.
[ -e "$ENV_DIR/worker.env" ] || install -m 600 /dev/null "$ENV_DIR/worker.env"
grep -qE '^SUPPORT_(EMAIL|PHONE)=.' "$ENV_DIR/app.env" || fail "set SUPPORT_EMAIL or SUPPORT_PHONE"

echo "deploying $(git log -1 --format='%h %s')"

docker compose build web backup
docker compose up -d --wait postgres
sql() { docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d dripnepal_production "$@"; }
# A commit older than the schema is a step back, also after a failed deploy: the database stays.
last=$(cat "$SCHEMA_AT" 2> /dev/null || true)
if [ -n "$last" ] && [ "$last" != "$APP_RELEASE" ] && git merge-base --is-ancestor "$APP_RELEASE" "$last"; then
  echo "going back from $last: no migration"
else
  # A database that holds anything is dumped before its migrations: there is no other way back.
  # Captured first: inside `[ ]` a failed query would read as "nothing to dump".
  migrated=$(sql -tAc "SELECT to_regclass('public.adonis_schema') IS NOT NULL")
  case $migrated in
    t) docker compose run --rm -T backup ;;
    f) ;;
    *) fail "could not tell whether the database holds anything" ;;
  esac
  echo "$APP_RELEASE" > "$SCHEMA_AT"
  docker compose run --rm release
fi

# A new database has checkout on. Off before anyone can reach the site (docs/11 §2.5, §10.9).
# The audit row says it was done, so a later release never switches the owner's choice back.
sql <<'SQL'
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM audit_logs
             WHERE action = 'platform_setting.update' AND subject_id = 'checkout_enabled') THEN
    RETURN;
  END IF;
  UPDATE platform_settings SET value = 'false'::jsonb, updated_at = now()
    WHERE key = 'checkout_enabled';
  IF NOT FOUND THEN RAISE EXCEPTION 'the checkout_enabled setting is missing'; END IF;
  INSERT INTO audit_logs (actor_type, action, subject_type, subject_id, changes, reason)
  VALUES ('system', 'platform_setting.update', 'platform_setting', 'checkout_enabled',
          '{"before": true, "after": false}'::jsonb, 'first deploy: off until the live checks pass');
END $$;
SQL

docker compose up -d --wait web
docker compose up -d worker caddy cloudflared
# The worker has no port to ask (docs/11 §7.2), so its own line says that it runs. Without it no
# email, text or courier booking leaves, while the site looks well.
worker_runs() {
  local id status since
  id=$(docker compose ps -q worker) && [ -n "$id" ] || return 1
  read -r status since <<< "$(docker inspect -f '{{.State.Status}} {{.State.StartedAt}}' "$id")"
  [ "$status" = running ] || return 1
  # The same commit again leaves the worker as it was, and its log may have lost the line since.
  if [ "$(date -d "$since" +%s)" -lt "$(date -d '10 minutes ago' +%s)" ]; then return 0; fi
  docker compose logs --no-log-prefix --since "$since" worker 2>&1 | grep 'worker started' > /dev/null
}
for try in $(seq 1 "${WORKER_WAIT_S:-60}"); do
  if worker_runs; then break; fi
  [ "$try" -lt "${WORKER_WAIT_S:-60}" ] || fail "the site runs, but the worker does not start: see 'docker logs dripnepal-worker-1'"
  sleep 1
done
# Caddy reads its file at start, so a changed one needs this.
docker compose restart caddy
docker compose ps
git rev-parse HEAD > "$DEPLOYED"
echo "deployed $APP_RELEASE"
}

main "$@"; exit
