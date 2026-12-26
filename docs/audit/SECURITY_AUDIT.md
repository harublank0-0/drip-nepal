# Production readiness audit: security

Part of the audit of 2026-12-26 ([plan](AUDIT_PLAN.md)). The rules are those of [07](../07-security-threat-model-and-permissions.md); this file says how they were tried. **No hole was found.** One gap of the tests was closed (PA-06).

## 1. By the OWASP Top 10

| Area                       | What was checked                                                                                                                                                                                | Result                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| A01 Access control         | §2                                                                                                                                                                                              | Holds                                                         |
| A02 Cryptography           | Phones, addresses and courier keys are sealed with a key of their own (`DATA_ENCRYPTION_KEYS`); passwords with scrypt; the session cookie is `HttpOnly`, `SameSite=Lax`, `Secure` in production | Holds                                                         |
| A03 Injection              | No raw SQL joins text of a request; the one `dangerouslySetInnerHTML` holds the product's structured data, escaped by the server; a cell of an export that starts like a formula is neutralised | Holds                                                         |
| A04 Design                 | Prices, fees, commission and shop are never taken from the browser (`T-SEC-003`); ⚷ operations need an idempotency key                                                                          | Holds                                                         |
| A05 Configuration          | Start is refused with missing or unsafe settings (`start/env_policy.ts`); the security headers are on every answer                                                                              | Holds. The strict CSP only reports until M7, as 07 §7.3 plans |
| A06 Components             | `pnpm audit --prod`                                                                                                                                                                             | None known in production. Development tools: PA-11            |
| A07 Authentication         | Limits by account and network, session ended by a new password, staff need a second factor                                                                                                      | Holds                                                         |
| A08 Integrity              | Frozen lockfile, packages must be a day old, GitHub actions pinned by hash                                                                                                                      | Holds                                                         |
| A09 Logging and monitoring | Personal values are left out of logs (`T-SEC-027`); alerts reached nobody                                                                                                                       | Fixed: PA-01, PA-02                                           |
| A10 Requests by the server | The server calls only the courier, the mail and SMS servers, the storage, the map service and the monitor, each named by a setting and none by a visitor                                        | Holds                                                         |

## 2. One shop and another

**By asking.** As the owner of shop A, every seller route that takes an ID (over 35) was called with the IDs of shop B: products, variants, photos, orders, stock, chats, chat photos, courier accounts and addresses. Each answers exactly like an ID that does not exist, and nothing of B changes. Every route was also called by a member without the right, by a removed member and by another shop's owner, and for each status of the shop (`T-SEC-001`, `T-SEC-030`, `T-SEC-031`). These tests are made from the list of routes, so a new route is in them by itself.

**By breaking the code.** A test that passes proves little until it can fail. In 28 queries the filter by shop was replaced by one that lets every shop through:

- **Products, orders, cash, parcels, stock history, store pages:** the tests failed at once.
- **Where a second filter stands behind the first** (the IDs come from a query that is already filtered, or the row must also be this customer's): the tests pass, and nothing foreign shows.
- **Courier settings, shipping rates, a product's delivery prices, the unread count, the chat email switch:** the tests that were run passed, and they should not have. PA-06 closes this: each now fails.
- **Not settled:** the listing inside a store's preview for its own members (`shownTo` in `app/modules/catalog/queries.ts`) and the date check of the seller agreement. Both were read and are right.

**Customers.** Another customer's order, address, cart line, chat and photo answer like missing ones (`T-SEC-002`, `T-SEC-006`, `T-SEC-046`). A guest sees an order only with its number and phone, or in the browser that placed it, and the tries are limited by network, by number and by both.

**Staff.** Every `/admin` route refuses everyone but staff with a recent second factor. An operator's change to their own shop asks for a code again (OD-44).

## 3. Uploads

A photo goes to a private bucket through a signed address, for 120 uploads an hour and shop. The worker reads it once, looks at its first bytes and not at its name, refuses more than the size and pixel limits, and writes new files; only those are public. The original is never served.

## 4. Callbacks of the courier

Each courier account has its own secret in its address, compared in constant time. The callback's body is not believed: it only makes the worker read the parcel at the courier. A repeated callback changes nothing. Cash is never recorded by a callback.

## 5. Secrets

No key, token or `.env` file is in the repository or its history (searched for the usual forms of AWS, GitHub and private keys). `scripts/check_routes.mjs`, `check_portability` and the secret scan of CI stay in force.

## 6. What was not done

- No scan of the live server, its firewall or Cloudflare: it was not to be touched.
- No test by an outside person. Before other vendors join, one is worth its price, because then a hole reaches other people's money.
