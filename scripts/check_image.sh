#!/bin/sh
# T-OPS-010 (docs/11 §4.2): checks on the production image.
#   1. it runs as a non-root user;
#   2. it holds no .env* file;
#   3. the SSR bundle is present;
#   4. sharp loads and encodes an image: its Linux binary (@img/sharp-*)
#      came with the production install, which runs no scripts (docs/09
#      §10.2, §10.6);
#   5. our private SMS client loads, and nothing of the sign-in that installed
#      it is left: no token in a file, in the build's history or in the
#      environment (docs/09 §10.2);
#   6. it boots: /health/live answers 200 with the image's release, and
#      /health/ready answers 503 because no database is reachable.
# Any further arguments are a command run while the container listens on
# http://127.0.0.1:3399; its failure fails the script. CI passes the
# T-ARCH-002 hydration check (scripts/check_hydration.mjs).
# Usage: scripts/check_image.sh <image> [command ...]
set -eu

IMAGE="$1"
shift
NAME="dripnepal-image-check-$$"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT

fail() {
  echo "T-OPS-010: $1" >&2
  docker logs "$NAME" 2>&1 | tail -40 >&2 || true
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  exit 1
}

uid=$(docker run --rm --entrypoint id "$IMAGE" -u)
[ "$uid" != "0" ] || fail "the image runs as root"

envfiles=$(docker run --rm --entrypoint find "$IMAGE" /app -name '.env*')
[ -z "$envfiles" ] || fail "the image contains env files: $envfiles"

docker run --rm --entrypoint test "$IMAGE" -f /app/public/assets/server/.vite/manifest.json ||
  fail "the SSR bundle manifest /app/public/assets/server/.vite/manifest.json is missing"

docker run --rm -w /app --entrypoint node "$IMAGE" -e "
  import('sharp').then(({ default: sharp }) =>
    sharp({ create: { width: 2, height: 2, channels: 3, background: '#000' } }).webp().toBuffer()
  ).then((webp) => { if (webp.length === 0) process.exit(1) })
" || fail "sharp does not load or encode in the image"

docker run --rm -w /app --entrypoint node "$IMAGE" -e "
  import('@harublank0-0/nest-sms-sdk').then(({ NestSMS }) => { if (!NestSMS) process.exit(1) })
" || fail "the SMS client does not load in the image"

# A token's value, not the setting's name, which pnpm's own code holds.
TOKEN='_authToken=[A-Za-z0-9_-]{16}|gh[pousr]_[A-Za-z0-9]{20}|github_pat_[A-Za-z0-9]{20}'

# Every file of the image, as root. grep answers 1 when it finds nothing; any
# other answer is a failure.
status=0
found=$(docker run --rm --user 0 --entrypoint sh "$IMAGE" -c '
  grep -rlsE "$1" $(find / -mindepth 1 -maxdepth 1 -type d ! -name proc ! -name sys ! -name dev)
' sh "$TOKEN") || status=$?
[ "$status" = "1" ] || fail "a package token is in the image, or the search for one failed ($status): $found"
if { docker history --no-trunc "$IMAGE"; docker inspect --format '{{json .Config}}' "$IMAGE"; } |
  grep -qE "$TOKEN"; then
  fail "the image's history or configuration holds a package token"
fi

# A staging-shaped environment with throwaway keys; nothing listens on DB_HOST.
key() { openssl rand -base64 32; }
docker run -d --name "$NAME" -p 127.0.0.1:3399:3333 \
  -e RUN_MIGRATIONS=false \
  -e APP_ENV=staging -e TZ=UTC -e LOG_LEVEL=info -e APP_NAME=dripnepal \
  -e APP_KEY="$(openssl rand -base64 48)" -e APP_URL=https://staging.dripnepal.test \
  -e TRUSTED_PROXY_CIDRS=172.30.0.0/24 \
  -e SESSION_DRIVER=database -e LIMITER_STORE=database -e DRIVE_DISK=fs \
  -e DB_HOST=127.0.0.1 -e DB_PORT=5432 -e DB_USER=dripnepal_app -e DB_PASSWORD=unused \
  -e DB_DATABASE=dripnepal -e DB_SSL=false -e DB_POOL_MAX=2 \
  -e DATA_ENCRYPTION_KEYS="k1:$(key)" -e DATA_ENCRYPTION_ACTIVE_KEY_ID=k1 \
  -e BLIND_INDEX_KEY="$(key)" -e HMAC_KEY_LIMITER="$(key)" \
  -e HMAC_KEY_AUDIT_IP="$(key)" -e HMAC_KEY_NOTIFY_ADDRESS="$(key)" \
  -e HMAC_KEY_ORDER_LINK="$(key)" -e HMAC_KEY_CHAT_CODE="$(key)" \
  -e HMAC_KEY_CHAT_LINK="$(key)" \
  -e S3_ENDPOINT=https://storage.staging.dripnepal.test -e S3_REGION=auto \
  -e S3_ACCESS_KEY_ID=image-check -e S3_SECRET_ACCESS_KEY="$(key)" \
  -e S3_BUCKET_PRIVATE=dripnepal-staging-private -e S3_BUCKET_PUBLIC=dripnepal-staging-public \
  -e MEDIA_PUBLIC_URL=https://media.staging.dripnepal.test \
  "$IMAGE" >/dev/null

live=""
for _ in $(seq 1 30); do
  live=$(curl -fsS http://127.0.0.1:3399/health/live 2>/dev/null) && break
  sleep 1
done
[ -n "$live" ] || fail "the server did not answer /health/live within 30 s"
release=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$IMAGE" | sed -n 's/^APP_RELEASE=//p')
echo "$live" | grep -q "\"release\":\"$release\"" || fail "/health/live does not report the release $release: $live"

ready=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3399/health/ready)
[ "$ready" = "503" ] || fail "/health/ready answered $ready without a database"

if [ "$#" -gt 0 ]; then
  "$@" || fail "the command run against the image failed: $*"
fi

docker rm -f "$NAME" >/dev/null
echo "T-OPS-010: image checks passed (uid $uid, release $release)"
