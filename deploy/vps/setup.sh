#!/bin/bash
# Once, on the server: the env files with every generated secret, and the database's certificate.
# It never overwrites a file, so running it again changes nothing. No secret is printed.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
export ENV_DIR=${ENV_DIR:-/srv/dripnepal/env}
export APP_RELEASE=${APP_RELEASE:-setup}
command -v openssl > /dev/null || { echo "openssl is missing" >&2; exit 1; }
mkdir -p "$ENV_DIR"

hex() { openssl rand -hex 24; }
ring() { printf '%s:%s' "$1" "$(key)"; }
key() { openssl rand -base64 32; }
# Writes the file from stdin unless it exists.
new() { if [ -e "$ENV_DIR/$1" ]; then cat > /dev/null; else cat > "$ENV_DIR/$1"; fi; }

for name in POSTGRES MIGRATOR APP READONLY; do
  printf '%s_PASSWORD=%s\n' "$name" "$(hex)"
done | new postgres.env
db() { sed -n "s/^$1=//p" "$ENV_DIR/postgres.env"; }

new keys.env <<EOF
APP_KEY=$(key)
DATA_ENCRYPTION_KEYS=$(ring k1)
DATA_ENCRYPTION_ACTIVE_KEY_ID=k1
BLIND_INDEX_KEY=$(key)
HMAC_KEY_LIMITER=$(key)
HMAC_KEY_AUDIT_IP=$(key)
HMAC_KEY_NOTIFY_ADDRESS=$(key)
HMAC_KEY_ORDER_LINK=$(key)
HMAC_KEY_CHAT_CODE=$(key)
HMAC_KEY_CHAT_LINK=$(key)
COURIER_CALLBACK_KEYS=$(ring c1)
COURIER_CALLBACK_ACTIVE_KEY_ID=c1
EOF

new app.env <<'EOF'
TZ=UTC
NODE_ENV=production
APP_ENV=production
APP_NAME=dripnepal
APP_URL=https://dripnepal.com
HOST=0.0.0.0
PORT=3333
LOG_LEVEL=info
SESSION_DRIVER=database
LIMITER_STORE=database
DRIVE_DISK=fs
TRUSTED_PROXY_CIDRS=172.31.250.2/32,172.31.250.3/32
VITE_APP_NAME=Drip Nepal

# FILL IN: Cloudflare R2.
S3_ENDPOINT=
S3_REGION=auto
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_BUCKET_PRIVATE=dripnepal-production-private
S3_BUCKET_PUBLIC=dripnepal-production-public
MEDIA_PUBLIC_URL=https://media.dripnepal.com

# FILL IN at least one: how customers reach the shop.
SUPPORT_EMAIL=
SUPPORT_PHONE=

GEOCODER_URL=https://nominatim.openstreetmap.org
PLACE_SEARCH_URL=https://photon.komoot.io
MAP_TILES_URL=https://tile.openstreetmap.org/{z}/{x}/{y}.png
COURIER_NCM_PRODUCTION_URL=
EOF

new mail.env <<'EOF'
# FILL IN: the SMTP account.
SMTP_HOST=
SMTP_PORT=587
SMTP_USERNAME=
SMTP_PASSWORD=
MAIL_FROM_ADDRESS=
MAIL_FROM_NAME=DripNepal
EOF

new worker.env <<'EOF'
# FILL IN: the address of a heartbeat monitor that expects a ping every 5 minutes and tells you when
# none came for 10: the worker sends the emails, the texts and the courier bookings.
HEARTBEAT_URL=
EOF

new alerts.env <<'EOF'
# FILL IN: a Slack incoming webhook (or one that takes the same {"text": …}) for alerts.sh.
ALERT_WEBHOOK_URL=
EOF

new tunnel.env <<'EOF'
# FILL IN: the token of the "dripnepal" tunnel.
TUNNEL_TOKEN=
EOF

new backup.env <<'EOF'
# FILL IN: the backup bucket and its own token, the public key of `age-keygen` (the private key
# stays off this server), and the heartbeat address of a monitor.
BACKUP_BUCKET=dripnepal-production-backups
BACKUP_S3_ENDPOINT=
BACKUP_S3_ACCESS_KEY_ID=
BACKUP_S3_SECRET_ACCESS_KEY=
AGE_RECIPIENT=
BACKUP_HEARTBEAT_URL=
EOF

new npmrc <<'EOF'
# FILL IN: a GitHub token that may only read packages, then remove the "# ".
# //npm.pkg.github.com/:_authToken=
EOF

new backup-db.env <<EOF
PGHOST=postgres
PGUSER=dripnepal_migrator
PGPASSWORD=$(db MIGRATOR_PASSWORD)
PGDATABASE=dripnepal_production
PGSSLMODE=verify-full
PGSSLROOTCERT=/certs/ca.crt
EOF

docker compose run --rm certs
# The same certificate for the app, as one line (config/database.ts unfolds it).
ca=$(docker compose run --rm -T --entrypoint cat certs /certs/ca.crt | awk '{printf "%s\\n", $0}')
for pair in "runtime.env dripnepal_app APP_PASSWORD" "migrator.env dripnepal_migrator MIGRATOR_PASSWORD"; do
  read -r file user password <<< "$pair"
  printf '%s\n' DB_HOST=postgres DB_PORT=5432 "DB_USER=$user" "DB_PASSWORD=$(db "$password")" \
    DB_DATABASE=dripnepal_production DB_SSL=true "DB_SSL_CA=$ca" | new "$file"
done

echo "Ready. Fill in app.env, mail.env, worker.env, alerts.env, tunnel.env, backup.env and npmrc in $ENV_DIR"
