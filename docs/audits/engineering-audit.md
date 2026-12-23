# Engineering audit

A running record of the audit of the whole code base that began on 2026-12-23: what was checked, what was found, what was changed and what is left. It is evidence and a work list, not a source of truth: the rules a fix follows live in the document that owns them, and this file links to them.

- **Branch:** `harublank/engineering-audit`, from `main` at `b45ed97d` (#359). It is not merged or deployed without the product owner.
- **Method:** read a module against the documents, write a test that fails for the suspected defect, fix it with the smallest complete change, run the affected tests, record it here. The whole suite runs at the end of each cycle.
- **Priorities:** P0 security holes, data leaks and data corruption; P1 broken business logic, money and stock errors; P2 application bugs, reliability and missing critical tests; P3 performance and architecture; P4 maintainability, accessibility and polish.

## 1. Baseline (2026-12-23, `b45ed97d`)

| Check                                                                                     | Result                                                                               |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `pnpm typecheck`, `pnpm lint`, `pnpm lint:arch`, `pnpm lint:openapi`, `pnpm format:check` | pass                                                                                 |
| `pnpm test`                                                                               | 6,557 tests, 0 failed (3,400 functional, 2,855 unit, 301 concurrency, 1 performance) |
| `node ace build`, `node scripts/check_bundle.mjs`                                         | pass; the largest storefront page is 206 KB of 250 KB                                |
| CI on `main`                                                                              | pass                                                                                 |

## 2. Findings

| ID    | Priority | Module              | Finding                                                                    | Status |
| ----- | -------- | ------------------- | -------------------------------------------------------------------------- | ------ |
| EA-01 | P2       | platform, identity  | A request still running at sign-out brought the session back               | Fixed  |
| EA-02 | P2       | orders, logistics   | The courier status poll failed in silence                                  | Fixed  |
| EA-03 | P2       | frontend            | A form, map or dialog that did not load left the whole page blank          | Fixed  |
| EA-04 | P2       | platform (requests) | Text that PostgreSQL cannot store, or a body nested too deep, was a 500    | Fixed  |
| EA-05 | P3       | orders (routes)     | A NUL in an order number in the path was a 500                             | Fixed  |
| EA-06 | P3       | messaging           | A chat link that looks like the shop's own site could open another site    | Fixed  |
| EA-07 | P3       | configuration       | Production could start without the proxies it trusts                       | Fixed  |
| EA-08 | P3       | dependencies        | Two open advisories in development tools                                   | Fixed  |
| EA-09 | P3       | orders, logistics   | A courier label that repeats on a later day starts no new read             | Open   |
| EA-10 | P4       | logistics           | A late 401 can mark an account invalid just after its key was replaced     | Open   |
| EA-11 | P4       | HTTP surface        | Storefront pages of a signed-in user carry the name and email, unencrypted | Open   |
| EA-12 | P4       | operations          | The proxy's error log may hold the courier callback URL with its secret    | Open   |
| EA-13 | P4       | orders              | The COD amount mismatch message gives the amount in paisa                  | Open   |
| EA-14 | P4       | identity            | A lint suppression whose reason no longer holds                            | Open   |
| EA-15 | P4       | frontend            | At 320 px the seller header's "Sign out" is cut off at the right edge      | Open   |

No P0 or P1 has been found so far.

### EA-01 A session stays ended

- **Files:** `app/modules/platform/session_store.ts`.
- **Root cause:** `write()` was an upsert. A seller or admin request refreshes a time in the session, so it writes. When `logOut` deleted the row while such a request ran, its write inserted the row again, signed in and without its user tag, and the old cookie worked for up to 2 hours.
- **Reproduction:** in the store test, read with one store, destroy with another, write a changed value with the first: the row was back.
- **Resolution:** a write under the ID the request read only updates its row. A new or regenerated ID still gets its row by the upsert. [07 §3.1](../07-security-threat-model-and-permissions.md).
- **Tests:** `T-SEC-009` in `tests/functional/identity/account_status.spec.ts`; failed before, passes after.
- **Remaining risk:** none known. A password change, "log out everywhere" and account deletion were already safe through the security stamp.

### EA-02 The courier poll says when it learns nothing

- **Files:** `app/modules/orders/jobs/courier_schedules.ts`, `app/modules/logistics/actions/courier_accounts.ts`, `start/jobs.ts`.
- **Root cause:** a failed call and a parcel missing from the answer were both skipped with `continue`. The poll is the safety net for callbacks that Nepal Can Move never sends again, so with an expired key every parcel would have stood still unseen.
- **Reproduction:** script the courier to answer 401, to time out, and to leave a parcel out: no alert, no change of the account.
- **Resolution:** a 401 makes the account `invalid` with one alert; another failure is tried again by the queue and raises an alert after the last try; a parcel left out raises an alert. The other accounts are read all the same. [05 §6.3](../05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment), [11 §9.7](../11-deployment-and-operations.md#97-alert-rules).
- **Tests:** three cases of `T-FUL-113` in `tests/functional/logistics/courier_jobs.spec.ts`.
- **Remaining risk:** `courier.poll_unanswered` repeats every 30 minutes until someone settles the parcel. If that is too loud in practice, group it in the log tool.

### EA-03 A part that does not load costs that part

- **Files:** `inertia/components/common/load_boundary.tsx` (new), `inertia/components/checkout/lazy_forms.tsx`, `inertia/components/account/lazy_address_form.tsx`, `inertia/components/forms/location_pin.tsx`, `inertia/components/track/cancel_package.tsx`.
- **Root cause:** `lazy` throws while React draws when its file does not load, and there was no error boundary anywhere, so React removed the page. It happens on a poor connection and to every tab left open over a deploy. The guest form is the first step of a guest's checkout.
- **Resolution:** a boundary around each part that is drawn with the page; "Cancel order" loads its dialog before it draws it. [08 §8.4](../08-ui-ux-and-design-system.md#84-offline-and-slow-network).
- **Tests:** `T-UI-083` in `tests/unit/ui/load_boundary.spec.ts`, which reads the sources and fails for any new `lazy` part that is neither.
- **Remaining risk:** the test reads sources. The browser check is in §4.

### EA-04 Text that can be stored

- **Files:** `app/middleware/request_body_middleware.ts`, `app/exceptions/to_problem.ts`.
- **Root cause:** the text validators let through a NUL, which PostgreSQL refuses in `text` and `jsonb`, and half of a surrogate pair, which it refuses in `jsonb`. A body of 100,000 nested arrays overflowed the parser's stack, and only a `SyntaxError` was read as the client's fault. Each was a 500 with an error log line.
- **Reproduction:** `signUp` with a NUL in `full_name`; `rejectShopOrder` with a note that ends in half an emoji; the nested body on any operation.
- **Resolution:** one rule for every operation but the two webhook receivers: 422 `invalid_character` on the field, before the validator and the session. A body nested too deep is 422 `malformed_json`. [06 §3.5](../06-api-design.md#35-input-validators-are-allowlists).
- **Tests:** `T-SEC-003` in `tests/functional/platform/request_body.spec.ts` (every operation), `T-IAM-001` and `T-ORD-017` on the real routes.
- **Remaining risk:** the courier callback receiver keeps its own checks; whether a NUL there is a 500 is on the work list (§3). Only a holder of the callback's secret can send one.

### EA-05 An order number that names no order

- **Files:** `start/routes.ts`.
- **Root cause:** the API's order-number parameters were only put in upper case, so `%00` reached the query.
- **Resolution:** a value not shaped like a number is read as the empty string, which no order has, so the answer is exactly the 404 of an unknown number.
- **Tests:** `T-ORD-015` in `my_orders.spec.ts` and `T-SEC-001` in `shop_orders.spec.ts`.

### EA-06 A link in chat that leaves the site

- **Files:** `shared/ui/chat_thread.ts`.
- **Root cause:** a URL on our own origin whose path starts with `//` was turned into a link of its path alone, and `//evil.example/login` as a link is another site.
- **Resolution:** a URL whose path starts with `//` once it is read stays text.
- **Tests:** five cases of `T-UI-071` in `tests/unit/ui/chat_thread.spec.ts`.

### EA-07 Production names the proxies it trusts

- **Files:** `start/env_policy.ts`, `start/env.ts`, `scripts/check_image.sh`, `scripts/check_routes.mjs`.
- **Root cause:** [11 §3.4](../11-deployment-and-operations.md) requires `TRUSTED_PROXY_CIDRS`, and nothing checked it. Without it every visitor has the proxy's address, and limits such as 5 guest orders an hour are shared by the whole site.
- **Resolution:** staging and production refuse to start without it.
- **Tests:** two cases of `T-ARCH-024`.
- **Remaining risk:** with Cloudflare in front, the Caddyfile also needs its `trusted_proxies` block ([11 §4.5](../11-deployment-and-operations.md)). `T-OPS-006` checks it on the server before go-live.

### EA-08 Two advisories

- **Files:** `pnpm-workspace.yaml`, `pnpm-lock.yaml`.
- **Resolution:** hono 4.13.28 (GHSA-fchq-xxfc-3c5m, low) and postcss-selector-parser 7.2.1 (GHSA-67xj-gfww-g738, medium), through the overrides of [09 §10.2](../09-code-structure-and-engineering-standards.md#102-lockfile-version-ranges-and-install-behaviour). Both are development tools that the image does not install.

## 3. Work list

Open findings of §2, and what has not been read yet:

- **EA-09.** `eventKeys.poll` keeps one row for a parcel and label, for good, and a trigger is closed by any history read, even one that does not hold its label yet. A second "Sent for Delivery" then waits for the next new label. The replay catches up in order, so nothing is lost, only late. The key is documented ([04a §9.14](../04a-data-dictionary-tables.md#914-courier_events)); a change must respect the courier's daily quota.
- **EA-10.** `markAccountInvalid` matches the account and `active`. Matching the version the call was made with would close it.
- **EA-11.** The `user` prop carries `email` and `full_name` on every page, and only account, auth, seller and admin pages use them. Sending them there alone is the smallest fix.
- **EA-12.** `docker/Caddyfile` has no `log` directive; check what Caddy writes for a failed upstream request.
- **EA-13 to EA-15.** Small; see §2.
- **Not read yet:** the admin courier controllers, the sitemap, the remaining transformers and validators, the migrations against [04a](../04a-data-dictionary-tables.md), most page components, `load.yml`, and the quality of the existing tests.

## 4. Checks after each cycle

| Cycle | Date       | Result                                                                                         |
| ----- | ---------- | ---------------------------------------------------------------------------------------------- |
| 1     | 2026-12-23 | Whole test suite: 0 failed; types, lint, module rules, API document, build and page sizes pass |

## 5. How to resume

1. Check out `harublank/engineering-audit` in a worktree with packages of its own (`pnpm install --frozen-lockfile`), with the local PostgreSQL and SeaweedFS running.
2. Read §2 for what is open and §3 for what is unread.
3. Run a single test file with `node ace test <suite> --files=<path> --reporters=ndjson`: piped output hides the failures of the other reporters.
