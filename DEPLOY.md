# Deploying DripNepal

**Production runs on [`deploy/vps`](deploy/vps/README.md)** (product owner, 2026-12-26, [risks §2.3](docs/risks-and-open-decisions.md#23-decision-log)): one server that other applications share, behind a Cloudflare Tunnel. Its README has the first deploy, the later releases and the alerts. This file only says where the rest is.

## The rules behind it

[docs/11](docs/11-deployment-and-operations.md) owns them; the host and the database differ from its §1 and §4.5 as the README says. Start with:

- [§1](docs/11-deployment-and-operations.md#1-recommended-cost-conscious-deployment): the recommended host and what is still open (OD-09 and VX-09 block the production choice).
- [§2](docs/11-deployment-and-operations.md#2-environments-and-data-policy): development, CI, staging and production, and which data each may hold.
- [§4](docs/11-deployment-and-operations.md#4-docker-images-and-local-setup): the image, the development Compose file and the staging and production Compose.
- [§5](docs/11-deployment-and-operations.md#5-cicd-and-release-promotion): the pipeline, versioning, the deploy step and [§5.9](docs/11-deployment-and-operations.md#59-first-deploy-of-an-environment), the first deploy of an environment.
- [§6](docs/11-deployment-and-operations.md#6-safe-schema-migrations) to [§11](docs/11-deployment-and-operations.md#11-backup-policy-and-verified-restore): migrations, health checks, jobs, observability, runbooks, backups and restore drills.

The first deploy of any environment also follows the bootstrap checklist of [docs/09 §9.3](docs/09-code-structure-and-engineering-standards.md#93-bootstrap-checklist-first-deploy-of-an-environment), whose first platform admin comes from `node ace platform:create-admin`.

## What is in the repository today

`Dockerfile`, `docker-compose.prod.yml`, `docker/Caddyfile`, `docker/entrypoint.sh` and `.env.production.example` come from the prototype. The image and the environment template are current; `docker-compose.prod.yml` and `docker/Caddyfile` are not a supported deployment (they start no worker, so no email or courier booking would leave). Don't put a server on them.

## On your own machine

- [README.md](README.md#running-it-locally): install, the local database, migrations, reference data and `pnpm dev`. M0 brings it to the five commands of [docs/11 §4.4](docs/11-deployment-and-operations.md#44-local-setup-in-five-commands).
- The `dripnepal-run` skill (`.agents/skills/dripnepal-run/`): what the app serves today (`/dev/design-system` in development, `/health/live`, `/health/ready`) and how to check a production build locally.
- The `dripnepal-testing` skill: the test database and the suites.
