#!/bin/bash
# T-OPS-035 (docs/11 §11.6): the practice restore. It proves on every change that a nightly dump can
# be brought back, with the image and the two scripts that production uses:
#
#   1. the app fills a new database (scripts/backup/seed_app.spec.ts);
#   2. /backup/run dumps it, encrypts it and uploads it, and only then sends its heartbeat;
#   3. /backup/restore brings it into an empty database on another server;
#   4. every table of the two holds the same rows, and every constraint, index, trigger, function
#      and grant is the same;
#   5. the release step's commands work on the restored database;
#   6. what must be refused is refused, for the reason it should be (T-SEC-029).
#
# Everything runs in containers of its own, which it removes: no other database is read or written.
# Usage: scripts/check_backup.sh <backup image>      (after `pnpm install`)
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE=${1:?name the backup image}
RUN=dripnepal-backup-check-$$
TMP=$(mktemp -d)
trap 'docker ps -aq --filter "label=$RUN" | xargs docker rm -f -v >/dev/null 2>&1 || true
  docker network rm "$RUN" >/dev/null 2>&1 || true
  rm -rf "$TMP"' EXIT

say() { printf 'T-OPS-035 [%3d s] %s\n' "$SECONDS" "$*"; }
fail() {
  printf 'T-OPS-035 FAILED: %s\n' "$*" >&2
  exit 1
}

STAMP=20260101T224500Z
LATER=20260102T224500Z
STORAGE_SECRET=$(openssl rand -hex 16)
SOURCE_DB=dripnepal_test
TARGET_DB=restored_test

# --- The servers: two of PostgreSQL, an S3 store, and a place that counts the heartbeats ---

docker network create "$RUN" >/dev/null
for server in source target; do
  docker run -d --name "$RUN-$server" --label "$RUN" --network "$RUN" --network-alias "$server" \
    -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql --shm-size=128m \
    -v "$PWD/docker/postgres/init/00_create_roles.sql:/docker-entrypoint-initdb.d/00_create_roles.sql:ro" \
    -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=secret \
    docker.io/postgres:18.4 -c fsync=off -c full_page_writes=off >/dev/null
done
docker run -d --name "$RUN-storage" --label "$RUN" --network "$RUN" --network-alias storage "$IMAGE" \
  bash -c 'mkdir -p /tmp/s3/backups && exec rclone serve s3 --config /dev/null --addr :8080 \
    --auth-key "practice,$0" /tmp/s3' "$STORAGE_SECRET" >/dev/null
docker run -d --name "$RUN-beats" --label "$RUN" --network "$RUN" --network-alias beats "$IMAGE" \
  perl -MIO::Socket::INET -e '
  $| = 1;
  my $server = IO::Socket::INET->new(LocalPort => 8080, Listen => 5, ReuseAddr => 1) or die $!;
  while (my $client = $server->accept) {
    my $request = <$client>;
    while (my $line = <$client>) { last if $line =~ /^\r?$/ }
    print "beat $request";
    print $client "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
    close $client;
  }' >/dev/null

sql() { # <server> <database> <statement>
  docker exec "$RUN-$1" psql -X -q -At -F $'\t' -v ON_ERROR_STOP=1 -U postgres -d "$2" -c "$3"
}
until_ready() { # over TCP: while the image sets itself up, its server listens on the socket only
  local tries
  for tries in $(seq 1 60); do
    docker exec "$RUN-$1" pg_isready -q -h 127.0.0.1 -U postgres && return
    sleep 1
  done
  fail "the $1 server did not start"
}
until_ready source
until_ready target
sql source postgres "CREATE DATABASE $SOURCE_DB OWNER dripnepal_migrator"
sql target postgres "CREATE DATABASE $TARGET_DB OWNER dripnepal_migrator"
sql target postgres "CREATE DATABASE short_test OWNER dripnepal_migrator"
sql target postgres "CREATE DATABASE dripnepal_staging OWNER dripnepal_migrator"
say "the servers are ready"

# --- 1. The rows ---

app() { # <server> <database> <command …>: the app of this folder on one of the two databases
  local port
  port=$(docker port "$RUN-$1" 5432/tcp | head -1 | sed 's/.*://')
  local database=$2
  shift 2
  env NODE_ENV=test TZ=UTC HOST=127.0.0.1 PORT="${CHECK_BACKUP_PORT:-3398}" LOG_LEVEL=error \
    APP_URL="http://127.0.0.1:${CHECK_BACKUP_PORT:-3398}" DRIVE_DISK=fs \
    DB_HOST=127.0.0.1 DB_PORT="$port" DB_DATABASE="$database" \
    DB_USER=dripnepal_app DB_PASSWORD=secret \
    DB_MIGRATOR_USER=dripnepal_migrator DB_MIGRATOR_PASSWORD=secret "$@"
}
app source $SOURCE_DB node --import=@poppinss/ts-exec \
  scripts/load/seed.ts scripts/backup/seed_app.spec.ts > "$TMP/seed.log" 2>&1 ||
  { tail -40 "$TMP/seed.log"; fail "the app could not fill the database"; }
# Without these the checks below would pass on nothing.
for table in orders order_items payments shipments inventory_movements audit_logs \
  conversation_messages shop_order_comments sessions rate_limits; do
  [ "$(sql source $SOURCE_DB "SELECT count(*) FROM $table")" -gt 0 ] || fail "the seed left no row in $table"
done
say "the app filled the source"

# --- 2. The nightly run ---

docker run --rm "$IMAGE" age-keygen > "$TMP/age.key" 2>/dev/null
docker run --rm "$IMAGE" age-keygen > "$TMP/other.key" 2>/dev/null
chmod 0644 "$TMP"/*.key # the image's user reads them through the mount
RECIPIENT=$(sed -n 's/^# public key: //p' "$TMP/age.key")
[[ $RECIPIENT == age1* ]] || fail "age-keygen gave no public key"

# As deploy/bin/backup starts it.
image() { # [docker options …] -- <command …>
  local options=()
  while [ "$1" != -- ]; do
    options+=("$1")
    shift
  done
  shift
  docker run --rm --label "$RUN" --network "$RUN" --read-only --tmpfs /tmp \
    --tmpfs /work:uid=10999,gid=10999,mode=0700 \
    --cap-drop ALL --security-opt no-new-privileges \
    -e PGUSER=dripnepal_migrator -e PGPASSWORD=secret -e PGCONNECT_TIMEOUT=5 \
    -e BACKUP_BUCKET=backups -e BACKUP_S3_PROVIDER=Other -e BACKUP_S3_ENDPOINT=http://storage:8080 \
    -e BACKUP_S3_ACCESS_KEY_ID=practice -e BACKUP_S3_SECRET_ACCESS_KEY=$STORAGE_SECRET \
    -e AGE_RECIPIENT="$RECIPIENT" -e BACKUP_HEARTBEAT_URL=http://beats:8080/nightly \
    -v "$TMP/age.key:/run/age.key:ro" -v "$TMP/other.key:/run/other.key:ro" \
    -e RCLONE_RETRIES=1 -e RCLONE_LOW_LEVEL_RETRIES=2 \
    -e AGE_KEY_FILE=/run/age.key ${options[@]+"${options[@]}"} "$IMAGE" "$@"
}
beats() { docker logs "$RUN-beats" 2>&1 | grep -c '^beat ' || true; }
stored() { docker exec "$RUN-storage" bash -c "$1"; }

image -e PGHOST=source -e PGDATABASE=$SOURCE_DB -- \
  bash -c "/backup/run $STAMP && [ -z \"\$(ls -A /work)\" ]" ||
  fail "the nightly run failed, or left a file in its work folder"
[ "$(beats)" = 1 ] || fail "the nightly run sent $(beats) heartbeats, not one"
[ "$(stored "LC_ALL=C ls /tmp/s3/backups/db/$STAMP" | tr '\n' ' ')" = 'SHA256SUMS.age anonymized_ids.txt.age db.dump.age manifest.tsv.age ' ] ||
  fail "the stored folder does not hold the four files"
stored "for f in /tmp/s3/backups/db/$STAMP/*; do head -c 21 \$f | grep -q '^age-encryption.org/v1' || exit 1; done" ||
  fail "a stored file is not encrypted"
say "the nightly run stored an encrypted backup"

# --- 3. The restore, as a newer folder without its last file makes `latest` pass over it ---

image -- bash -euc '. /backup/lib.sh; storage
  rclone copy --exclude SHA256SUMS.age "$(folder "$0")" "$(folder "$1")"' $STAMP $LATER
image -e PGHOST=target -e PGDATABASE=$TARGET_DB -- \
  bash -c '/backup/restore latest && cat /work/anonymized_ids.*' > "$TMP/restore.log" 2>&1 ||
  { cat "$TMP/restore.log"; fail "the restore failed"; }
cat "$TMP/restore.log"
grep -q "db/$LATER is not complete" "$TMP/restore.log" || fail "an incomplete backup was not passed over with a warning"
anonymized=$(sql source $SOURCE_DB "SELECT id FROM users WHERE status = 'anonymized'")
[ -n "$anonymized" ] && grep -qx "$anonymized" "$TMP/restore.log" || fail "the list of anonymised accounts did not come back"
say "the backup is restored"

# --- 4. The same rows, the same schema ---

content() { # every table's rows, whatever their order, and every sequence
  docker exec -i "$RUN-$1" psql -X -q -At -F ' ' -v ON_ERROR_STOP=1 -U postgres -d "$2" <<'SQL'
SELECT format('SELECT %L, count(*), md5(coalesce(string_agg(md5(t::text), '''' ORDER BY md5(t::text)), '''')) FROM public.%I t',
              relname, relname)
  FROM pg_class
 WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p')
   AND relname NOT IN ('sessions', 'rate_limits')
 ORDER BY relname \gexec
SELECT 'sequence', sequencename, last_value FROM pg_sequences WHERE schemaname = 'public' ORDER BY 2;
SQL
}
# Tables, constraints, indexes, triggers, functions, owners and the grants of the three roles. The
# \restrict lines hold a random word. PostgreSQL drops redundant brackets of a CHECK when it reads
# it again (`a BETWEEN 1 AND 2 AND b` is stored nested the first time), so those lines, and only
# those, are compared without brackets.
schema() {
  docker exec "$RUN-$1" pg_dump -U postgres --schema-only --exclude-schema=pgboss "$2" |
    grep -vE '^\\(un)?restrict ' | sed '/ CHECK (/s/[()]//g'
}
for what in content schema; do
  $what source $SOURCE_DB > "$TMP/$what.before"
  $what target $TARGET_DB > "$TMP/$what.after"
  [ -s "$TMP/$what.before" ] || fail "the $what of the source could not be read"
  diff "$TMP/$what.before" "$TMP/$what.after" > "$TMP/$what.diff" ||
    { head -40 "$TMP/$what.diff"; fail "the $what is not the same after the restore"; }
done
for table in sessions rate_limits; do
  [ "$(sql target $TARGET_DB "SELECT count(*) FROM $table")" = 0 ] || fail "rows of $table came back"
done
[ "$(sql target $TARGET_DB "SELECT count(*) FROM pg_namespace WHERE nspname = 'pgboss'")" = 0 ] ||
  fail "the job queue came back"
say "all $(grep -vc '^sequence ' "$TMP/content.before") tables hold the same rows, $(awk '$1 != "sequence" && $2 > 0' "$TMP/content.before" | wc -l | tr -d ' ') of them at least one"

# --- 5. The release step on the restored database ---

for command in "jobs:install --connection=pg_migrator" "release:check --connection=pg_migrator"; do
  # shellcheck disable=SC2086 # the command's words
  app target $TARGET_DB node ace $command > "$TMP/ace.log" 2>&1 ||
    { cat "$TMP/ace.log"; fail "node ace $command failed on the restored database"; }
done
say "the release step's commands pass on it"

# --- 6. The refusals: each one side by side, with its reason ---

# Folders that somebody with the public key could write, or that a bad disk could leave.
image -- bash -euc '
  . /backup/lib.sh; storage; cd /work
  for bad in 1 2 3; do rclone copy "$(folder "$0")" "$(folder 20250101T00000${bad}Z)"; done
  rclone copy "$(folder "$0")" .

  # 1: one byte of the dump is another. 2: a file is gone. 3: a file of the same name, well encrypted.
  cp db.dump.age changed; printf X | dd of=changed bs=1 seek=5000 conv=notrunc status=none
  rclone copyto changed "$(folder 20250101T000001Z)/db.dump.age"
  rclone deletefile "$(folder 20250101T000002Z)/manifest.tsv.age"
  echo nobody | age -r "$AGE_RECIPIENT" -o swapped
  rclone copyto swapped "$(folder 20250101T000003Z)/anonymized_ids.txt.age"

  # 4: one order more in the manifest than in the dump, with checksums that agree. Its list of
  # anonymised accounts is empty, as in a shop that has none, and that is no reason to refuse it.
  for f in "${FILES[@]}"; do age -d -i /run/age.key -o "$f" "$f.age"; done
  : > anonymized_ids.txt
  awk -F"\t" -v OFS="\t" "\$1 == \"orders\" { \$2 += 1 } { print }" manifest.tsv > more; mv more manifest.tsv
  sha256sum "${FILES[@]}" > "$SUMS"
  for f in "${FILES[@]}" "$SUMS"; do
    age -r "$AGE_RECIPIENT" -o new "$f"; rclone copyto new "$(folder 20250101T000004Z)/$f.age"
  done' $STAMP || fail "the bad backups could not be made"

refused() { # <name> <the reason, as an expression> [docker options …] -- <command …>
  local name=$1 reason=$2
  shift 2
  if image "$@" > "$TMP/refused.$name" 2>&1; then
    echo "$name was not refused" >> "$TMP/wrong"
  elif ! grep -qE "FAILED: .*($reason)" "$TMP/refused.$name"; then
    { echo "$name failed for another reason:"; tail -5 "$TMP/refused.$name"; } >> "$TMP/wrong"
  fi
}
to_empty=(-e PGHOST=target -e PGDATABASE=short_test)
refused wrong_key 'cannot be decrypted' "${to_empty[@]}" -e AGE_KEY_FILE=/run/other.key -- /backup/restore $STAMP &
refused changed_file 'db.dump.age cannot be decrypted' "${to_empty[@]}" -- /backup/restore 20250101T000001Z &
refused missing_file 'manifest.tsv.age is missing' "${to_empty[@]}" -- /backup/restore 20250101T000002Z &
refused swapped_file 'not the one that was backed up' "${to_empty[@]}" -- /backup/restore 20250101T000003Z &
wait
refused staging_name "staging's database" -e PGHOST=target -e PGDATABASE=dripnepal_staging -- /backup/restore $STAMP &
refused staging_host "staging's database" -e PGHOST=db.Staging.internal -e PGDATABASE=short_test -- /backup/restore $STAMP &
refused full_target 'not empty' -e PGHOST=source -e PGDATABASE=$SOURCE_DB -- /backup/restore $STAMP &
refused storage_down 'cannot be listed' "${to_empty[@]}" -e BACKUP_S3_SECRET_ACCESS_KEY=wrong -- /backup/restore latest &
wait
refused short_rows 'rows are missing: orders' "${to_empty[@]}" -- /backup/restore 20250101T000004Z &
# The nightly run: none may send a heartbeat, and the one of the same name must not touch what is stored.
kept=$(stored "cat /tmp/s3/backups/db/$STAMP/* | sha256sum")
image -e PGHOST=nowhere -e PGDATABASE=$SOURCE_DB -- /backup/run 20250102T000001Z > "$TMP/down.log" 2>&1 &
down=$!
refused second_run 'exists already' -e PGHOST=source -e PGDATABASE=$SOURCE_DB -- /backup/run $STAMP &
image -e PGHOST=source -e PGDATABASE=$SOURCE_DB -e BACKUP_S3_SECRET_ACCESS_KEY=wrong -- \
  /backup/run 20250102T000002Z > "$TMP/denied.log" 2>&1 &
denied=$!
wait $down && fail "the nightly run passed without a database"
wait $denied && fail "the nightly run passed without its storage"
wait
for log in down denied; do grep -q 'FAILED: ' "$TMP/$log.log" || fail "a failed run gave no reason: $log"; done
[ ! -s "$TMP/wrong" ] || { cat "$TMP/wrong"; fail "a restore that must be refused was not"; }
[ "$(beats)" = 1 ] || fail "a run that failed sent a heartbeat"
[ "$(stored "cat /tmp/s3/backups/db/$STAMP/* | sha256sum")" = "$kept" ] || fail "a second run changed a stored backup"
content source $SOURCE_DB | diff -q - "$TMP/content.before" >/dev/null || fail "the source database was changed"
say "every refusal gives its reason, and no failed run sent a heartbeat"

# --- The host's script, with a stand-in for docker: the lock, the digest, the work folder ---

docker run --rm --user 0 -v "$PWD/deploy/bin/backup:/usr/local/bin/backup:ro" "$IMAGE" bash -euc '
  cat > /usr/local/bin/docker <<"STUB"
#!/bin/bash
if [ "$1" = rm ]; then echo "$3" >> /tmp/docker.removed; exit 0; fi
printf "%s\n" "$@" > /tmp/docker.args
ls -A "$BACKUP_WORK_DIR" > /tmp/docker.before
touch "$BACKUP_WORK_DIR/db.dump"
stat -c "%u %a" "$BACKUP_WORK_DIR" > /tmp/docker.work
sleep "${STUB_SLEEP:-0}"
exit "${STUB_EXIT:-0}"
STUB
  chmod +x /usr/local/bin/docker
  export BACKUP_ENV_FILE=/tmp/backup.env BACKUP_WORK_DIR=/tmp/work DEPLOY_LOCK=/tmp/deploy.lock DEPLOY_LOCK_WAIT=1
  wrong() { echo "deploy/bin/backup: $1" >&2; exit 1; }

  printf "PGPASSWORD=hidden\nBACKUP_IMAGE_REF=dripnepal-backup:latest\n" > $BACKUP_ENV_FILE
  if backup 2>/dev/null; then wrong "took an image without a digest"; fi
  printf "PGPASSWORD=hidden\nBACKUP_IMAGE_REF=registry.example/backup@sha256:abc\n" > $BACKUP_ENV_FILE
  (flock 9; sleep 3) 9> $DEPLOY_LOCK & sleep 0.3
  if backup 2>/dev/null; then wrong "ran while the deploy lock was held"; fi
  [ ! -e /tmp/docker.args ] || wrong "started a container without the lock"
  wait
  mkdir $BACKUP_WORK_DIR; echo plaintext > $BACKUP_WORK_DIR/of_a_crash
  backup || wrong "failed"
  [ ! -s /tmp/docker.before ] || wrong "kept a dump that a crash had left"
  grep -qx "registry.example/backup@sha256:abc" /tmp/docker.args || wrong "did not run the image by its digest"
  if grep -q hidden /tmp/docker.args; then wrong "put a secret in the arguments"; fi
  [ "$(cat /tmp/docker.work)" = "10999 700" ] || wrong "the work folder is open to others"
  [ -z "$(ls -A $BACKUP_WORK_DIR)" ] || wrong "left the dump on the host"
  if STUB_EXIT=3 backup; then wrong "hid a failed run"; fi
  [ -z "$(ls -A $BACKUP_WORK_DIR)" ] || wrong "left the dump of a failed run on the host"
  : > /tmp/docker.removed
  status=0; STUB_SLEEP=20 BACKUP_TIME_LIMIT=1 timeout 10 backup || status=$?
  [ $status = 1 ] || wrong "had no time limit" # 124 is the limit of this check
  [ "$(grep -c "^dripnepal-backup$" /tmp/docker.removed)" = 2 ] || wrong "left the container of a stalled run"
' || fail "the host script"
say "PASSED"
