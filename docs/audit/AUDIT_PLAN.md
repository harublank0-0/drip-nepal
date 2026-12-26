# Production readiness audit: plan and state

The audit that the product owner asked for on 2026-12-26. This file says what was in scope, how it was checked and what is left, so that another person or agent can go on from here. It is a work record, not a source of rules: the rules are in the document that owns them.

- **Branch:** `audit/production-readiness`, from `main` at `bfb6c41`. Nothing is merged or deployed without the product owner.
- **Rules of the work:** no production data, no destructive step, no change of a commission, settlement, refund or payout rule without approval, small commits, no weakened test, no figure that was not measured.
- **Findings:** [FINDINGS.md](FINDINGS.md), numbered `PA-NN`. The earlier audit of 2026-12-23 ([engineering-audit.md](../audits/engineering-audit.md), `EA-01` to `EA-83`) was read first and is not repeated.
- **Answer to "can it launch":** [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md).

## 1. What the system is

One AdonisJS 7 application with Inertia and React, one PostgreSQL 18 database, and a second process (`worker`) for the jobs. Two points of the request differ from the code:

- **There is no Redis.** Sessions, rate limits and jobs are in PostgreSQL ([ADR-0010](../adr/0010-postgres-jobs-pg-boss-transactional-send.md)).
- **There is no Cloudinary.** Photos are in an S3 store (Cloudflare R2 in production, SeaweedFS in development), behind signed uploads.

What launches first is the single-seller stage R1-S ([12 §9](../12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)): one shop, cash on delivery, the shop's own parcels or Nepal Can Move. The ledger, settlements, payouts, refunds, returns and the sign-up of other vendors are specified and not built.

| Workflow                | Where                                                                              | Money or stock effect                                          |
| ----------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Browse, search, product | `app/modules/catalog`, `storefront/*` pages                                        | none                                                           |
| Cart and quote          | `app/modules/cart`, `app/modules/checkout`                                         | none; the server prices again at every step                    |
| Place an order          | `app/modules/checkout/actions/place_order.ts`                                      | reserves stock, writes the order, its snapshot and the payment |
| Accept, reject, cancel  | `app/modules/orders/actions`                                                       | releases stock, lowers the cash due                            |
| Ship by hand or courier | `app/modules/orders/actions`, `app/modules/logistics`                              | takes the stock at the pickup                                  |
| Courier updates         | `receive_courier_callback.ts`, `jobs/process_courier_event.ts`, the 30-minute poll | moves the parcel, never records cash                           |
| Cash collected          | `app/modules/orders/actions/record_cod_collection.ts`                              | records the cash of one shop order                             |
| Product and stock       | `app/modules/catalog`, `app/modules/inventory`                                     | every change has a row in `inventory_movements`                |
| Chat, email, texts      | `app/modules/messaging`, `app/modules/notifications`                               | none                                                           |
| Operators               | `/admin/logistics`, `/admin/settings`, `node ace platform:*`                       | settings only                                                  |

## 2. Checklist

`[x]` done, `[ ]` left, with the reason.

- [x] Read the architecture, the 21 ADRs, the lifecycles, the threat model, the deployment document and the earlier audit
- [x] Baseline: every static check, the full test run, a production build ([TEST_COVERAGE.md](TEST_COVERAGE.md) §1)
- [x] Money and stock: read every action that changes either, look for a lost or doubled rupee with random simultaneous steps ([FINANCIAL_INTEGRITY.md](FINANCIAL_INTEGRITY.md))
- [x] Nepal Can Move and cash on delivery: booking, callbacks, polling, cancellation, unknown answers
- [x] Security: shop isolation tried on every seller route and tested by removing filters on purpose, other customers' data, uploads, sessions, limits, dependencies, secrets ([SECURITY_AUDIT.md](SECURITY_AUDIT.md))
- [x] Speed: page speed under a slow phone and network, bundles, the server's answer times with 5,000 products and 20,000 orders ([PERFORMANCE_BASELINE.md](PERFORMANCE_BASELINE.md))
- [x] Use and accessibility at 320, 390 and 1280 px, a whole guest order on a phone, the keyboard ([UX_AUDIT.md](UX_AUDIT.md))
- [x] Search engines: titles, canonical links, `robots`, structured data ([UX_AUDIT.md](UX_AUDIT.md) §4)
- [x] Operations: liveness, alerts, release, backup and restore as built
- [ ] On real devices and services: a parcel of Nepal Can Move, an SMS, an Android phone, a screen reader. They need the owner's accounts and hands.
- [ ] A load test at launch volume with the `load` workflow of GitHub on this branch. It needs Docker, which this environment does not have.
- [ ] A restore of a production dump on the server of `deploy/vps`. It needs the server.
- [ ] Repeat §3 whenever one of the deferred money features (ledger, refunds, payouts) is built.

## 3. How to go on

1. Read [FINDINGS.md](FINDINGS.md): a finding that is not "Fixed" says what it waits for.
2. Start PostgreSQL 18 and the tests as the `dripnepal-testing` skill says. Run the money test with several seeds: `MONEY_SEED=7 node ace test concurrency --files=money_and_stock`.
3. To see whether a test notices a missing shop filter, replace one `.where('shop_id', shopId)` with `.whereNotNull('shop_id')`, run `node ace test functional --files=seller_foreign_ids`, and put it back.
4. For speed, follow [PERFORMANCE_BASELINE.md](PERFORMANCE_BASELINE.md) §4 and compare with its figures.
5. Write a new finding with the next number, a test that fails first, the smallest fix, and the evidence.
