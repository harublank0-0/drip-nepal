#!/bin/sh
# T-PERF-001 (docs/11 §13): the throwaway keys of one load test run.
#
#   $LOAD_DIR/keys.env      the app's keys. The seed and the containers read the
#                           same file, because the seed seals and hashes values
#                           that the containers read again (docs/07 §5).
#   $LOAD_DIR/accounts.env  the password of the synthetic accounts, for the seed
#                           and for scripts/load/streams.mjs, never for the app.
#
# Both files stay outside $LOAD_DIR/out, the folder that becomes the artifact.
# Usage: LOAD_DIR=<dir> scripts/load/make_env.sh
set -eu
umask 077

: "${LOAD_DIR:?set LOAD_DIR to a folder outside the repository}"
mkdir -p "$LOAD_DIR/out"

key() { openssl rand -base64 32; }

{
  echo "APP_KEY=$(openssl rand -base64 48 | tr -d '\n')"
  echo "DATA_ENCRYPTION_KEYS=k1:$(key)"
  echo "DATA_ENCRYPTION_ACTIVE_KEY_ID=k1"
  echo "BLIND_INDEX_KEY=$(key)"
  echo "HMAC_KEY_LIMITER=$(key)"
  echo "HMAC_KEY_AUDIT_IP=$(key)"
  echo "HMAC_KEY_NOTIFY_ADDRESS=$(key)"
  echo "HMAC_KEY_ORDER_LINK=$(key)"
  echo "HMAC_KEY_CHAT_CODE=$(key)"
  echo "HMAC_KEY_CHAT_LINK=$(key)"
} > "$LOAD_DIR/keys.env"

echo "LOAD_ACCOUNT_PASSWORD=$(openssl rand -hex 16)" > "$LOAD_DIR/accounts.env"

# Nothing prints these values; the masks are there in case something ever does.
if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
  cat "$LOAD_DIR/keys.env" "$LOAD_DIR/accounts.env" | while IFS= read -r line; do
    value=${line#*=}
    [ "$value" = "k1" ] || echo "::add-mask::${value#k1:}"
  done
fi
echo "T-PERF-001: made the keys of this run"
