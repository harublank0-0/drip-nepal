#!/bin/sh
# T-PERF-001: a mail server for the run, so the worker's emails are sent and not
# only tried. Staging refuses a server without a TLS certificate it can check
# (config/mail.ts), so this makes one for `load-mail`, signed by an authority
# that lives as long as the run and that only the worker trusts
# (NODE_EXTRA_CA_CERTS in start_app.sh). It keeps the messages in its own
# memory, answers at once, which a real provider does not, and runs on the CPU
# of the load.
# Usage: LOAD_DIR=<dir> scripts/load/start_mail.sh
set -eu

: "${LOAD_DIR:?set LOAD_DIR to the folder make_env.sh filled}"
FOLDER="$LOAD_DIR/mail"
mkdir -p "$FOLDER"

openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Load test authority" \
  -keyout "$FOLDER/authority.key" -out "$FOLDER/authority.pem" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=load-mail" \
  -keyout "$FOLDER/server.key" -out "$FOLDER/server.csr" 2>/dev/null
printf 'subjectAltName=DNS:load-mail\n' > "$FOLDER/server.ext"
openssl x509 -req -days 2 -in "$FOLDER/server.csr" -extfile "$FOLDER/server.ext" \
  -CA "$FOLDER/authority.pem" -CAkey "$FOLDER/authority.key" -CAcreateserial \
  -out "$FOLDER/server.pem" 2>/dev/null
rm "$FOLDER/authority.key"
# The users of the containers read these; the folder is on a machine that is thrown away.
chmod 755 "$FOLDER"
chmod 644 "$FOLDER/authority.pem" "$FOLDER/server.pem" "$FOLDER/server.key"

docker run -d --name load-mail --network load --cpuset-cpus=3 --memory=256m \
  -v "$FOLDER/server.pem:/tls/server.pem:ro" -v "$FOLDER/server.key:/tls/server.key:ro" \
  docker.io/axllent/mailpit:v1.33.1 \
  --smtp-tls-cert /tls/server.pem --smtp-tls-key /tls/server.key --smtp-require-starttls \
  --disable-version-check --max 1000 >/dev/null
echo "T-PERF-001: the mail server is up"
