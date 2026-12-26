# Production readiness audit: findings

The findings of the audit of 2026-12-26 ([plan](AUDIT_PLAN.md)). **P0** stops everything: money or data is lost or exposed now. **P1** must be fixed before the launch. **P2** should be fixed soon. **P3** is small, or waits for a later milestone. "Verified" means that it was reproduced or read in the code beyond doubt; "suspected" says what is missing for that.

**Result: no P0, two P1, both fixed in code.** Each P1 needs one address from the product owner before it works in production (PA-01, PA-02).

| ID    | Severity | Finding                                                                     | Kind      | Status                               |
| ----- | -------- | --------------------------------------------------------------------------- | --------- | ------------------------------------ |
| PA-01 | P1       | Nobody would learn that the worker is dead                                  | Verified  | Fixed; needs a monitor's address     |
| PA-02 | P1       | Alerts were only lines in a log that nobody reads                           | Verified  | Fixed; needs a webhook's address     |
| PA-03 | P2       | A release was called good while its worker could not start                  | Verified  | Fixed                                |
| PA-04 | P2       | Nothing in production could say whether money and stock add up              | Verified  | Fixed (a check to run by hand)       |
| PA-05 | P2       | The courier's cash amount was never compared with ours                      | Verified  | Fixed (an alert, no change of money) |
| PA-06 | P2       | A missing shop filter on a list, count or price would have passed the tests | Verified  | Fixed; no leak existed               |
| PA-16 | P2       | A year's sales report froze the whole shop for 13 seconds                   | Verified  | Fixed, 0.4 s                         |
| PA-07 | P2       | A restore on the production server was never practised                      | Verified  | Open, needs the server               |
| PA-08 | P3       | The deployment guide described another setup                                | Verified  | Fixed                                |
| PA-09 | P3       | The legal pages had no canonical link                                       | Verified  | Fixed                                |
| PA-10 | P3       | Courier updates that wait for a person are on no page                       | Verified  | Open, planned for M7                 |
| PA-11 | P3       | Development tools with known advisories                                     | Verified  | Open, not in production              |
| PA-12 | P3       | The commission is rounded by two copies of one formula                      | Verified  | Open, both give the same result      |
| PA-13 | P3       | A rule of the load test would be wrong after a partial rejection            | Suspected | Open, the load test never does that  |
| PA-14 | P3       | The nightly backup and a release can run at the same time                   | Suspected | Open                                 |
| PA-15 | P3       | A page can be pressed some seconds before it reacts on a slow phone         | Verified  | Open, accepted trade                 |
| PA-17 | P3       | A year's report of a very large shop sends 3 MB                             | Verified  | Open                                 |

## PA-01 Nobody would learn that the worker is dead (P1)

- **Files:** `app/modules/platform/jobs/heartbeat.ts`, `app/modules/platform/providers/heartbeat_monitor.ts`, `config/monitoring.ts`, `start/jobs.ts`, `app/modules/platform/jobs.ts`.
- **Reproduction:** stop the worker. The shop still takes orders and `/health/ready` still answers `ok`, but no email, text, courier update or expiry runs, and nothing reports it. `grep -r heartbeat app` found nothing at `bfb6c41`.
- **Cause:** [11 §7.2](../11-deployment-and-operations.md#72-worker-liveness) relies on `platform.heartbeat`, planned for M7 and not moved into the earlier launch.
- **Business impact:** orders come in and nobody is told, until a customer calls.
- **Fix:** the worker calls an uptime monitor every 5 minutes; when the calls stop, the monitor tells the owner.
- **Evidence:** `T-OPS-036`; the address never reaches a log.
- **Status:** fixed. **It works only once `HEARTBEAT_URL` is in `worker.env`.** The release warns while it is empty.

## PA-02 Alerts were only lines in a log (P1)

- **Files:** `deploy/vps/alerts.sh`, `deploy/vps/setup.sh`, `deploy/vps/README.md`.
- **Reproduction:** `raiseAlert` has 25 callers, among them "the courier may or may not have the parcel" and "a refused courier key". On `deploy/vps` the line goes to Docker's log and no further.
- **Cause:** [11 §9.1](../11-deployment-and-operations.md#91-tools) assumes a log service and an error tracker that have no account yet.
- **Business impact:** a parcel is booked twice or not at all, or courier updates stop, and nobody looks.
- **Fix:** a script on the server reads the logs every 5 minutes and sends names and counts, without any ID or personal value, to one webhook such as Slack's.
- **Evidence:** `T-OPS-037`.
- **Status:** fixed. **It works only once `ALERT_WEBHOOK_URL` is in `alerts.env` and the cron line is installed** ([deploy/vps/README.md](../../deploy/vps/README.md), step 8). When a release replaces a container, the last minutes of its log can be missed; the log service of 11 §9.1 closes that.

## PA-03 A release was called good while its worker could not start (P2)

- **Files:** `deploy/vps/deploy.sh`.
- **Reproduction:** give the worker a wrong setting. `docker compose up -d` returns at once and the script printed that the release was done.
- **Cause:** only `web` has a health check.
- **Business impact:** as PA-01, from the minute of a release.
- **Fix:** the script waits up to 60 seconds for the worker's line "worker started" and fails without it.
- **Evidence:** its check answered right for a running, a silent, a restarting and a missing worker with a stand-in for Docker; not run against Docker, which this environment does not have.
- **Status:** fixed, and to be watched at the next release.

## PA-04 Nothing could say whether money and stock add up (P2)

- **Files:** `scripts/integrity/money_and_stock.sql`, `tests/concurrency/orders/money_and_stock.spec.ts`.
- **Reproduction:** each table's checks look at one row. A repair by hand could leave an order that differs from its lines, and nothing would show it. The check planned for it ([05 §5.10](../05-order-payment-and-inventory-lifecycles.md)) is deferred.
- **Business impact:** a wrong cash amount or a wrong stock is found by a customer or at the end of the year.
- **Fix:** one read-only query with 12 rules between orders, payments, stock and parcels, and the runbook [11 §10.22](../11-deployment-and-operations.md#1022-do-money-and-stock-still-add-up-r1-s). It never repairs.
- **Evidence:** `T-PAY-012`: 30 orders and 14 rounds of simultaneous random steps keep every rule, with twelve different seeds. When one rejection was changed to give back one paisa too little, the test failed.
- **Status:** fixed.

## PA-05 The courier's cash amount was never compared with ours (P2)

- **Files:** `app/modules/orders/jobs/process_courier_event.ts`.
- **Reproduction:** let the courier's own record of a delivered parcel say Rs 999 where we told it Rs 1,100. The parcel became "delivered" and nothing was said.
- **Cause:** the record is read before each delivery for another reason (returns), and its amount was ignored.
- **Business impact:** a shop records the full cash and learns of the difference when the courier pays out.
- **Fix:** the alert `courier.cod_amount_differs` with both amounts. The delivery is still recorded and no amount changes: what to do then is a decision of the product owner (OD-07).
- **Evidence:** a new case of `T-FUL-108`: equal, unknown and different amounts. What Nepal Can Move really sends there is unverified (VX-16).
- **Status:** fixed.

## PA-06 A missing shop filter could have passed the tests (P2)

- **Files:** `tests/functional/shops/seller_foreign_ids.spec.ts`, `tests/functional/catalog/storefront_product_page.spec.ts`.
- **Reproduction:** in 28 queries the shop filter was removed on purpose, one at a time. Five of the faults passed the tests that were run and changed what a seller or customer reads: the courier settings, the shipping rates, the product page's delivery prices, the count of unread chats, and the switch of chat emails. The code itself is right: this is a gap of the tests, and no data leaked.
- **Cause:** the tests asked for foreign IDs in a path, and not whether a page without an ID holds something of another shop.
- **Business impact:** none today. A later mistake in one of them could have shown one shop another one's courier account.
- **Fix:** every seller page, list and export that takes no ID is read twice, before and after another shop gets orders, chats and settings; it may not name that shop and may not change.
- **Evidence:** each of the five faults now fails a test ([SECURITY_AUDIT.md](SECURITY_AUDIT.md) §2).
- **Status:** fixed.

## PA-16 A year's sales report froze the whole shop for 13 seconds (P2)

- **Files:** `app/modules/catalog/domain/variant_labels.ts`, `app/modules/catalog/queries.ts`.
- **Reproduction:** with the data of the load test (5,000 products, 20,000 orders, 12,000 of them in one shop), open Reports and choose a year. The answer took 13.3 seconds, three months 5.2 seconds. The database was idle: the time went into the web process, which answers nobody else meanwhile.
- **Cause:** to name each size that sold, the code went through the options of every size again: twice the sizes took four times as long.
- **Business impact:** one press by the seller stops the shop for every customer. A shop with a few hundred products would hardly notice it, and it would come with success.
- **Fix:** the options are grouped once.
- **Evidence:** the same report takes 0.43 seconds, three months 0.29 seconds. `T-PERF-004` fails on the old code (7.8 seconds for 20,000 sizes) and passes on the new.
- **Status:** fixed.

## PA-07 A restore on the production server was never practised (P2)

- **Files:** `deploy/backup`, `deploy/vps`.
- **Reproduction:** CI restores a dump into a fresh PostgreSQL at each pull request (`T-OPS-035`). Nobody has taken the nightly dump from R2 back into the server's own containers, with its own passwords and paths.
- **Business impact:** the first try would be during an outage.
- **Fix:** one hour on the server, following [11 §11](../11-deployment-and-operations.md), into a second database beside the live one, then `money_and_stock.sql` on it.
- **Status:** open. It needs the server and the owner.

## PA-08 The deployment guide described another setup (P3)

- **Files:** `DEPLOY.md`. It told the reader to use `docker-compose.prod.yml`, which starts no worker. It now points to `deploy/vps`. **Status:** fixed.

## PA-09 The legal pages had no canonical link (P3)

- **Files:** `legal_documents_controller.ts`, `legal_document.tsx`. [01 AC-FR-SRCH-005-2](../01-product-requirements.md) asks for one on every storefront page; `/legal/terms` had none, so a link with tracking words counted as another page. **Evidence:** `T-UI-036`. **Status:** fixed.

## PA-10 Courier updates that wait for a person are on no page (P3)

- A courier update with an unknown word is held, and raises an alert. To see and close it, someone runs SQL by the runbook [11 §10.21](../11-deployment-and-operations.md). **Impact:** slow, and only a developer can do it. **Status:** open; the page belongs to M7.

## PA-11 Development tools with known advisories (P3)

- `pnpm audit`: `zod` 3.25.76 (high, inside the `shadcn` command, accepted in `pnpm-workspace.yaml`) and `semver` 6.3.1 and 7.8.5 (moderate, GHSA-rfgr-cjwv-66j6, inside ESLint's plugins). `pnpm audit --prod` finds nothing: production has `semver` 7.8.6 and `zod` 4. **Impact:** none for customers. **Status:** open. An override needs a lockfile update by someone who can read the private SMS package.

## PA-12 The commission is rounded by two copies of one formula (P3)

- `commissionMinor` and `mulDivHalfUp` both round half up in integers. They agree, so no amount is wrong; a later change of one alone would split them. **Status:** open. Join them when the ledger is built, since it needs the same rule.

## PA-13 A rule of the load test would be wrong after a partial rejection (P3, suspected)

- `scripts/load/sql/invariants.sql` expects the units of a line and of its reservations to be equal. After a partial rejection they differ, rightly. The load test never rejects, so it was not seen to fail. **Status:** open.

## PA-14 The nightly backup and a release can run at the same time (P3, suspected)

- Nothing keeps them apart. `pg_dump` reads one consistent moment, so the dump is sound, but a migration that needs a strong lock would wait for it, and the release with it. **Fix:** do not release around 22:45 of the server's clock (04:30 in Nepal), or let both take one `flock`. **Status:** open.

## PA-15 A page can be pressed some seconds before it reacts (P3)

- On a slow phone and network the page is readable after 1.3 to 2.3 seconds and its buttons work after 3.5 to 4.1 ([PERFORMANCE_BASELINE.md](PERFORMANCE_BASELINE.md) §2). Links work at once; "Add to cart" does not. Three ways to shorten it were measured and none helped. **Status:** open, accepted: a real gain needs less JavaScript, and that is work of its own.

## PA-17 A year's report of a very large shop sends 3 MB (P3)

- With 4,000 products sold in a year the Reports page holds every one of them, 3 MB before compression, and shows the first few until "Show all". A month is 189 KB. **Impact:** a slow page for a seller of that size only. **Status:** open. Page the list on the server when a shop comes near it.
