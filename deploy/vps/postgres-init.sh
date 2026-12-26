#!/bin/bash
# First start of an empty database only: the three roles of docs/07 §4.10 and the database.
set -euo pipefail
# The passwords are read inside psql, never given as arguments.
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres <<'SQL'
\getenv migrator MIGRATOR_PASSWORD
\getenv app APP_PASSWORD
\getenv readonly READONLY_PASSWORD
CREATE ROLE dripnepal_migrator LOGIN PASSWORD :'migrator' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE dripnepal_app LOGIN PASSWORD :'app' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE dripnepal_readonly LOGIN PASSWORD :'readonly' NOSUPERUSER NOCREATEDB NOCREATEROLE;
GRANT pg_read_all_stats TO dripnepal_readonly;
CREATE DATABASE dripnepal_production OWNER dripnepal_migrator;
SQL

# Over the network, TLS only. Takes effect when the server restarts after this script.
cat > "$PGDATA/pg_hba.conf" <<'HBA'
local   all all              trust
hostssl all all 0.0.0.0/0    scram-sha-256
hostssl all all ::/0         scram-sha-256
HBA
