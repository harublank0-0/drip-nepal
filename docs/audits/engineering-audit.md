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

| ID    | Priority | Module                  | Finding                                                                                                                                                                                                                                                                                                                                    | Status        |
| ----- | -------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| EA-01 | P2       | platform, identity      | A request still running at sign-out brought the session back                                                                                                                                                                                                                                                                               | Fixed         |
| EA-02 | P2       | orders, logistics       | The courier status poll failed in silence                                                                                                                                                                                                                                                                                                  | Fixed         |
| EA-03 | P2       | frontend                | A form, map or dialog that did not load left the whole page blank                                                                                                                                                                                                                                                                          | Fixed         |
| EA-04 | P2       | platform (requests)     | Text that PostgreSQL cannot store, or a body nested too deep, was a 500                                                                                                                                                                                                                                                                    | Fixed         |
| EA-05 | P3       | orders (routes)         | A NUL in an order number in the path was a 500                                                                                                                                                                                                                                                                                             | Fixed         |
| EA-06 | P3       | messaging               | A chat link that looks like the shop's own site could open another site                                                                                                                                                                                                                                                                    | Fixed         |
| EA-07 | P3       | configuration           | Production could start without the proxies it trusts                                                                                                                                                                                                                                                                                       | Fixed         |
| EA-08 | P3       | dependencies            | Two open advisories in development tools                                                                                                                                                                                                                                                                                                   | Fixed         |
| EA-09 | P3       | orders, logistics       | A courier label that repeats on a later day starts no new read                                                                                                                                                                                                                                                                             | Fixed         |
| EA-10 | P4       | logistics               | A late 401 can mark an account invalid just after its key was replaced                                                                                                                                                                                                                                                                     | Accepted      |
| EA-11 | P4       | HTTP surface            | Storefront pages of a signed-in user carry the name and email, unencrypted                                                                                                                                                                                                                                                                 | Fixed         |
| EA-12 | P4       | operations              | The proxy's error log may hold the courier callback URL with its secret                                                                                                                                                                                                                                                                    | Fixed         |
| EA-13 | P4       | orders                  | The COD amount mismatch message gives the amount in paisa                                                                                                                                                                                                                                                                                  | Fixed         |
| EA-14 | P4       | identity                | A lint suppression whose reason no longer holds                                                                                                                                                                                                                                                                                            | Fixed         |
| EA-15 | P4       | frontend                | At 320 px the seller header's "Sign out" is cut off at the right edge                                                                                                                                                                                                                                                                      | Fixed         |
| EA-16 | P2       | platform                | The hourly purge of idempotency keys was specified and never built                                                                                                                                                                                                                                                                         | Fixed         |
| EA-17 | P2       | frontend                | After a deploy an open page saved changes and went on showing the old values                                                                                                                                                                                                                                                               | Fixed         |
| EA-18 | P2       | frontend (checkout)     | "Placing order…" stayed for good when the page after a placed order did not open                                                                                                                                                                                                                                                           | Fixed         |
| EA-19 | P2       | frontend (seller)       | What was typed during a save was wiped when the answer came                                                                                                                                                                                                                                                                                | Fixed         |
| EA-20 | P2       | frontend (API client)   | The HTTP library repeated a failed PUT or DELETE by itself                                                                                                                                                                                                                                                                                 | Fixed         |
| EA-21 | P3       | frontend (stock)        | A stock adjustment could be made twice after a lost answer                                                                                                                                                                                                                                                                                 | Fixed         |
| EA-22 | P3       | frontend (cart)         | A guest's first press in the cart failed after 2 idle hours                                                                                                                                                                                                                                                                                | Fixed         |
| EA-23 | P3       | frontend                | Three failures were not said, or not where the person looks                                                                                                                                                                                                                                                                                | Fixed         |
| EA-24 | P4       | frontend                | Focus lost in three places, an address kept after account deletion, a wrong cash label                                                                                                                                                                                                                                                     | Fixed         |
| EA-25 | P1       | logistics               | Nepal Can Move was sent the customer's phone in a form its document does not have                                                                                                                                                                                                                                                          | Fixed         |
| EA-26 | P2       | orders (pages)          | A delivered package still asked the customer for its cash                                                                                                                                                                                                                                                                                  | Fixed         |
| EA-27 | P2       | operations (docs)       | A deploy by the documented env files would have stopped before the migrations                                                                                                                                                                                                                                                              | Fixed         |
| EA-28 | P2       | frontend (seller)       | A save could keep half of a choice, or be refused for a size deleted by the save before                                                                                                                                                                                                                                                    | Fixed         |
| EA-29 | P2       | frontend (stock)        | A second stock adjustment of the same size could be taken for the first one                                                                                                                                                                                                                                                                | Fixed         |
| EA-30 | P3       | identity                | EA-01 left one way for an ended session to be written back                                                                                                                                                                                                                                                                                 | Fixed         |
| EA-31 | P3       | orders                  | A failed pickup was recorded on another line of the courier's history                                                                                                                                                                                                                                                                      | Fixed         |
| EA-32 | P3       | orders                  | The poll said nothing of a suspended account's refused key, and repeated a lost parcel                                                                                                                                                                                                                                                     | Fixed         |
| EA-33 | P4       | frontend                | The new-version notice flashed on leaving, and the cart's dialog showed an old message                                                                                                                                                                                                                                                     | Fixed         |
| EA-34 | P2       | tests                   | Rules registered in docs/10 had no test: permissions, tenancy, contract, order records                                                                                                                                                                                                                                                     | Fixed         |
| EA-35 | P2       | operations (docs)       | The list of production variables left out ones that boot or the courier needs                                                                                                                                                                                                                                                              | Fixed         |
| EA-36 | P2       | logistics               | Staging refused Nepal Can Move's demo accounts, so no parcel could be rehearsed there                                                                                                                                                                                                                                                      | Fixed         |
| EA-37 | P3       | orders                  | EA-02's alert would fire for ordinary parcels that wait for their pickup                                                                                                                                                                                                                                                                   | Fixed         |
| EA-38 | P3       | logistics               | One odd or repeated value in the courier's branch list stopped the whole sync                                                                                                                                                                                                                                                              | Fixed         |
| EA-39 | P4       | tests                   | One check of another shop's IDs could not fail                                                                                                                                                                                                                                                                                             | Fixed         |
| EA-40 | P4       | admin (pages)           | The admin's courier accounts page did not forbid storing it                                                                                                                                                                                                                                                                                | Fixed         |
| EA-41 | P4       | catalog (pages)         | A redirect that also sets the session cookie said that shared caches may keep it                                                                                                                                                                                                                                                           | Fixed         |
| EA-42 | P2       | orders                  | A delivery whose return check failed could never be recorded                                                                                                                                                                                                                                                                               | Fixed         |
| EA-43 | P2       | orders (pages)          | The steps of a courier's parcel were on no timeline                                                                                                                                                                                                                                                                                        | Fixed         |
| EA-44 | P3       | checkout (pages)        | The order-complete page asked for the cash after the delivery                                                                                                                                                                                                                                                                              | Fixed         |
| EA-45 | P2       | catalog (seller)        | A stocked product without options could not be sold again after "Archive" and "Restore"                                                                                                                                                                                                                                                    | Fixed         |
| EA-46 | P2       | catalog (pages)         | The product page listed delivery to zones the shop does not deliver to                                                                                                                                                                                                                                                                     | Fixed         |
| EA-47 | P2       | catalog (pages)         | The product page gave the fallback fee as the delivery fee                                                                                                                                                                                                                                                                                 | Fixed         |
| EA-48 | P4       | notifications           | A "New order" email held back by an outage is sent after the cancellation                                                                                                                                                                                                                                                                  | Fixed         |
| EA-49 | P4       | orders                  | One pickup without stock raised its alert 96 times a day                                                                                                                                                                                                                                                                                   | Fixed         |
| EA-50 | P2       | checkout (pages)        | A saved address deleted meanwhile locked checkout in that tab for up to 72 hours                                                                                                                                                                                                                                                           | Fixed         |
| EA-51 | P2       | orders (operations)     | A held courier update could only be closed, so its parcel could never go on                                                                                                                                                                                                                                                                | Fixed         |
| EA-52 | P3       | frontend                | After 2 idle hours a guest's forms were refused, and a cancel with the right number was called wrong                                                                                                                                                                                                                                       | Fixed         |
| EA-53 | P3       | frontend (accounts)     | A sign-up or new password whose next page did not open looked as if nothing had happened                                                                                                                                                                                                                                                   | Fixed         |
| EA-54 | P4       | frontend (accounts)     | A phone number typed while the profile was saved was wiped                                                                                                                                                                                                                                                                                 | Fixed         |
| EA-55 | P2       | catalog (seller)        | A draft that was stocked before its sizes were chosen can be neither published nor archived                                                                                                                                                                                                                                                | Fixed         |
| EA-56 | P3       | CI                      | No check opened a storefront page in a browser: a page that breaks at its start would pass                                                                                                                                                                                                                                                 | Fixed         |
| EA-57 | P3       | frontend                | The fix of EA-52 was incomplete: after a mistyped number, the chat or another tab, a guest's right number was still called wrong                                                                                                                                                                                                           | Fixed         |
| EA-58 | P2       | notifications (seller)  | No email told the shop that a courier refused its booking, or that a returned parcel is back                                                                                                                                                                                                                                               | Fixed         |
| EA-59 | P2       | orders (account page)   | A signed-in customer's order page showed no delivery estimate, no deadline for the shop and no delivery fee                                                                                                                                                                                                                                | Fixed         |
| EA-60 | P3       | storefront              | An imported product showed its country as a code, such as "CN"                                                                                                                                                                                                                                                                             | Fixed         |
| EA-61 | P4       | cart, checkout          | Prices were labelled tax-inclusive on the product page only                                                                                                                                                                                                                                                                                | Fixed         |
| EA-62 | P4       | CI                      | The test that forbids an operation to act as another user did not exist (01 AC-FR-ADM-008-1)                                                                                                                                                                                                                                               | Fixed         |
| EA-63 | P2       | orders                  | The return and warranty terms that applied at checkout are not kept with the order (01 REG-07)                                                                                                                                                                                                                                             | Fixed         |
| EA-64 | P4       | emails, storefront      | The same delivery estimate read "within 1 day" at checkout and "0 to 1 day" on the product page and in the email                                                                                                                                                                                                                           | Fixed         |
| EA-65 | P4       | notifications           | The "New order" email opened the seller home, not the order it is about                                                                                                                                                                                                                                                                    | Fixed         |
| EA-66 | P3       | tests                   | The log redaction test took its list from the setting it checks, so a dropped path passed                                                                                                                                                                                                                                                  | Fixed         |
| EA-67 | P4       | frontend                | After a visit that ends on an error page, the focus did not move to its heading                                                                                                                                                                                                                                                            | Fixed         |
| EA-68 | P2       | operations, admin       | The runbook has the owner turn checkout off on a settings page that is not built                                                                                                                                                                                                                                                           | Open: go-live |
| EA-69 | P4       | logistics               | A pickup contact or courier account named with one emoji answered 500, and these names were not normalised                                                                                                                                                                                                                                 | Fixed         |
| EA-70 | P4       | docs                    | The first-deploy check expected 14 settings where the seeder writes 22                                                                                                                                                                                                                                                                     | Fixed         |
| EA-71 | P3       | checkout                | An account order whose cash was recorded as not collected counts against the customer's three open COD orders for good                                                                                                                                                                                                                     | Fixed         |
| EA-72 | P2       | seller products         | With a product open on two devices, saving one part could put back an old price, text or photo set, or remove a size                                                                                                                                                                                                                       | Fixed         |
| EA-73 | P4       | docs                    | The first deploy asked for steps in an order that could not work, and three places counted on a settings page that is not built                                                                                                                                                                                                            | Fixed         |
| EA-74 | P2       | seller products         | A photo's text, colour, place or removal changed while "Save photos" ran was undone under "Photos saved."                                                                                                                                                                                                                                  | Fixed         |
| EA-75 | P2       | seller lists            | A shop whose products are all archived, or whose last page had just emptied, read "Add your first product"; archived products could then not be reached                                                                                                                                                                                    | Fixed         |
| EA-76 | P3       | Checkout                | A guest's number or address corrected while "Continue" was loading was dropped: the review and the order had the old one                                                                                                                                                                                                                   | Fixed         |
| EA-77 | P3       | Courier settings        | A choice of courier made while another was being saved was lost under "saved", and a quick second save was refused as someone else's change                                                                                                                                                                                                | Fixed         |
| EA-78 | P3       | Checkout                | A second tab still on step 1 after the order was placed said that the cart was empty, not that the order was placed                                                                                                                                                                                                                        | Fixed         |
| EA-79 | P3       | Address lists           | A pickup or delivery address replaced elsewhere stayed in the list after "The list has been updated"                                                                                                                                                                                                                                       | Fixed         |
| EA-80 | P4       | Forms                   | Seven smaller ones: a set of delivery settings put back by a 412; a new photo moved behind the saved ones; "Discard mine" that looked off during an upload; a consent withdrawn right after a save answered "no changes"; an address saved twice in the checkout; "No messages yet" on an older page; a right code whose page did not open | Fixed         |
| EA-81 | P3       | Checkout, address lists | Three gaps in the fixes of EA-78 to EA-80: "Cancel" on an address form could put the error page over the checkout while the server failed; an address could still be saved twice while its list loaded; the review step said that the cart was empty after another tab had ordered                                                         | Fixed         |
| EA-82 | P4       | Forms                   | Three smaller ones: a right two-step code could be sent again and refused while the next page opened, and the message after a page that did not open had no focus; an error about an old phone number stood under the corrected one; an arrow key's place could overwrite a later tap on the map                                           | Fixed         |
| EA-83 | P3       | seller (product editor) | A restored product without options counts as changed as soon as the editor opens, so "Archive" there answers "Save or undo your changes first"                                                                                                                                                                                             | Fixed         |

No P0 has been found. The one P1 is EA-25.

### EA-01 A session stays ended

- **Files:** `app/modules/platform/session_store.ts`.
- **Root cause:** `write()` was an upsert. A seller or admin request refreshes a time in the session, so it writes. When `logOut` deleted the row while such a request ran, its write inserted the row again, signed in and without its user tag, and the old cookie worked for up to 2 hours.
- **Reproduction:** in the store test, read with one store, destroy with another, write a changed value with the first: the row was back.
- **Resolution:** a write under the ID the request read only updates its row. A new or regenerated ID still gets its row by the upsert. [07 §3.1](../07-security-threat-model-and-permissions.md).
- **Tests:** `T-SEC-009` in `tests/functional/identity/account_status.spec.ts`; failed before, passes after.
- **Remaining risk:** one more way was found in cycle 3 and closed ([EA-30](#ea-30-the-rest-of-a-sessions-end)). A password change, "log out everywhere" and account deletion were already safe through the security stamp.

### EA-02 The courier poll says when it learns nothing

- **Files:** `app/modules/orders/jobs/courier_schedules.ts`, `app/modules/logistics/actions/courier_accounts.ts`, `start/jobs.ts`.
- **Root cause:** a failed call and a parcel missing from the answer were both skipped with `continue`. The poll is the safety net for callbacks that Nepal Can Move never sends again, so with an expired key every parcel would have stood still unseen.
- **Reproduction:** script the courier to answer 401, to time out, and to leave a parcel out: no alert, no change of the account.
- **Resolution:** a 401 makes the account `invalid` with one alert; another failure is tried again by the queue and raises an alert after the last try; a parcel left out raises an alert. The other accounts are read all the same. [05 §6.3](../05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment), [11 §9.7](../11-deployment-and-operations.md#97-alert-rules).
- **Tests:** three cases of `T-FUL-113` in `tests/functional/logistics/courier_jobs.spec.ts`.
- **Remaining risk:** `courier.poll_unanswered` repeats every 30 minutes until someone settles the parcel. If that is too loud in practice, group it in the log tool. It was also too eager, see [EA-37](#ea-37-a-parcel-that-waits-for-its-pickup).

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
- **Remaining risk:** none known. The courier callback receiver keeps its own checks and refuses such text too since cycle 2 (`T-FUL-109`).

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

### EA-09 A label that comes again

- **Files:** `app/modules/logistics/actions/courier_events.ts`, `app/modules/orders/jobs/courier_schedules.ts`.
- **Root cause:** the poll keeps one trigger row for a parcel and label, for good, and any history read closes it. Nepal Can Move repeats labels, so when the callback of a second "Sent for Delivery" was lost, nothing here moved until the next new label.
- **Resolution:** a polled label that is not the parcel's latest history reading opens its trigger again, at most every 6 hours. [05 §6.3](../05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment).
- **Tests:** `T-FUL-113`; failed before, passes after.
- **Remaining risk:** a parcel whose history never holds its polled label is read 4 times a day while it moves. That is far below the courier's quota.

### EA-10 Accepted: a late 401

`markAccountInvalid` can mark an account invalid only when its key was replaced and verified again within one running courier call. The page shows it, an alert is raised, and verifying again fixes it. Matching a version would add a parameter to every caller for a case that repairs itself in one press.

### EA-11 The account in the shared props

- **Files:** `config/inertia.ts`, `app/middleware/inertia_middleware.ts`.
- **Root cause:** every page carried the name and email of the signed-in user. A storefront page may stay in the browser's history, and it shows neither.
- **Resolution:** no name; the email only on the seller, admin, `/mfa` and `/verify-email` pages. [09 §4.2](../09-code-structure-and-engineering-standards.md).
- **Tests:** `T-SHOP-016` in `messages_page.spec.ts` and the page's exact props in `admin_logistics_page.spec.ts`.

### EA-12 The proxy's log

- **Files:** `docker/Caddyfile`.
- **Reproduction:** Caddy 2 with this file, no app behind it, and a request with a token in its URL: the token was in the error log.
- **Resolution:** the request is left out of the log. [11 §4.5](../11-deployment-and-operations.md).
- **Tests:** `T-OPS-033`; the same request against Caddy 2 afterwards leaves no trace of it.

### EA-13, EA-14, EA-15 Three small ones

- The COD mismatch message gives rupees (`T-PAY-011`).
- `bootstrap_platform_admin.ts` uses `withTx`; the lint suppression is gone.
- The shop switcher shrinks, so "Sign out" is whole at 320 px. Checked in Chromium at 320, 390 and 1,280 px.

### EA-16 The purge of idempotency keys

- **Files:** `app/modules/platform/jobs/purge_idempotency_keys.ts` (new), `app/modules/platform/jobs.ts`, `start/jobs.ts`.
- **Root cause:** four documents specify the job and [12 §5.3](../12-roadmap-and-backlog.md) schedules it, but it was in no code. Every key was kept for good, with the stored answer of its request, which for an order is personal data that [07 §5](../07-security-threat-model-and-permissions.md) keeps for 72 hours at most.
- **Resolution:** the job as [06 §7.6](../06-api-design.md#76-expiry-and-purge) describes it.
- **Tests:** `T-API-015`.
- **Remaining risk:** a database made before this needs `node ace jobs:install` once; the release step runs it.

### EA-17 A page of an older version

- **Files:** `inertia/components/common/new_version_notice.tsx` (new), `inertia/layouts/root_layout.tsx`.
- **Root cause:** Inertia drops a `router.reload` whose answer says that the site has a new version. About 40 places reload after a write, so a seller saw "now has 14 on hand" above a list that still said 13, and could save again.
- **Resolution:** a notice with "Reload the page". It never reloads by itself, since a form may hold typed text. [08 §8.4](../08-ui-ux-and-design-system.md#84-offline-and-slow-network).
- **Tests:** `T-UI-084`; checked in Chromium at 390 and 1,280 px.

### EA-18 A placed order that nobody is told about

- **Files:** `inertia/components/checkout/checkout_screen.tsx`.
- **Root cause:** after the 201 the page visits the confirmation page and had no answer to that visit failing.
- **Resolution:** the checkout says that the order was placed, with its number and "View your order".
- **Tests:** `T-UI-085`; checked in Chromium with a guest's order and the last page blocked.

### EA-19 Typing during a save

- **Files:** `shared/ui/typed_since.ts` (new), `inertia/lib/forms.ts`, `shared/ui/product_variants.ts`, the four long seller forms.
- **Root cause:** a form restarted from the saved record, whatever had been typed since it was sent.
- **Resolution:** the changed members stay, still to be saved. In the variants grid a typed row takes the ID the save gave it, or the next save would create the variant again. [08 §7.1](../08-ui-ux-and-design-system.md#71-forms).
- **Tests:** `T-UI-086`; checked in Chromium on the settings form and on the variants grid with a new size.

### EA-20 Writes that repeat themselves

- **Files:** `shared/api/retry.ts` (new), `inertia/client.ts`.
- **Root cause:** the client's library repeats PUT and DELETE by default, and waits out a 429 for as long as it says. [08 §8.4](../08-ui-ux-and-design-system.md#84-offline-and-slow-network) rule 2 forbids both.
- **Reproduction:** `T-UI-087` against the library's defaults: a failed PUT went out three times.
- **Resolution:** only a read is repeated, and never one that was told to wait.
- **Tests:** `T-UI-087`.

### EA-21 to EA-24 Smaller ones on the pages

- **EA-21.** The page keeps the key of an adjustment whose answer was lost, so the same change from the next dialog is made once (`T-UI-090`; in Chromium 8 + 5 gave 13 after two sends).
- **EA-22.** A guest's cart write refused for a stale token goes out once more with a fresh one (`T-UI-089`; in Chromium 403, then 200).
- **EA-23.** A chat window that does not load says so on the screen; the cart's dialog says why a removal failed; a new product keeps its key until its editor opens (`T-UI-088`).
- **EA-24.** Focus follows "Sold out", and stays on "Show earlier messages" and "Load more" while they load; deleting the account clears the checkout's stored address; a total is "to pay in cash" only while every package's cash is due.

### EA-25 The phone number the courier gets

- **Files:** `app/modules/logistics/providers/ncm.ts`; the fixtures of `tests/support/courier.ts` and `tests/unit/logistics/ncm_provider.spec.ts`.
- **Root cause:** an order stores the recipient's phone as `+9779XXXXXXXXX`, and the booking sent it as stored. NCM's document has ten digits (`98XXXXXXXX`), names "Invalid Phone Number" among its refusals and does not say which other forms it takes. The fixtures of every courier test held ten digits, which no order does, so the tests agreed with each other and not with the application.
- **How it was found:** the new check of every response against `openapi.yaml` (EA-34) said that a seller's order page showed a phone in the wrong form. The page was right; the fixture was not.
- **Reproduction:** give the fixtures the stored form: the adapter's booking test fails with `+977…` where NCM's body has ten digits.
- **Resolution:** the adapter writes the ten digits, beside its other conversions. [05 §6.3](../05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment).
- **Tests:** `T-FUL-109` in `tests/unit/logistics/ncm_provider.spec.ts`; `T-FUL-116` (new) follows one guest's order from the checkout to the door through the real operations, jobs and adapter, and fails on the old code.
- **Remaining risk:** it is not known whether NCM would have refused `+977…`; no call was made to NCM. Book one parcel on NCM's demo host through the application before launch.

### EA-26 A delivered package asked for its cash

- **Files:** `shared/ui/order_tracking.ts`, the tracking page, the account's order page.
- **Root cause:** both pages asked for the cash while the payment was `awaiting_collection`, which lasts until the shop records it, days after the customer paid the courier.
- **Resolution:** the cash and the delivery estimate show only while the parcel may still arrive. [08 §3.1](../08-ui-ux-and-design-system.md).
- **Tests:** `T-ORD-013`; the tracking page was checked in Chromium, the account's page only by its shared rule.

### EA-27 The proxies in every env file

- **Files:** [11 §5.7](../11-deployment-and-operations.md).
- **Root cause:** EA-07 made every process ask for `TRUSTED_PROXY_CIDRS`, and the table still left it unset for `worker` and `release`.
- **Resolution:** the table gives all three files the value. `.env.production.example`, `scripts/check_image.sh` and the load test had it already.

### EA-28 and EA-29 Around a save

- **EA-28.** EA-19 kept a typed member alone, so "every district" could come back without its districts; and the variants form sent the ID of a size that the save before had deleted, which refuses the whole save. Members that belong together stay together, and such a row is a new one (`T-UI-086`).
- **EA-29.** EA-21 kept the key of an adjustment too long: the same change made a second time on purpose was answered with the first one's result. The key ends once the page has read another number (`T-UI-090`). Both were checked in Chromium.

### EA-30 The rest of a session's end

- **Files:** `app/modules/platform/session_store.ts`.
- **Root cause:** after `logOut`, a request with the old cookie gets a guest row under the same ID. A slower request that had read the signed-in session could still write into that row.
- **Resolution:** a write also asks for the tag the row was read with. [07 §3.1](../07-security-threat-model-and-permissions.md).
- **Tests:** `T-SEC-009` in `tests/functional/identity/account_status.spec.ts`.
- **Remaining risk:** none known.

### EA-31, EA-32 and EA-33 Smaller ones

- **EA-31.** A pickup whose stock could not be taken wrote `failed` on the parcel's first open reading. It writes on the pickup's own (`T-FUL-006`).
- **EA-32.** A refused key of a `suspended` account raises its alert at every poll; a parcel without a status is said once for an account and poll, not at every try (`T-FUL-113`).
- **EA-33.** The notice waits for a page that is leaving, and the dialog clears the message of an earlier press. Neither has an automated test; the first was not checked in a browser.

### EA-34 Rules that had an ID and no test

- **Built:** every seller and admin API route against every role, shop status and suspension mode, from the router (`T-SEC-001`, `T-SEC-030`, `T-SEC-031`); the permission tables of docs/07 against the code (`T-SEC-032`); the guards of the admin routes and the writes outside `/api/v1` in the route check (`T-SEC-103`, `T-API-006`); every response against `openapi.yaml` (`T-API-001`, `T-API-008`); the write-once columns, the CHECKs and the stock journal (`T-ORD-101`, `T-ORD-107`, `T-ORD-108`, `T-INV-101`, `T-INV-102`, `T-SHOP-102`, `T-PAY-102`); search input (`T-SEC-015`); an old order after the catalogue changed (`T-ORD-105`).
- **What they found:** EA-25, EA-31 and one answer missing in `openapi.yaml`. No hole in the permissions or between shops.
- **Can they fail:** a rule was broken on purpose for each of them, a permission, a guard, a CHECK, an index, a field of the contract, and the test failed. Not tried one by one: `T-ORD-107` and `T-SHOP-102`.
- **Left:** `T-SHOP-103` waits for `inviteMember`. `T-ARCH-027`, `T-ARCH-032` and some `T-UI-*` are registered without a test of that name.

### EA-35 Every variable of a deployment

- **Files:** `docs/11-deployment-and-operations.md` §5.7, `.env.production.example`, `tests/unit/start/deployed_env.spec.ts` (new).
- **Root cause:** the table was kept by hand. The courier's variables (M6), `LIMITER_STORE` and `DRIVE_DISK` never got a row, and the S3 variables stayed "unset" for `release` after boot began to ask every process for them. EA-27 was one more case of the same table.
- **Effect:** a first deploy by the table stops at boot. After the operator has added what boot names, `COURIER_NCM_PRODUCTION_URL` is still missing, and nothing says so: every courier account stays `pending`.
- **Resolution:** the rows, the values for each process, and the courier's lines in the example file. The release step gets placeholder S3 credentials, since it reads no object.
- **Tests:** `T-OPS-034` reads the needed names from the schema and the policy, so the next variable cannot be forgotten. It failed with 11 gaps before.

### EA-36 The demo courier on staging

- **Files:** `app/modules/logistics/domain/logistics_environment.ts` (`environmentServes`), `queries.ts`, `delivery_fee.ts`, `actions/courier_accounts.ts`, `jobs/sync_branches.ts`, `app/modules/orders/actions/book_courier_shipment.ts`.
- **Root cause:** four places asked `app.inProduction`, which is `NODE_ENV`, and staging runs `NODE_ENV=production`. [03 §11.6](../03-system-architecture.md#116-sandbox-and-production-configuration) gives staging the demo host. The tests set only `inProduction`, so staging was never tried.
- **Effect:** on staging a demo account was refused, and the only account accepted there books real parcels.
- **Resolution:** one rule, by `APP_ENV`.
- **Tests:** `T-SHOP-115`, `T-FUL-006`, `T-CHK-012` and `T-SHOP-114`, each on staging and in production; the staging half failed before.
- **Remaining risk:** staging still accepts a `production` account. Without `COURIER_NCM_PRODUCTION_URL`, which staging leaves unset, no call can be made with it.

### EA-37 A parcel that waits for its pickup

- **Files:** `app/modules/orders/jobs/courier_schedules.ts`.
- **Root cause:** EA-02 took every parcel missing from the courier's answer for a lost one. Nepal Can Move is reported to leave out the parcels at "Sent for Pickup", the state of every new booking.
- **Resolution:** a parcel still `booked` counts only when it was booked more than 3 days ago [Assumption].
- **Tests:** `T-FUL-113`: none at 71 hours, one at 73; one at once for a parcel on its way.
- **Remaining risk:** the report is not confirmed [Verify-external VX-16]. The first live parcel shows it.

### EA-38 The branch list

- **Files:** `app/modules/logistics/providers/ncm.ts`, `app/modules/logistics/jobs/sync_branches.ts`.
- **Root cause:** the adapter passed the texts on as they came, and the sync writes the whole list or nothing. An empty code, a text over its limit, two branches with one code, or a new branch with the code of a closed one broke a CHECK or a unique key.
- **Effect:** no branch list, and so no booking and no courier rate, until someone found the row. Nepal Can Move's list has about 650 branches and has not been synced for real yet.
- **Tests:** `T-FUL-109` and `T-SHOP-114`; both failed before.

### EA-39 A check that could not fail

- **What:** `T-SEC-001` sends another shop's IDs to every seller route and expects 404. A new control sends the shop's own IDs and expects anything else. It found one row, the view of a chat photo, whose photo had never been sent and so was 404 for its own shop too. The row now names a sent photo and passes. `T-SEC-049` had covered the same rule for photos.

### EA-40 The one signed-in page that could be stored

- **Files:** `app/controllers/admin/logistics/accounts_controller.ts`.
- **What:** [03 §12.5](../03-system-architecture.md#125-caching) wants `private, no-store` on every signed-in page. Every account, seller and Messages page sets it; `/admin/logistics` did not. Cloudflare does not keep HTML by itself, so only the staff member's own browser could have kept it.
- **Tests:** the platform admin's case of `T-SEC-030`; it failed before.
- **Also checked:** the site has no service worker and no web app manifest, so nothing is kept for offline use.

### EA-41 A redirect with a cookie

- **Files:** `app/controllers/storefront/catalog/product_controller.ts`, `listing_controller.ts`, [ADR-0017](../adr/0017-product-urls-public-id.md) decision 6.
- **What:** the 301 of an old or untidy product or listing URL was `public, max-age=86400` and carried the session and `XSRF-TOKEN` cookies, as every routed answer does. A shared cache that kept it would hand one visitor's session to the next. None does today: Cloudflare bypasses all but `/assets/*` ([11 §3.2](../11-deployment-and-operations.md#32-edge-cloudflare-configuration)), so it took a later rule to make it a leak.
- **Resolution:** `private`, as the sitemap already had for this reason. The browser still keeps the redirect for a day.
- **Tests:** `T-CAT-005`, on both pages; it failed before.

### EA-42 A delivery that waits, not one that is lost

- **Files:** `app/modules/orders/jobs/process_courier_event.ts`.
- **Root cause:** Nepal Can Move ends a returned parcel as `Delivered` too, so the job reads the parcel's detail first. When that failed on every retry, the reading was `held`. A held reading stops the replay, staff can only close it as `applied` or `ignored`, which moves no parcel, and the sweeper leaves it out. An outage of a few minutes at the wrong time left the parcel on its way for good: no return window, no cash reminder, no completed order.
- **Reproduction:** script a `Delivered` whose detail cannot be read, and run the job's last try.
- **Resolution:** the reading is `failed` with one alert, and the 15-minute sweeper sends the job until the detail can be read. Those runs ask once each and do not alert again. [05 §6.3](../05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment).
- **Tests:** `T-FUL-108` in `tests/functional/orders/courier_flow.spec.ts`; its old case expected the hold.
- **Remaining risk:** if the courier's flag stays unreadable for good, the parcel waits and staff have no way to record the delivery until `adminRecordFulfillmentEvent` (M7) or a reviewed statement in [11 §10.15](../11-deployment-and-operations.md). See §3.

### EA-43 The courier's steps on the timeline

- **Files:** `app/modules/orders/actions/record_courier_step.ts` (new), `process_courier_event.ts` and `book_courier_shipment.ts` in `app/modules/orders/jobs/`, `app/modules/orders/actions/courier_bookings.ts`, `shared/ui/order_tracking.ts`, `inertia/components/seller/shop_order_view.tsx`.
- **Root cause:** the courier path wrote `shipment_events` only, and the timelines read `order_events`. The customer and the shop saw no line for the pickup, the delivery or a failed attempt of a booked parcel.
- **Resolution:** one `customer` row for each step applied and for the booking, in the same transaction. The row's foreign keys lock the order, so the booking job now takes the order before the shipment, as every other action does.
- **Tests:** `T-FUL-006`, `T-FUL-108` and `T-FUL-111` in `courier_flow.spec.ts`; `T-FUL-111` in `tests/concurrency/orders/courier_races.spec.ts` holds the order while the courier answers, and fails when the shipment is locked first; `T-ORD-013` for the labels.
- **Remaining risk:** the time of a line is when the application learned of the step, up to half an hour after the courier's own when a callback was lost.

### EA-44 The order-complete page after the delivery

- **Files:** `app/modules/orders/queries.ts`, `app/transformers/checkout/order_confirmation_transformer.ts`, `inertia/components/checkout/order_confirmation.tsx`.
- **Root cause:** [EA-26](#ea-26-a-delivered-package-asked-for-its-cash) was fixed on two pages of three. This page can be opened again for as long as the order exists.
- **Resolution:** the same two rules, `cashStillDue` and `stillArriving`.
- **Tests:** `T-CHK-017` in `tests/functional/checkout/checkout_complete_page.spec.ts`.
- **Remaining risk:** none known.

### EA-45 A restored product

- **Files:** `shared/ui/product_variants.ts`.
- **Root cause:** archiving a product archives its variants, and restoring it leaves them so until the seller saves them again. The editor starts from the active variants only. A product with sizes or colours shows its options, and choosing them brings the variants back; a bag or a watch without options has nothing to choose, and once it was stocked its options are fixed too. So the grid was empty, the save refused it, and the product could never be published again. The archive dialog promises the opposite.
- **Reproduction:** `variantValuesFrom` for a product with no option and one archived variant gives no row.
- **Resolution:** such a product starts from its archived variant, which the grid marks "Archived: saving sells it again". [08 §2.5](../08-ui-ux-and-design-system.md#25-seller-dashboard-sellershopslug).
- **Tests:** `T-UI-043` in `tests/unit/ui/product_variants.spec.ts`.
- **Remaining risk:** none known; that the page counted as changed as soon as it opened is EA-83.

### EA-46 and EA-47 The delivery lines of the product page

- **Files:** `app/modules/catalog/queries.ts`, `inertia/components/catalog/service_summary.tsx`, `resources/lang/en/storefront.json`.
- **Root cause:** a shop may keep the rate of a zone it stopped covering, and the page listed every rate, so a shopper filled a cart and was refused at checkout (EA-46). The rate itself is the fallback of A-61: since checkout charges Nepal Can Move's live rate, the page's fee was wrong for most orders, and it was not said to be approximate (EA-47).
- **Reproduction:** take a zone's last district out of the shop's coverage and read the product.
- **Resolution:** only zones with a covered district that is still offered; the fee is said as "about", with a line that checkout shows the exact one. The public API's shape is the same. [06 §13.2](../06-api-design.md#132-public).
- **Tests:** `T-CAT-016`, with another shop that does deliver there, and `T-UI-048`.
- **Remaining risk:** the wording is a small decision that the product owner may want to change; docs/01 REG-06 asks for the extra delivery charges on the listing, so the fee stays on the page.

### EA-48 A "New order" email after the cancellation

- **Files:** `app/modules/notifications/jobs/send_email.ts`, `app/modules/orders/queries.ts`.
- **What happened:** when mail was down while a customer cancelled, the shop could get "New order", with the cash to collect, after the cancellation's email, and the customer their "order placed" one.
- **Why it was left at first:** it was a written rule: [05 §8.14](../05-order-payment-and-inventory-lifecycles.md#814-email-outage) said that emails arrive late rather than never, and `T-NOT-012` that the email goes for an order whose shop orders have all ended. Cycle 6 first dropped these emails, the whole suite failed on `T-NOT-012`, and the change was taken back.
- **Decided 2026-12-24 by the product owner, and built:** the shop's email fails `superseded` once its shop order is cancelled or rejected, and the customer's once every shop order is. Every ending has its own email to the customer, with the same tracking link, so a guest does not lose theirs.
- **Tests:** `T-NOT-002` in `order_emails.spec.ts` (both endings, a two-shop order with one ended, an accepted order) and the changed case of `T-NOT-012`. Five faults planted, all caught.
- **Remaining risk:** the email of a two-shop order with one shop order ended still lists both; the ending's own email says which one it is.

### EA-49 One alert for one pickup

- **Files:** `app/modules/orders/jobs/process_courier_event.ts`.
- **Root cause:** the alert of a pickup whose stock cannot be taken was raised at each of the sweeper's tries, every 15 minutes.
- **Resolution:** it is raised once for the pickup, and the tries go on. [05 §6.3](../05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment).
- **Tests:** `T-FUL-006` in `courier_flow.spec.ts`.
- **Remaining risk:** none known.

### EA-50 A saved address that is gone

- **Files:** `shared/ui/checkout_review.ts`, `inertia/components/checkout/checkout_screen.tsx`.
- **Root cause:** `placeOrder` answers 404 when the saved address was deleted, for instance in another tab. The page had no case for it, took it for an unknown outcome and kept the order's key as sent. Each "Try again" was the same 404, and a reload showed the same panel, until the 72 hours of the key were over.
- **Reproduction:** `placeOutcomeOf` for 404 `NOT_FOUND` on a signed-in page gives `unknown`, and `intentActionFor` keeps the intent.
- **Resolution:** the answer comes after the look-up of the key's stored answer, in a transaction that rolls back, so it proves that no order was placed. The key is dropped, the addresses are read again and the customer chooses one. [08 §11.4](../08-ui-ux-and-design-system.md#114-checkout-recovery-without-duplicate-orders).
- **Tests:** `T-UI-017` in `tests/unit/checkout/checkout_review.spec.ts`; `T-CHK-005` already proves that a retry of a placed order answers the stored 201 after its address was deleted.
- **Remaining risk:** none known.

### EA-51 A held courier update

- **Files:** `docs/11-deployment-and-operations.md` §10.21; no code.
- **Root cause:** closing a held reading moves no parcel, the operation that would is scheduled for M7, and no runbook said what to do until then. EA-42 was one case of this; a pickup under a label we don't know, or a return after cash recorded by mistake, were others. The labels of Nepal Can Move are not confirmed (VX-16), so the first is likely.
- **Reproduction:** hold a reading, put its cause right and close it: the parcel stays where it was.
- **Resolution:** a runbook with the cause to put right for each reason, and a reviewed statement that puts the reading back, so that the job applies it.
- **Tests:** `T-FUL-108` in `courier_flow.spec.ts` takes the statement from the runbook and runs it.
- **Remaining risk:** a step that the courier's history leaves out altogether (`not_allowed`) still has no way on before M7.

### EA-52 A guest's page left open

- **Files:** `inertia/lib/guest_session.ts`, the forms for sign in, sign up, a reset link and an order's lookup, `inertia/components/track/cancel_dialog.tsx`.
- **Root cause:** EA-22 gave the fresh token of [07 §3.3](../07-security-threat-model-and-permissions.md) to the cart only. A signed-out form left open for 2 hours said "Reload the page", which loses what was typed. "Cancel order" was worse: the second press had a token, but its new session lists no order, so the page said that the right number was wrong.
- **Resolution:** the forms send once more with a fresh token; the cancel looks the order up again with the number typed, then goes out once more with the same key.
- **Tests:** `T-ORD-114` in `customer_cancel.spec.ts` (the session deleted between the two), `T-UI-089`.
- **Remaining risk:** the pages themselves are tested by their source, since there is no browser suite.

### EA-53 and EA-54 The account's forms

- **Files:** `sign_up_form.tsx`, `reset_password_panel.tsx`, `profile_form.tsx`.
- **Root cause:** the page after a sign-up or a new password is loaded in the browser, and when its file does not come nothing is said: a second press called the reset link expired, although the password was changed (EA-53). The profile emptied its phone field after every save, whatever it held by then (EA-54).
- **Resolution:** the form says that it is done and is not sent again; the phone is emptied only when it is the one that was saved. [08 §8.4](../08-ui-ux-and-design-system.md#84-offline-and-slow-network), [§7.1](../08-ui-ux-and-design-system.md#71-forms).
- **Tests:** `T-UI-085` and `T-UI-086` in `lost_answers.spec.ts`.
- **Remaining risk:** none known.

### EA-55 A draft that was stocked too early

- **Files:** `app/modules/catalog/actions/product_variants.ts`, `product_status.ts`.
- **What happens:** a new product is a draft with one variant, which the stock page lists. If the seller counts its stock before choosing its sizes, the sizes can never be added, and a category that needs a size refuses to publish it. A draft cannot be archived either, so it stays in the list for good. The seller has to make the product again; no stock, order or money is wrong.
- **Why it stays:** both halves are written rules: options are fixed by the first stock movement ([04a §7.8](../04a-data-dictionary-tables.md#78-product_option_axes)), and only a product that was live can be archived ([01 AC-FR-CAT-007-2](../01-product-requirements.md), [05 §6.10](../05-order-payment-and-inventory-lifecycles.md#610-product-and-shop-lifecycles-summary)). Only the message was put right: it told the seller to archive the draft.
- **Decided 2026-12-24 by the product owner:** a draft can be archived too. `PRODUCT_MOVES` (`shared/ui/product_status.ts`) and `archiveProduct` take it, the message points to it again, and the dialog has its own words for a draft. **Tests:** `T-CAT-013`, `T-CAT-106`, `T-UI-044`. **Remaining risk:** its sizes still cannot be added; the seller makes the product again.
- **Not taken:** Letting a product without options gain some after it was stocked would also save the typing, but changes a rule that protects stock and orders.
- **Final review:** the editor's dialog changed its words while it closed on an archived draft. It keeps the status that it opened with, as the list does (`T-UI-042`).

### EA-56 The storefront pages in a browser

- **Files:** `scripts/check_hydration.mjs`, `.github/workflows/ci.yml`.
- **Root cause:** `T-ARCH-002` opens the 404 page of an image without a database. The test document expected the home page to join it in M1, and it did not. The Lighthouse job opens real pages but reports only speed.
- **Reproduction:** change one word in the built server bundle only: React drops the server's page and paints it again, and every check passed.
- **Resolution:** `--storefront` opens nine pages of the seeded build that Lighthouse measures, in a browser of another time zone and language than the server's, and fails on any error.
- **Tests:** run by hand on 2026-12-24 against the production build: nine pages pass, and the changed word is reported on `/track`.
- **Remaining risk:** the CI step itself has not run, since the branch is not pushed; the Lighthouse job is not a required check.

### EA-57 A guest's cancel after another call

- **Files:** `shared/ui/guest_cancel.ts` (new), `inertia/components/track/cancel_dialog.tsx`, `inertia/lib/guest_session.ts`.
- **Root cause:** EA-52 looked the order up again only on a stale token (403). When another call had brought the new session first, the token was fresh, the session listed no order, and the server's 404 was shown as a wrong number.
- **Reproduction:** leave `/track/{number}` open for over 2 hours, open the chat on it, close it, cancel with the right number.
- **Resolution:** `cancelAsGuest` looks the order up once for a press on either answer, then sends the same cancel again. A lookup's 404 is a wrong number, its 429 a wait. The server is unchanged.
- **Tests:** `T-UI-089` runs the sequences against a model of the server's answers; `T-ORD-114` proves those answers on the real routes. Five planted faults, all caught.
- **Remaining risk:** a wrong number costs one lookup as well as one cancel, each with its own limit.

### EA-58 The shop's notices of a courier

- **Files:** `book_courier_shipment.ts`, `process_courier_event.ts`, `app/modules/notifications/**`, `resources/views/emails/shop_order/{booking_failed,parcel_returned}`.
- **Root cause:** both jobs wrote a log line where 05 §6.3 has a notice; a comment said that it waited for the notification handler, which came in M1.
- **Reproduction:** book a parcel whose phone number the courier refuses and leave the page: nothing says that it is not booked. Or let a parcel come back: its items stay off sale and the order stays open until somebody looks.
- **Resolution:** two emails to the shop's owner and contact address, sent in the transaction of the change, once for a parcel. The return's email goes out only when the shop can confirm it.
- **Tests:** `T-NOT-013`; nine planted faults, all caught.
- **Remaining risk:** a courier that says a parcel is back and never closes it leaves the shipment as it was, and the shop is not asked. The final review found one case left out: a booking whose unknown outcome staff settle as failed sent no email, though the row of 05 §6.3 asks for it. It does now (`resolveCourierBooking`).

### EA-59 The promise on the account's order page

- **Files:** `app/modules/orders/queries.ts` (`customerOrder`), `customer_order_transformer.ts`, `customer_order_view.tsx`, `docs/openapi.yaml`.
- **Root cause:** `getMyOrder` read only the longest promise, for `late`. The page could say that a parcel missed its date and never said which date (01 AC-FR-ORD-001-2, REG-08; 02 AC-J05-19). The guest's tracking page had all three.
- **Resolution:** four new members, by the tracking page's rules; the deadline's rule is one function for both.
- **Tests:** `T-ORD-015` (the rule and the real answer), `T-UI-091` (the page, by its source).
- **Remaining risk:** none known.

### EA-60 The country's name

- **Files:** `storefront_transformer.ts`, `inertia/pages/storefront/product.tsx`.
- **Root cause:** the page printed the stored code (01 REG-06; 02 AC-J10-03).
- **Resolution:** the server sends the name. Naming it on the page would make the server's page and the browser's differ wherever their country names do, and React would paint the page again.
- **Tests:** `T-CAT-016`.

### EA-61 Tax-inclusive prices

- **Files:** `cart_screen.tsx`, `order_summary.tsx`, `review_step.tsx`, `cart.json`, `checkout.json`.
- **Root cause:** REG-21 asks for the label on the product, cart and checkout pages.
- **Resolution:** one line in each summary, and in the review's total box on a phone, where the summary is closed.
- **Tests:** `T-UI-091`. **Remaining risk:** the wording waits for OD-11, like the product page's.

### EA-62 No impersonation

- **Files:** `scripts/check_routes.mjs`. No such route exists; only the guard was missing.
- **Resolution and tests:** the route check refuses "impersonat" in a route's name or path (`T-SEC-104`, both halves planted and caught).

### EA-63 The terms of an order

- **Decided and built 2026-12-24:** `placeOrder` copies the shop's return text to `shop_orders.return_policy_snapshot` and the product's warranty to `order_items.warranty_snapshot`; the guards refuse a later change. Four additive migrations, null for older orders. **Tests:** `T-CHK-014`, `T-ORD-115`. **Remaining risk:** no page shows the kept terms yet, which REG-07 asks of the order page, and the platform policy's version waits for the policy pages.

As found:

- **Files:** `shops.return_policy_text`, `products.warranty_text`; no column on `orders`, `shop_orders` or `order_items`.
- **Root cause:** both texts are read live. After a shop edits one, nobody can show what a customer bought under, and no order page links any terms. No document schedules the requirement.
- **Why it waits:** it needs new columns, and the platform's own policy pages, whose version an order would name, come with the go-live part ([12 §9](../12-roadmap-and-backlog.md)). How the terms are kept is the product owner's decision, and what the law asks is VX-02.
- **Recommended:** copy the shop's return text to `shop_orders` and the warranty text to `order_items` at placement, before the first real order, since older orders cannot be filled in reliably; add the platform policy's version with the policy pages.

### EA-64 to EA-67 The ninth pass

- **EA-64, files:** `service_summary.tsx`, `emails.json`, `checkout.json`, `storefront.json`, the views of `order/placed`. **Cause:** the checkout's wording came after the email's and was not carried over. A minimum and maximum of 0 read "0 days", though 0 means the same day (01 AC-FR-SHOP-004-1). **Resolution:** the three say the same words. **Tests:** `T-UI-091`, `T-NOT-002`.
- **EA-65, files:** `order_email_values.ts`, `shop_order/placed`. **Cause:** the email was written before the seller's order pages, and its comment said the link would follow. **Resolution:** it links the order, as the shop's other emails do. **Tests:** `T-NOT-002`.
- **EA-66, file:** `tests/unit/platform/log_redaction.spec.ts`. **Cause:** the list of paths was read from `config/log_redaction.ts`. No path was missing. **Resolution:** the test writes out the table of 09 §7.2. `T-SEC-040` now also checks that it has rows to look through.
- **EA-67, files:** `error_screen.tsx`, `admin/forbidden.tsx`. **Cause:** neither heading had `tabIndex={-1}`, and the error screen had no `#main`. **Reproduction:** follow a link to a product that was just unpublished: a screen reader is not told that the page changed. **Resolution:** both follow 08 §9.1. **Tests:** `T-UI-010` reads the sources; that the focus moves needs a browser.
- **Verification:** nine planted faults, all caught.
- **Remaining risk:** none known.

### EA-68 The kill switch without a page

- **Files:** `docs/11-deployment-and-operations.md` §2.5, §10.9, §14.1; no code calls `updatePlatformSetting`, and `inertia/pages/admin/` has no settings page.
- **Root cause:** 01 §5.5 puts the switch and the settings (FR-ADM-010, FR-ADM-011) in this launch, but 08 schedules the page in M7 and 12 §9 part 7 only rehearsed the switch.
- **Reproduction:** follow 11 §10.9 step 2 as the owner: `/admin/settings` answers 404, and the statement that works needs a developer's database access.
- **Resolution so far:** the runbooks say what works today, and part 7 names the operation and the page.
- **Left:** building them, before launch. Turning checkout off itself works and is tested (`T-OPS-021`).

### EA-69 Names counted in UTF-16

- **Files:** `app/validators/seller/logistics.ts`, `app/validators/admin/logistics.ts`.
- **Root cause:** both used Vine's length rules, which count UTF-16 units before NFC, where 04 §2.8 asks for `nfcText`. The forms stop most of it, so it took a direct call.
- **Reproduction:** `POST …/pickup-addresses` with `contact_name` "😀": 500 from `shop_addresses_contact_name_check`.
- **Resolution:** `nfcText` with the shared limits. **Tests:** `T-SHOP-115`, `T-SEC-041`; two planted faults, both caught.
- **Remaining risk:** none known.

### EA-71 Open COD orders of an account

- **Decided and built 2026-12-24:** an account's order stops counting once delivered, except while its cash is recorded as not collected. A delivered one whose cash was never recorded does not count: that is the shop's omission. **Tests:** `T-CHK-007`, `T-CHK-013`. **Remaining risk:** the correction from not collected to collected is still a staff operation of a later part, so until then such an order counts for good.

As found:

- **Files:** `openCodOrdersOfAccount` in `app/modules/orders/queries.ts`; `place_order.ts` and `quote_checkout.ts` call it.
- **Behaviour:** an account's COD order counts until each of its shop orders is terminal. One that was delivered with the cash `not_collected`, or never recorded, stays `accepted`, so it counts for good, and a delivered and paid one counts until its return window ends. After three, the account gets 422 `COD_LIMIT_EXCEEDED`. The count by phone stops at delivery, so the same person can still order as a guest.
- **Why it waits:** 01 AC-FR-CHK-007-2 and 00 A-60 say so on purpose, and `T-CHK-007` and `T-CHK-013` test it. The correction `not_collected` to `collected` (05 §6.5) is a staff operation of a later part.
- **Recommended:** count an account's orders as the phone's are counted, or keep the rule for uncollected cash alone, as a brake on customers who don't pay.

### EA-72 A product open on two devices

- **Files:** `product_variants_form.tsx`, `product_details_form.tsx` and `product_photos_form.tsx` in `inertia/components/seller/`; `shared/ui/section_step.ts` (new).
- **Root cause:** details, variants and photos are three forms on one product version. Each sent the newest version the page knew with values taken from an older product. The first save that met another device's change answered 412 and asked; the page then held the new version, so the next part went out without a question. A form whose fields were only visited did not take the newer values either, since the form library keeps a touched form as it is.
- **Reproduction:** in Chromium on the build: a weight typed here, a price changed on the other device, the title saved here with "Keep my changes", then "Save variants": the old price was back, with no question (08 §7.1: "Nothing is overwritten silently."). The same with a description, after saving the variants first.
- **Resolution:** a form keeps the product its values came from and sends that version. It moves to a newer one only while its own part is the same in both, and starts again from it while nothing in it was changed. The same rule replaces the merge after the reload that follows a save.
- **Tests:** `T-UI-092`; ten planted faults, all caught; the browser steps pass after the fix, and saving one part after the other still raises no question.
- **Reviewed in pass 12:** the first version of this fix cleared a price, earlier price or weight that cannot be read ("1299/-") when another part was saved, and an open question kept its version when another part was saved here, so "Keep my changes" had to be pressed twice. Both are fixed, with faults planted for them and two more browser cases. "Discard mine" of the photos now waits for a save on its way, as in the other forms.
- **Remaining risk:** "Keep my changes" sends the whole set of variants or photos, as 08 §7.1 says; the panel names what the other device changed. The shop's settings and shipping forms keep the older merge: each is the only form of its record on its page, so it matters only for a value typed in the moment between a save and the reload after it.

### EA-73 The first deploy in order

- **Files:** 09 §9.3; 11 §2.5, §5.6, §5.9, §10.1 and §14.7; 07 §6.3.
- **Root cause:** the checkout switch came after steps that need the public hostname, and before that hostname in the other document; EA-68 had corrected the runbook of the switch, but not the on-call rules and the incident checklist that lean on it.
- **Resolution:** documents only: deploy, switch off, DNS, checks, first administrator. The rule on statements by hand names the settings that the first deploy fills.
- **Remaining risk:** `psql-migrator` is a sketch in 11 §10.1 and has to be on the host before the first deploy. Until the settings page exists (EA-68), only a developer with host access can turn checkout off.

### EA-74 Photos changed during their save

- **Files:** `afterSave` in `shared/ui/product_media.ts`; `inertia/components/seller/product_photos_form.tsx`.
- **Root cause:** EA-19 gave the four long forms the rule of 08 §7.1 (what is typed during a save outlives its answer); the photos form, which keeps its own list, was left out. Its answer replaced every image that had been sent.
- **Reproduction:** two photos, a slow connection: change the first text, "Save photos", type the second text or press "Remove" before the answer. The old gallery came back.
- **Resolution:** when an image that was sent has changed since, the gallery stays as the seller left it, still to be saved.
- **Tests:** `T-UI-086`; a planted fault, caught. **Remaining risk:** none known.

### EA-75 Why a list is empty

- **Files:** `inertia/pages/seller/products.tsx`, `inventory.tsx` and `orders.tsx`; `shared/ui/empty_list.ts` (new); `onlyArchivedProducts` in `app/modules/catalog/queries.ts`.
- **Root cause:** the pages took "no rows and no filter" for a new shop, and hid the filters, the only way to the archived products. On the new-orders tab a page 2 that had emptied said that no order was waiting, whatever page 1 held.
- **Reproduction:** archive the only product of a shop: no product and no link to it any more. Or open page 2 of 26 products and archive its only row.
- **Resolution:** one rule for the three pages (08 §8.2). An empty default list asks once whether archived products exist.
- **Tests:** `T-UI-093`; five planted faults, all caught; seen in Chromium at 390 px. **Remaining risk:** none known.

### EA-76 Delivery details corrected while they are checked

- **Files:** `inertia/components/checkout/checkout_screen.tsx`, `guest_details_form.tsx`, `delivery_step.tsx`, `delivery_failure.tsx`; `sameQuoteBody` in `shared/ui/checkout_review.ts`.
- **Root cause:** the fields stay open while the quote runs, as [08 §7.1](../08-ui-ux-and-design-system.md) wants, but its answer opened the review with the values that were sent, and the form that held the new ones was gone. The same went for another saved address chosen meanwhile.
- **Reproduction:** press "Continue to review" on a slow connection and correct the last digit of the phone number before the review opens.
- **Resolution:** the answer is compared with what step 1 holds then. If it differs, step 1 stays, says so and waits for another press. "Add a new address" waits for the quote.
- **Tests:** `T-UI-086`; seen in Chromium with the quote held for 2.5 seconds: the second quote and the order carry the new number. **Remaining risk:** none known.

### EA-77 A courier choice made during a save

- **Files:** `inertia/components/seller/courier_settings_form.tsx`, `inertia/pages/seller/shipping.tsx`, `changedCourierSettings` in `shared/ui/courier_settings.ts`.
- **Root cause:** the form was mounted once per version of the settings, so the reload after a save threw away what it held.
- **Resolution:** the form follows newer settings as the product editor does (EA-72), keeps a later choice, says "saved" only when nothing is left to save, and its question after a 412 names what changed.
- **Tests:** `T-UI-086`, `T-UI-092`; seen in Chromium: the later choice stays and is saved without a question, and a change from another device is named. **Remaining risk:** none known.

### EA-78 The tab that did not order

- **Files:** `inertia/components/checkout/checkout_screen.tsx`, `lookupOf` in `shared/ui/checkout_review.ts`.
- **Root cause:** only "Place order" looked for the order after a 409 `CART_CHANGED`; the quote's own 409 did not.
- **Resolution:** the quote's 409 looks too, and shows what a reload of the page shows ([08 §11.4](../08-ui-ux-and-design-system.md)).
- **Tests:** `T-UI-017`; seen in Chromium with two tabs. Back from the order's page was already right: the page asks the server. **Remaining risk:** none known.

### EA-79 A list of addresses behind its form

- **Files:** `inertia/components/seller/pickup_addresses.tsx`, `inertia/components/account/address_book.tsx`, `inertia/components/checkout/checkout_screen.tsx`.
- **Root cause:** the lists were read again after a save and after their own buttons were refused, but not when the edit form was refused or its answer was lost.
- **Resolution:** leaving the form without a save reads the list again (08 §8.3).
- **Tests:** `T-UI-094`. **Remaining risk:** focus goes to the Edit button of an address that the new list may no longer have.

### EA-80 Seven smaller ones on the forms

- **Files:** `shop_shipping_form.tsx`, `product_photos_form.tsx` and `profile_form.tsx`; `afterSave` in `shared/ui/product_media.ts`; `delivery_step.tsx`; the two `messages.tsx` pages; `mfa_panel.tsx`.
- **Root cause:** each compared with, or went back to, what the page had when the request left. The photo order is a hole in EA-74's own fix.
- **Resolution:** each compares with what the form holds now, or with what was last saved. `createAddress` and `createPickupAddress` stay without an `Idempotency-Key`, and [06 §7.7](../06-api-design.md) now says why.
- **Tests:** `T-UI-085`, `T-UI-086`, `T-UI-093`. Sixteen faults planted for EA-76 to EA-80, all caught. **Remaining risk:** the profile, address, messages and code screens were not tried in a browser.
- **Final review:** the profile forgot its last save when an older save's read landed after it, so a consent withdrawn in that moment was not sent. It now waits for the read that follows its own save, and stops an older one that is still running (`T-UI-086`).

### EA-81 What the last fixes left open

- **Files:** `inertia/lib/reload_quietly.ts` (new), `checkout_screen.tsx`, `delivery_step.tsx`, `address_book.tsx`, `pickup_addresses.tsx`.
- **Root cause:** Inertia shows the server's error page in place of the page also for a partial reload; the form stayed until the list had been read; only step 1's quote and "Place order" looked for the order.
- **Resolution:** the read on "Cancel" is quiet; the form goes first and the page says that the address is saved; every quote refused for the cart looks.
- **Tests:** `T-UI-017`, `T-UI-085`, `T-UI-094`; the address cases seen in Chromium as a signed-in customer, with a slow list, a lost one and a server error. **Remaining risk:** the review step's case was not tried in a browser.

### EA-82 Three smaller ones around a late answer

- **Files:** `mfa_panel.tsx`, `checkout_screen.tsx`, `inertia/components/forms/location_map.tsx`.
- **Resolution:** the code form waits once the code was right; an error for details that have changed is not shown; a drag or a tap ends the arrow's wait.
- **Tests:** `T-UI-064`, `T-UI-085`, `T-UI-086`. Eleven faults planted for EA-81 and EA-82, all caught. **Remaining risk:** none of the three was tried in a browser.
- **Final review:** "Continue again" stayed beside the next press's own field errors. Each press of "Continue" that asks the server now clears the last reason first (`T-UI-086`); one that the form itself refuses keeps it, since it still says what to do next.

### EA-83 A restored product that nobody changed

- **Files:** `shared/ui/product_variants.ts`, `inertia/components/seller/product_variants_form.tsx`.
- **Root cause:** the variant form took "differs from the saved product" for "the seller changed something". Since EA-45 a restored product without options opens with its archived variant, ready to be saved, so the two are not the same. Leaving the page asked first (known in EA-45), and once a draft could be archived (EA-55), archiving it from the editor was refused with nothing to undo.
- **Reproduction:** in a browser: archive a product without options, restore it, open it, press "Archive". Found while checking EA-55 that way.
- **Resolution:** `editedSinceOpened` compares the form with what it opened with. Saving still compares with the saved product, so the restored one can be saved as it stands.
- **Tests:** `T-UI-043` in `tests/unit/ui/product_variants.spec.ts`, and `T-UI-092`, whose source rule names the new function. Two faults planted, the old comparison and unreadable text not counted as a change, both caught.
- **Verification:** in Chromium: the dialog opens for an untouched and for a restored draft, Escape gives focus back, leaving an untouched restored one asks nothing, and after a real edit "Archive" is still refused.
- **Remaining risk:** publishing a restored product as it stands now goes to the server, which refuses it, and the page shows what is missing instead of "Save first".

## 3. Work list

Open in §2: EA-68, the settings page, which go-live builds. What has not been read or decided yet:

- **Query plans (2026-12-24):** measured on a throwaway database with 200,000 orders, 174,000 parcels, 120,000 variants, 600,000 stock movements and 32,000 listed products, with `auto_explain` over the real pages and jobs. Every seller page answered in under 50 ms and every storefront page in under 100 ms; the slowest statement took 49 ms (a search in 30,000 products of one shop). No index is missing.
- **Small, left as they are:** `pickupAddressReferenced` reads `shipments` without an index (5 ms on 174,000 rows, only when a pickup address is edited); nothing in CI runs `caddy validate` on `docker/Caddyfile` (`T-OPS-033` reads its text, and it was tried by hand); the key of a lost stock adjustment is kept while the page shows the old number, also when a sale took exactly what the adjustment added.
- **Small, found in cycle 6 and left:** a parcel step's email that is sent late is dropped after a cancellation but not after a later step, unlike the texts; with the variant editor open in two tabs, a size deleted in one makes "Keep my changes" in the other answer 404, and only "Discard" gets out of it.
- **Small, found in cycle 9 and left:** a guest who signs in from another tab is told on the tracking page that the number could not be confirmed, when the order now needs the account or a sign-out; a chat that misses more than 30 messages while its tab sleeps, and sends one before it has caught up, shows the ones between only after a reload.
- **Small, found in pass 12 and left:** two parts of a product saved at the same moment, the second before the first has answered: the second asks, naming no change ([08 note 107](../08-ui-ux-and-design-system.md) describes that question); a part whose save arrived but whose answer was lost asks about the seller's own change when another part was saved in between; a product or stock list read again after a move can land under a filter chosen in the same moment. The seller tables that replace these lists should cancel the older request.
- **Small, found in pass 13 and left:** a refused message of the seller's inbox is gone when the seller has opened another conversation meanwhile ([08 §3.1](../08-ui-ux-and-design-system.md) lets a draft go with its conversation).
- **Small, found in pass 14 and left:** when a save works and the server then fails on the read that follows it, the page is replaced by the error page, and what was typed in another form of the same page is gone. The save itself is kept. About 60 reads do this, since Inertia does it by default; only the reads that nobody asked for are quiet (EA-81).
- **Small, found in the final review and left:** a delivery that the courier's detail cannot confirm is asked about every 15 minutes, two reads each time, about 190 a day for one parcel (NCM documents 20,000 a day, [Verify-external VX-16]); `courier.poll_unanswered` is raised at every poll while the courier leaves a parcel out, and one account that fails makes the queue ask the others again; an arrow key on the map's pin, followed within half a second by "Use my current location" or a search result, wins over it. Ending the arrow's wait at every change of the pin would lose a real key press.
- **Not built, and no milestone names it:** the draft that the product editor should keep when the session ends (08 §7.1, AC-J00-02; [12 notes 82 and 91](../12-roadmap-and-backlog.md)). Typed text is lost if the seller signs in again from that page.
- **Scheduled, not a defect:** `lang="ne"` on Nepali titles and shop names is M4's ([08 §11.8](../08-ui-ux-and-design-system.md)), with its detection rule still an assumption.
- **Answered:** CI runs `object_storage_s3.spec.ts`. `SENTRY_DSN` stays optional until its adapter is built ([09 §6.2](../09-code-structure-and-engineering-standards.md)).
- **Before launch:** book one parcel on NCM's demo host through the application (EA-25), which staging can now do (EA-36), and look at the first sync of the live branch list (EA-38); the `trusted_proxies` block for Cloudflare of [11 §4.5](../11-deployment-and-operations.md) is not in `docker/Caddyfile` yet (`T-OPS-006`); a database made before the audit needs `node ace jobs:install` once.
- **Before launch, operations:** a booking whose outcome is unknown, and a held courier update that is only to be closed, are settled by staff operations whose admin pages are paused until after launch ([12 §5.6](../12-roadmap-and-backlog.md)), and [11 §10](../11-deployment-and-operations.md) does not say how the owner calls them. Until one is settled, the shop's reject and the customer's cancel are refused.
- **For the product owner:** how staff record a delivery that the courier's data can never confirm (EA-42), before `adminRecordFulfillmentEvent` of M7: a reviewed SQL block beside those of [11 §10.15](../11-deployment-and-operations.md), or that operation earlier.
- **Small, and asked for by REG-07:** show the kept return and warranty terms on the order page (EA-63).
- **For the product owner:** [OD-62](../risks-and-open-decisions.md) (a password set by a stranger before the owner of the email confirms it) should be decided before other vendors join.

## 4. Checks after each cycle

| Cycle | Date       | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | 2026-12-23 | Whole test suite: 0 failed; types, lint, module rules, API document, build and page sizes pass                                                                                                                                                                                                                                                                                                                                                                        |
| 2     | 2026-12-23 | 6,614 tests, 1 failed: `T-SEC-036` on the home page, fixed in cycle 3; everything else passes                                                                                                                                                                                                                                                                                                                                                                         |
| 3     | 2026-12-23 | 6,689 tests, 0 failed; everything else passes, the largest storefront page is 215 KB of 250 KB                                                                                                                                                                                                                                                                                                                                                                        |
| 4     | 2026-12-24 | The affected test files, types and lint pass; the whole suite ran with cycle 5                                                                                                                                                                                                                                                                                                                                                                                        |
| 5     | 2026-12-24 | 6,702 tests, 0 failed; everything else passes, the largest storefront page is 215 KB of 250 KB                                                                                                                                                                                                                                                                                                                                                                        |
| 6     | 2026-12-24 | 6,706 tests, 2 failed: `T-NOT-012`, which showed that EA-48's change broke a written rule. The change was taken back, and the affected files pass; everything else passes                                                                                                                                                                                                                                                                                             |
| 7     | 2026-12-24 | 6,713 tests, 0 failed; everything else passes, the largest storefront page is 215 KB of 250 KB; nine storefront pages of the build start without an error in Chromium                                                                                                                                                                                                                                                                                                 |
| 8     | 2026-12-24 | 6,737 tests, 0 failed; everything else passes, the largest storefront page is 215 KB of 250 KB; nine storefront pages start without an error                                                                                                                                                                                                                                                                                                                          |
| 9     | 2026-12-24 | 6,740 tests, 0 failed; everything else passes, the largest storefront page is 215 KB of 250 KB                                                                                                                                                                                                                                                                                                                                                                        |
| 10    | 2026-12-24 | 6,741 tests, 0 failed; everything else passes, the largest storefront page is 215 KB of 250 KB; nine storefront pages start without an error                                                                                                                                                                                                                                                                                                                          |
| 11    | 2026-12-24 | 6,746 tests, 0 failed; everything else passes, the largest storefront page is 215 KB of 250 KB; nine storefront pages start without an error                                                                                                                                                                                                                                                                                                                          |
| 12    | 2026-12-24 | 6,764 tests, 0 failed; everything else passes, the largest storefront page is 215 KB of 250 KB; nine storefront pages start without an error                                                                                                                                                                                                                                                                                                                          |
| 13    | 2026-12-24 | 6,776 tests, 0 failed; everything else passes, the largest storefront page is 216 KB of 250 KB; the checkout and the courier settings tried in Chromium                                                                                                                                                                                                                                                                                                               |
| 14    | 2026-12-24 | 6,777 tests, 0 failed; everything else passes, the largest storefront page is 216 KB of 250 KB; nine storefront pages start without an error; the address steps tried in Chromium                                                                                                                                                                                                                                                                                     |
| 15    | 2026-12-24 | The three decisions (EA-55, EA-63, EA-71): 6,782 tests, 2 failed, both the list of `T-ORD-108`, which had no case for the two new CHECKs; the cases are added and its file passes. Nine faults planted: eight caught at once, the ninth after its test was tightened. Then EA-83: 6,782 tests, 1 failed, the source rule of `T-UI-092`, which named the old line; the rule is updated and the whole unit suite passes                                                 |
| 16    | 2026-12-24 | EA-48: 6,786 tests, 0 failed; all static checks pass; five faults planted, all caught. Then the final review of `c1c8e56b` in two halves, server and pages: nothing above P3. Of its eight findings four are fixed, three are left with a reason (§3) and one was no defect (an answer holds at most 100 items already). With the fixes: 6,788 tests, 0 failed. A third reviewer read the fixes and found three smaller points: two fixed, one a sentence of this log |

## 5. Where it stands and how to resume

**2026-12-24:** passes 13 and 14 found nothing above P3, so the loop has ended. No P0 was found; the one P1 (EA-25) is fixed. The product owner decided EA-48, EA-55, EA-63 and EA-71 the same day, and they are built; EA-68 is go-live's. The final review of [09 §11.5](../09-code-structure-and-engineering-standards.md#115-pull-request-template-and-review-checklist) read the whole branch, the fixes of pass 14 included, and found nothing above P3 (§4, row 16). The branch goes to `main` by a pull request, which the product owner merges.

1. Check out `harublank/engineering-audit` in a worktree with packages of its own (`pnpm install --frozen-lockfile`), with the local PostgreSQL and SeaweedFS running.
2. Read §2 for what is open and §3 for what was left and why.
3. Run a single test file with `node ace test <suite> --files=<path> --reporters=ndjson`: piped output hides the failures of the other reporters.
