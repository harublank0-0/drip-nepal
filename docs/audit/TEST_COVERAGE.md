# Production readiness audit: tests

Part of the audit of 2026-12-26 ([plan](AUDIT_PLAN.md)). The strategy and the list of test IDs are in [10](../10-testing-and-quality-gates.md).

## 1. The state found, at `bfb6c41`

- **All tests:** 7,503 in 456 files (unit, functional, concurrency on a real PostgreSQL 18.7): 7,495 passed, 8 skipped, 0 failed, in 14 minutes. The skipped ones need the S3 server or a switch.
- **All static checks passed:** TypeScript for server and pages, ESLint, module borders, Prettier, OpenAPI, and the 13 check scripts of the repository.
- The private SMS package cannot be installed here, so a stand-in took its place. Its own calls are tested in CI only.

## 2. What was added

| Test                           | What it guards                                                                                        |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `T-PAY-012` (new)              | Money and stock after random simultaneous steps ([FINANCIAL_INTEGRITY.md](FINANCIAL_INTEGRITY.md) §2) |
| `T-SEC-001` (more)             | Every page, list and export of a shop holds nothing of another one, and does not change with it       |
| `T-FUL-108` (more)             | The courier's other cash amount raises one alert and changes nothing                                  |
| `T-OPS-036`, `T-OPS-037` (new) | The heartbeat and the server's alerts                                                                 |
| `T-PERF-004` (new)             | A year's report takes one pass                                                                        |
| `T-UI-036` (more)              | The canonical link of the legal pages                                                                 |

`T-OPS-025` was changed: it asked that every queue has a rule for its failed jobs, and the heartbeat has none by design. It now names that one exception, and still fails for any other.

**After the changes:** 7,516 tests (3,304 unit, 3,894 functional, 318 concurrency), 0 failed, 0 skipped (the S3 server was running this time), run in six parts on three databases. The static checks pass as before. Changes made after that run touch the money test, the server's alert and deploy scripts, their tests and texts; the money test and the alert tests were run again.

## 3. Where tests do not reach

- **The outside:** Nepal Can Move, the SMS and mail servers are stand-ins in tests. What the courier really answers is unverified (VX-16).
- **The browser:** CI opens the storefront pages and measures them, but no test clicks through a whole order. In this audit it was done once with a script. A test of "guest places an order on a phone" would be the most useful next one.
- **Real devices:** phones, screen readers, printers.
- **Registered and not written:** 101 of 540 test IDs belong to parts that are not built (ledger, refunds, returns, vendors). `node scripts/check_test_ids.mjs` lists them.
