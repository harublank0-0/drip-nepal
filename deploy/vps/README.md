# DripNepal on a shared VPS

One server that also runs other applications. Nothing here publishes a port: a Cloudflare Tunnel
reaches Caddy, which reaches the app. PostgreSQL runs beside it with TLS (production requires it).
This differs from [docs/11](../../docs/11-deployment-and-operations.md) §1 and §4.5 (managed
database, its own host): see the risks decision log of 2026-12-26.

The server builds what it pulls from GitHub. In `/srv/dripnepal`: `app` is a git clone (read it, never
edit in it), `env` holds the secrets and `deployed` names the commit of the last good deploy (`schema`: the one whose migrations last ran).

## First deploy

1. On the server, `sudo install -d -o "$USER" -g "$USER" -m 700 /srv/dripnepal`. Make a key that may only read this repository and clone with it:
   `ssh-keygen -t ed25519 -N '' -f ~/.ssh/dripnepal_deploy`, add the `.pub` file as a read-only
   deploy key on GitHub, then
   `git clone -c core.sshCommand='ssh -i ~/.ssh/dripnepal_deploy -o IdentitiesOnly=yes' git@github.com:harublank0-0/drip-nepal.git /srv/dripnepal/app`
2. `/srv/dripnepal/app/deploy/vps/setup.sh`, then fill in the files it names.
3. In Cloudflare: R2 buckets `dripnepal-production-private`, `-public` (custom domain
   `media.dripnepal.com`) and `-backups`; on the private bucket a CORS rule allowing `PUT` from
   `https://dripnepal.com` with the `content-type` header; a tunnel named `dripnepal`.
4. On the server, `/srv/dripnepal/app/deploy/vps/deploy.sh`. It leaves checkout **off**.
5. In Cloudflare turn on "Always Use HTTPS", then add the tunnel's public hostnames
   `dripnepal.com` and `www.dripnepal.com`, service `http://caddy:80`. Request `/health/live` with a
   forged `X-Forwarded-For: 203.0.113.9`: the app's log (`docker logs dripnepal-web-1`) must show your own address (`T-OPS-006`).
6. Create the admin, from `deploy/vps`:
   `APP_RELEASE=$(cat /srv/dripnepal/deployed) ENV_DIR=/srv/dripnepal/env docker compose run --rm -e DB_POOL_MAX=1 web node ace platform:create-admin --email <operator>`
   Then follow [docs/09 §9.3](../../docs/09-code-structure-and-engineering-standards.md#93-bootstrap-checklist-first-deploy-of-an-environment) steps 8 and 9.
7. Back up and check it, from `deploy/vps`:
   `APP_RELEASE=cron ENV_DIR=/srv/dripnepal/env docker compose run --rm backup`. Set a 35-day
   lifecycle rule on the backup bucket. Then add to `crontab -e` (the times are the host's: check
   with `timedatectl` that it runs in UTC; 22:45 UTC is 04:30 in Nepal):
   `45 22 * * * cd /srv/dripnepal/app/deploy/vps && APP_RELEASE=cron ENV_DIR=/srv/dripnepal/env docker compose run --rm -T backup 2>&1 | logger -t dripnepal-backup`
8. Be told when something breaks: put a heartbeat monitor's address in `env/worker.env` (every 5 minutes, 5 minutes of grace) and
   run `deploy.sh` again, and a Slack webhook in `env/alerts.env`. Then add to `crontab -e`:
   `*/5 * * * * ENV_DIR=/srv/dripnepal/env /srv/dripnepal/app/deploy/vps/alerts.sh 2>&1 | logger -t dripnepal-alerts`
   Try it: `deploy/vps/alerts.sh --test` sends one message. Point an uptime monitor at
   `https://dripnepal.com/health/ready` too.
9. Test sign-up, a photo upload, an email and an order; only then turn checkout on in `/admin/settings`.

Keep a copy of `env/keys.env` in a password manager. A backup cannot be read back into a working
shop without it, and a lost server takes the file with it.

## What the alerts say

`alerts.sh` reads the last minutes of the `web` and `worker` logs and sends the names of the alerts of
[docs/11 §9.7](../../docs/11-deployment-and-operations.md#97-alert-rules) with how many there were, the number of other
errors, and the jobs that gave up (`dlq.*`). A message holds names and numbers only, never a customer's details or an ID:
those are in `docker logs`. Nothing is sent while nothing is wrong, so it does not say that the server is up; the uptime monitor does.

## Later releases

Merge to `main`, then on the server `/srv/dripnepal/app/deploy/vps/deploy.sh`. To go back, give it the
older commit. Going back runs no migration and leaves the database as it is.

Put a value that holds a `$` in single quotes.

Not built yet: restoring a dump onto this stack
(`deploy/backup/restore` is the script; rehearse it before relying on the backups).

The dump and its encrypted copy share 512 MB of memory (`compose.yml`, the `backup` service). Once
the dump nears 250 MB, raise that `size` and `mem_limit`: a backup that fails also stops releases.
