#!/bin/sh
# T-PERF-001 (docs/11 §13.3): PostgreSQL as the 1 GiB managed plan has it: one
# CPU, 1 GB and 25 connections, of which 3 are kept for superusers, so 22 are
# left for the app (docs/03 §3.4). It is started here and not as a workflow
# service, because a service cannot be given server settings.
#
# The roles are those of the test jobs of ci.yml (docs/07 §4.10). The password
# is the test placeholder of docker/postgres/init, on a server that only this
# machine reaches.
# Usage: scripts/load/start_postgres.sh
set -eu

if [ "$(nproc)" -lt 4 ]; then
  echo "::error::T-PERF-001 needs 4 CPUs (web and worker 2, PostgreSQL 1, the load 1); this machine has $(nproc)"
  exit 1
fi

# The subnet of docker-compose.prod.yml, which the app trusts as its proxy.
docker network create --subnet 172.30.0.0/24 load >/dev/null

docker run -d --name load-postgres --network load \
  --cpuset-cpus=2 --cpus=1 --memory=1g --memory-swap=1g --shm-size=256m \
  -p 127.0.0.1:5432:5432 \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=secret -e POSTGRES_DB=dripnepal_test \
  docker.io/postgres:18.4 \
  -c max_connections=25 \
  -c shared_buffers=256MB \
  -c shared_preload_libraries=pg_stat_statements \
  -c track_io_timing=on \
  -c track_wal_io_timing=on >/dev/null

# Over TCP: while the image sets itself up, its server listens on the socket only.
ready=""
for _ in $(seq 1 60); do
  if docker exec load-postgres pg_isready -q -h 127.0.0.1 -U postgres -d dripnepal_test; then
    ready=yes
    break
  fi
  sleep 1
done
if [ -z "$ready" ]; then
  docker logs load-postgres 2>&1 | tail -40
  echo "::error::T-PERF-001: PostgreSQL did not start within 60 s"
  exit 1
fi

docker exec -i load-postgres psql -q -v ON_ERROR_STOP=1 -U postgres -d dripnepal_test <<'SQL'
CREATE ROLE dripnepal_migrator LOGIN PASSWORD 'secret' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE dripnepal_app LOGIN PASSWORD 'secret' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE dripnepal_readonly LOGIN PASSWORD 'secret' NOSUPERUSER NOCREATEDB NOCREATEROLE;
GRANT pg_read_all_stats TO dripnepal_readonly;
ALTER DATABASE dripnepal_test OWNER TO dripnepal_migrator;
SQL
echo "T-PERF-001: PostgreSQL is ready"
