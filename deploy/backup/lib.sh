# Shared by run and restore (docs/11 §11.2, §11.5).

# The files of one backup, SHA256SUMS last: a folder that has it is complete.
FILES=(db.dump manifest.tsv anonymized_ids.txt)
SUMS=SHA256SUMS
REMOTE=backup

say() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
fail() {
  say "FAILED: $*" >&2
  exit 1
}

# A command that fails without a reason of its own ends the run the same way.
trap 'fail "line $LINENO of $0"' ERR
export PGCONNECT_TIMEOUT="${PGCONNECT_TIMEOUT:-15}"

need() {
  local name
  for name in "$@"; do
    [ -n "${!name:-}" ] || fail "$name is not set"
  done
}

# The object store, from the env file. rclone reads a remote from variables, so no value of it is
# ever an argument, which other users of the host could read in the list of processes.
storage() {
  need BACKUP_BUCKET BACKUP_S3_ENDPOINT BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY
  export RCLONE_CONFIG=/dev/null
  export RCLONE_CONFIG_BACKUP_TYPE=s3
  export RCLONE_CONFIG_BACKUP_PROVIDER="${BACKUP_S3_PROVIDER:-Cloudflare}"
  export RCLONE_CONFIG_BACKUP_ENDPOINT="$BACKUP_S3_ENDPOINT"
  export RCLONE_CONFIG_BACKUP_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID"
  export RCLONE_CONFIG_BACKUP_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY"
  # The token reaches one bucket and may not create or look for others (docs/11 §3.6, token C).
  export RCLONE_CONFIG_BACKUP_NO_CHECK_BUCKET=true
  export RCLONE_RETRIES="${RCLONE_RETRIES:-3}" RCLONE_LOW_LEVEL_RETRIES="${RCLONE_LOW_LEVEL_RETRIES:-5}"
  export RCLONE_CONTIMEOUT=15s RCLONE_TIMEOUT=2m
}

folder() { printf '%s:%s/db/%s' "$REMOTE" "$BACKUP_BUCKET" "$1"; }

# One value of the database, or nothing.
value() { psql --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 --command="$1"; }
