#!/bin/sh
# T-PERF-001 (docs/11 §13): the production image as `web` and as `worker`.
#
# The environment is the staging-shaped one of scripts/check_image.sh, with a
# database. Both containers share the two CPUs of the Droplet (docs/11 §13.2)
# and have the memory and the pools of production: `web` 1 GB and a pool of 8,
# `worker` 1 GB and a pool of 4, plus the pools pg-boss makes for itself
# (docs/03 §3.4). Every rate limit stays on: the app trusts the network's
# gateway as its proxy (docs/11 §3.4), so each visitor of the load sends an
# address of their own in X-Forwarded-For.
#
# The worker sends its emails to the server of start_mail.sh; the web process
# sends none (docs/11 §4.5). S3_* and MEDIA_PUBLIC_URL name hosts that do not
# exist; pages only print the photo addresses.
# Usage: LOAD_DIR=<dir> scripts/load/start_app.sh <image>
set -eu

: "${LOAD_DIR:?set LOAD_DIR to the folder make_env.sh filled}"
IMAGE="$1"
HERE=$(cd "$(dirname "$0")" && pwd)

start() {
  name="$1"
  pool="$2"
  shift 2
  docker run -d --name "$name" --network load \
    --cpuset-cpus=0,1 --cpus=2 --memory=1g --memory-swap=1g \
    --env-file "$LOAD_DIR/keys.env" \
    -e RUN_MIGRATIONS=false \
    -e APP_ENV=staging -e TZ=UTC -e LOG_LEVEL=info -e APP_NAME=dripnepal \
    -e APP_URL=https://staging.dripnepal.test \
    -e TRUSTED_PROXY_CIDRS=172.30.0.0/24 \
    -e SESSION_DRIVER=database -e LIMITER_STORE=database -e DRIVE_DISK=fs \
    -e DB_HOST=load-postgres -e DB_PORT=5432 -e DB_USER=dripnepal_app -e DB_PASSWORD=secret \
    -e DB_DATABASE=dripnepal_test -e DB_SSL=false -e DB_POOL_MAX="$pool" \
    -e S3_ENDPOINT=https://storage.staging.dripnepal.test -e S3_REGION=auto \
    -e S3_ACCESS_KEY_ID=load-test -e S3_SECRET_ACCESS_KEY="$(openssl rand -base64 32)" \
    -e S3_BUCKET_PRIVATE=dripnepal-staging-private -e S3_BUCKET_PUBLIC=dripnepal-staging-public \
    -e MEDIA_PUBLIC_URL=https://media.staging.dripnepal.test \
    "$@" >/dev/null
}

# event_loop.mjs is the only thing added to the image's process: it measures how late timers run.
start load-web 8 \
  -p 127.0.0.1:3333:3333 \
  -v "$HERE/event_loop.mjs:/load/event_loop.mjs:ro" \
  -e NODE_OPTIONS=--import=/load/event_loop.mjs \
  "$IMAGE"
start load-worker 4 \
  -v "$LOAD_DIR/mail/authority.pem:/load/authority.pem:ro" \
  -e NODE_EXTRA_CA_CERTS=/load/authority.pem \
  -e SMTP_HOST=load-mail -e SMTP_PORT=1025 -e MAIL_FROM_ADDRESS=no-reply@staging.dripnepal.test \
  "$IMAGE" node ace.js jobs:work

ready=""
for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null http://127.0.0.1:3333/health/ready 2>/dev/null; then
    ready=yes
    break
  fi
  sleep 1
done
if [ -z "$ready" ]; then
  docker logs load-web 2>&1 | tail -40
  echo "::error::T-PERF-001: the app did not answer /health/ready within 60 s"
  exit 1
fi

working=""
for _ in $(seq 1 60); do
  if docker logs load-worker 2>&1 | grep -q 'worker started'; then
    working=yes
    break
  fi
  sleep 1
done
if [ -z "$working" ]; then
  docker logs load-worker 2>&1 | tail -40
  echo "::error::T-PERF-001: the worker did not start within 60 s"
  exit 1
fi
echo "T-PERF-001: web and worker are ready"
