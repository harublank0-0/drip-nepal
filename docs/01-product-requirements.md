# DripNepal Product Requirements (PRD)

Status: Draft v1 (2026-09-25)

Reviewed: 2026-09-25 · consistency review 2026-09-30 to 2026-10-04

| Item                | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Owner               | Product owner (DripNepal)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Reviewers           | Lead developer, legal counsel (sections 4 and 9), accountant (sections 4.2, 4.3 and 9)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Source of truth for | Product vision, personas, business model, release scope and non-goals, functional requirements (`FR-*`), non-functional requirements (`NFR-*`), regulatory requirement statements, success metrics                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Not the owner of    | Journeys and journey acceptance criteria ([02](02-user-journeys-and-acceptance-criteria.md)), tables and retention ([04](04-domain-model-and-data-dictionary.md), [04a](04a-data-dictionary-tables.md)), `platform_settings` keys and defaults ([04a §15.1](04a-data-dictionary-tables.md#151-platform_settings)), state machines and ledger postings ([05](05-order-payment-and-inventory-lifecycles.md)), endpoint catalogue ([06](06-api-design.md), [openapi.yaml](openapi.yaml)), permission matrix and threats ([07](07-security-threat-model-and-permissions.md)), test definitions ([10](10-testing-and-quality-gates.md)), milestones and traceability ([12](12-roadmap-and-backlog.md)), open decisions ([risks-and-open-decisions.md](risks-and-open-decisions.md)) |

---

## 1. About this document

### 1.1 What this document decides

This PRD states **what** DripNepal must do in each release and how we will know it works. It does not say how the code is built. A requirement here is written so that a developer can build it and a tester can check it without asking the product owner again. Where a number is a proposal and not a decision, it carries a label and an owner.

The PRD reads the repository as it is on 2026-09-25 (HEAD `0282605`). Repository defects are listed once, as RF-01…RF-47, in [00 section 4.6](00-context-assumptions-and-questions.md). This document refers to them by ID where a requirement fixes one.

### 1.2 Labels

Labels follow [00 section 1.2](00-context-assumptions-and-questions.md):

- **[Confirmed]**: stated by the product owner on 2026-09-25 (Q1–Q8).
- **[Verified-repo]**: checked in the repository.
- **[Verified-doc]**: checked in official documentation (URL given, accessed 2026-09-25).
- **[Assumption]**: a proposed default. It is reversible and configurable. Assumption IDs (A-xx) live in [00 section 6](00-context-assumptions-and-questions.md).
- **[Open OD-xx]**: an open decision with an owner, tracked in [risks-and-open-decisions.md](risks-and-open-decisions.md).
- **[Verify-external VX-xx]**: an external fact (law, tax, provider capability, price) that must be confirmed by an authority before we rely on it.

This PRD never states that DripNepal **is compliant** with any law. It states what the product must do so that counsel and the accountant can confirm compliance.

### 1.3 Requirement conventions

- **IDs.** `FR-<AREA>-NNN` for functional requirements and `NFR-<AREA>-NNN` for non-functional requirements. This document owns them. The areas and numbers were fixed before the documents were written and are never renumbered. No new FR IDs are introduced in this document, with three exceptions: FR-ORD-008 was added on 2026-10-01 (product owner decision) to state the vendor-visibility rule of [07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data), FR-ORD-009 on 2026-11-05 for the order verification flag (OD-57), and FR-SHOP-015 (proposed) on 2026-12-15 for customer–shop chat (product owner decision).
- **Release.** The first release in which the requirement must work in production: R0, R1, R1.1, R2 or R3 (section 5). The single-seller launch R1-S (section 5.5, 2026-11-23) ships part of R1 first; an FR it includes keeps R1 as its release.
- **Priority.** Relative to that release:
  - **Must**: the release does not ship without it.
  - **Should**: expected in the release. It may slip to the next point release only with the product owner's written sign-off and a dated plan.
  - **Could**: include if capacity allows. Nothing depends on it.
  - Non-goals ("Won't") are listed in section 5.4, and one is recorded as a constraint requirement (FR-ADM-008).
- **Acceptance criteria.** Numbered `AC-FR-<AREA>-NNN-n`, for example `AC-FR-CHK-003-2`. Each criterion is observable through the UI, the API, the database or a log. Journey-level criteria (the end-to-end walk-through) live in [02](02-user-journeys-and-acceptance-criteria.md). The criteria here test one requirement in isolation.
- **Tests.** Test IDs registered in [10 §6](10-testing-and-quality-gates.md#6-test-id-registry) are cited directly: the 14 base IDs (base (10 §6), for example T-SEC-001, T-INV-003 and T-CHK-004) and the IDs that 10 added. For other requirements, the test lives in the named test area (for example "T-IAM area") and gets its number in [10](10-testing-and-quality-gates.md).
- **Settings.** Tunable values are read from `platform_settings`, not hard-coded. The closed list of keys, their seeded defaults and allowed ranges is owned by [04a §15.1](04a-data-dictionary-tables.md#151-platform_settings). When an acceptance criterion says "48 h", read it as "the value of `vendor_acceptance_sla_hours`, default 48". The keys cited in this document are `checkout_enabled`, `maintenance_banner`, `default_commission_rate_bp` (1000), `cod_max_order_value_minor` (2000000, Rs 20,000), `cod_max_open_orders_per_customer` (3), `vendor_acceptance_sla_hours` (48), `return_window_days` (7), `ledger_hold_days` (7), `reservation_ttl_minutes` (30), `max_shops_per_owner` (3), `single_operator_mode` (`false`), `chat_enabled` (proposed, `false`) and `platform_legal_disclosures`. Money and deadline values are read inside the transaction that uses them and copied onto the row they affect, so a change never moves an existing deadline or amount.
- **Money** is always integer paisa (`*_minor`) in NPR ([ADR-0007](adr/0007-money-integer-minor-units.md)). "Rs 25,000" in this document means `2500000` minor units.
- **Time.** All deadlines are computed in Asia/Kathmandu (UTC+05:45, no DST) and stored in UTC [Verified-doc: IANA tz `asia` file, https://raw.githubusercontent.com/eggert/tz/main/asia, accessed 2026-09-25]. "Days" are calendar days unless a criterion says "business days" (Sunday–Friday, excluding public holidays in a configurable list [Assumption]).

---

## 2. Product vision

### 2.1 Vision statement

> **DripNepal is where Nepal's independent fashion shops sell to the whole country, and where shoppers can buy from them with the same confidence they have in a shop they can walk into.**

Three years out, a buyer in Dhangadhi can find a Thamel sneaker reseller, a Pokhara streetwear label and a Patan tailor of daura-suruwal in one search. They can order from all three in one checkout, pay cash at the door, and get their money back if the item is not as described. The shops never have to answer the same "price?" DM fifty times.

### 2.2 The problem we are solving

The points below are the product owner's working hypotheses. They are not measured facts, so they are labelled and have a validation step before launch.

| #   | Observation                                                                                                                                                                                 | Label                                                                             | How we validate before R1                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | Independent streetwear, sneaker and traditional-wear shops sell mainly through Instagram, Facebook and TikTok pages, taking orders by DM and phone. Every order is a manual conversation.   | [Assumption]                                                                      | Interview at least 10 target shops during M2 onboarding                                                                                                             |
| P2  | Buyers outside Kathmandu Valley distrust prepayment to unknown sellers, so cash on delivery dominates. No primary source gives the COD share; blog figures of 70–90% could not be verified. | [Assumption] (see [00 section 2.4](00-context-assumptions-and-questions.md))      | Track the COD share once R1.1 offers a choice (section 10)                                                                                                          |
| P3  | Buyers cannot compare sizes, prices and stock across shops. Stock shown on social posts is often stale, so orders fail after the buyer has committed.                                       | [Assumption]                                                                      | Measure vendor rejection rate for "out of stock" (FR-ORD-003)                                                                                                       |
| P4  | Most buyers shop on mid-range Android phones over congested mobile data. Heavy pages lose them.                                                                                             | [Assumption]                                                                      | Weekly storefront Web Vitals after launch (NFR-PERF-001; real-user collection not yet defined, [11 §12.3](11-deployment-and-operations.md#123-performance-targets)) |
| P5  | Counterfeit sneakers and watches erode trust in online fashion.                                                                                                                             | [Assumption]                                                                      | Moderation reject reasons (FR-CAT-006), OD-21                                                                                                                       |
| P6  | Nepal now has a specific e-commerce law (Electronic Commerce Act 2081) with platform duties on disclosures, complaints and refunds. Small shops cannot run those processes alone.           | [Verified-doc] for the Act; applicability to DripNepal is [Verify-external VX-02] | Counsel review before launch (section 9)                                                                                                                            |

### 2.3 Customer value

1. **Trust without prepayment.** Every R1 order is cash on delivery. The customer pays the courier exactly the price and shipping shown at checkout, and nothing else (FR-CHK-005). The platform, not the vendor, answers complaints within 15 days and decides returns and refunds (FR-ADM-009, FR-RET-006).
2. **One cart across many shops.** Build one cart, check out once, and see each shop's package, fee and delivery estimate separately (FR-CHK-004).
3. **Honest listings.** Every listing shows the final tax-inclusive price, delivery fee, delivery estimate, brand or own label, material, origin for imports, warranty and care information (FR-CAT-012). Out-of-stock sizes are visible but not buyable (FR-SRCH-004).
4. **Fast on a slow phone.** Storefront pages render on the server and show products before JavaScript loads. Images are small and resized per device (NFR-PERF-001, NFR-NET-001).
5. **Addresses that couriers can find.** Nepal's Province → District → Local level → Ward structure plus tole and landmark, instead of free text (FR-IAM-012).

### 2.4 Vendor value

1. **A storefront without building one.** A shop page, product pages with variants and size charts, and search traffic (FR-SRCH-003, FR-SRCH-005).
2. **Orders without DMs.** Orders arrive with a verified buyer, a structured address and a fixed price. The shop accepts or rejects in one click (FR-ORD-003).
3. **Stock that cannot be oversold.** Reservations stop two buyers taking the last pair (FR-INV-002, T-INV-003).
4. **Keep your courier, or book one.** The shop keeps using its own courier or riders and records tracking in the dashboard (FR-FUL-001), or books Nepal Can Move through its own courier account or one the platform shares with it (FR-FUL-004). No new logistics contract is needed in R1.
5. **Team access without password sharing.** Staff get their own logins with fixed roles, such as `order_fulfiller` for the person packing parcels (FR-SHOP-005).
6. **A clear account with the platform.** A running statement shows what the shop owes the platform in commission (COD) and, from R1.1, what the platform owes the shop (FR-LED-003).
7. **Compliance help.** The platform runs the complaint register, the refund clock and the legal disclosures that the E-Commerce Act asks of intermediaries (section 9).

### 2.5 Product principles

These principles settle arguments during build. Each names the flow it governs.

| Principle                                        | What it means in practice                                                                                                             | Governs                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| **The server decides money and stock**           | Prices, totals, commission and availability are computed on the server at the moment of commit. The browser only displays them.       | FR-CHK-002, FR-LED-001, T-SEC-003 |
| **Every retry is safe**                          | On a flaky connection a customer will tap "Place order" twice. Unsafe operations take an idempotency key and return the first result. | FR-CHK-003, NFR-NET-002           |
| **The platform owns the customer relationship**  | Complaints, returns and refunds go through DripNepal staff. The vendor participates but does not decide.                              | FR-RET-006, FR-ADM-009            |
| **Tenant boundaries are enforced by the server** | Seller URLs carry the shop slug. The server resolves it and checks membership on every request, and returns 404 for anyone else.      | FR-SHOP-006, NFR-SEC-001          |
| **Small team, few moving parts**                 | PostgreSQL does jobs, sessions and rate limits. One courier adapter (OD-56), no search engine and no mobile app in R1.                | Section 5.4                       |
| **Disclose, don't promise**                      | The UI shows estimates and policies that are true and can be enforced. It never promises a delivery date the platform cannot control. | FR-CAT-012, FR-SHOP-004           |

---

## 3. Personas and jobs-to-be-done

One `users` row can carry several personas at once: a customer who owns one shop and works as staff at another. Authority is resolved per request from the URL and the database, as described in [00 section 2.3](00-context-assumptions-and-questions.md). The permission matrix is owned by [07](07-security-threat-model-and-permissions.md). This section describes **what each persona is trying to get done**.

### 3.1 Customer-side personas

**Guest visitor: "Aarav, 19, Butwal, browsing on a Redmi over 4G"**

- _Jobs:_ When I see a shop's reel, I want to open its products and check my size and the price including delivery to Butwal, so I can decide whether it is worth ordering.
- _Needs:_ fast first paint, a visible total price, delivery estimate for his district, no sign-up wall before the cart.
- _Can do:_ browse, search, view products and shops, build a cart (server-side guest cart, FR-CART-001).
- _Cannot do:_ check out. He is sent to sign in at checkout, and his cart survives sign-in [Confirmed] Q6. From the single-seller launch (R1-S) he can check out as a guest with cash on delivery and track the order by its number and his phone (Q6 revised 2026-11-23, section 4.7).
- _Journeys:_ J-01, J-02, J-03, J-04.

**Registered customer: "Sunita, 27, Lalitpur, office worker"**

- _Jobs:_ When I find a kurta and sneakers from two different shops, I want to pay for both at the door in one order and track each parcel, so I don't have to message two sellers.
- _Needs:_ verified account, saved addresses, one checkout, per-shop tracking, easy cancellation before the shop accepts, a way to complain and get a refund.
- _Journeys:_ J-04, J-05, J-07, J-14, J-18. From R1.1, J-06.

**Shop owner: "Bikash, 31, owner of a sneaker resale shop in Thamel, also shops on DripNepal"**

- _Jobs:_ When I restock, I want to list new pairs with sizes and photos in minutes and have orders arrive with a verified address, so I spend my time sourcing, not answering DMs. When a second shop idea comes up, I want to open it under the same login.
- _Needs:_ shop application that uses his existing customer account (RF-21 fixes the current guest-only form), several shops under one login (default limit 3, `max_shops_per_owner` [Assumption A-21]), a clear statement of commission owed, and staff access for his packer.
- _Legal position:_ the owner is the legal and payout party for the shop (`shops.owner_user_id`). The seller agreement is accepted in his name (FR-SHOP-013).
- _Journeys:_ J-08, J-09, J-10, J-11, J-12, J-13, J-15, and all customer journeys.

**Shop staff: four fixed roles, no custom roles until R3**

| Role              | Typical person                                    | Job to be done                                                      | Permissions (summary; matrix in [07](07-security-threat-model-and-permissions.md))            |
| ----------------- | ------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `manager`         | Owner's sibling who runs the shop day to day      | "Run everything except who works here and where the money goes."    | All shop permissions except `shop.staff.manage` and `shop.payout_account.manage`              |
| `catalog_editor`  | Photographer or content person                    | "Get new drops listed and keep stock counts right."                 | `shop.products.view`, `shop.products.edit`, `shop.products.publish`, `shop.inventory.adjust`  |
| `order_fulfiller` | Person who packs and hands parcels to the courier | "See today's orders, the address and phone, and mark them shipped." | `shop.orders.view`, `shop.orders.process`, `shop.customer_contact.view`, `shop.products.view` |
| `viewer`          | Accountant or investor                            | "See how the shop is doing without being able to change anything."  | `shop.products.view`, `shop.orders.view` (customer contact masked)                            |

Journeys: J-09 (joining), J-10, J-11, J-12, J-13, depending on role.

### 3.2 Platform-side roles

| Role                | Job to be done                                                                                                | Key permissions                                                                                                                                                   | Journeys                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `platform_admin`    | "Keep the platform running: staff, settings, kill switch, anything the other roles cannot do."                | All `platform.*` permissions                                                                                                                                      | J-16, J-17, and all admin journeys |
| `support_agent`     | "Answer every complaint within 15 days, cancel or return orders on the customer's behalf, and start refunds." | `platform.users.view`, `platform.orders.view`, `platform.orders.intervene`, `platform.refunds.create`, `platform.support_cases.manage`, `platform.returns.manage` | J-07, J-14, J-17                   |
| `catalog_moderator` | "Approve shops and products that follow the rules, and take down counterfeits and illegal content quickly."   | `platform.shops.review`, `platform.products.moderate`, `platform.catalog.manage` (R2 UI), `platform.users.view`                                                   | J-08, J-16                         |
| `finance_officer`   | "Approve refunds and payouts, record vendor remittances, and keep the ledger right."                          | `platform.orders.view`, `platform.refunds.approve`, `platform.ledger.view`, `platform.ledger.adjust`, `platform.payouts.manage`, `platform.payouts.approve`       | J-14, J-15                         |

All platform staff must enrol TOTP MFA, and admin routes require an MFA verification from the last 12 hours (FR-IAM-007).

### 3.3 Why four platform roles when the team is one or two people

At launch the same one or two people will hold every platform role. The roles still exist in R1, for five reasons tied to DripNepal's flows:

1. **Legal duties map to roles.** The E-Commerce Act asks the platform to decide complaints within 15 days (s33), accept returns for non-conforming goods (s10) and refund within 7 days (Directive 2082 s9(3)) [Verify-external VX-02]. Each duty needs a named queue and a named permission, so that a part-time support hire in R2 can take one queue without getting access to the ledger.
2. **Money needs two keys when two people exist.** Refunds and payouts use maker-checker: the approver must differ from the creator (`approved_by <> created_by`, DB CHECK). With one operator, `platform_settings.single_operator_mode = true` allows self-approval only after re-entering a TOTP code, and each such approval is flagged in the audit log [Assumption A-20; Open OD-14]. The mode switch is a setting, not a code change.
3. **Least privilege limits personal liability.** Unauthorised disclosure of personal data is an offence under the Privacy Act 2075 (s26, s29), and unauthorised access to computer material is an offence under the Electronic Transactions Act 2063 (s45) [Verify-external VX-03]. A moderator has no reason to see customer phone numbers, so the role does not grant it.
4. **The audit log names the hat, not only the person.** `audit_logs.actor_role` records `platform:finance_officer` or `platform:support_agent`. An inspection under Directive 2082 s11 can see which duty an action was taken under.
5. **Hiring is additive.** Granting `support_agent` to a new hire is one call (`setPlatformStaffRole`), with no code change and no risk to finance.

Holding all roles at once is allowed. The cost is one extra TOTP prompt per self-approved refund or payout, which is acceptable at 1–2k orders per month.

```mermaid
flowchart LR
  subgraph People["Launch team (1-2 people)"]
    P1["Founder / developer"]
    P2["Co-founder / operations"]
  end
  P1 --> R1["platform_admin"]
  P1 --> R4["finance_officer"]
  P2 --> R2["support_agent"]
  P2 --> R3["catalog_moderator"]
  R2 --> Q1["Support cases, returns, refund requests"]
  R3 --> Q2["Shop applications, product moderation"]
  R4 --> Q3["Refund and payout approval, remittances"]
  R1 --> Q4["Staff, settings, kill switch"]
```

---

## 4. Launch assumptions and business model

### 4.1 Launch assumptions

| Assumption                                                                                                                 | Label                                                       | Owner         | Revisit when                                                                             |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------- |
| Fewer than about 50 shops and about 1–2k orders per month at launch. Design and load-test target is 10× (A-02).            | [Confirmed] Q1, [Assumption A-02]                           | Product owner | Monthly orders exceed 5k, or shops exceed 150                                            |
| No production data exists, so the schema can be re-baselined ([ADR-0011](adr/0011-schema-rebaseline-before-production.md)) | A-01, confirmed by OD-01 (decided 2026-09-30)               | Product owner | Before the first production deploy                                                       |
| Commission is the only revenue in R1. There are no listing fees, subscriptions or paid placements.                         | [Assumption]                                                | Product owner | R2 planning                                                                              |
| Commission is charged on item value net of shop-funded discounts, excluding shipping. The rate is undecided.               | [Assumption A-04] for the basis, [Open OD-04] for the rate  | Business      | Rate: M2 exit (seller-agreement text); basis: M5 code (`placeOrder` commission snapshot) |
| R1 accepts only COD. The first wallet gateway arrives in R1.1.                                                             | [Confirmed] Q4                                              | Product owner | —                                                                                        |
| Vendors pack and ship. They type in tracking for their own courier or riders, or book Nepal Can Move through an account.   | [Confirmed] Q5; OD-56 (decided 2026-11-05)                  | Product owner | VX-16 to VX-18 answered                                                                  |
| All listed goods are new. No pre-owned, refurbished or thrift listings in R1.                                              | [Assumption] (see CPA s16(2) in section 9)                  | Product owner | Demand from vendors                                                                      |
| Customers confirm at signup that they are 18 or older                                                                      | [Assumption A-26], OD-24 (decided 2026-11-22 for the build) | Legal         | Counsel confirms before the M1 exit (VX-03)                                              |
| English UI only, with every string in message catalogs. Product text may be in Nepali.                                     | [Confirmed] Q8, [Assumption A-10]                           | Product owner | R2                                                                                       |

### 4.2 Revenue model

DripNepal earns a **commission per order item**. It is snapshotted when the order is placed (`order_items.commission_rate_bp`, `commission_minor`), so later rate changes never alter past orders (FR-LED-001).

- **Rate:** a platform default (`default_commission_rate_bp`) with an optional per-shop override (`shops.commission_rate_bp`). Category rates come in R2 (FR-LED-006). The value is [Open OD-04].
- **Basis:** item line totals net of shop-funded discounts, on tax-inclusive prices, excluding the shipping fee [Assumption A-04]. Whether shipping should be included is also part of [Open OD-04].
- **Rounding:** half-up at line level ([ADR-0007](adr/0007-money-integer-minor-units.md)).
- **Tax on commission:** whether DripNepal charges VAT on its commission, and whether vendors must withhold TDS on it under Income Tax Act s88, needs the accountant [Open OD-11, Verify-external VX-05].

### 4.3 COD-first money flow and its ledger consequence

Q3, Q4 and Q5 together mean that **in R1 the platform never holds customer money**. The customer pays cash to the vendor's courier, and the vendor keeps it. The platform is owed commission, so a vendor's ledger balance is normally **negative** in R1: the vendor owes DripNepal. The worked example and the sequence diagram are in [00 section 3.3](00-context-assumptions-and-questions.md), and the posting rules are owned by [05](05-order-payment-and-inventory-lifecycles.md). This section states the product requirements that follow from it.

```mermaid
flowchart LR
  subgraph R1["R1: COD only"]
    C1["Customer"] -- "cash: price + fixed shipping" --> K1["Vendor's courier"]
    K1 -- "cash settlement" --> V1["Vendor"]
    V1 -- "commission remittance (bank or wallet)" --> P1["DripNepal"]
    P1 -. "manual refund transfer on approved return" .-> C1
  end
  subgraph R11["R1.1: gateway added"]
    C2["Customer"] -- "wallet payment" --> G2["Licensed PSP (OD-03)"]
    G2 -- "settlement to merchant account" --> P2["DripNepal (payee, VX-01)"]
    P2 -- "payout = sales - commission - COD commission owed" --> V2["Vendor"]
  end
```

Product consequences:

1. **The ledger must allow negative balances.** A balance is the sum of signed entries per shop (positive means the platform owes the vendor). The seller finance page shows a negative balance as "You owe DripNepal Rs X" (FR-LED-003).
2. **Vendors remit commission, and finance records it.** Remittance terms (frequency, method, grace period, and what happens when a vendor does not pay) are a business agreement written into the seller agreement. **[Open OD-05], blocks launch.** Proposed default: a monthly statement issued after each month closes, with payment due within 10 days of issue and a reminder at day 7, by bank transfer or wallet, recorded by `finance_officer` (FR-LED-004) [Assumption] ([05 §7.5](05-order-payment-and-inventory-lifecycles.md#75-vendor-remittance-r1)).
3. **Refunds on COD orders create vendor debt.** The platform refunds the customer (manual bank or wallet transfer, FR-RET-001), but the vendor holds the cash. Example, with commission at an illustrative 10% (OD-04): a pair of sneakers sold for Rs 6,500 plus Rs 250 shipping is returned as "not as described". DripNepal transfers Rs 6,750 to the customer. The vendor ledger records `refund` −Rs 6,750 and `commission_reversal` +Rs 650, so the vendor's debt grows by Rs 6,100. Whether shipping is refunded depends on the return reason and [Open OD-07].
4. **Collection risk must be visible and limited.** Proposed controls [Assumption; Open OD-05]:
   - The admin overview lists shops whose balance has been below −Rs 5,000 for more than 30 days (FR-ADM-001).
   - Such a shop can be suspended with `suspension_mode = fulfill_existing` (FR-SHOP-007). Suspension is a staff decision and is never automatic.
   - The ledger hold (`ledger_hold_days`, default 7 [Assumption A-06; Open OD-06]) delays when R1.1 gateway earnings become available, so refunds are netted before payout.
5. **R1.1 nets automatically.** When a vendor has both COD debt and gateway earnings, the payout amount is the available balance after netting. The vendor never receives a payout while it owes more than it has earned (FR-LED-004).
6. **Platform-owned courier accounts are the one exception (OD-56).** On a COD parcel booked through a courier account that DripNepal owns, the courier might remit the cash to DripNepal, which REG-27 forbids until VX-01 is answered. OD-58 was decided for R1 on 2026-11-21 as option (c), with no platform-owned account, and re-decided on 2026-11-22 as option (b): R1 offers a platform-owned NCM account to shops that have no active account of their own, NCM remits that COD to DripNepal, and DripNepal reconciles each parcel by hand and pays the vendor. Live COD on such an account stays off (`platform_account_cod_enabled` (proposed) false) until counsel clears REG-27 and VX-01 and OD-58's other conditions are met, so until then the flow above holds for every R1 COD parcel.
7. **No money at the door beyond price plus shipping.** Directive 2082 s8(3) bars collecting any amount at or after handover other than the price and transport cost fixed before the sale [Verify-external VX-02]. There is therefore no COD fee, and a failed-delivery or return-to-origin fee is never charged to the customer at the door (FR-CHK-005, FR-FUL-003).

### 4.4 R1.1 gateway: the platform as payee

From R1.1, a customer can pay with one wallet gateway (eSewa or Khalti, [Open OD-03]). Payments settle into **DripNepal's** merchant account, and DripNepal pays vendors by manual bank transfer with approval (FR-LED-004) [Confirmed] Q3. This model has two unresolved external questions, both of which block M8:

- **Licensing (VX-01, OD-02).** The Payment and Settlement Act 2075 s5 requires an NRB licence to act as a payment service provider or operator. NRB describes "third-party payment aggregators" that pool clients' transactions into one merchant account as not yet provided for [Verified-doc: NRB NPS Master Reference Document, Oct 2025, https://www.nrb.org.np/contents/uploads/2025/10/National-Payment-Switch-NPS-and-the-National-Payment-Ecosystem-Master-Reference-Document-2025.pdf, accessed 2026-09-25]. Whether a marketplace collecting for its vendors falls under this is a legal question. Counsel may instead recommend a merchant-of-record model or per-vendor merchant accounts, either of which changes the payout design.
- **Provider capability (VX-06, VX-07).** Neither eSewa nor Khalti documents a split-payment, sub-merchant or marketplace settlement feature. eSewa ePay v2 documents no server-to-server webhook and no refund API. Khalti KPG-2 documents a lookup API and a refund API, but no webhook [Verified-doc: https://developer.esewa.com.np/pages/Epay; https://docs.khalti.com/khalti-epayment/; https://docs.khalti.com/api/refund/, accessed 2026-09-25]. The product therefore treats **server-to-server status lookup plus a reconciliation job** as the only confirmation path (FR-PAY-002, FR-PAY-003). Details are in [05](05-order-payment-and-inventory-lifecycles.md) and [ADR-0012](adr/0012-payment-provider-isolation-verify-by-lookup.md).

No customer wallet, store credit or refund-to-balance is offered in any release covered here. Holding customer value could count as e-money issuance under NRB Unified Directive on Payment Systems 2082 [Verify-external VX-01].

### 4.5 Fulfilment: vendors self-ship

- Each shop sets the districts it delivers to and a fee and delivery estimate for two zones, Kathmandu Valley and outside the valley (FR-SHOP-004). Checkout blocks addresses outside a shop's coverage (FR-CHK-001).
- In the `manual` mode, the default [A-54], the shop records the shipment states `packed`, `shipped` (courier name, optional tracking number, optional HTTPS tracking URL), `delivered`, `delivery_failed`, `returning` and `returned_to_origin` itself, and a reattempt moves `delivery_failed` back to `shipped` (FR-FUL-001…003; state machine in [05 §6.3](05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment)). There is one shipment per shop order in R1. Partial shipments come in R2 (FR-FUL-005).
- From M6 a shop may instead book Nepal Can Move through a courier account: its own (`vendor` mode) (FR-FUL-004, OD-56, [ADR-0019](adr/0019-courier-integration-in-r1.md)). A shop with no active account of its own may instead use a platform-owned account that staff allow it on (`platform` mode; OD-58, re-decided 2026-11-22); a shop's own active account wins. The shipment keeps the account and pickup address it used, and courier status updates are recorded beside the vendor's entries. The product owner answers that one NCM account serves many vendors' pickups and that NCM remits its COD to the account owner [Confirmed 2026-11-22]; NCM's written answers are awaited (VX-17, VX-18).
- The platform does not choose between couriers, settle COD automatically or guarantee delivery dates. It shows the shop's estimate and records when the parcel shipped.
- The E-Commerce Act makes late delivery a ground for cancellation or return with refund (s16(d), s16(g)) [Verify-external VX-02]. The delivery promise shown at checkout is kept on the shop order (`est_min_days_snapshot`, `est_max_days_snapshot`). Support handles a late delivery through the complaint, cancellation and return flows (AC-FR-ORD-005-4, FR-ADM-009, FR-RET-006). There is no separate self-service "late delivery" button in R1.

### 4.6 Support, returns and refunds are platform-run

[Confirmed] Q5. In R1:

- Customers open a support case from the order page. The platform answers within 15 days (FR-ADM-009).
- Returns are **support-mediated**. A support agent creates the return request on the customer's behalf, the shop records receipt, and the platform decides the refund (FR-RET-006). Self-serve return requests come in R2 (FR-RET-002).
- Refunds are created by support and approved by finance. For COD orders they are paid by manual transfer (FR-RET-001), with a 7-day refund clock for accepted returns (FR-RET-007).
- The platform return policy sets the default window (`return_window_days`, default 7 days after delivery, allowed range 7–30 [Assumption A-05; Open OD-06]), eligible reasons and excluded categories (for example innerwear, [Open OD-07]). CPA 2075 s14(5) allows 15 days for goods whose seal is unbroken [Verify-external VX-04]. R1 has one window for all goods. Whether sealed goods get a second, 15-day window is part of [Open OD-06], which blocks R1 launch. If OD-06 adopts it, the single `return_window_days` key cannot express it: [04a §15.1](04a-data-dictionary-tables.md#151-platform_settings) needs a second key, and products need a "sealed" flag. Who pays return shipping is [Open OD-07]. A shop may offer a more generous policy in `return_policy_text`, but never a stricter one than the platform policy [Assumption].

### 4.7 Account-required checkout, and guest checkout from R1-S

[Confirmed] Q6. A guest can browse and build a cart. To check out, the customer signs in with a **verified email** and a **Nepal mobile number** that passes format validation (`^9[678]\d{8}$` after removing `+977`, from the NTA numbering plan [Verified-doc: https://www.nta.gov.np/uploads/contents/National%20Numbering%20Allocation%20Plan.pdf, accessed 2026-09-25]). OTP verification of the phone comes in R2 (FR-IAM-010). The reasons are to cut fake COD orders (a courier trip to an unreachable number costs the vendor money), to give support a verified contact, and to link orders to an account for returns and complaints.

Platform staff may also record a verification result on each order (FR-ORD-009, OD-57). It never holds an order back from its shops, but an order marked `review_required` or `failed` is not dispatched until the result is resolved.

**Revised 2026-11-23** [Confirmed 2026-11-23] ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). From the single-seller launch (R1-S, section 5.5) a guest may also place a cash-on-delivery order, with a name, a required Nepal mobile number (the same format rule) and an optional email; signed-in checkout stays as above. The controls that replace the account for a guest: a limit on open orders per phone number and on guest orders per client network [Assumption A-60]; and the seller confirms each guest order by phone before booking the courier, recorded with the FR-ORD-009 verification (`verification_method = phone_call`, A-55). A buyer tracks an order on a public page with the order number plus the phone number, because order numbers alone can be guessed; when an email was given, the confirmation email may carry a link with a signed token instead. FR-CHK-001, FR-CHK-007, FR-ORD-001 and FR-ORD-009 carry a dated note; their acceptance criteria for the guest path are written with the launch parts that build them ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)).

---

## 5. Release phases, MVP scope and non-goals

### 5.1 Release phases

Release names are fixed. R1-S was added on 2026-11-23 as a stage of R1 (section 5.5); the other names did not change. Milestones M0–M9, the parts of R1-S and their dates are owned by [12](12-roadmap-and-backlog.md).

| Release  | Name                 | Audience      | Theme                                                                                                                                                                                                                                                                    | Milestones                                                                                                                                                    | Exit condition                                                                                                                                        |
| -------- | -------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **R0**   | Foundation           | Internal only | Fix critical repository defects before any feature work: CI, test harness, error contract, request IDs, log redaction, session revocation, auth rate limits, audit log, schema re-baseline plan, removal of `D`, sqlite and `@commercn`, and a safe production bootstrap | M0                                                                                                                                                            | All high-severity RF items closed or guarded. CI runs lint, typecheck, unit and functional tests on every PR ([10](10-testing-and-quality-gates.md)). |
| **R1-S** | Single-seller launch | Public        | One seller, the product owner's own shop: storefront, guest and signed-in COD checkout with Nepal Can Move's live rate, tracking by order number, a web product editor, seller orders and NCM booking (section 5.5)                                                      | M1 parts 1 to 6b (the M1 exit items follow as [12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s) says), then the parts of 12 §9, drawn from M2–M7 | The R1-S scope of section 5.5 passes its acceptance criteria; the R1-S gates of section 5.5, OD-63 among them, are signed off                         |
| **R1**   | MVP launch           | Public        | COD only, English UI, vendors self-ship or book Nepal Can Move, platform support, returns and refunds                                                                                                                                                                    | M1–M7                                                                                                                                                         | Every R1 "Must" FR passes its acceptance criteria. The launch gates in section 5.3 are signed off.                                                    |
| **R1.1** | First gateway        | Public        | One wallet gateway, gateway refunds, reconciliation, vendor payouts                                                                                                                                                                                                      | M8                                                                                                                                                            | OD-02, OD-03 and OD-27 decided. Provider UAT signed off. T-PAY-005 and T-PAY-008 green.                                                               |
| **R2**   | Growth               | Public        | Self-serve returns, reviews, wishlist, platform coupons, phone OTP, a second SMS provider with delivery reports, Nepali UI, collections, facet counts, autocomplete, partial shipments, owner MFA, category commission rates, disputes workflow, admin reference-data UI | M9 and later                                                                                                                                                  | Decided at R1 + 3 months, based on the metrics in section 10                                                                                          |
| **R3**   | Scale                | Public        | Custom shop roles, bulk CSV import and export, shop coupons, more couriers and courier selection, a dedicated search engine, mobile app API tokens, automated payouts, multi-location inventory, social login, video media                                               | Later                                                                                                                                                         | Triggered by the thresholds in section 5.4                                                                                                            |

```mermaid
flowchart LR
  R0["R0 Foundation (M0)"] --> R1S["R1-S single-seller launch (after M1 part 6b, then 12 section 9)"]
  R1S --> R1["R1 MVP: COD, English, self-ship or NCM (M1-M7)"]
  R1 --> R11["R1.1 Gateway + payouts (M8)"]
  R11 --> R2["R2 Growth (M9 and later)"]
  R2 --> R3["R3 Scale"]
  G1{"Launch gates 5.3"} --> R1
  G0{"R1-S gates 5.5, OD-63"} --> R1S
  G2{"OD-02, OD-03, OD-27, VX-01"} --> R11
```

### 5.2 R1 MVP scope

R1 is the smallest product that lets about 50 independent shops sell to verified customers with cash on delivery, while meeting the platform duties we have identified in the E-Commerce Act. The single-seller launch (section 5.5) ships part of it first, with guest checkout added; R1 stays the full target after it. It contains:

| Area              | In R1                                                                                                                                                                                                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity          | Signup, email verification, login and logout, password reset, change password, revoke all sessions, address book with the Nepal location hierarchy, marketing consent, deletion request and anonymization (admin-executed), suspension, TOTP MFA for platform staff                                                                 |
| Shops             | Application from an existing account, several shops per owner, seller agreement acceptance, business and KYC data, admin review, profile and policies, delivery coverage and zone rates, staff invitations with four fixed roles, shop switcher, suspension with two modes, payout account capture, admin slug change with redirect |
| Catalog           | Seeded categories, attributes and brands, product drafts, 0–2 variant axes, legal listing disclosures, pre- or post-moderation, publish, unpublish, archive and restore, optimistic concurrency, media upload pipeline                                                                                                              |
| Inventory         | Per-variant stock, adjustments with reason, stocktake, reservations, nightly drift detection                                                                                                                                                                                                                                        |
| Discovery         | Category and navigation listings, filters, sort, pagination, keyword search, product detail with variant availability, shop page, SEO                                                                                                                                                                                               |
| Cart and checkout | Server cart with guest merge, revalidation, per-shop grouping, quote, idempotent COD order placement with a multi-shop split and COD limits                                                                                                                                                                                         |
| Orders            | Customer tracking and cancellation, vendor accept and reject (including item-level), acceptance SLA auto-cancel, shipment events, courier booking and tracking with Nepal Can Move, COD collection outcome, return to origin with restock, auto-complete, admin intervention and notes, an order verification flag                  |
| Chat              | Guests and signed-in customers chat with a shop: text, photos and emoji, live updates, an email when a message waits, blocking, deletion 12 months after the last message (FR-SHOP-015, proposed)                                                                                                                                   |
| Money             | Commission snapshots, vendor ledger and statements, vendor remittance recording, manual refunds with maker-checker, ledger adjustments by reversal, refund SLA monitoring                                                                                                                                                           |
| Platform          | Support case (grievance) register with a 15-day clock, support-mediated returns, admin queues and overview, audit log viewer, platform staff roles, safe bootstrap, basic GMV and order reports, checkout kill switch, legal disclosures page, order and account emails, seller new-order indicator                                 |

### 5.3 R1 launch gates

R1 does not go live until every gate below is closed. Section 5.5 says which of these gates the single-seller launch R1-S must pass first and which wait for the full R1. The engineering gates are tested. The business and legal gates are signed off by the named owner and recorded in [risks-and-open-decisions.md](risks-and-open-decisions.md).

| #   | Gate                                                                                                                                                                                                                                                  | Owner                          | Evidence                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------- |
| G1  | All R1 "Must" FRs pass their acceptance criteria. The adversarial tests T-SEC-001, T-SEC-002, T-SEC-003, T-SEC-004, T-SEC-006, T-SEC-010, T-INV-003 and T-CHK-004 pass in CI.                                                                         | Lead developer                 | CI run linked in the release notes                                                          |
| G2  | NFR targets met: T-PERF-001 load test at 10× launch load, T-A11Y-001 with no serious or critical violations, T-OPS-001 restore drill completed within the RTO                                                                                         | Lead developer                 | Test reports ([10](10-testing-and-quality-gates.md), [11](11-deployment-and-operations.md)) |
| G3  | DripNepal is listed on the DoCSCP e-commerce portal, and its listing number is shown on the legal disclosures page (FR-ADM-011). E-Commerce Act s5 and DoCSCP notice 06/083-84.                                                                       | Product owner                  | Listing number in `platform_settings`                                                       |
| G4  | Privacy notice, terms of use, platform return and refund policy, and grievance officer are published. Directive 2082 s4(3) lists the privacy and return policies among the listing documents.                                                         | Product owner + counsel        | Published pages                                                                             |
| G5  | Seller agreement text approved by counsel and loaded as the first version, named by its effective date (`YYYY-MM-DD`, [04a §6.4](04a-data-dictionary-tables.md#64-shop_agreements)) (FR-SHOP-013). OD-16 KYC list decided.                            | Counsel                        | `getCurrentSellerAgreement` returns that version                                            |
| G6  | COD commission remittance terms agreed (OD-05). Commission rate decided (OD-04). Hold and return days decided (OD-06). Return shipping, exclusions and COD refund method decided (OD-07). COD limits decided (OD-18). Acceptance SLA decided (OD-19). | Product owner                  | Settings values recorded with decision date                                                 |
| G7  | Tax treatment decided: tax-inclusive display, who invoices, TDS on commission (OD-11), the invoicing and e-invoice model for COD sales (OD-26), and whether the 1% advance tax applies to COD sales (OD-27, COD question)                             | Accountant                     | Written advice on file                                                                      |
| G8  | Hosting decision confirmed against the Data Center and Cloud Service Directive 2081 (VX-09, OD-09)                                                                                                                                                    | Counsel + lead developer       | ADR-0016 status "accepted"                                                                  |
| G9  | Email provider chosen and domain authenticated (OD-08, VX-14)                                                                                                                                                                                         | Lead developer                 | Test mail delivered to Gmail and a Nepali ISP mailbox                                       |
| G10 | Incident runbook for Directive 2082 s8(2) (halt transactions and inform the public) rehearsed with the kill switch (FR-ADM-010)                                                                                                                       | Product owner + lead developer | Rehearsal log in [11](11-deployment-and-operations.md)                                      |

### 5.4 Explicit non-goals

These are deliberate. Each has a reason and a trigger for revisiting it. Adding any of them to R1 needs a product-owner decision recorded as an ADR or OD.

| Non-goal                                               | Why not now                                                                                                                                                                                                                                                                                                                                                                                                                                    | Revisit trigger                                                                               | Earliest                 |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------ |
| **Staff impersonation of users**                       | Impersonation lets staff act as a customer or vendor, which breaks the audit trail and increases privacy exposure (Privacy Act s26). Support uses read-only admin views plus explicit admin actions instead (FR-ADM-008).                                                                                                                                                                                                                      | Never planned                                                                                 | —                        |
| **Courier selection and more couriers**                | OD-56 (2026-11-05) brings booking and tracking with one courier, Nepal Can Move, into R1 (FR-FUL-004). Choosing between couriers, comparing rates and adding Upaya or Pathao wait: their documentation is shared only after merchant onboarding [Verified-doc, [research: nepal-regulatory-locale](research/nepal-regulatory-locale.md): https://upaya.com.np/service/upaya-fulfillment/, accessed 2026-09-25].                                | Two or more couriers offer documented APIs, and more than 30% of shops use one other than NCM | R3                       |
| **Automated payouts**                                  | Payout rails and the licensing model are unconfirmed (VX-01). Manual approved transfers are enough at 50 shops.                                                                                                                                                                                                                                                                                                                                | More than 150 active shops, or payout ops take more than 4 hours a week                       | R3                       |
| **Custom shop roles**                                  | Four fixed roles cover the shops we expect. A role editor adds permission-escalation risk.                                                                                                                                                                                                                                                                                                                                                     | Three or more shops ask for a role the fixed set cannot express                               | R3                       |
| **Nepali UI**                                          | Translation and review cost, plus BS-calendar display, which needs a library because Node's ICU has no Nepali calendar [Verified-doc: Node 24 / ICU 78.3 behaviour, https://nodejs.org/api/intl.html]. R1 is i18n-ready (NFR-I18N-001).                                                                                                                                                                                                        | R2                                                                                            | R2                       |
| **Master catalog / shared product pages**              | Several shops selling the same sneaker model would need product matching and a buy-box. That is complex, and it is a seller-neutrality question under E-Commerce Act s14(d).                                                                                                                                                                                                                                                                   | More than 20% of listings are duplicates of the same model                                    | Not planned              |
| **Marketplace-wide promotions and coupons**            | Promotions touch pricing, the ledger (who funds the discount) and consumer-law reference-price rules (VX-04). R1 shows only the compare-at price (FR-PROMO-001).                                                                                                                                                                                                                                                                               | R2 (platform coupons), R3 (shop coupons)                                                      | R2                       |
| **Native mobile app**                                  | A server-rendered web storefront covers mobile. An app doubles the surfaces the team maintains.                                                                                                                                                                                                                                                                                                                                                | Repeat-purchase share above 40% and team of 4+                                                | R3 (API tokens)          |
| **Sponsored or boosted listings**                      | Paid placement must be disclosed and ranking must stay seller-neutral (E-Commerce Act s14(d)) [Verify-external VX-02].                                                                                                                                                                                                                                                                                                                         | Revenue diversification in R2+, after counsel review                                          | R2+                      |
| **Customer wallet, store credit or refund-to-balance** | Could count as e-money issuance under NRB Unified Directive 2082 [Verify-external VX-01].                                                                                                                                                                                                                                                                                                                                                      | Only after legal clearance                                                                    | Not planned              |
| **Pre-owned or refurbished goods**                     | CPA 2075 s16(2) treats selling old goods as new as an unfair practice. A condition model and moderation rules are needed first [Verify-external VX-04].                                                                                                                                                                                                                                                                                        | Vendor demand plus counsel review                                                             | R2+                      |
| **Guest checkout** (withdrawn 2026-11-23)              | [Confirmed] Q6, until the product owner revised Q6 on 2026-11-23: guests check out with cash on delivery from the single-seller launch (sections 4.7 and 5.5)                                                                                                                                                                                                                                                                                  | —                                                                                             | R1-S                     |
| **Phone OTP**                                          | Needs a message template that the SMS provider approves [Verify-external VX-14] and a budget. SMS itself comes before the R1-S public launch, for texts about the customer's own order only (FR-NOT-004, OD-69).                                                                                                                                                                                                                               | R2                                                                                            | R2                       |
| **Dedicated search engine**                            | PostgreSQL full-text search plus `pg_trgm` covers about 50 shops ([ADR-0014](adr/0014-postgres-search-and-listing-read-model.md)).                                                                                                                                                                                                                                                                                                             | Search p95 above 300 ms at the load in NFR-PERF-003, or more than 200k listings               | R3                       |
| **Multi-currency and cross-border selling**            | NPR only (`currency` CHECK = 'NPR').                                                                                                                                                                                                                                                                                                                                                                                                           | Not planned                                                                                   | —                        |
| **DripNepal-owned stock**                              | Selling its own stock would make DripNepal a "list-based" entity with extra duties under E-Commerce Act s15 [Verify-external VX-02]. **Conflict (2026-11-23):** in the single-seller launch the product owner sells their own goods through their own shop (section 5.5). Whether that is DripNepal selling its own stock depends on who the seller is in law: [Open OD-63], answered with counsel before R1-S goes live, together with REG-01 | OD-63's answer                                                                                | R1-S, if OD-63 allows it |

### 5.5 Single-seller launch (R1-S)

The product owner decided on 2026-11-23 to launch as soon as possible as a store with one seller, the owner's own shop, and to add features and other vendors after launch ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). The data model stays multi-vendor, and R1 (section 5.2) stays the full target after the launch. [12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s) builds it in seven parts, and chat (FR-SHOP-015, proposed, added 2026-12-15) in six more and the order texts (FR-NOT-004) in four before the seventh, go-live.

**The label.** R1-S is a stage of R1, not a separate release: it ships part of R1's scope, partly where marked below, so every FR it includes keeps R1 as its release and its priority, and R1's own exit condition still applies later. It comes before R1, which a point number such as R1.1 (after R1) cannot show; "S" stands for single seller.

| Area              | In R1-S                                                                                                                                                                                                                                                                                                           | FRs (partly where marked)                                                                                                                                                                                                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Identity          | What M1 parts 1 to 6b built: sign-up, verification, login, password reset and change, revoking sessions, staff TOTP, profile, deletion request, address book                                                                                                                                                      | FR-IAM-001 to FR-IAM-005, FR-IAM-007, FR-IAM-009 (the request; staff execute it by hand), FR-IAM-012, FR-IAM-013; FR-IAM-006 as built (the account-status check, no admin pages)                                                                                                                                               |
| Shop              | The owner's own shop, created by an operator step with no application or review, which records the owner's acceptance of the current seller agreement version before it activates the shop; its profile, policies and pickup address; its own Nepal Can Move account; zone rates kept as the fallback fee         | FR-SHOP-003, FR-SHOP-004 (coverage, zone rates and estimates: the fallback fee of A-61, the delivery estimate and the publish gate's shipping condition), FR-SHOP-013 (partly: the business details of AC-FR-SHOP-013-2 and the owner's acceptance of the current version, recorded by the operator step), FR-MED-003 (partly) |
| Catalog           | A web product editor: drafts, 0 to 2 variant axes, prices and compare-at prices, stock, photos, listing disclosures, publishing without moderation, unpublish, archive and restore                                                                                                                                | FR-CAT-001, FR-CAT-002 (seeded), FR-CAT-003, FR-CAT-004, FR-CAT-005 (partly: the shop publishes directly), FR-CAT-007, FR-CAT-008 (partly: seeded brands), FR-CAT-011, FR-CAT-012, FR-MED-001, FR-MED-002, FR-INV-001, FR-INV-002, FR-PROMO-001                                                                                |
| Discovery         | Category and navigation listings, filters, sort, pagination, keyword search, product page with variant choice, SEO                                                                                                                                                                                                | FR-SRCH-001, FR-SRCH-002, FR-SRCH-004, FR-SRCH-005, FR-SRCH-007                                                                                                                                                                                                                                                                |
| Cart and checkout | Server cart with revalidation; the delivery fee is Nepal Can Move's live rate for the address, with the fallback of A-61; idempotent COD placement for guests and signed-in customers, with the COD limits and the guest limits of A-60                                                                           | FR-CART-001, FR-CART-002, FR-CART-003 (partly: the live rate replaces the zone estimate), FR-CHK-001 (amended, section 4.7), FR-CHK-002 to FR-CHK-005 (one shop), FR-CHK-007 (amended)                                                                                                                                         |
| Orders            | Order pages for signed-in customers, and a public tracking page by order number and phone for everyone; the seller's order list and detail, accept and cancel, the phone confirmation of guest orders, NCM booking and tracking, delivered, COD collected and returned to origin                                  | FR-ORD-001 (amended), FR-ORD-003 (accept or reject the whole order; rejecting some items since 2026-12-25), FR-ORD-006 (auto-complete after the return window), FR-ORD-008, FR-ORD-009 (reused for the phone confirmation), FR-FUL-001 to FR-FUL-004 (FR-FUL-004 on the shop's own account, `vendor` mode), FR-PAY-001         |
| Chat              | Customers, guests among them, chat with the shop from the product page, their order pages, the cart and the delivery step of checkout, with photos and emoji; the shop answers from Messages in the seller area; built in six chat parts, with `chat_enabled` (proposed) off until go-live                        | FR-SHOP-015 (proposed; partly: the Report button and the staff view of reported chats wait, AC-FR-SHOP-015-9)                                                                                                                                                                                                                  |
| Order texts       | A text by SMS to the order's phone number when an order is placed, a parcel is shipped and a delivery failed, beside the emails; `order_sms_enabled` (proposed) off until the provider's account is live and the other conditions of [11 §10.20](11-deployment-and-operations.md#1020-order-texts-by-sms) are met | FR-NOT-004 (partly: the second provider and delivery reports wait for R2)                                                                                                                                                                                                                                                      |
| Platform          | Legal disclosures and policy pages, the checkout kill switch and banner, account and order emails                                                                                                                                                                                                                 | FR-ADM-005 (built in M0), FR-ADM-008 (the no-impersonation constraint), FR-ADM-010 (partly: the switch and banner), FR-ADM-011, FR-NOT-001, FR-NOT-002                                                                                                                                                                         |

**Stores of their own (2026-12-24, product owner).** The shop page (FR-SRCH-003) and FR-SHOP-016 (proposed) no longer wait for other vendors: every shop, the owner's own among them, gets a storefront at its own link ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s), store parts S1 to S4).

**The vendor workspace (2026-12-24, product owner).** FR-SHOP-017 (proposed) and the low-stock flag of FR-INV-004, planned for R2, are built before the launch ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s), workspace parts V1 to V7).

**Waits until after the launch** (deferred, not cancelled): vendor applications and review, other sellers' agreements, KYC and other shops' onboarding (FR-SHOP-001, FR-SHOP-002, FR-SHOP-005 to FR-SHOP-007, FR-SHOP-012, FR-SHOP-013 for other sellers (`applyForShop`, `acceptSellerAgreement`), FR-SHOP-014, the queues of FR-ADM-001, and the staff-role pages of FR-ADM-004, since `platform:create-admin` gives the owner the platform role); payout accounts and payouts (FR-SHOP-010, the payout part of FR-LED-004); commission, the ledger, statements, remittances and adjustments (FR-LED-001 to FR-LED-005, beyond the zero snapshot of A-62); product moderation (FR-CAT-006); refunds automation (FR-RET-001, FR-RET-007; refunds by hand at first) and support-mediated returns (FR-RET-006); support cases (FR-ADM-009, FR-RET-005; contact by phone and email at first); chat's Report button and the staff view of reported chats (AC-FR-SHOP-015-9); the acceptance timeout and admin intervention (FR-ORD-004, FR-ORD-005; customer cancellation, FR-ORD-002, waited here too and was built in R1-S on 2026-12-14); stocktake and drift detection (FR-INV-003, FR-INV-005); the shop page (FR-SRCH-003) and the seller new-order indicator (FR-NOT-003); M1 part 7, the admin user pages, suspension and `revealUserContact` (FR-ADM-002); the audit log viewer and reports (FR-ADM-003, FR-ADM-007); the courier admin pages 3b-ii and 3c; and everything of R1.1, R2 and R3, among them reviews, wishlist, coupons and the wallet gateway (M8).

Deferring the software does not defer the legal duties. Complaints must still be registered and answered within 15 days (REG-10), non-conforming goods taken back and refunded within 7 days (REG-09, REG-20) and the records kept (REG-18). Until FR-ADM-009 and FR-RET-001 ship, the owner keeps them by hand; counsel confirms with OD-63 which duties apply to the posture chosen.

**R1-S launch gates.** The launch goes live when every row below is closed; `checkout_enabled` stays off in production until then.

| Gate (section 5.3) | For R1-S                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| G1                 | Partly: the FRs of the table above pass their acceptance criteria, as amended, chat's too (FR-SHOP-015, proposed); `T-SEC-001` (tenancy, kept with one shop), `T-SEC-002` (with guest order tracking), `T-SEC-003`, `T-SEC-006`, `T-SEC-010`, `T-INV-003` and `T-CHK-004` pass in CI. `T-SEC-004` waits: no refund operation ships                                                                                |
| G2                 | Partly: `T-OPS-001` (backups and a restore within the RTO) and `T-A11Y-001` on the launch pages, the chat pages among them. `T-PERF-001` at 10× load passed on 2026-12-22 on a runner with production's limits ([11 §13.7](11-deployment-and-operations.md#137-the-load-test-t-perf-001)); the run in a production-sized environment waits for the full R1                                                        |
| G3                 | Applies: the DoCSCP listing number, in the posture OD-63 picks (REG-03: no orders before it)                                                                                                                                                                                                                                                                                                                      |
| G4                 | Applies: privacy notice, terms of use, return and refund policy (the OD-06 return window, OD-07) and the grievance officer. The privacy notice covers chat (FR-SHOP-015, proposed): who reads chats, how long they are kept (`chat_retention_months`, 12 months by default), and the guest's email used only for chat emails; and the order texts: that the phone number and the text go to Nest SMS (FR-NOT-004) |
| G5                 | Waits: no other seller accepts an agreement; the owner's acceptance of the current draft version (launch part 1) is a formality while OD-04, OD-05 and OD-11 keep the text non-final, and OD-63 may change who the seller is                                                                                                                                                                                      |
| G6                 | Partly: the OD-06 return window, OD-07 and OD-18 (with A-60) apply; OD-04 (A-62), OD-05 and OD-19 wait                                                                                                                                                                                                                                                                                                            |
| G7                 | Partly: tax-inclusive display (OD-11) and who bills the buyer, with e-invoicing for COD (OD-26), apply to the owner's sales; TDS on commission and OD-27 wait                                                                                                                                                                                                                                                     |
| G8, G9, G10        | Apply: hosting (VX-09, OD-09), the email provider (OD-08, VX-14), and the kill-switch runbook rehearsed                                                                                                                                                                                                                                                                                                           |
| S1 (R1-S only)     | OD-63 answered by counsel in writing, and REG-01, section 5.4 and the legal disclosures follow it                                                                                                                                                                                                                                                                                                                 |

**Requirements the launch changes.** FR-CHK-001 (the guest path), FR-CHK-007 (the per-phone and per-network limits), FR-ORD-001 (tracking by order number and phone), FR-ORD-009 (a guest order is confirmed by phone before booking), FR-IAM-002 (who may place an order) and FR-CAT-012 (cancellation by phone or email until FR-ORD-002, which was built on 2026-12-14) carry a note dated 2026-11-23. The publish gate (AC-FR-CAT-005-2, AC-FR-SHOP-013-3) and INV-18 do not change: the operator command of launch part 1 records the owner's acceptance of the current seller agreement version before it activates the shop. Their acceptance criteria are rewritten with the launch part that builds them ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s) parts 4 to 6), together with 04a, 05, 06, 07 and 10, because the criteria depend on design choices those parts make; until then the existing criteria describe the signed-in path, which stays. The delivery fee becomes Nepal Can Move's live rate ([risks §2.3](risks-and-open-decisions.md#23-decision-log)), with the zone rates of FR-SHOP-004 as the fallback (A-61), so AC-FR-SHOP-004-1, AC-FR-CART-003-1 and [05 §3.3](05-order-payment-and-inventory-lifecycles.md#33-shipping-fee-per-shop-order) change with part 4 in the same way.

---

## 6. Capability-to-phase evaluation

This table evaluates each marketplace capability and places it in a release. "First" is the release where the capability first reaches production. Detailed requirements are in section 7.

| #   | Capability                                         | First                | Scope by release                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Rationale                                                                                                                                                                                                                                                              | FRs                                                      |
| --- | -------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| 1   | Signup, login, verification, recovery              | R1 (hardening in R0) | R0: session revocation, auth rate limits, error handling. R1: signup, email verification, login, reset, change password, revoke sessions, suspension, deletion request, staff TOTP. R2: phone OTP, owner MFA. R3: social login.                                                                                                                                                                                                                                                                 | Checkout needs a verified account [Confirmed] Q6; from R1-S guests may also check out with COD (section 4.7). The current cookie store cannot revoke sessions (RF-04), and login has no rate limit (RF-12). Social login adds OAuth surface for little gain at launch. | FR-IAM-001…011                                           |
| 2   | Shop application, approval, suspension, ownership  | R1                   | R1: apply from an existing account, several shops, admin review with reasons, suspension with two modes, admin slug change. R2: owner closes shop, ownership transfer.                                                                                                                                                                                                                                                                                                                          | The current onboarding is broken (RF-03) and creates a new user (RF-21). The E-Commerce Act requires a seller agreement before listing (s14, s16). Closure and transfer are rare at 50 shops and can be done by admin with SQL plus audit in R1.                       | FR-SHOP-001…003, 007…009, 012                            |
| 3   | Shop memberships and staff permissions             | R1                   | R1: invitations, four fixed roles, shop switcher, status gating. R3: custom roles.                                                                                                                                                                                                                                                                                                                                                                                                              | The existing RBAC is miswired (RF-20) and the dashboard has no membership check (RF-01). Fixed roles are simple to test (T-SEC-001).                                                                                                                                   | FR-SHOP-005, 006, 011                                    |
| 4   | Product drafts, moderation, publication, archiving | R1                   | R1: drafts, pre and post review modes, approve, reject and block, unpublish, archive and restore, optimistic concurrency. R3: bulk CSV.                                                                                                                                                                                                                                                                                                                                                         | Moderation is how the platform keeps counterfeits and misleading listings off the site (CPA s16(2), Directive 2082 s10(1)). Pre-moderation for new shops is [Open OD-20].                                                                                              | FR-CAT-003, 005, 006, 007, 010, 011                      |
| 5   | Categories, collections, attributes, variants      | R1                   | R1: seeded taxonomy and attributes, 0–2 variant axes, SKU unique per shop. R2: admin UI for reference data, curated collections.                                                                                                                                                                                                                                                                                                                                                                | Controlled attribute values make filters work across shops. Seeding in R1 avoids building admin UI before the taxonomy has settled. Value sets are [Open OD-15].                                                                                                       | FR-CAT-001, 002, 004, 008, 009, FR-ADM-006               |
| 6   | Product media                                      | R1                   | R1: direct upload to object storage, validation, EXIF strip, WebP derivatives, ordering, alt text, colour mapping, shop logo and banner. R3: video.                                                                                                                                                                                                                                                                                                                                             | The current upload accepts unbounded base64 of any `image/*` (RF-18). Slow networks need small derivatives.                                                                                                                                                            | FR-MED-001…004                                           |
| 7   | Search, sorting, filtering, pagination             | R1                   | R1: listings with URL state, keyword search (FTS + trigram), shop page, product detail, SEO. R2: autocomplete, facet counts. R3: search engine.                                                                                                                                                                                                                                                                                                                                                 | Discovery is the vendor's reason to join. PostgreSQL is enough at launch scale ([ADR-0014](adr/0014-postgres-search-and-listing-read-model.md)). Facet counts cost extra queries on every listing, so they wait for R2.                                                | FR-SRCH-001…008                                          |
| 8   | Cart and checkout                                  | R1                   | R1: server cart with guest merge, revalidation, quote, idempotent COD placement, multi-shop split, COD limits. R1.1: gateway payment.                                                                                                                                                                                                                                                                                                                                                           | Multi-shop cart, one payment, per-shop suborders [Confirmed] Q2. Cart and checkout currently crash (RF-10) and trust client prices (RF-16).                                                                                                                            | FR-CART-001…003, FR-CHK-001…007, FR-IAM-012, FR-SHOP-004 |
| 9   | Inventory and reservations                         | R1                   | R1: per-variant stock, adjustments, stocktake, committed reservations for COD, drift detection. R1.1: held reservations with expiry. Before the launch: low-stock indicator (workspace part V2a; the shop's own threshold in V5). R3: multi-location.                                                                                                                                                                                                                                           | Overselling the last pair is the most visible failure in a small-stock fashion marketplace. Current stock is one unconstrained integer (RF-14).                                                                                                                        | FR-INV-001…006                                           |
| 10  | Orders, payments, delivery, tracking               | R1                   | R1: COD payment records, accept and reject, acceptance SLA, shipment events, COD outcome with a receipt email at collection, return to origin, customer tracking, auto-complete, admin intervention. R1.1: gateway initiate, verify, reconciliation, expiry. R1 also: courier booking and tracking with Nepal Can Move (OD-56), an order verification flag (OD-57). R2: partial shipments, downloadable receipts and invoices (earlier if OD-26 makes DripNepal the issuer). R3: more couriers. | In the `manual` mode tracking is vendor-entered (Q5); OD-56 adds courier booking and tracking. Gateway confirmation must use server lookup because no provider documents webhooks for web checkout (section 4.4).                                                      | FR-ORD-001…009, FR-FUL-001…005, FR-PAY-001…005           |
| 11  | Cancellation, returns, refunds, disputes           | R1                   | R1: customer cancel before acceptance, admin cancel, support-mediated returns, admin refunds with maker-checker, refund SLA. R1.1: gateway refunds. R2: self-serve returns, disputes workflow.                                                                                                                                                                                                                                                                                                  | Platform-run returns [Confirmed] Q5. CPA s14 and E-Commerce Act s10 require returns and refunds [Verify-external VX-02, VX-04], so returns cannot wait for R2 self-service.                                                                                            | FR-ORD-002, FR-RET-001…007                               |
| 12  | Vendor commissions, settlements, payouts           | R1                   | R1: commission snapshot, ledger, statements, vendor remittance recording, adjustments. R1.1: manual payouts with approval. R2: category rates. R3: automated payouts.                                                                                                                                                                                                                                                                                                                           | COD means vendors owe commission in R1 (section 4.3). Payouts need the gateway and the licensing answer (VX-01).                                                                                                                                                       | FR-LED-001…007, FR-SHOP-010                              |
| 13  | Notifications                                      | R1                   | R1: account and order emails, seller new-order indicator by polling. Before the R1-S public launch: order texts by SMS (FR-NOT-004). R2: a second SMS provider, delivery reports, preferences, in-app notifications.                                                                                                                                                                                                                                                                            | Email is cheap and needs no sender-ID registration; a guest may give no email, so an order's phone number gets a text. Polling every 60 s is enough for about 70 orders a day across all shops.                                                                        | FR-NOT-001…005, FR-IAM-013                               |
| 14  | Reviews and wishlists                              | R2                   | R2: verified-purchase reviews with moderation, wishlist.                                                                                                                                                                                                                                                                                                                                                                                                                                        | Fake reviews are prohibited (E-Commerce Act s16(f)). Reviews need a delivered-order history to be meaningful, which does not exist at launch.                                                                                                                          | FR-REV-001, FR-WISH-001                                  |
| 15  | Promotions and coupons                             | R1 (compare-at only) | R1: compare-at price display with validation. R2: platform coupons. R3: shop coupons.                                                                                                                                                                                                                                                                                                                                                                                                           | Discounts change who funds what in the ledger and raise reference-price questions (VX-04). Compare-at is enough for launch sales.                                                                                                                                      | FR-PROMO-001…003                                         |
| 16  | Administration and audit history                   | R1 (audit in R0)     | R0: audit log. R1: queues, overview, suspension, audit viewer, staff roles, bootstrap, reports. R2: reference-data UI.                                                                                                                                                                                                                                                                                                                                                                          | Every privileged action must be attributable (Privacy Act s26, ETA s45). The demo seeder with a known password must go before launch (RF-05).                                                                                                                          | FR-ADM-001…008                                           |
| 17  | Customer–shop chat                                 | R1 (from R1-S)       | R1: guests and signed-in customers chat with a shop: text, photos and emoji, live updates, an email when a message waits, blocking, deletion 12 months after the last message; staff read a chat only after a report. Later: short videos.                                                                                                                                                                                                                                                      | A customer asks the shop itself without leaving the site, as a guest too, with the item in view. Hosted chat is ruled out: no third-party scripts on the storefront (08 §10.1), and no new processor holding every message (07 §5.8).                                  | FR-SHOP-015 (proposed)                                   |
| L1  | Grievance cases (support register)                 | R1                   | R1: case register, 15-day due date, customer-visible replies, grievance officer page. R2: disputes workflow on top.                                                                                                                                                                                                                                                                                                                                                                             | E-Commerce Act s33: register, decide and answer complaints within 15 days, with online redressal [Verify-external VX-02].                                                                                                                                              | FR-ADM-009, FR-RET-005                                   |
| L2  | Seller agreement and KYC                           | R1                   | R1: versioned agreement acceptance, business registration, PAN/VAT and grievance contact, KYC documents in private storage.                                                                                                                                                                                                                                                                                                                                                                     | E-Commerce Act s14 and s16: agreement and seller documents before listing [Verify-external VX-02]. KYC list is [Open OD-16].                                                                                                                                           | FR-SHOP-013, FR-SHOP-014                                 |
| L3  | Listing disclosures                                | R1                   | R1: required product fields and their display on the product page.                                                                                                                                                                                                                                                                                                                                                                                                                              | E-Commerce Act s6 lists the information each listing must show [Verify-external VX-02].                                                                                                                                                                                | FR-CAT-012                                               |
| L4  | Kill switch and legal disclosures page             | R1                   | R1: `checkout_enabled` switch with banner, platform disclosures page.                                                                                                                                                                                                                                                                                                                                                                                                                           | Directive 2082 s8(2) (stop transactions after a breach) and E-Commerce Act s4 (platform identity) [Verify-external VX-02].                                                                                                                                             | FR-ADM-010, FR-ADM-011                                   |

---

## 7. Functional requirements

Each block gives: release · priority · journeys · main operationIds ([06](06-api-design.md)) · tests · RF items fixed. Permission slugs are listed only where they decide the behaviour. The full matrix is in [07](07-security-threat-model-and-permissions.md). State names follow [05](05-order-payment-and-inventory-lifecycles.md). Rate limits are the initial values of A-24, tuned from metrics.

### 7.1 Identity and accounts (FR-IAM)

#### FR-IAM-001 Customer signup

R1 · **Must** · J-04 · `signUp` · T-IAM-001, T-IAM-104, T-SEC-003, T-SEC-012 · Fixes RF-36, RF-38

A visitor creates an account with full name, email, password and a mobile number (required since 2026-11-30). The account starts as `pending_verification`.

- AC-FR-IAM-001-1: A valid request (email ≤ 254 chars, trimmed and lower-cased; password 10–128 chars [A-22]; full name 1–100 chars; a Nepal mobile number, required since 2026-11-30; age confirmation ticked [A-26, OD-24]) creates one `users` row with `status = pending_verification` and queues a verification email in the same transaction.
- AC-FR-IAM-001-2: Signing up with an email that already exists returns the same response and the same page as a new signup. The existing address receives an "account already exists" email instead of a verification email. No response reveals whether the email is registered.
- AC-FR-IAM-001-3: The 31st signup from one IP within an hour returns 429 `RATE_LIMITED` with `Retry-After`.
- AC-FR-IAM-001-4: `status`, `email_verified_at`, `security_stamp` or role fields in the body are rejected with 422 `VALIDATION_FAILED` (`errors[].code = unknown_field`, [06 §3.5](06-api-design.md#35-input-validators-are-allowlists)), and no row is created. A created row always has the default values for them (T-SEC-003).
- AC-FR-IAM-001-5: A mobile number is required (edited 2026-11-30, [risks §2.3](risks-and-open-decisions.md#23-decision-log); a missing one is 422 `required`). It is accepted with or without `+977`, must match `^9[678]\d{8}$`, and is stored as E.164 in `phone_enc` with `phone_hash` and `phone_last4`. Other users may use the same number. On the account page it may be changed but not removed (422 `required`); an account made before this change without one is asked for it at checkout (AC-FR-CHK-001-2).
- AC-FR-IAM-001-6: The page links the terms of use and privacy notice (the `/legal/{documentSlug}` pages). Both ship in M1 as draft versions, and their final texts are published by gate G4 (M7) (cross-doc check decision, 2026-10-01). The versions shown are recorded with the signup in the audit log.

#### FR-IAM-002 Email verification required for checkout and shop application

R1 · **Must** · J-04, J-05, J-08 · `confirmEmail`, `resendEmailVerification` · T-IAM-002, T-IAM-105

Edited 2026-11-23: the guest path of the single-seller launch (R1-S, section 4.7) changes who may place an order: a guest needs no account, so AC-FR-IAM-002-2's `placeOrder` refusal holds for the signed-in path only. Whether a signed-in user whose email is not verified may use the guest path instead was decided on 2026-11-29 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)): no; a signed-in user always checks out as themselves, and an unverified one may sign out to check out as a guest (AC-FR-CHK-001-5). `applyForShop` is unchanged.

- AC-FR-IAM-002-1: A verification link is single-use, stored only as a hash in `user_tokens`, and expires after 24 hours [Assumption]. Opening a valid link sets `email_verified_at` and `status = active`.
- AC-FR-IAM-002-2: A `pending_verification` user can browse, keep a cart, and edit profile and addresses. `placeOrder` and `applyForShop` return 403 `EMAIL_NOT_VERIFIED`, and the UI offers "Resend verification email".
- AC-FR-IAM-002-3: Resend is limited to 3 per hour per user. Each resend invalidates earlier unconsumed tokens.
- AC-FR-IAM-002-4: An expired link, or one replaced by a newer link, shows a page that offers a new link, after signing in for a visitor who is not signed in, and no account details. Any link of an account that is already verified, the used link included, answers as the first click did and shows that the email is verified (AC-J04-06).

#### FR-IAM-003 Login and logout, rate-limited

R1 · **Must** · J-04 · `logIn`, `logOut` · T-IAM area, T-SEC-010 · Fixes RF-04, RF-12

- AC-FR-IAM-003-1: Valid credentials for an `active` or `pending_verification` user regenerate the session ID, store the user's `security_stamp` in the session, update `last_login_at`, and write an `auth.login` audit row with the request ID.
- AC-FR-IAM-003-2: A wrong password and an unknown email return the same error message and status, so the response does not reveal whether the account exists.
- AC-FR-IAM-003-3: The 6th failed attempt within 1 minute for the same account and IP, or the 21st from one IP, returns 429 `RATE_LIMITED` with `Retry-After`.
- AC-FR-IAM-003-4: A `suspended`, `deactivated` or `anonymized` user with the correct password gets 403 `ACCOUNT_SUSPENDED` (or a generic failure for anonymized accounts) and no session is created.
- AC-FR-IAM-003-5: An unexpected failure (for example the database is down) returns a 500 problem+json body with `request_id` and is logged. It never returns an empty response (RF-12).
- AC-FR-IAM-003-6: Logout deletes the server-side session row, clears the cookie and clears Inertia history. The old cookie is rejected afterwards.
- AC-FR-IAM-003-7: Password fields accept paste and password managers, and accept up to 128 characters (WCAG 2.2 SC 3.3.8).

#### FR-IAM-004 Password reset

R1 · **Must** · J-18 · `requestPasswordReset`, `resetPassword` · T-IAM area

- AC-FR-IAM-004-1: A reset request returns the same 202 response whether or not the email exists.
- AC-FR-IAM-004-2: The reset token is single-use, stored hashed, and expires after 60 minutes [Assumption].
- AC-FR-IAM-004-3: Requests are limited to 3 per hour per email and 10 per hour per IP.
- AC-FR-IAM-004-4: A successful reset sets the new password (10–128 chars), rotates `security_stamp` so every existing session is rejected on its next request (401 `UNAUTHENTICATED`), emails "your password was changed", and sends the user to the login page rather than signing them in.

#### FR-IAM-005 Change password and revoke all sessions

R1 · **Must** · J-18 · `changePassword`, `revokeAllSessions` · T-IAM area, T-SEC-010

- AC-FR-IAM-005-1: Changing the password requires the current password. A wrong current password returns 422 with a field error and counts towards the login rate limit.
- AC-FR-IAM-005-2: After a change, the current session continues and every other session of the user is rejected on its next request (401 `UNAUTHENTICATED`, [07 §3.3](07-security-threat-model-and-permissions.md#33-the-per-request-account-check-and-the-suspension-decision)).
- AC-FR-IAM-005-3: "Sign out of all other devices" deletes all the user's session rows except the current one and writes an audit row.
- AC-FR-IAM-005-4: The user receives an email for each change.

#### FR-IAM-006 Suspension effective on the next request

R1 · **Must** · J-17 · `suspendUser`, `reinstateUser` · T-SEC-010 · Fixes RF-04

- AC-FR-IAM-006-1: A staff member with `platform.users.suspend` suspends a user with a reason of at least 10 characters. This sets `status = suspended` and rotates `security_stamp`, and a job (`identity.revoke_sessions`) then deletes the user's sessions.
- AC-FR-IAM-006-2: The suspended user's next API request is rejected with 403 `ACCOUNT_SUSPENDED` while the session exists, or 401 `UNAUTHENTICATED` once it has been revoked; never a 2xx. The next page request redirects to `/login`, with a notice while the session exists (T-SEC-010, [07 §3.3](07-security-threat-model-and-permissions.md#33-the-per-request-account-check-and-the-suspension-decision)).
- AC-FR-IAM-006-3: Suspending a user does not suspend shops they own and does not cancel their open orders. The admin user page lists owned shops and open orders so staff can act separately (FR-SHOP-007, FR-ORD-005) [Assumption].
- AC-FR-IAM-006-4: Reinstatement sets `status = active`, or `pending_verification` when the email was never verified ([07 §3.12](07-security-threat-model-and-permissions.md#312-user-status-transitions)). Both actions are audited with actor, reason and request ID.

#### FR-IAM-007 TOTP MFA mandatory for platform staff

R1 · **Must** · J-16, J-17 · `startTotpEnrollment`, `confirmTotpEnrollment`, `verifyMfaChallenge` · T-SEC area

- AC-FR-IAM-007-1: A user with a `platform_staff` row who has not enrolled TOTP is sent to enrolment after login and cannot open any `/admin` page or `/api/v1/admin` endpoint until a valid code confirms enrolment.
- AC-FR-IAM-007-2: An admin request without `mfa_verified_at` in the last 12 hours returns 401 `MFA_REQUIRED` (API) or redirects to `/mfa` (page).
- AC-FR-IAM-007-3: Codes follow RFC 6238 (6 digits, 30-second step, ±1 step tolerance). The secret is stored encrypted (`mfa_totp_secret_enc`). A code cannot be used twice.
- AC-FR-IAM-007-4: More than 5 failed MFA attempts in 5 minutes locks TOTP verification for that account, in every session and from every IP, for 15 minutes (429 `RATE_LIMITED` with `Retry-After`), and alerts the platform admin ([07 §3.9](07-security-threat-model-and-permissions.md#39-mfa-totp-for-platform-staff)) [Assumption; OD-50, decided 2026-11-22].
- AC-FR-IAM-007-5: In R1 a lost authenticator is reset only by the server-side procedure of [11 §14.6](11-deployment-and-operations.md#146-recovery-procedures-that-need-host-access), run with host access after the person's identity is confirmed, for any staff member and with any number of admins. The reset is audited, rotates `security_stamp` and opens a new enrolment window ([07 §3.9](07-security-threat-model-and-permissions.md#39-mfa-totp-for-platform-staff); cross-doc check decision, 2026-10-01). An in-app reset by another `platform_admin` can come in a later release.

#### FR-IAM-008 Optional MFA for shop owners and staff

R2 · **Should** · J-09 · `startTotpEnrollment` · T-IAM area

- AC-FR-IAM-008-1: A shop owner or member can enable TOTP. Once enabled, `/seller/*` requires MFA verification within the seller session lifetime.
- AC-FR-IAM-008-2: Replacing a payout account requires a fresh MFA verification (within 10 minutes) when the owner has MFA enabled.

#### FR-IAM-009 Account deletion request and anonymization

R1 · **Must** · J-17 · `requestAccountDeletion`, `anonymizeUser` · T-IAM area

Customers can ask for their account to be closed (E-Commerce Act s12(3) [Verify-external VX-02]). Staff execute the anonymization after checking what must be retained.

- AC-FR-IAM-009-1: A request sets `status = deactivated` and `deletion_requested_at`, revokes all sessions, sends a confirmation email, and appears in the admin users queue.
- AC-FR-IAM-009-2: The admin screen shows blockers: shops owned in `pending_review`, `active` or `suspended` (a `rejected` shop does not block; staff reject a pending application first), non-terminal shop orders and shop orders whose return window has not ended, open return requests, open refunds, open support cases whose `customer_user_id` or `opened_by_user_id` is the user, a non-zero ledger balance on an owned shop, and an active `platform_staff` row (revoke it first). `anonymizeUser` returns 409 `CONFLICT` while any blocker remains.
- AC-FR-IAM-009-3: Anonymization clears name, phone, TOTP secret, marketing consents and saved addresses, replaces the email with a non-routable placeholder, and sets `status = anonymized` and `anonymized_at`. Order snapshots are kept for the record-retention period ([04](04-domain-model-and-data-dictionary.md), VX-08).
- AC-FR-IAM-009-4: Staff complete or reject a request within 30 days of it being made [Assumption; no statutory period found].

#### FR-IAM-010 Phone OTP verification

R2 · **Should** · J-04 · T-IAM area

- AC-FR-IAM-010-1: A 6-digit SMS code expires after 5 minutes, allows 3 attempts, and at most 3 sends per hour per number. Success sets `phone_verified_at`.
- AC-FR-IAM-010-2: Numbers in the `90` IoT range are rejected for OTP.

#### FR-IAM-011 Social login

R3 · **Could** · J-04

- AC-FR-IAM-011-1: A social identity links only to an account whose email the provider reports as verified. Accounts with a `platform_staff` row cannot use social login.

#### FR-IAM-012 Address book with the Nepal location hierarchy

R1 · **Must** · J-05 · `listAddresses`, `createAddress`, `updateAddress`, `deleteAddress`, `listProvinces`, `listDistricts`, `listLocalLevels` · T-IAM area · Fixes RF-11, RF-29

- AC-FR-IAM-012-1: The address form asks Province → District → Local level → Ward → Area or tole → Street or landmark. Options come from the seeded reference tables (7 provinces, 77 districts, 753 local levels [Verify-external VX-10]). Free-text district or local level is rejected with 422.
- AC-FR-IAM-012-2: The ward must be between 1 and that local level's `ward_count` (the largest is 33).
- AC-FR-IAM-012-3: The recipient phone must be a Nepal mobile number (`^9[678]\d{8}$`). The same phone may appear on addresses of different users.
- AC-FR-IAM-012-4: A user has at most 10 active addresses [Assumption] and exactly one default. Deleting an address archives it, and past orders keep their snapshot.
- AC-FR-IAM-012-5: Recipient name, phone, area, landmark and the delivery location pin are stored with application-level encryption (Directive 2082 s8(1) [Verify-external VX-03]). Only the last four digits of the phone appear in lists.
- AC-FR-IAM-012-6: An address may carry an optional delivery location pin, read from the customer's device only when they ask for it (2026-12-13). It must be inside Nepal, belongs to the province, district, local level and ward it was taken for, and is never needed to place an order.
- AC-FR-IAM-012-7: An address saved without a phone takes the account's own mobile number. At checkout the form starts with the account's name, and an empty phone means that number, of which the page shows the last four digits only (2026-12-25).
- AC-FR-IAM-012-7: Adding a location fills the province, district, local level, ward and area that are still empty, from a lookup service, where one is configured (2026-12-13). The customer checks them; nothing they chose is replaced unless they ask, and the address can always be typed by hand.
- AC-FR-IAM-012-8: Where those services are configured, the customer can set the location by searching for a place by name, and can move the pin on a map (2026-12-13). A searched or moved pin must be inside Nepal; a searched one keeps the place's name for the courier.

#### FR-IAM-013 Marketing consent capture and withdrawal

R1 · **Must** · J-04 · `updateMe` · T-IAM area

- AC-FR-IAM-013-1: Signup and the account page show two separate, unticked checkboxes: marketing email and marketing SMS. Ticking one sets `marketing_email_consent_at` or `marketing_sms_consent_at`.
- AC-FR-IAM-013-2: Every marketing email has a one-click unsubscribe link that clears the consent without requiring login, and shows the sender's name and address (Advertisement (Regulation) Act 2076 s9–s10 [Verify-external VX-03]).
- AC-FR-IAM-013-3: The send job checks consent at send time. A message to a user whose consent is null is skipped and logged. Transactional messages (FR-NOT-001, FR-NOT-002) do not depend on consent.
- AC-FR-IAM-013-4: Each grant or withdrawal writes an audit row with the source (signup, account page, unsubscribe link).

### 7.2 Shops and membership (FR-SHOP)

#### FR-SHOP-001 Apply to open a shop; several shops per user

R1 · **Must** · J-08 · `applyForShop`, `listMyShopApplications` · T-SHOP area · Fixes RF-03, RF-21

- AC-FR-SHOP-001-1: Only a signed-in, email-verified, active user can apply, from `/sell`. No new user account is created.
- AC-FR-SHOP-001-2: A user can own at most `max_shops_per_owner` (3 [A-21]) shops in states `pending_review`, `active` or `suspended`. At that limit, a further application, or the resubmission of a `rejected` application, returns 409 `CONFLICT` with an explanation.
- AC-FR-SHOP-001-3: Required fields: shop name (2–60 chars, not unique; since 2026-12-24 characters a reader can see, with at least one letter or digit: one that shows nothing or turns the text around it is refused, `invalid_character`, except the two joiners Devanagari needs and the selector that shows an emoji in colour), slug (3–40 chars, `[a-z0-9-]`, unique case-insensitively, not on the reserved list such as `admin`, `seller`, `api`, `p`, `c`), shop contact email, shop contact phone (mobile or landline, normalised to E.164), pickup address from the location hierarchy, 1–3 shop categories from the active list [Assumption], business type, and the FR-SHOP-013 fields.
- AC-FR-SHOP-001-4: Shop contact details are entered separately and are not copied from the owner's personal email and phone.
- AC-FR-SHOP-001-5: A successful application creates the shop with `status = pending_review` and `product_review_mode = pre` [A-19], shows it on `/account/shops`, emails the applicant, and appears in the admin application queue.

#### FR-SHOP-002 Admin approves or rejects with a reason; applicant resubmits

R1 · **Must** · J-08, J-16 · `approveShopApplication`, `rejectShopApplication`, `resubmitShopApplication` · T-SHOP area

- AC-FR-SHOP-002-1: Only staff with `platform.shops.review` and an MFA-verified session can decide.
- AC-FR-SHOP-002-2: Approval is refused (422) unless the shop has an agreement row for the current version, the KYC documents required by OD-16, a pickup address, and delivery coverage with rates (FR-SHOP-004).
- AC-FR-SHOP-002-3: Rejection needs a reason of 20 to 2,000 characters ([04a §6.5](04a-data-dictionary-tables.md#65-shop_review_decisions)), which the applicant sees. The applicant can edit and resubmit, which returns the shop to `pending_review`. One year after its last rejection a never-approved application's personal data is purged ([04 §19.3](04-domain-model-and-data-dictionary.md#193-retention-schedule)); resubmitting it then returns 409 `INVALID_STATE_TRANSITION`, and the owner applies again with a new shop.
- AC-FR-SHOP-002-4: Each decision creates a `shop_review_decisions` row and an audit row, and emails the applicant.
- AC-FR-SHOP-002-5: If two reviewers decide at the same time, one succeeds and the other gets 409 `INVALID_STATE_TRANSITION`. A decision requires `If-Match` with the version the reviewer loaded; if the owner changed the profile, shipping, logo or banner since, it returns 412 `VERSION_CONFLICT` with the current data and the reviewer reviews again (decision of 2026-10-04; [06 §8](06-api-design.md#8-concurrent-edits-etag-and-if-match)).
- AC-FR-SHOP-002-6: The applicant sees an expected decision time of 3 business days [Assumption]. The admin queue highlights applications older than that.

#### FR-SHOP-003 Shop profile, branding and policies

R1 · **Must** · J-08 · `getSellerShop`, `updateShopProfile` · T-SHOP area, T-SEC-001

Edited 2026-11-23: AC-FR-SHOP-013-4 shows the business details of AC-FR-SHOP-013-2, the return policy text among them, and the grievance contact to the owner only, so of the fields of AC-FR-SHOP-003-1 those are edited by the owner only; a member with `shop.profile.manage` who is not the owner edits the description, logo, banner and contact email and phone (R1-S part 1b; [06 §13.5](06-api-design.md#135-seller), note 37). Whether the storefront shows the return policy (AC-FR-CAT-012-2) is reconciled with AC-FR-SHOP-013-4 in launch part 3 ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)). Edited 2026-11-27: decided, the storefront shows it (AC-FR-SHOP-013-4, note 46).

- AC-FR-SHOP-003-1: Members with `shop.profile.manage` can edit description (≤ 2,000 chars), logo, banner, contact email and phone, return policy text (≤ 5,000 chars) and grievance contact.
- AC-FR-SHOP-003-2: Updates require `If-Match`. A stale version returns 412 `VERSION_CONFLICT` with the current data.
- AC-FR-SHOP-003-3: The public shop page and API never expose the owner's user ID, personal email or personal phone (RF-36).
- AC-FR-SHOP-003-4: (2026-12-15, product owner) Members with `shop.profile.manage` can give the shop's WhatsApp number (a Nepali mobile), Instagram, TikTok and Facebook page, each optional, as a handle or profile link. Only the handle or number is kept and the site builds the address. The product page and the customer's order pages show a button for each one filled in, as it is then; WhatsApp starts with a message naming the product or the package.
- AC-FR-SHOP-003-5: (2026-12-24, proposed) The owner, and no other member, can change the shop's name, within the rule of AC-FR-SHOP-001-3. The shop's link does not follow it (AC-FR-SHOP-012-1), so a link that was shared keeps working. The shop's products carry the new name in listings and search shortly after; an order keeps the name it was placed under.

#### FR-SHOP-004 Delivery coverage and zone shipping rates

R1 · **Must** · J-05, J-08 · `getShopShipping`, `replaceShopShipping` · T-SHOP area

- AC-FR-SHOP-004-1: A shop selects at least one covered district from the 77, and sets a fee (≥ Rs 0) and an estimate (`est_min_days` ≤ `est_max_days`, 0–30 days, where 0 means same-day) for each of the zones `ktm_valley` and `outside_valley` that it covers [A-27].
- AC-FR-SHOP-004-2: Changes apply to new quotes only. Placed orders keep the fee they were placed with.
- AC-FR-SHOP-004-3: A shop cannot be approved, and its products cannot be published, until coverage and rates exist.
- AC-FR-SHOP-004-4: Only members with `shop.shipping.manage` can change it, with `If-Match`.

#### FR-SHOP-005 Staff invitations with fixed roles

R1 · **Must** · J-09 · `inviteMember`, `revokeInvitation`, `acceptShopInvitation`, `listMembers`, `changeMemberRole`, `removeMember` · T-SHOP area, T-SEC-001

- AC-FR-SHOP-005-1: Only the owner (`shop.staff.manage`) can invite, by email, with a role of `manager`, `catalog_editor`, `order_fulfiller` or `viewer`. The token is stored hashed and expires after 7 days.
- AC-FR-SHOP-005-2: Accepting requires a signed-in, verified user whose email matches the invitation (case-insensitive). It creates one active membership. A second membership for the same user and shop is impossible (UNIQUE), and the owner cannot be invited.
- AC-FR-SHOP-005-3: A revoked invitation, a removed member or a changed role takes effect on the member's next request. A removed member gets 404 on every `/seller/{shopSlug}` route.
- AC-FR-SHOP-005-4: A shop has at most 20 active members and 20 pending invitations [Assumption].
- AC-FR-SHOP-005-5: Every invitation, acceptance, role change and removal is audited with actor and shop.

#### FR-SHOP-006 Shop switcher

R1 · **Must** · J-09 · `listMyShops` · T-SEC-001 · Fixes RF-01, RF-44

- AC-FR-SHOP-006-1: The switcher lists every shop where the user is owner or active member, with role and status.
- AC-FR-SHOP-006-2: The selected shop is carried only in the URL (`/seller/{shopSlug}/…`, OD-12, decided 2026-09-30). No "current shop" is stored in the session.
- AC-FR-SHOP-006-3: A slug for a shop where the user has no role returns 404, the same as a non-existent slug.

#### FR-SHOP-007 Admin suspends and reinstates, with a mode

R1 · **Must** · J-16, J-17 · `suspendShop`, `reinstateShop` · T-SHOP area

- AC-FR-SHOP-007-1: Staff with `platform.shops.suspend` suspend with a reason of 20 to 2,000 characters ([04a §6.5](04a-data-dictionary-tables.md#65-shop_review_decisions), [06 §13.6](06-api-design.md#136-admin)) and a mode (`suspension_mode`): `fulfill_existing` or `frozen`.
- AC-FR-SHOP-007-2: Within 60 seconds of suspension, the shop page and its product pages return 404, its products leave listings and search, and cart lines from the shop are flagged unavailable.
- AC-FR-SHOP-007-3: In `fulfill_existing` mode, members keep order viewing and processing, customer contact and finance views, but cannot edit or publish. In `frozen` mode, members are read-only. The job `orders.handle_shop_suspension` cancels the shop's unshipped shop orders (`awaiting_acceptance`, or `accepted` with the shipment `pending` or `packed`) with reason `shop_frozen`: stock is released, COD payment records are cancelled and gateway refunds are created. Parcels already shipped stay with support, and staff record their outcome ([05 §8.10](05-order-payment-and-inventory-lifecycles.md#810-shop-suspension-while-orders-remain-open)).
- AC-FR-SHOP-007-4: Reinstatement returns the shop to `active`. Previously published products return to listings within 60 seconds.
- AC-FR-SHOP-007-5: The owner is emailed the reason. Both actions are audited.

#### FR-SHOP-008 Owner closes a shop

R2 · **Should** · J-17

- AC-FR-SHOP-008-1: The owner can close a shop only when it has no non-terminal shop orders, no open returns or refunds, and a ledger balance of zero. After closing, the shop keeps `shop.finance.view` only.

#### FR-SHOP-009 Admin-assisted ownership transfer

R2 · **Could** · J-08

- AC-FR-SHOP-009-1: The new owner must be a verified user who accepts the current seller agreement. The payout account is reset to unverified. The transfer is audited with both parties.

#### FR-SHOP-010 Payout account capture, masked and verified

R1 · **Must** · J-15 · `getPayoutAccount`, `replacePayoutAccount` · T-SEC-001

- AC-FR-SHOP-010-1: Among shop members, only the owner (`shop.payout_account.manage`) can view or replace the shop's payout account, and replacing requires re-entering the password [Assumption].
- AC-FR-SHOP-010-2: The method is `bank_transfer` or `wallet`. The account number is stored encrypted. Shop members and every list or detail response show the last 4 digits only; the full value is returned only by the audited staff reveals of [07 §5.5](07-security-threat-model-and-permissions.md#55-encryption) (`revealPayoutAccount`, `revealPayoutAccountForVerification`; proposed) [Open OD-49].
- AC-FR-SHOP-010-3: A new account is unverified until a `finance_officer` verifies it. The verifier cannot be the person who submitted it. Payouts (R1.1) go only to a verified account.
- AC-FR-SHOP-010-4: Replacing an account emails the owner and the shop contact address, and sets `replaced_at` on the old row. Only one account is active per shop.

#### FR-SHOP-011 Custom shop roles

R3 · **Could** · J-09

- AC-FR-SHOP-011-1: An owner can define a role as a subset of the shop permission slugs. It can never include `shop.payout_account.manage` or `shop.staff.manage`.

#### FR-SHOP-012 Slug change by admin, with redirect

R1 · **Should** · J-16 · `adminUpdateShop` · T-SHOP area

- AC-FR-SHOP-012-1: Only staff with `platform.shops.update` can change a slug, subject to the FR-SHOP-001 slug rules.
- AC-FR-SHOP-012-2: The change inserts a `slug_redirects` row. The old `/shops/{old}` and `/seller/{old}/…` URLs return 301 to the new slug.
- AC-FR-SHOP-012-3: Another shop cannot take a slug that is held by a redirect.

#### FR-SHOP-013 Seller agreement and business details before any listing goes live

R1 · **Must** · J-08 · `getCurrentSellerAgreement`, `applyForShop`, `acceptSellerAgreement` (proposed, [06 §13.8](06-api-design.md#138-proposed-operations)) · T-SHOP area

E-Commerce Act s14 and s16 require a contract with each seller before selling, and seller documents including registration, PAN or VAT details, a grievance mechanism and return terms [Verify-external VX-02].

- AC-FR-SHOP-013-1: The application shows the current agreement version. `applyForShop` must carry `accepted_agreement_version` equal to the current version, and creates a `shop_agreements` row (version, user, time, IP hash).
- AC-FR-SHOP-013-2: Required: business type. For `registered_business`: registration number and registering authority, PAN/VAT number, VAT-registered flag. For `individual`: PAN, if OD-16 and VX-05 confirm that it is required. For both: grievance contact name and phone, and return policy text.
- AC-FR-SHOP-013-3: A product can reach `published` only if its shop is `active` and has an agreement row for a version the platform still accepts. When a new version is issued, owners are asked to accept it within 30 days [Assumption]; the owner accepts it with `acceptSellerAgreement`, which adds a `shop_agreements` row for the new version. After that, new publications are blocked until they accept. The publish gate's check is built 2026-11-26 (note 41); `acceptSellerAgreement` is not, so no new version may be issued before it is.
- AC-FR-SHOP-013-4: These fields are visible only to the owner and to staff with `platform.shops.review`. They never appear on public pages. Edited 2026-11-27 (note 46): the return policy text is the exception. The storefront shows it on the product page with the platform policy (FR-SHOP-003, AC-FR-CAT-012-2), and on the shop page when that page is built (AC-FR-SRCH-003-1), as the product owner decided ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). The business type, the registration number and authority, the PAN/VAT number, the VAT flag and the grievance contact stay visible to the owner and reviewing staff only. In the seller area the return policy is still read and written by the owner only (decided 2026-11-23, note 37).

#### FR-SHOP-014 KYC document upload to private storage

R1 · **Must** · J-08 · `createMediaUpload` (kind `kyc_document`), `completeMediaUpload` · T-MED area

- AC-FR-SHOP-014-1: The owner can upload KYC documents while the shop is `pending_review` or `rejected`. The required list is set by [Open OD-16]. The proposed default is business registration certificate, PAN/VAT certificate, and the owner's citizenship or national ID.
- AC-FR-SHOP-014-2: Documents go to the private bucket only and are never served by the CDN. Staff with `platform.shops.review` open them through signed URLs valid for at most 5 minutes, and every view is audited.
- AC-FR-SHOP-014-3: Accepted formats are JPEG, PNG, WebP and PDF [A-31], at most 10 MB each, and at most 5 documents per shop.
- AC-FR-SHOP-014-4: Document contents and URLs never appear in logs or error reports.

#### FR-SHOP-015 Customer–shop chat

R1 · **Must** · J-21 and J-22 (proposed) · `startConversation`, `listMyConversations`, `listConversationMessages`, `sendMessage`, `markConversationRead`, `listShopConversations`, `listShopConversationMessages`, `sendShopMessage`, `markShopConversationRead` (all proposed, chat part C2; guests, chat part C3), `requestChatCode`, `verifyChatCode`, `closeGuestChats` (proposed, chat part C3), `openChatLink`, `setChatEmails` (proposed, chat part C4), `createChatPhoto`, `completeChatPhoto`, `getChatPhoto`, `viewChatPhoto`, `createShopChatPhoto`, `completeShopChatPhoto`, `getShopChatPhoto`, `viewShopChatPhoto` (proposed, chat part C5), `blockConversation`, `unblockConversation`, `setConversationEmails`, `blockShopConversation`, `unblockShopConversation`, `markShopConversationUnread`, `setShopChatEmails` (proposed, chat part C6) · T-SHOP-011 to T-SHOP-023, T-SHOP-120 to T-SHOP-125, T-MED-008, T-NOT-006 to T-NOT-009, T-OPS-026, T-OPS-028, T-OPS-029, T-OPS-031, T-UI-071 to T-UI-076, T-A11Y-001, T-SHOP area, T-SEC-001, T-SEC-006, T-SEC-046 to T-SEC-051

Added on 2026-12-15 by product-owner decision, as FR-ORD-008 was; the ID is proposed ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). A customer with a question about a product or an order asks the shop itself, in writing, on DripNepal, and gets the answer there; the shop links of AC-FR-SHOP-003-4 stay. The single-seller launch waits for chat (section 5.5): [12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s) builds it in six chat parts, C1 to C6, and each criterion below names the part that builds it. What the shop sees of the customer is owned by [07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data).

- AC-FR-SHOP-015-1: A guest or a signed-in customer starts a chat with an `active` shop from the product page (in the row of shop links, and on phones also in the bottom bar), from their order pages, or from the cart and the delivery step of checkout (a text link under the Checkout button and under the order summary, never on the review step). A customer has one conversation with each shop, and each product or order a chat is started from shows in it as an item card; a chat started from the cart or the checkout has no card. Each conversation records where it was started, so the owner can count which entry points are used. (chat part C2; guests from C3)
- AC-FR-SHOP-015-2: A guest writes the first message, then gives a name, an email and the 18+ confirmation and accepts the privacy notice, once for each shop they chat with. The shop sees the name and that the customer is a guest, never the email ([07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data)). The guest then goes on as a signed-in customer does, in the same browser for 12 months after their last message [Assumption A-71], and reaches only their own chats. (chat part C3)
- AC-FR-SHOP-015-3: A message carries text of 1 to 2,000 characters (emoji allowed), up to 5 photos (JPEG, PNG or WebP, at most 10 MB each, with location data removed), or both. The first message of a conversation is text only; once the conversation exists, a guest, a signed-in customer and the shop all add photos (product owner, 2026-12-20). Only small copies of a photo are kept, in the sizes of [Assumption A-74], and only the two sides of that conversation can open them ([07 §4.6](07-security-threat-model-and-permissions.md#46-resource-ownership-rules-customers)). (chat parts C2 and C5)
- AC-FR-SHOP-015-4: A message reaches the other side live while that side is online ([ADR-0021](adr/0021-live-updates-transmit-sse.md)), and shows "Seen" once it is read. A sent message cannot be edited or deleted. Nobody can take back a sent photo either: DripNepal deletes one by hand when somebody asks, and the message stays ([11 §10.18](11-deployment-and-operations.md#1018-remove-a-photo-from-a-chat); product owner, 2026-12-20). (chat part C2; photos, C5)
- AC-FR-SHOP-015-5: When a message is still unread after the wait of [Assumption A-73], an email tells the other side: the customer, that the shop answered; the shop's owner and its contact address, that chats wait. In the gap of A-73 a customer gets at most one email for each chat, and a shop at most one for all its chats together. An address that nobody has proved gets only the few emails that A-73 allows ([07 §4.6](07-security-threat-model-and-permissions.md#46-resource-ownership-rules-customers)). No email holds a message's text, and each has a link that stops these emails, whose page also starts them again ([06 §13.8](06-api-design.md#138-proposed-operations) "Stopping the emails" says what one stop covers). Both sides can also stop them and start them again inside chat: the customer for one chat, a shop member with `shop.messages.reply` (proposed) for all of the shop's. (chat part C4; inside chat, C6)
- AC-FR-SHOP-015-6: A guest continues their chats elsewhere with a 6-digit code sent to their email [Assumption A-72]; asking for a code gets the same answer whether or not chats exist for that email. The signed link in an email about an answer opens the one chat that the email is about, and no other, once the guest has pressed the button on its page [Assumption A-73] (chat part C4). At sign-in, when a new account confirms its email, or when a signed-in customer opens such a link, only the chats under the account's verified email move into the account. (chat parts C3 and C4)
- AC-FR-SHOP-015-7: The shop answers from Messages in the seller area (`shop.messages.reply`, proposed), marks a conversation unread, and blocks a customer. Either side can block. While a block stands, neither side writes in that chat, and whoever still reaches it reads it; it ends when the side that set it lifts it, or when the conversation is deleted. The customer's block covers every chat they have with that shop. The shop's block stops the account, the browser that started the chat and a confirmed email, never an email that somebody only typed (product owner, 2026-12-22). It follows whoever writes in the chat once they have shown who they are: an account that has written there itself, or a guest whose browser has confirmed the email or opened the chat from an email about it. Otherwise it stops only the browser that holds the chat, and while it stands nobody else reaches that chat, so that nobody is blocked for what a stranger wrote under their address. The link in an email opens no chat that the shop has blocked, for a guest ([07 §4.6](07-security-threat-model-and-permissions.md#46-resource-ownership-rules-customers) "Whom a shop's block follows"). (chat parts C2 and C6)
- AC-FR-SHOP-015-8: A conversation is deleted for good, with its messages, its photos and its blocks, 12 months after its last message. The number of months is a setting, `chat_retention_months` (proposed), from 6 to 60 [Assumption A-78]. Only a message counts as activity: reading, marking as unread and blocking do not. A conversation that is held, for a report or because somebody asked with good reason, stays until the hold is lifted; neither side is told of a hold ([11 §10.19](11-deployment-and-operations.md#1019-the-deletion-of-old-chats)). (chat part C6)
- AC-FR-SHOP-015-9: DripNepal staff read a conversation only after one side reports it, and each read is audited. The Report button ships when other sellers join. (later)
- AC-FR-SHOP-015-10: While `chat_enabled` (proposed, [04a §15.1](04a-data-dictionary-tables.md#151-platform_settings)) is off, every chat entry point is hidden, every chat write is refused ([06 §5.2](06-api-design.md#52-codes)) and no new live-update stream opens; a stream also needs a signed-in user or, since chat part C3, a guest browser that has started a chat ([07 §4.8](07-security-threat-model-and-permissions.md#48-how-policies-are-implemented) owns the rules). (chat part C1 for the setting, C2 onwards for its use)
- AC-FR-SHOP-015-11: A guest browser starts at most 3 new conversations an hour, and the guests of one client network at most `guest_chats_per_network_hour` (proposed, default 5) together [Assumption A-70]; the next one answers 429 `RATE_LIMITED` and writes nothing. Messages in a conversation that exists are not counted here; a guest's calls have their own limits per minute ([06 §9.1](06-api-design.md#91-rate-limits)). (chat part C3)
- AC-FR-SHOP-015-12: A guest comes back to their chats through Messages, in the header and the phone menu once they have one, as a signed-in customer does, and can close them on a device: that browser then opens none of them without a new code or, since chat part C4, the link in an email about the chat, and no chat is deleted. (chat part C3)
- AC-FR-SHOP-015-13: Everybody sends at most 20 messages a minute; a customer, with an account or as a guest, at most 300 a day, and each shop member at most 2,000 a day (product owner, 2026-12-22). A guest's 300 also hold for the chat, whichever browser writes there. One account starts at most 10 new conversations an hour. The next one answers 429 `RATE_LIMITED` and writes nothing [Assumption A-77] ([06 §9.1](06-api-design.md#91-rate-limits)). (chat part C6)

#### FR-SHOP-016 A store of its own, and the marketplace switch

R1 · **Must** · J-01 and J-08 · `getPublicShop`, `updateStorefront` (proposed), `listProducts` with `shop` · T-SHOP area, T-CAT area

Added on 2026-12-24 by product-owner decision; the ID is proposed ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). A shop sells from its own link, `/shops/{shopSlug}`, whether or not the marketplace lists it. Publication and the marketplace are two separate choices of the shop, and [12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s) builds them in the store parts S1 to S4.

| Store state                       | Its own link                 | Marketplace                     |
| --------------------------------- | ---------------------------- | ------------------------------- |
| Draft                             | Preview for its members only | Hidden                          |
| Published, not in the marketplace | Public, and can be shopped   | Hidden                          |
| Published, in the marketplace     | Public, and can be shopped   | Listed with its listed products |

- AC-FR-SHOP-016-1: A new shop is a draft and not in the marketplace. While it is a draft its page, its products and its products' pages answer 404 like a missing one, no listing or search shows it, and nothing of it can be put in a cart or ordered.
- AC-FR-SHOP-016-2: The owner or a manager publishes the store and takes it back to a draft. Publishing needs delivery to be set up (AC-FR-SHOP-004-1), and the refusal says so.
- AC-FR-SHOP-016-3: "Show in marketplace" is a switch of its own, off for a new shop, with this text: "Customers can always shop your published store using its link. Turn this on to appear in Drip Nepal discovery." It decides whether the home page, the listings, search, the brand filter and the sitemap show the store. A change acts from the next request; the sitemap follows with its next job, sent at once.
- AC-FR-SHOP-016-4: The switch never changes the store's link, its products, its stock, a cart that holds them or an order that exists. A page of a store outside the marketplace is `noindex`, the marketplace's address of one of its products leads to the store's own, and the marketplace's cart takes no new line of it. A line that is already there stays: its quantity can change and it can be bought, but once removed it cannot be put back there.
- AC-FR-SHOP-016-5: Only the owner and managers (`shop.profile.manage`) change either choice; anybody else gets 403, and somebody of another shop the 404 of an unknown one. Each change is audited.
- AC-FR-SHOP-016-6: Shops approved before 2026-12-24 stay published and in the marketplace.
- AC-FR-SHOP-016-7: A customer who came by the store's link stays in the store through the cart, the checkout, the confirmation and tracking, and the order keeps the channel it was bought through (store parts S2 and S3). The marketplace and each store have a cart of their own, for a guest and for a signed-in customer: a store's cart holds that store's products only, a checkout orders one cart and leaves the others, and nothing moves between them. The channel is `storefront` for an order from a store's own cart and `marketplace` for one from the marketplace's; it is fixed when the order is placed, and an order from before it was recorded stays unknown.
- AC-FR-SHOP-016-8 (proposed): Every member of the shop can preview the store: the pages customers get at the link, the home and the catalogue with the store's own products, search and filters (FR-SRCH-003), while it is a draft and after. The preview has addresses in the seller area, says that it is a preview, and its products and delivery details are shown but lead nowhere. Nobody else can open it, and the link itself answers 404 for a draft, to its members too. The settings show the store's state in words, its link with Copy link, View storefront once it is published, Preview, Publish and the switch of AC-FR-SHOP-016-3 (store part S4b).

#### FR-SHOP-017 What a shop sold, and its daily workspace

R1 · **Must** · J-11 and J-12 · T-ORD area, T-UI area

Added on 2026-12-24 by product-owner decision; the ID is proposed ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). The seller's first page answers three questions: what did I sell today, what needs my attention, and how much money is still due. [12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s) builds it in the workspace parts V1 to V7.

- AC-FR-SHOP-017-1: One calculation gives the sales figures of the dashboard, the reports and their CSV, so for one period and channel the three always agree.
- AC-FR-SHOP-017-2: **Orders** are the shop's own shop orders that reached it and are neither cancelled nor rejected, by the time they were placed. In an order of several shops each shop counts its own shop order and nothing of the others. A parcel that came back to the shop ends its order as cancelled, so it leaves the figures from then on, and not while it is still on its way back. An order nobody accepts in time leaves them the same way, so the figures of a past day can still fall.
- AC-FR-SHOP-017-3: **Units sold** are the units the customer keeps: ordered, less rejected, cancelled and returned.
- AC-FR-SHOP-017-4: **Net sales** are what those units cost after the discounts allocated to their lines, by the cumulative rule of [05 §3.2](05-order-payment-and-inventory-lifecycles.md#32-amounts-as-placed-versus-effective). They leave out the delivery fee and DripNepal's commission. A unit that goes later lowers the day its order was placed; what came back on a day is shown on its own. A refund lowers net sales by the units it covers, whether or not they came back, and one that covers no unit, such as a delivery fee, does not; until refunds are recorded ([12 §5.7](12-roadmap-and-backlog.md#57-m7-ledger-admin-ops--launch-readiness-r1-launch-gate)), the units rejected, cancelled or returned are the only ones that lower them.
- AC-FR-SHOP-017-5: **Average order value** is net sales by orders, half up to a paisa. Without orders there is none, shown as "—" and never as zero. An order whose every unit came back is still an order, of no units.
- AC-FR-SHOP-017-6: A day runs from midnight to midnight in Asia/Kathmandu.
- AC-FR-SHOP-017-7: The figures cover every channel unless one is chosen: the store's own link, the marketplace, or unknown for an order from before the channel was recorded (AC-FR-SHOP-016-7), which is never counted under either.
- AC-FR-SHOP-017-8: Net sales are the value of orders, not money received. Cash still to collect and cash collected are shown apart from them. What a courier has passed on, what is owed after deductions and what was paid out say "Unavailable" until the ledger records them ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s) defers it): no figure stands for one that is not known.
- AC-FR-SHOP-017-9 [Assumption]: Sales figures and money are for the roles with `shop.finance.view`, the owner and managers ([07 §4.3](07-security-threat-model-and-permissions.md#43-shop-roles-and-permissions)). Other members see the work that waits, each part under the permission of the list it opens, and are told nothing of the figures.
- AC-FR-SHOP-017-10: **The work that waits** is listed by what presses most: orders to confirm, deliveries that failed, bookings that need a look, parcels ready for pickup, orders to pack, cash to record, parcels on their way back, and products that run low. Each shows how many there are and opens the list of exactly those; those of orders say since when the oldest has waited, and the orders to confirm the soonest deadline. Products that run low are counted among the published ones. A customer's request to return goods is not among them until such requests exist (FR-RET-001).
- AC-FR-SHOP-017-11: The first page shows today unless another period is chosen: yesterday, the last 7 days, this month, or the days between two dates, at most 92 with both of them. It holds each figure against the period before, through the same time of day while the period is still running, and names both periods and the time it was last read. Each figure opens the orders it adds up.
- AC-FR-SHOP-017-12: **The delivery queue** lists the shop's parcels by the step each is at: to pack, ready for pickup, a booking that needs a look, on the way, delivery failed, on its way back, delivered, returned. It opens on those not finished, the one that has waited longest for news first. Each row says the courier and the tracking number, what was last recorded, when, and whether the shop, the courier or DripNepal recorded it, the cash it brings in and what to do next. A parcel whose cancellation was asked for says to wait. The courier gives no expected delivery date, so the row says when the estimate the customer was shown at checkout ends, and "Late" once it has passed ([05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder)); the order's page says the estimate in full (2026-12-25).
- AC-FR-SHOP-017-13: **Comments on an order.** A member who may process orders writes a note for the shop's own team, which is the default, or a comment that the courier's staff read too, and only while the courier has the order's parcel. A note for the team is never sent to the courier, and never becomes a comment for it. The courier's own comments are shown beside the shop's, each with its time and side; a comment that could not be sent says so. The order's page shows them in one feed, each with whom it is for, and says who will read a new one before it is written. The words are read under the rule of the customer's contact ([07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data)): `T-ORD-121`, `T-FUL-117`, `T-FUL-118`, `T-UI-107` (proposed).
- AC-FR-SHOP-017-14: **Best sellers.** The first page names the five sizes that sold the most units in its period and channel, by the units and net sales of AC-FR-SHOP-017-3 and -4, so what every size sold adds up to the page's own figures. Each shows what is left of it now and opens its stock. The stock list says how many units each size sold in the last 30 days, today included, in units only.
- AC-FR-SHOP-017-15: **Reports.** The reports cover a period of up to 366 days, this month unless another is chosen, on every channel or one. They show the four figures of AC-FR-SHOP-017-2 to -5; the same by day, by week (Sunday to Saturday) or by month, also for a day, week or month without a sale; and by product, each with its sizes. They say what became of every order placed in the period that reached the shop: how many count as sold, how many were cancelled or rejected and why, and how many units left the orders that count. They say at which step of the delivery queue the parcels of those orders are, how many of the finished ones reached the customer, and how many of these at the first attempt. A row of days opens the orders it adds up, and a size its stock. Refunds are not recorded yet, and the page says so.
- AC-FR-SHOP-017-16: **The CSV** holds the lines of the orders that count, for the days and the channel on the page: the order's number and Nepal time, the channel, the product, size and SKU as they were ordered, the price of a unit, the units ordered, gone and sold, the discount and the net sales, which add up to the page's. A line whose every unit went stays, with 0. It holds nothing of the customer. A text that a spreadsheet would take for a formula is written so that it stays a text. A file has at most 50,000 lines; a period with more is refused, never cut short.
- AC-FR-SHOP-017-17: **The cash of each order.** The Cash page lists the orders whose cash on delivery is still to be collected, was collected by the courier, was collected on the shop's own deliveries, or was not collected; an order is in one of them or, with no cash to come, in none. Each has its amount and its number of orders, which its rows add up to. What is still to come is of every accepted order; what was collected can be narrowed to the days it was collected on, and then says the same as AC-FR-SHOP-017-8 does for those days and that channel. A row names the order, its courier and tracking number and the time of the collection. The page has a CSV of its rows, with nothing of the customer and at most 50,000 lines. What a courier has passed on and charged, DripNepal's fees, the money paid back and the payouts are recorded nowhere before the ledger: the page names each and says "Unavailable", never a number.

These figures are not those of FR-ADM-007, DripNepal's own report: its GMV and its average order value hold the delivery fees, so both can be higher for the same shop.

### 7.3 Catalog (FR-CAT)

#### FR-CAT-001 Category tree

R1 (seeded; admin UI R2) · **Must** · J-01, J-10 · `listCategories` · T-CAT area · Fixes RF-17

- AC-FR-CAT-001-1: Production reference seeders create the category tree idempotently (running twice changes nothing) and are separate from the development seeders (RF-05).
- AC-FR-CAT-001-2: A product belongs to exactly one leaf category. Choosing a non-leaf category returns 422.
- AC-FR-CAT-001-3: Category slugs are unique. Renaming a slug creates a redirect (301).
- AC-FR-CAT-001-4: Audience (men, women, kids) is an attribute, not a category (value set [Open OD-15]).

#### FR-CAT-002 Attributes, values and category rules

R1 (seeded; admin UI R2) · **Must** · J-10 · `listAttributes` (the storefront's filterable attributes; the seller product form reads its choices as page props, [08 §2.5](08-ui-ux-and-design-system.md#25-seller-dashboard-sellershopslug)) · T-CAT area

- AC-FR-CAT-002-1: Each category inherits the attributes of its ancestors, each marked as product-level or variant axis, and required or optional.
- AC-FR-CAT-002-2: Saving a product that lacks a required product attribute returns 422 `VALIDATION_FAILED` with a field error. Saving as a draft is still allowed.
- AC-FR-CAT-002-3: Vendors choose from platform values only (for example `apparel_size` XS…3XL and Free Size, `shoe_size_eu` 35–47, `color` with swatches). New values are requested through support in R1.

#### FR-CAT-003 Product draft

R1 · **Must** · J-10 · `createProduct`, `updateProduct`, `getShopProduct`, `listShopProducts` · T-CAT area, T-SEC-001, T-SEC-003

- AC-FR-CAT-003-1: A member with `shop.products.edit` creates a draft with title (3–120 chars), description (≤ 5,000 chars [Assumption]), leaf category, optional brand, disclosures (FR-CAT-012) and at least one variant.
- AC-FR-CAT-003-2: The product gets an immutable 8-character `public_id` at creation. Drafts are never visible on the storefront or in the public API.
- AC-FR-CAT-003-3: `createProduct` requires an `Idempotency-Key`. A double submit returns the same product.
- AC-FR-CAT-003-4: Titles are not unique across the platform. The shop comes from the URL, and a `shop_id` in the body is rejected (T-SEC-003).

#### FR-CAT-004 Variants, option axes, default variant, SKU per shop, compare-at price

R1 · **Must** · J-02, J-10 · `replaceProductVariants` · T-CAT area

- AC-FR-CAT-004-1: A product has 0, 1 or 2 option axes. With 0 axes it has exactly one default variant. With axes, each offered combination is one variant, and a duplicate combination returns 422.
- AC-FR-CAT-004-2: A SKU (1–64 chars) is unique within the shop among active variants. Two shops can use the same SKU.
- AC-FR-CAT-004-3: Every active variant of a published product has `price_minor` > 0 and ≤ Rs 10,00,000 [Assumption]. `compare_at_price_minor` is either empty or greater than the price.
- AC-FR-CAT-004-4: Variants that have been ordered are archived, not deleted, when removed. A product has at most 100 variants [Assumption].

#### FR-CAT-005 Submit or publish according to the review mode

R1 · **Must** · J-10, J-16 · `submitProductForReview`, `publishProduct` · T-CAT area

- AC-FR-CAT-005-1: In `pre` mode, submit moves the product to `pending_review` and into the moderation queue. In `post` mode, a member with `shop.products.publish` publishes directly. While a product is `pending_review`, `archived` or `blocked`, `updateProduct`, `replaceProductVariants` and `replaceProductMedia` return 409 `INVALID_STATE_TRANSITION` ([06 §13.5](06-api-design.md#135-seller); cross-doc check decision, 2026-10-01), so the moderator approves the version that was submitted.
- AC-FR-CAT-005-2: Submit and publish return 422 listing every missing item unless: the shop is active with an agreement for a version the platform still accepts (AC-FR-SHOP-013-3); there is at least one `ready` image; all required attributes and disclosures are set; there is at least one active variant with a price; and shipping is configured. Built for publish 2026-11-26 (note 41): each missing item is a `required` error on `agreement`, `variants`, `media`, a disclosure, `attributes`, `option_axes` (the category's required axes) or `shipping`, and a rule that fails gives its own code; a draft is also checked as a new product is (an active leaf category, an `active` brand); the shop's status is checked first (403 `SHOP_NOT_ACTIVE`).
- AC-FR-CAT-005-3: A published product appears in listings and search within 60 seconds (read-model refresh).
- AC-FR-CAT-005-4: New shops start in `pre` mode [A-19, Open OD-20]. Only staff can switch a shop to `post`.

#### FR-CAT-006 Moderation: approve, reject, block

R1 · **Must** · J-16 · `listModerationQueue`, `approveProduct`, `rejectProduct`, `blockProduct` · T-CAT area

- AC-FR-CAT-006-1: Staff with `platform.products.moderate` see the queue oldest first, with the age of each item.
- AC-FR-CAT-006-2: Rejecting needs a reason code (for example `counterfeit_suspected`, `misleading_claim`, `prohibited_item`, `missing_disclosure`, `poor_images`) and a note. The shop sees both, and can edit (back to `draft`) and resubmit.
- AC-FR-CAT-006-3: Blocking removes the product from the storefront within 60 seconds and flags cart lines. The shop cannot unpublish, restore or edit a blocked product. Only a moderator can unblock it, and it then returns to `draft`, so it passes the shop's review mode again before it can be live.
- AC-FR-CAT-006-4: The target is a moderation decision within 2 business days, and a block within 24 hours of a credible notice of illegal or counterfeit content [Assumption; ETA s47, CPA s16(2), Verify-external VX-02, VX-04].
- AC-FR-CAT-006-5: Every decision writes a `product_review_decisions` row and an audit row.

#### FR-CAT-007 Unpublish, archive, restore

R1 · **Must** · J-10 · `unpublishProduct`, `archiveProduct`, `restoreProduct` · T-CAT area

- AC-FR-CAT-007-1: A member with `shop.products.publish` can move a product between `published` and `unpublished`. An unpublished product's URL returns 404, and past orders show their snapshot.
- AC-FR-CAT-007-2: Draft, published or unpublished products can be archived (a draft since 2026-12-24, product owner decision: one that cannot be finished would otherwise stay in the list for good). Archived products are hidden from the default seller list and can be restored to `draft`.
- AC-FR-CAT-007-3: There is no hard-delete operation for products.

#### FR-CAT-008 Brand selection; brand requests through support

R1 · **Should** · J-10 · T-CAT area

- AC-FR-CAT-008-1: A product's brand is chosen from active brands, or left empty to mean the shop's own label. The product page then shows "Own label" as the brand, beside "Sold by {shop name}" (edited 2026-12-24, as built in R1-S part 3d-ii-a).
- AC-FR-CAT-008-2: A vendor requests a new brand through a support case. Staff add it through the reference seeders in R1.
- AC-FR-CAT-008-3: Products of brands on a watch list (for example international sneaker brands) always need moderator approval, even in `post` mode, until OD-21 sets the authenticity policy [Assumption]. Built 2026-11-26 (note 41): the rule applies when a draft is published and when a live product changes brand; a product already live when its brand joins the list is republished without review.

#### FR-CAT-009 Curated collections

R2 · **Could** · J-01

- AC-FR-CAT-009-1: Staff create a collection with a slug, title and ordered products. Only published products are shown, and unavailable products drop out within 60 seconds.

#### FR-CAT-010 Bulk CSV import and export

R3 · **Could** · J-10

- AC-FR-CAT-010-1: A CSV import validates every row before writing anything and reports errors per row. A valid file of up to 1,000 rows is applied in one transaction.

#### FR-CAT-011 Optimistic concurrency on catalog edits

R1 · **Must** · J-10 · `updateProduct`, `replaceProductVariants`, `replaceProductMedia` · T-CAT area, T-API-001

- AC-FR-CAT-011-1: Reads return the strong tag `ETag: "<version>"`, with no `W/` prefix ([06 §8](06-api-design.md#8-concurrent-edits-etag-and-if-match); tech lead decision, 2026-10-01). PATCH and PUT without `If-Match`, or with `*` or a list of tags, return 428 `PRECONDITION_REQUIRED`. `If-Match` uses strong comparison: only `"<version>"` equal to the current version passes, and a stale version, a weak tag or any other value returns 412 `VERSION_CONFLICT` with the current representation.
- AC-FR-CAT-011-2: The seller UI shows a conflict dialog with "reload" and never overwrites silently.

#### FR-CAT-012 Legally required listing disclosures, captured and displayed

R1 · **Must** · J-02, J-10 · `createProduct`, `updateProduct`, `getProduct` · T-CAT area, T-UI area

E-Commerce Act s6 lists what each listing must disclose [Verify-external VX-02]. Sellers supply it (s16(c)) and the platform must display it accurately (s14(a)).

Edited 2026-11-23: during the single-seller launch (R1-S) customer cancellation (FR-ORD-002) waits, so until it ships the product page of AC-FR-CAT-012-2 says that the order can be cancelled by phone or email with the seller until the seller accepts it (section 5.5). Edited 2026-12-14: FR-ORD-002 is built in R1-S, so the product page says that the order can be cancelled online before it ships.

- AC-FR-CAT-012-1: The product form captures brand or own label, material or substance (`material` attribute), weight (`weight_grams`), producer (`manufacturer_name`), whether imported and, if so, the country of origin (ISO 3166-1 alpha-2), warranty text (or "No warranty"), and care and usage precautions.
- AC-FR-CAT-012-2: The product page shows all of these plus: the final price labelled "inclusive of all taxes", the delivery fee and estimate for the customer's zone (or both zones for guests), accepted payment methods (COD in R1), the return summary (platform policy plus the shop's text), that the order can be cancelled until it is dispatched (edited 2026-12-14, FR-ORD-002), and a link to how to complain or give feedback (`/grievance`, FR-ADM-009; reviews from R2, FR-REV-001).
- AC-FR-CAT-012-3: Submit and publish return 422 if any required disclosure is missing (FR-CAT-005).
- AC-FR-CAT-012-4: Cart and checkout show the same tax-inclusive prices and delivery fees as the product page. No fee appears for the first time after the review step.

### 7.4 Media (FR-MED)

#### FR-MED-001 Direct upload, validation, EXIF stripping and derivatives

R1 · **Must** · J-10 · `createMediaUpload`, `completeMediaUpload` · T-MED area · Fixes RF-18

- AC-FR-MED-001-1: `createMediaUpload` returns a presigned upload URL to the private bucket, valid for 10 minutes ([03 §3.5](03-system-architecture.md#35-object-storage-layout)), for JPEG, PNG or WebP files of at most 10 MB [A-31]. The file never passes through the web process.
- AC-FR-MED-001-2: The worker checks the magic bytes, rejects images over 40 megapixels, strips all metadata including GPS, and writes WebP derivatives at 320, 480, 640, 800, 1024, 1280 and 1600 px wide [Assumption; 480, 800 and 1280 added 2026-12-10 for the storefront's load budget, note 61], never wider than the image (one at its own width when it is narrower than 320 px), to the public bucket behind the CDN. Failures set `status = rejected` with a reason the vendor can read.
- AC-FR-MED-001-3: 95% of uploads reach `ready` within 60 seconds of `completeMediaUpload` [Assumption].
- AC-FR-MED-001-4: Upload creation is limited to 120 per hour per shop. Originals are never publicly readable.

#### FR-MED-002 Image order, alt text and colour assignment

R1 · **Must** · J-02, J-10 · `replaceProductMedia` · T-MED area, T-A11Y-001

- AC-FR-MED-002-1: A product has 1–12 images [Assumption]. Positions are unique, and position 1 is the primary image. Built 2026-11-26 (note 39): positions are 1 to n with no gap; a draft may have none, and a live product (`published` or `unpublished`) keeps at least one.
- AC-FR-MED-002-2: Alt text is up to 150 characters. If empty, the storefront uses "{title}, {colour}" (the title alone when the image has no colour; note 40) and the seller UI shows a warning.
- AC-FR-MED-002-3: An image can be linked to one of the product's colour values (built: a colour of one of its active variants). Choosing that colour on the product page shows its images first.
- AC-FR-MED-002-4: Images can be reordered with "move up" and "move down" buttons, without dragging (WCAG 2.2 SC 2.5.7).

#### FR-MED-003 Shop logo and banner

R1 · **Should** · J-08 · `createMediaUpload`, `updateShopProfile`

- AC-FR-MED-003-1: The logo is at least 256×256 px and is shown square. The banner is at least 1200 px wide and 400 px high and is cropped to 3:1, or to a flatter band on wide screens [Assumption]. Both use the FR-MED-001 pipeline; a logo's derivatives are the square middle of the picture, so a wide logo stays sharp where it is shown small. A smaller one is refused with a reason that gives the size. Built 2026-12-24 in the API (store part S4a); the seller's screen comes with S4b.

#### FR-MED-004 Video and social embeds

R3 · **Could** · J-02

- AC-FR-MED-004-1: A product can have one video, which does not load until the customer taps play, so it adds no bytes to the initial page load.

### 7.5 Inventory (FR-INV)

#### FR-INV-001 Per-variant stock and adjustments with a reason

R1 · **Must** · J-11 · `listInventory`, `adjustInventory` · T-INV area, T-SEC-001 · Fixes RF-14

- AC-FR-INV-001-1: Every active variant has one `inventory_items` row. The database rejects `on_hand` < 0, `reserved` < 0 and `reserved` > `on_hand`.
- AC-FR-INV-001-2: An adjustment carries a non-zero signed quantity, a reason code (`received_stock`, `damaged`, `lost`, `found`, `sold_offline`, `data_entry_error`; list owned by [05 §5.2](05-order-payment-and-inventory-lifecycles.md#52-movement-kinds)) and an optional note. An adjustment that would take `on_hand` below `reserved` returns 409 `CONFLICT` (`below_reserved`, as in AC-FR-INV-003-2) and writes nothing.
- AC-FR-INV-001-3: Each adjustment writes exactly one `inventory_movements` row with the actor and request ID. Movement rows cannot be updated or deleted.
- AC-FR-INV-001-4: `adjustInventory` requires an `Idempotency-Key`. Replaying the key does not apply the change twice.

#### FR-INV-002 Reservation lifecycle

R1 · **Must** · J-05, J-12, J-13 · `placeOrder`, `rejectShopOrder`, `recordFulfillmentEvent` · T-INV-003

- AC-FR-INV-002-1: Placing a COD order reserves every line atomically with `committed` reservations. When two customers race for the last unit, exactly one order succeeds and `reserved` never exceeds `on_hand` (T-INV-003).
- AC-FR-INV-002-2: Rejection or cancellation before shipment releases the reserved quantity and writes a `release` movement.
- AC-FR-INV-002-3: `shipped` consumes the reservation: `on_hand` and `reserved` both fall by the quantity, with a `ship` movement.
- AC-FR-INV-002-4: From R1.1, gateway orders hold stock with `held` reservations whose `expires_at` is the provider's session expiry + 10 minutes (fallback `reservation_ttl_minutes`, default 30, + 10 minutes) [A-09]. The expiry job runs every minute. A hold past `expires_at` is released only after a provider lookup (or a payment `initiated` with no provider reference) shows the payment definitively failed. While the outcome is unknown the stock stays held, and a payment in `needs_review` releases its holds 24 hours after `expires_at` [Assumption] ([05 §5.4](05-order-payment-and-inventory-lifecycles.md#54-expiration-job)).
- AC-FR-INV-002-5: The storefront shows availability as `on_hand − reserved`.

#### FR-INV-003 Stocktake with an expected value

R1 · **Should** · J-11 · `stocktakeInventory` · T-INV area, T-INV-002

- AC-FR-INV-003-1: A stocktake sends the counted quantity and the `on_hand` value the counter saw (`expected_on_hand`). If `on_hand` has changed since then, it returns 409 `CONFLICT` with `errors[0].code = stock_changed` and the new `on_hand`, and nothing is written. Otherwise it sets `on_hand` to the count with one `stocktake` movement, even when the count equals the old value.
- AC-FR-INV-003-2: A count below `reserved` returns 409 `CONFLICT` with `errors[0].code = below_reserved` and the reserved quantity split in two: `reserved_committed`, with links only to the shop orders the vendor can act on (`awaiting_acceptance`, or `accepted` before shipment), and `reserved_held`, a count only of units held for gateway payments in progress (R1.1), with no order numbers and no release time ([05 §8.13](05-order-payment-and-inventory-lifecycles.md#813-stock-adjusted-below-reserved)). Nothing is written.

#### FR-INV-004 Low-stock indicator

R1 (moved from R2 on 2026-12-24, workspace part V2a; the shop's own threshold in V5) · **Could** · J-11 · `listInventory`, `setLowStockThreshold` (proposed) · T-INV-010, T-INV-011

- AC-FR-INV-004-1: Variants with available stock at or below a per-shop threshold (default 2) are flagged in the inventory list and on the seller overview. A member who may change stock sets the threshold, a whole number from 0 to 1,000, and one number holds for the whole shop. With 0 only what is sold out counts. It is for the shop alone: what a customer reads about the last units of a size does not follow it.

#### FR-INV-005 Stock drift detection job

R1 · **Must** · J-11 · T-INV-005, T-OPS-003

- AC-FR-INV-005-1: A job runs daily at 02:30 Asia/Kathmandu ([05 §5.10](05-order-payment-and-inventory-lifecycles.md#510-drift-detection-and-repair)). For each variant it compares `on_hand` with the sum of movement `on_hand_delta`, and `reserved` with both the sum of movement `reserved_delta` and the sum of `held` and `committed` reservations. It also lists open reservations that no open order line still needs: those of a terminal shop order, those whose shipment has left (`shipped` or later), and those above the line's kept quantity. Both checks read one snapshot.
- AC-FR-INV-005-2: A mismatch or a listed reservation raises an ops alert listing the affected variants and reservations. The job never corrects stock itself. Only a `platform_admin` repairs drift, through the `correct` action of [05 §5.10](05-order-payment-and-inventory-lifecycles.md#510-drift-detection-and-repair). It first closes each listed reservation with a `release` or `ship` movement with reason `drift_repair` (or only its status, when the stock effect is already in the journal) and an `inventory.correct` audit row. It then corrects the projection with one `correction` movement per variant and an `inventory.correct` audit row. The correction uses values read under the `inventory_items` row lock and stops with a stale-values error, writing nothing, if the row's version changed since the dry run or `on_hand` no longer equals the `expected_on_hand` the vendor saw when counting. Re-running both checks for that variant then returns no rows. Vendors cannot post `correction` movements.
- AC-FR-INV-005-3: The job finishes in under 5 minutes for 30,000 variants [A-03] and is safe to run twice.

#### FR-INV-006 Multi-location inventory

R3 · **Could** · J-11

- AC-FR-INV-006-1: A shop can hold stock in more than one location. Checkout reserves from one location per shop order and shows the estimate for that location.

### 7.6 Discovery and search (FR-SRCH)

#### FR-SRCH-001 Listings with filters, sort, pagination and state in the URL

R1 · **Must** · J-01 · `listProducts` · T-UI area, T-PERF-001 · Fixes RF-27

- AC-FR-SRCH-001-1: `/men`, `/women`, `/c/{categorySlug}`, `/search` and `/shops/{shopSlug}/products` support these filters: category subtree, audience, size (per size system), colour, price range, brand, shop, in stock only, except a filter the path already sets (the audience of `/men`, `/women` and the navigation entries; edited 2026-11-27, note 47; a store's filters are on its catalogue since 2026-12-26, note 97).
- AC-FR-SRCH-001-2: Sort options are newest, price low to high, price high to low, and relevance (search only). Ties are broken by product ID, so paging never repeats or skips a product.
- AC-FR-SRCH-001-3: Page-number pagination with `per_page` ≤ 48 (default 24) and `page` ≤ 100. Unknown or invalid parameters return 400 `INVALID_QUERY_PARAMETER` (API) or are dropped with a canonical redirect (pages).
- AC-FR-SRCH-001-4: All filter, sort and page state is in the URL. Reloading, sharing a link or using Back shows the same results, and the server-rendered HTML matches the client.
- AC-FR-SRCH-001-5: Only published products of active shops with at least one active variant are listed. Ranking contains no paid placement (E-Commerce Act s14(d)).
- AC-FR-SRCH-001-6: The price filter can be set with number inputs, not only a slider (WCAG 2.2 SC 2.5.7).

#### FR-SRCH-002 Keyword search

R1 · **Must** · J-01 · `listProducts` (`q`) · T-CAT area

- AC-FR-SRCH-002-1: Queries of 2–100 characters match title, brand, category names and attribute labels (PostgreSQL full-text search, `simple` configuration, [ADR-0014](adr/0014-postgres-search-and-listing-read-model.md)). Partly built 2026-11-27 (R1-S part 3b, note 44) on `search_tsv` of 04a §7.12, which holds the title, the brand, the category names and the shop name; attribute labels are not in it, and whether to narrow this criterion or add them to that generated column is [Open OD-66](risks-and-open-decisions.md#22-decision-table).
- AC-FR-SRCH-002-2: Trigram similarity catches common typos. The fixture query "snekers" returns products titled "sneakers". Built 2026-11-27 (note 44): trigram word similarity at the threshold of 00 A-64, when full-text search finds nothing.
- AC-FR-SRCH-002-3: Devanagari words in titles are found by an exact-word query. Built with one sample 2026-11-27 (note 44); ADR-0014 decision 5's real samples remain.
- AC-FR-SRCH-002-4: A query with no results shows suggested categories, not an error.

#### FR-SRCH-003 Shop storefront pages

R1 · **Must** · J-01 · `getPublicShop` · T-UI area

A shop's storefront is a home page and a catalogue (product owner, 2026-12-26; [risks §2.3](risks-and-open-decisions.md#23-decision-log)).

- AC-FR-SRCH-003-1: `/shops/{shopSlug}`, the home, shows shop name, logo, banner (a plain band in its place when the shop has none), description, district, social links, a way to all its products, its newest products (at most eight), a tile for each category when its products are in two or more, its delivery fees and times, payment, return policy and public contact. A section with nothing to show is left out. `/shops/{shopSlug}/products`, the catalogue, shows the shop's name and its products with the FR-SRCH-001 filters, a search and the categories of its own products (built 2026-12-24 as one page, note 86; split in two, note 97).
- AC-FR-SRCH-003-2: A shop that is not `active`, or whose storefront is a draft (FR-SHOP-016), returns 404 for both. An old slug returns 301 to the current one.
- AC-FR-SRCH-003-3 (proposed): An address of the home with a listing parameter (a search, a category, a filter, a sort or a page, as the catalogue's links were before the home) returns 301 to the catalogue with the same query.

#### FR-SRCH-004 Product detail with variant availability

R1 · **Must** · J-02 · `getProduct` · T-UI area, T-A11Y-001

- AC-FR-SRCH-004-1: `/p/{slug}-{publicId}` finds the product by `public_id`. A wrong or old slug returns 301 to the canonical URL, and an unknown ID returns 404.
- AC-FR-SRCH-004-2: The variant picker shows every option. Options with no available stock are shown as "sold out" and cannot be selected, without relying on colour alone.
- AC-FR-SRCH-004-3: "Add to cart" is enabled only when a full combination is chosen. Quantity is 1 to min(10, available).
- AC-FR-SRCH-004-4: The page shows the disclosures of FR-CAT-012 and the price and compare-at price of the chosen variant.

#### FR-SRCH-005 SEO: server rendering, canonical URLs, sitemap, structured data

R1 · **Must** · J-01, J-02 · T-UI area · Fixes RF-08

- AC-FR-SRCH-005-1: Storefront HTML from the server contains the title, price and availability before any JavaScript runs.
- AC-FR-SRCH-005-2: Every storefront page has a canonical link. Filtered and sorted listing URLs point their canonical to the unfiltered listing's first page, and `/search` is `noindex` [Assumption]. A later page of an unfiltered listing names itself, with its `page` parameter; a non-default `per_page` counts like a filter, and a page past the last one, or a filtered view with no matches, is `noindex` (added 2026-11-26, [ADR-0017](adr/0017-product-urls-public-id.md) decision 8).
- AC-FR-SRCH-005-3: `sitemap.xml` is regenerated daily with published products, active categories and active shops, at most 50,000 URLs per file. Built 2026-11-27 (R1-S part 3d-iii-a, note 49); it also lists the home page and the navigation entries. The shops in it are the open stores that the marketplace lists (AC-FR-SHOP-016-3), since their page was built (2026-12-24, note 86); each with its home and its catalogue (FR-SRCH-003).
- AC-FR-SRCH-005-4: Product pages carry JSON-LD `Product` with `offers` (price, `priceCurrency` NPR, availability; a price range for a product with option axes, 02 AC-J02-07). A test validates the markup (edited 2026-11-27, note 48).

#### FR-SRCH-006 Autocomplete

R2 · **Could** · J-01

- AC-FR-SRCH-006-1: After 2 characters, suggestions for categories, brands and product titles appear within 300 ms p95 at the A-02 load.

#### FR-SRCH-007 Navigation entries

R1 · **Must** · J-01 · T-UI area

- AC-FR-SRCH-007-1: Navigation URLs such as `/men/t-shirts` are defined in a code configuration that maps them to filters (audience = men, category subtree = t-shirts). URLs outside the configuration return 404, and no catch-all route exists (RF-02).

#### FR-SRCH-008 Facet counts

R2 · **Could** · J-01

- AC-FR-SRCH-008-1: Each filter option shows the number of matching products, and options with zero matches are disabled. Listing p95 stays within NFR-PERF-003.

### 7.7 Cart (FR-CART)

#### FR-CART-001 Server cart for guests and users, merged on login

R1 · **Must** · J-03, J-04 · `getCart`, `addCartItem`, `updateCartItem`, `removeCartItem` · T-CART area · Fixes RF-02, RF-10, RF-19

- AC-FR-CART-001-1: A guest cart is identified by a random token cookie, stored only as a hash, and expires after 30 days without activity [Assumption].
- AC-FR-CART-001-2: Quantity per line is 1–10 and a cart has at most 50 lines. A request quantity outside 1–10 or a 51st line returns 422; adding to an existing line caps it at 10 and the response says so.
- AC-FR-CART-001-3: On login, guest lines merge into the user's active cart: quantities of the same variant are added up to 10, and the guest cart is marked `merged`. Since store part S2 this holds for each store's cart and the marketplace's apart (FR-SHOP-016, proposed). Logging in twice does not merge twice.
- AC-FR-CART-001-4: The cart works on every storefront route whether signed in or not. Adding items is limited to 60 per minute.

#### FR-CART-002 Revalidation notices

R1 · **Must** · J-03 · `getCart`, `quoteCheckout` · T-CART area, T-A11Y-001

- AC-FR-CART-002-1: Each cart view and quote re-checks every line. A changed price (old and new shown), insufficient stock, an unpublished or blocked product, or a suspended shop flags the line.
- AC-FR-CART-002-2: Flagged lines cannot be checked out until the customer removes or adjusts them. Notices are announced to screen readers (polite live region). Edited 2026-11-30 (R1-S part 4f-i): the review step enforces this for every notice; `placeOrder` itself refuses an unavailable line and a line short of stock, and guards a changed price through the total the customer confirmed, answering 409 `PRICE_CHANGED` with the new quote (AC-FR-CHK-002-2, [05 §4.3](05-order-payment-and-inventory-lifecycles.md#43-step-by-step)).

#### FR-CART-003 Grouped by shop with a shipping estimate

R1 · **Must** · J-03 · `getCart` · T-CART area

- AC-FR-CART-003-1: Lines are grouped by shop, with a subtotal and a shipping estimate per shop for the customer's default address zone, or both zones if there is no address.
- AC-FR-CART-003-2: The cart total equals the item subtotals plus the shipping estimates. Compare-at savings are shown as information and never subtracted again (RF-16).

### 7.8 Checkout (FR-CHK)

The `placeOrder` algorithm is owned by [05](05-order-payment-and-inventory-lifecycles.md). These requirements state the observable behaviour.

#### FR-CHK-001 Checkout requires a verified account and a covered address

R1 · **Must** · J-05 · `quoteCheckout`, `placeOrder` · T-CHK area · Fixes RF-37

Edited 2026-11-23: from the single-seller launch (R1-S) a guest may also check out with cash on delivery, with a name, a required Nepal mobile number and an optional email (section 4.7; Q6 revised). The criteria below describe the signed-in path, which stays; the guest path's criteria (no `/login` redirect, an address entered at checkout instead of an `address_id`, no `EMAIL_NOT_VERIFIED`) are written with launch part 4 ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)). The heading is kept so that links to it still work.

- AC-FR-CHK-001-1: A guest who opens `/checkout` is sent to `/login` with a validated relative return URL, and comes back to checkout with the merged cart after signing in.
- AC-FR-CHK-001-2: A user without a verified email gets 403 `EMAIL_NOT_VERIFIED`. A user without a mobile number is asked to add one before the review step.
- AC-FR-CHK-001-3: The address must be one of the user's own non-archived addresses. If a shop does not cover its district, `quoteCheckout` still answers 200 and marks that shop with the problem `delivery_not_available`, pricing the shops that deliver, and `placeOrder` returns 422 `DELIVERY_NOT_AVAILABLE` naming the shop ([06 §13.4](06-api-design.md#134-customer); cross-doc check decision, 2026-10-01).
- AC-FR-CHK-001-4: When `checkout_enabled` is false, the checkout page shows the maintenance banner and `quoteCheckout`, `placeOrder` and `startOrderPayment` answer 503 `PROVIDER_UNAVAILABLE` with the banner text ([06 §5.2](06-api-design.md#52-codes); a dedicated `CHECKOUT_DISABLED` code is proposed there) (FR-ADM-010).
- AC-FR-CHK-001-5 (R1-S, guest path; part 4e): A guest who is not signed in gets a quote for the cart their cart cookie names by sending a name, a Nepal mobile number, an optional email and an address in the body instead of `address_id`; the address is validated as a saved address is, and a shop that does not cover its district is a `delivery_not_available` problem as in AC-FR-CHK-001-3. A signed-in user never takes the guest path: one whose email is not verified gets 403 `EMAIL_NOT_VERIFIED` and may sign out to check out as a guest ([06 §13.4](06-api-design.md#134-customer)). The placement criteria of the guest path are AC-FR-CHK-001-6, and AC-FR-CHK-001-1's `/login` redirect stands until the checkout page of part 4g.
- AC-FR-CHK-001-6 (R1-S, guest path; part 4f-ii): A guest places a COD order for the cart their cart cookie names with the same body as their quote plus the placement members and `guest.age_confirmed`, the 18+ confirmation, which must be `true` (`false` is 422 `accepted`). The order has no account; it keeps the email only when one was given, and the guest phone's blind index (A-60). The guest's acceptance of the privacy notice and the 18+ confirmation are recorded in the order's audit row with the versions of the legal documents ([07 §5.3](07-security-threat-model-and-permissions.md#53-consent-and-purpose)). A retry with the same key from the same cookie answers the first 201, also when the network's cap is spent; a new order's 201 clears the cart cookie, and a refusal keeps it. Without a cart cookie the answer is 409 `CART_CHANGED`.

#### FR-CHK-002 Server-authoritative pricing and PRICE_CHANGED

R1 · **Must** · J-05 · `quoteCheckout`, `placeOrder` · T-SEC-003, T-CHK area · Fixes RF-16

- AC-FR-CHK-002-1: The quote returns items subtotal, shipping and total per shop, and the grand total, in integer paisa, all computed on the server.
- AC-FR-CHK-002-2: `placeOrder` carries `expected_grand_total_minor`. If the server total differs, it returns 409 `PRICE_CHANGED` with the new quote, and no order is created.
- AC-FR-CHK-002-3: Price, total, `shop_id` or commission fields sent by the client are rejected with 422 `VALIDATION_FAILED` (`errors[].code = unknown_field`, [06 §3.5](06-api-design.md#35-input-validators-are-allowlists)); the server computes these values (T-SEC-003). `expected_grand_total_minor` is only compared (AC-FR-CHK-002-2).
- AC-FR-CHK-002-4: A review step shows each shop's items, shipping, delivery estimate and amount payable before the final "Place order" (WCAG 2.2 SC 3.3.4).

#### FR-CHK-003 Idempotent order placement

R1 · **Must** · J-05 · `placeOrder` · T-CHK-004 · Fixes RF-15

- AC-FR-CHK-003-1: `placeOrder` without an `Idempotency-Key` is rejected with 400 `IDEMPOTENCY_KEY_REQUIRED`.
- AC-FR-CHK-003-2: Repeating the same key with the same body within 72 hours [A-32] returns the original status and body. Concurrent duplicates create exactly one order (T-CHK-004).
- AC-FR-CHK-003-3: The same key with a different body returns 422 `IDEMPOTENCY_KEY_REUSED`.
- AC-FR-CHK-003-4: The client generates the key when the review step opens and reuses it on every retry, including after a network timeout.

#### FR-CHK-004 Multi-shop split with one payment

R1 · **Must** · J-05 · `placeOrder`, `getMyOrder` · T-CHK area

- AC-FR-CHK-004-1: A cart with items from N shops creates one `orders` row (`DN-XXXXXXX`) and N `shop_orders` (`DN-XXXXXXX-1` … `-N`). Each item belongs to exactly one shop order.
- AC-FR-CHK-004-2: The order's grand total equals the sum of its shop order totals, and the database enforces the order's total arithmetic.
- AC-FR-CHK-004-3: If any line is out of stock, no order is created. The response is 409 `OUT_OF_STOCK` with the available quantity for each affected line.
- AC-FR-CHK-004-4: The confirmation page `/checkout/complete/{orderNumber}` lists each shop's package, amount payable, estimate, and a note that each shop ships separately.

#### FR-CHK-005 Cash on delivery

R1 · **Must** · J-05, J-13 · `placeOrder` · T-CHK area

- AC-FR-CHK-005-1: COD creates one payment per shop order (`awaiting_collection`) and `committed` reservations, and moves each shop order to `awaiting_acceptance`, with `acceptance_due_at` = placement time + `vendor_acceptance_sla_hours` (default 48) [A-07, Open OD-19].
- AC-FR-CHK-005-2: The amount due at the door equals the shop order total. No COD fee or other charge is added (Directive 2082 s8(3) [Verify-external VX-02]).
- AC-FR-CHK-005-3: The customer and each shop receive their emails, 95% within 2 minutes of placement (FR-NOT-002).

#### FR-CHK-006 Gateway payment

R1.1 · **Must** · J-06 · `startOrderPayment`, `receivePaymentWebhook` · T-PAY-005, T-PAY area

- AC-FR-CHK-006-1: With the gateway chosen in OD-03, placing an order creates shop orders in `awaiting_payment`, one `initiated` payment for the grand total with per-shop allocations, and `held` reservations as in AC-FR-INV-002-4 [A-09].
- AC-FR-CHK-006-2: The order becomes paid only after a server-to-server status lookup confirms success and the amount matches. The browser redirect alone never marks a payment captured ([ADR-0012](adr/0012-payment-provider-isolation-verify-by-lookup.md)).
- AC-FR-CHK-006-3: While a payment is not captured and not expired, the customer can retry from the order page. At most one live gateway attempt exists per order.
- AC-FR-CHK-006-4: Capture moves each shop order to `awaiting_acceptance`. If Khalti is chosen, orders of Rs 10 or less cannot use it [Verified-doc: https://docs.khalti.com/khalti-epayment/, accessed 2026-09-25].

#### FR-CHK-007 COD risk limits

R1 · **Must** · J-05 · `placeOrder`, and since R1-S part 4e `quoteCheckout` · T-CHK area

Edited 2026-11-23: a guest order (R1-S) has no customer account to count, so the open-order limit counts by phone number and a per-network limit is added [Assumption A-60]; the criteria are amended with launch part 4 ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)).

- AC-FR-CHK-007-1: A COD order with a grand total above `cod_max_order_value_minor` (Rs 20,000 [A-08, Open OD-18]) returns 422 `COD_LIMIT_EXCEEDED`.
- AC-FR-CHK-007-2: A customer who already has `cod_max_open_orders_per_customer` (default 3 [A-08, Open OD-18]) open COD orders cannot place another COD order and gets 422 `COD_LIMIT_EXCEEDED`. An order is open while one of its shop orders is still awaiting acceptance or accepted and its parcel is not yet delivered or returned to origin, as in AC-FR-CHK-007-4, or while an accepted one's cash is recorded as `not_collected`. A delivered one whose cash is not recorded yet does not count (edited 2026-12-24, product owner decision).
- AC-FR-CHK-007-3: Both limits are read from `platform_settings` inside the `placeOrder` transaction, so a change applies to the next order placed. Changes are audited with the old and new value.
- AC-FR-CHK-007-4 (R1-S; part 4e for the quote, part 4f for placement): The open-order limit also counts by the delivery phone: the COD orders whose `contact_phone_hash` is the recipient phone's, guest and signed-in together, while one of their shop orders is still awaiting acceptance or accepted and its parcel is not yet delivered or returned to origin, so a delivered, returned, cancelled, rejected or completed one does not count ([Assumption A-60], decided 2026-11-29). `quoteCheckout` marks COD unavailable with a `cod_limit_exceeded` problem when the value cap or either open-order limit is reached; `placeOrder` refuses with 422 `COD_LIMIT_EXCEEDED`.
- AC-FR-CHK-007-5 (R1-S, part 4f-ii): One client network places at most `guest_orders_per_network_hour` (default 30 [Assumption A-60]) guest orders an hour; the next guest placement from it answers 429 `RATE_LIMITED`. A refused placement or a replay does not count, and placements sent at once cannot pass the cap.

### 7.9 Orders (FR-ORD)

#### FR-ORD-001 Customer order list and detail with per-shop status and tracking

R1 · **Must** · J-07 · `listMyOrders`, `getMyOrder` · T-SEC-002, T-ORD area

Edited 2026-11-23: from the single-seller launch (R1-S) anyone can track an order on a public page with the order number plus the phone number given at checkout, because order numbers alone can be guessed; a link in the confirmation email may carry a signed token instead (section 4.7). A wrong pair answers exactly like an unknown number. The criteria for that page are written with launch part 5 ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)); the account pages below stay. Built in R1-S part 5c for signed-in customers: the account's order list and order detail (`listMyOrders`, `getMyOrder`), without cancellation, support cases or payment retry, which come with their milestones.

- AC-FR-ORD-001-1: `/account/orders` lists the user's orders newest first with cursor pagination, showing number, date (Asia/Kathmandu), total and the status of each shop order.
- AC-FR-ORD-001-2: The order page shows, for each shop order: a status timeline of customer-visible events, courier name, tracking number and link (HTTPS only), estimate, items from their snapshots, payment status, a cancel button while allowed, and "Get help" (FR-ADM-009).
- AC-FR-ORD-001-3: Another customer's order number returns 404 (T-SEC-002).

#### FR-ORD-002 Customer cancels before the shop accepts

R1 · **Must** · J-07 · `cancelMyShopOrder`, `cancelTrackedShopOrder` (proposed) · T-ORD area

Edited 2026-12-14 (product owner, [risks §2.3](risks-and-open-decisions.md#23-decision-log)): despite the heading, a customer cancels until the parcel is dispatched, not only before the shop accepts, and a guest can cancel too. Built in R1-S (2026-12-14), a booked parcel included, which is cancelled once the courier's staff confirm it.

- AC-FR-ORD-002-1: A customer can cancel a shop order while it is `awaiting_acceptance`, or `accepted` with no courier asked (no live shipment, or one that is `pending`, `packed` or `booking_failed`), or, from R1.1, while it is `awaiting_payment` (which cancels every shop order of that order, because they share one payment). A parcel booked and not yet picked up is asked of the courier (AC-FR-ORD-002-5). Otherwise the response is 409 `INVALID_STATE_TRANSITION` and the page offers no button.
- AC-FR-ORD-002-2: Cancelling needs a reason (`changed_mind`, `ordered_by_mistake`, `found_cheaper`, `delivery_too_slow`, `other`). It releases stock, cancels the COD payment record and emails the customer and the shop.
- AC-FR-ORD-002-3: If the customer cancels at the same moment the shop accepts, the package ends `cancelled` or the other call gets 409; the stock is released once.
- AC-FR-ORD-002-4: A guest cancels from the tracking page, in a browser that placed or looked up the order, and gives the order's mobile number again. A wrong number answers as an unknown order does.
- AC-FR-ORD-002-5: For a booked parcel of a courier without a cancellation API, the request is recorded and the courier is asked (05 §6.3); the page shows that it was asked and the shop is emailed not to hand the parcel over. The package is cancelled when it is recorded that the courier cancelled it: by the shop for a parcel on its own courier account (product owner, 2026-12-14), else by staff. When the courier could not, or picked it up first, the order goes on and the customer is emailed that they can refuse the parcel and pay nothing.

#### FR-ORD-003 Vendor accepts or rejects, including item-level rejection

R1 · **Must** · J-12 · `acceptShopOrder`, `rejectShopOrder` · T-ORD area, T-SEC-001

- AC-FR-ORD-003-1: Members with `shop.orders.process` can accept or reject a shop order while it is `awaiting_acceptance`, and can reject the remaining items of an `accepted` shop order while its shipment is `pending` or `packed` ([05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder)). Any other state returns 409 `INVALID_STATE_TRANSITION`. Both calls need an `Idempotency-Key`.
- AC-FR-ORD-003-2: Accepting moves the shop order to `accepted`, creates a `pending` shipment and emails the customer.
- AC-FR-ORD-003-3: Rejecting the whole order needs a reason (`out_of_stock`, `cannot_fulfil`, `pricing_error`, `other`) and moves it to `rejected`. Rejecting some items sets their `rejected_quantity`, reduces the amount payable at the door, and accepts the rest. Rejected stock is released in both cases.
- AC-FR-ORD-003-4: The admin overview flags shops that reject more than 10% of shop orders in 30 days [Assumption].

Built in R1-S part 6b-i (2026-12-03): accepting and rejecting the whole shop order (`acceptShopOrder`, `rejectShopOrder`; [05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder)). Built 2026-12-25, before the launch, by the product owner's choice: rejecting some items (the second sentence of AC-FR-ORD-003-3) with `scope: "items"`, and the item-level cases of 02 J-12 (AC-J12-06, AC-J12-17). The customer gets one email that names the items taken off, the reason, what still comes and what to pay for it. The refund of a prepaid order's rejected items waits for the gateways (R1.1).

#### FR-ORD-004 Auto-cancel after the acceptance SLA

R1 · **Must** · J-12 · T-ORD area

- AC-FR-ORD-004-1: A job scheduled for `acceptance_due_at` cancels a shop order still `awaiting_acceptance` with reason `acceptance_timeout`, releases its stock, cancels the COD payment record and emails both parties. A sweeper every 15 minutes catches any missed job, so no shop order stays `awaiting_acceptance` more than 15 minutes past `acceptance_due_at`. An acceptance that commits first wins, and the job then changes nothing.
- AC-FR-ORD-004-2: The shop gets a reminder email at `acceptance_due_at − least(24 h, vendor_acceptance_sla_hours / 2)`, which is 24 h before the deadline at the 48 h default and never at placement ([05 §4.7](05-order-payment-and-inventory-lifecycles.md#47-what-runs-after-commit)) [Assumption]. Three timeouts for one shop within 30 days put the shop on the admin review list [Assumption; Open OD-19].

#### FR-ORD-005 Admin order search, intervention and notes

R1 · **Must** · J-14, J-19 · `adminListOrders`, `adminGetOrder`, `adminCancelShopOrder`, `addOrderNote` · T-ADM area, T-ORD-010

- AC-FR-ORD-005-1: Staff with `platform.orders.view` search by order or shop order number, exact customer email, shop, status and date range.
- AC-FR-ORD-005-2: Staff with `platform.orders.intervene` can cancel a shop order in `awaiting_acceptance`, or in `accepted` while its shipment is `pending` or `packed` ([05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder)), with a reason code. A courier booking not yet picked up is cancelled first, as 05 §6.1 sets out (OD-56). Staff do not cancel an `awaiting_payment` shop order (R1.1). After shipment, only the return or return-to-origin flows apply.
- AC-FR-ORD-005-3: Every intervention is audited with a reason. Internal notes are never shown to customers or shops.
- AC-FR-ORD-005-4: Late delivery (E-Commerce Act s16(d), s16(g) [Verify-external VX-02]). A shop order is late when it is not `delivered` by `est_max_days_snapshot` days after it entered `awaiting_acceptance` ([05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder)). A same-day promise (`est_max_days_snapshot = 0`) counts as one 24-hour period, so the shop order is not late the moment it enters `awaiting_acceptance`. The customer order page then shows "Get help: delivery is late", which opens a support case with category `delivery`. If the shipment is not yet `shipped`, support cancels the shop order at the customer's request (reason `admin_cancelled`) and any captured payment is refunded (FR-RET-001). If it is in transit, a COD customer may refuse the parcel and pays nothing (FR-FUL-002). A gateway customer (R1.1) is refunded after the parcel returns to origin, or through a return after delivery (FR-RET-006).

#### FR-ORD-006 Auto-complete after the return window

R1 · **Must** · J-13 · T-ORD area

- AC-FR-ORD-006-1: An hourly job moves an `accepted` shop order to `completed` when its shipment is `delivered`, the COD payment is `collected` (or the gateway payment `captured`), the return window has ended (`now()` ≥ `shipments.return_window_ends_at`, stored at delivery as `delivered_at` + `return_window_days`, default 7 [A-05, Open OD-06], so a later change of the setting does not move it; [04a §11.5](04a-data-dictionary-tables.md#115-shipments)), and it has no return request in `requested`, `approved`, `in_transit` or `received` and no refund in `requested`, `approved`, `processing`, `failed` or `needs_review` ([05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder)).
- AC-FR-ORD-006-2: The parent order status is recomputed in the same transaction.

#### FR-ORD-007 Receipts and invoices

R2 · **Should** · J-07 · T-ORD area

- AC-FR-ORD-007-1: The customer can download a receipt (PDF or printable page) for each shop order in a terminal or `accepted` state, showing the order number, the items, the tax-inclusive prices, the shipping fee, the amount paid and the payment method. Who issues tax invoices, and how e-invoicing is handled, follows [Open OD-26] and the IRD Electronic Invoice Procedure 2082 [Verify-external VX-05].
- AC-FR-ORD-007-2: In R1, before this requirement ships, the customer receives a receipt email when the COD payment becomes `collected` (AC-FR-NOT-002-1, [05 §6.5](05-order-payment-and-inventory-lifecycles.md#65-payment-cod)). If OD-26 makes DripNepal the issuer of invoices or receipts (REG-07), this requirement moves to R1 and its milestone in [12](12-roadmap-and-backlog.md) moves with it.

#### FR-ORD-008 Vendor view of customer contact on shop orders

R1 · **Must** · J-12 · `listShopOrders`, `getShopOrder` · T-SEC-033, T-SEC-001

Added on 2026-10-01 (product owner decision). The rule is owned by [07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data); this requirement states it and changes no behaviour. A shop needs the recipient's details to pack and deliver an order, and nothing more (REG-13, REG-24) [Assumption A-18; Open OD-17; Verify-external VX-03]. OD-17 must be decided before M6 code starts ([risks §5](risks-and-open-decisions.md#5-decisions-that-block-implementation-by-milestone)).

- AC-FR-ORD-008-1: A shop sees a shop order only once it has entered `awaiting_acceptance`. A shop order still `awaiting_payment` (R1.1), or cancelled from `awaiting_payment`, is missing from `listShopOrders` and from every seller count, and `getShopOrder` returns 404 `NOT_FOUND` for it.
- AC-FR-ORD-008-2: The recipient's name, phone and delivery address are returned only for the shop's own shop orders, only by `getShopOrder`, and only to members with `shop.customer_contact.view`. `listShopOrders` rows carry only `recipient_masked`, for every role, so the list cannot hand out contact data in bulk.
- AC-FR-ORD-008-3: `getShopOrder` returns the unmasked `recipient` while the shop order is `awaiting_acceptance` or `accepted`, while a return request on it is open, and for 30 days after it becomes `completed`, `cancelled` or `rejected` [A-18]. After that, and always for `viewer`, it returns `recipient: null` and `recipient_masked` (name initial, district and the phone's last four digits).
- AC-FR-ORD-008-4: A shop never sees the customer's email, account ID, address book, other orders or other shops' parts of the same order, and R1 has no customer export. Support relays messages between the customer and the shop through the support case (FR-ADM-009). Edited 2026-12-15 (note 67) and 2026-12-16 (note 69): customers also write to the shop directly in chat (FR-SHOP-015, proposed), where the shop sees a signed-in customer by first name and last initial and a guest by the name typed, and never the email, account ID, phone, address or other orders ([07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data) rule 5).

#### FR-ORD-009 Platform verification flag on orders

R1 · **Should** · J-12 · operations designed in M6 · T-ORD area

Added on 2026-11-05 (OD-57). Verification and vendor acceptance are independent: the flag never holds an order back from its shops.

Edited 2026-11-23: in the single-seller launch (R1-S) the seller confirms each guest order by phone before booking the courier and records it as `verified` with `verification_method = phone_call` (section 4.7). So a guest order still `pending` is not booked either. Who records the confirmation is a design point of launch part 6, with two routes: a seller operation (proposed), which also works for later vendors who are not platform staff; or the platform action under OD-44's exception (decided 2026-11-23), which needs `single_operator_mode` on and a fresh `totp_code` for each order, at most one per 30-second step (`mfa_last_used_step`). The recommendation is the seller operation. The operation and the booking guard are designed with launch part 6 ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)).

Built 2026-12-04 (R1-S part 6b-ii): the product owner chose the seller operation on 2026-12-03 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). The shop records a guest order's phone confirmation with `recordPhoneConfirmation` (proposed), under `shop.orders.process`, and a guest order still `pending` is not booked ([05 §6.3](05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment)).

- AC-FR-ORD-009-1: Every order has a verification status: `pending` at placement, then `verified`, `review_required` or `failed`, set by platform staff or, from R2, by the phone OTP [A-55]; from R1-S the shop also records `verified` by `phone_call` for a guest order. A `verified` order records when it was verified and how.
- AC-FR-ORD-009-2: A shop sees, accepts, rejects and packs its shop order whatever the verification status (FR-ORD-003, FR-ORD-008).
- AC-FR-ORD-009-3: A shop order whose parent order is `review_required` or `failed` is not booked with a courier or marked `shipped` until the verification is resolved. From R1-S neither is a guest order's shop order while its verification is `pending`. This guard is built with the M6 dispatch actions; its guest case in R1-S part 6b-ii.
- AC-FR-ORD-009-4: Verification notes hold no contact data ([04 §19.1](04-domain-model-and-data-dictionary.md)) and are shown only to platform staff.

### 7.10 Fulfilment (FR-FUL)

#### FR-FUL-001 Packed and shipped, with courier and tracking

R1 · **Must** · J-12 · `recordFulfillmentEvent` · T-FUL area

- AC-FR-FUL-001-1: `packed` is optional. `shipped` requires a courier name (free text in R1); a tracking number and tracking URL are optional ([05 §6.3](05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment)).
- AC-FR-FUL-001-2: A tracking URL, if given, must be HTTPS. Otherwise the response is 422.
- AC-FR-FUL-001-3: `shipped` consumes the reservation (FR-INV-002) and emails the customer the tracking details.
- AC-FR-FUL-001-4: An event that the shipment state machine does not allow returns 409 `INVALID_STATE_TRANSITION`.
- AC-FR-FUL-001-5 (2026-12-25): While an accepted order's parcel is with the shop (`pending`, `packed` or `booked`), a member who may read the recipient ([07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data)) can print its label from the order page, one order at a time: the shop's name, the order number, the recipient's name, phone and address, the cash to collect, the number of items, and the courier and its tracking number once there are any. It names no item and has no barcode. It can be printed before a guest order's phone confirmation, as packing can; booking and shipping still wait for it (`T-UI-112`).

#### FR-FUL-002 Delivered or failed; COD collected or not collected

R1 · **Must** · J-13 · `recordFulfillmentEvent`, `recordCodCollection` · T-FUL area, T-LED area

- AC-FR-FUL-002-1: For a COD shop order, the shop records `delivered` and `recordCodCollection` with `collected` (the UI offers both in one step). The COD payment can become `collected` once the shipment is `shipped` or `delivered`. The delivery ledger posting (FR-LED-002) runs exactly once, in the transaction that makes the second of "shipment `delivered`" and "payment `collected`" true.
- AC-FR-FUL-002-2: `delivery_failed` needs a reason. A reattempt moves the shipment from `delivery_failed` back to `shipped` and increments `attempt_count`, allowed only while `attempt_count` < 3 [Assumption]. After that, the only next step is `returning`. After the second failure a support case with category `delivery` is opened automatically.
- AC-FR-FUL-002-3: `not_collected` (the customer refused or could not be reached) can be recorded while the shipment is `returning` or `returned_to_origin`, not while it is `delivery_failed`, because a reattempt can still deliver; the system sets it at `returned_to_origin` otherwise ([05 §6.5](05-order-payment-and-inventory-lifecycles.md#65-payment-cod)). No sale is posted to the ledger. If it is recorded against a `delivered` shipment, a support case with category `order_issue` is opened automatically and the shop order cannot complete until the case is resolved.
- AC-FR-FUL-002-4: The customer is emailed on `delivered` and `delivery_failed`.

#### FR-FUL-003 Return to origin and restock

R1 · **Must** · J-13 · `recordFulfillmentEvent` · T-FUL area, T-INV area

- AC-FR-FUL-003-1: `returned_to_origin` cancels the shop order with reason `undeliverable`.
- AC-FR-FUL-003-2: For each returned unit, the shop marks it resaleable (movement `rto_restock`, `on_hand` increases) or damaged (no restock, reason recorded).
- AC-FR-FUL-003-3: The customer is not charged for the failed delivery or return. Who bears that cost between shop and platform follows [Open OD-07].

#### FR-FUL-004 Courier API integration

R1 · **Must** · J-12, J-13 · operations designed in M6 · T-FUL area

Moved from R3 to R1 on 2026-11-05 (OD-56, [ADR-0019](adr/0019-courier-integration-in-r1.md)), with Nepal Can Move as the first courier [A-53]. The tables are part of the E4 baseline; booking and tracking are built in M6.

- AC-FR-FUL-004-1: A shop has a fulfilment mode: `manual` (FR-FUL-001 to 003, the default [A-54]), `vendor` (a courier account the shop owns) or `platform` (a platform-owned account shared with the shop, offered only to a shop with no active account of its own; OD-58). A shop books only through an account it is allowed to use, and the database refuses any other.
- AC-FR-FUL-004-2: Booking through a courier account returns the courier's shipment ID or tracking number, behind a courier adapter interface. The shipment keeps the account and the pickup address it used; a later change to the shop's settings or default pickup address does not alter it.
- AC-FR-FUL-004-3: Courier status updates arrive through a verified callback or by polling [Verify-external VX-16]. Each is stored with the courier's raw status beside the normalised shipment status, and a duplicate update changes nothing.
- AC-FR-FUL-004-4: Courier credentials are stored only encrypted. They are never shown again after entry and never appear in a response, log line or job payload.
- AC-FR-FUL-004-5: A COD shipment is booked on a platform-owned account only while `platform_account_cod_enabled` (proposed) is true; it is seeded false and stays false until OD-58's conditions are met (re-decided 2026-11-22). A shop with an active account of its own cannot choose or book on a platform-owned one. Because every R1 order is COD, no R1 parcel is booked on a platform-owned account until the setting is turned on. Choosing between couriers, automated COD settlement and courier returns are not part of R1.

#### FR-FUL-005 Partial shipments

R2 · **Could** · J-12

- AC-FR-FUL-005-1: A shop order can have more than one shipment. Each item quantity is in at most one shipment, and COD collection is recorded per shipment.

### 7.11 Payments (FR-PAY)

#### FR-PAY-001 COD payment records and collection status

R1 · **Must** · J-13 · `recordCodCollection`, `adminGetOrder` · T-PAY area

- AC-FR-PAY-001-1: Each COD shop order has one payment, in the states `awaiting_collection` → `collected` | `not_collected`, or `cancelled` if the shop order is cancelled or rejected before shipment. Staff may correct `not_collected` → `collected` only when the shipment is `delivered` and a support case records the evidence; the correction is audited.
- AC-FR-PAY-001-2: The collected amount equals the shop order total after item rejections. Partial collection is not recorded in R1. Disputes go to support.
- AC-FR-PAY-001-3: The shop is reminded by email 24 hours after `delivered` if no COD outcome is recorded. Admin can list COD shop orders delivered but not yet reported as collected for more than 3 days [Assumption].

#### FR-PAY-002 Gateway initiate, verify and callback, idempotent

R1.1 · **Must** · J-06 · `startOrderPayment`, `receivePaymentWebhook` · T-PAY-005

- AC-FR-PAY-002-1: Every provider return or callback is stored in `provider_events` with a unique (provider, event key). A duplicate is acknowledged with 200 and changes nothing.
- AC-FR-PAY-002-2: The same event delivered N times, including concurrently, produces one state change and one set of ledger postings (T-PAY-005).
- AC-FR-PAY-002-3: A lookup amount that differs from the stored amount moves the payment to `needs_review` and raises an alert.
- AC-FR-PAY-002-4: The return page shows "Confirming your payment" and polls the order status. It never trusts status or amount values in the URL.

#### FR-PAY-003 Reconciliation job for pending payments

R1.1 · **Must** · J-06 · T-PAY area

- AC-FR-PAY-003-1: Every non-terminal gateway payment is looked up every minute for the first 30 minutes after the redirect, every 5 minutes until 2 hours and every 30 minutes until 24 hours ([05 §9.4](05-order-payment-and-inventory-lifecycles.md#94-reconciliation-schedule)). After 24 hours without a terminal status it moves to `needs_review`, and it is still looked up every 30 minutes until 48 hours after the redirect [A-52].
- AC-FR-PAY-003-2: Any payment in `needs_review` raises an alert and appears in the admin overview.

#### FR-PAY-004 Expiry and late capture

R1.1 · **Must** · J-06 · T-PAY-003, T-PAY-004

- AC-FR-PAY-004-1: At expiry, only a payment that the provider lookup confirms unpaid (or an `initiated` attempt with no provider reference) closes as `expired`, `cancelled` or `failed`. Once the holds are past `expires_at` and no other attempt of the order is open, its shop orders are cancelled with `payment_expired` and their holds are released. An unknown outcome cancels nothing: the payment stays `pending` or `needs_review` and the stock stays held, except that a `needs_review` payment's holds are released 24 hours after `expires_at` ([05 §5.4](05-order-payment-and-inventory-lifecycles.md#54-expiration-job)).
- AC-FR-PAY-004-2: A capture can be confirmed after the stock was released: for a `needs_review` payment whose holds were released 24 hours after `expires_at`, or for a late-captured attempt that is still the order's latest while its shop orders are `awaiting_payment`. Each shop order then re-reserves its stock. On success it moves to `awaiting_acceptance`; otherwise it is cancelled with `stock_unavailable_after_payment`, and a system refund of its allocation is created and auto-approved. A shop order of a frozen shop is cancelled with `shop_frozen` and refunded instead. When the attempt was superseded or its shop orders are already cancelled, no stock is re-reserved: each allocation is refunded in full with reason `late_capture`, routed to finance approval. The customer is emailed in every case ([05 §6.4](05-order-payment-and-inventory-lifecycles.md#64-payment-gateway-r11), [§8.4](05-order-payment-and-inventory-lifecycles.md#84-payment-success-after-reservation-expiry-r11)).

#### FR-PAY-005 Additional gateways

R2 · **Could** · J-06

- AC-FR-PAY-005-1: A second provider is added as a new adapter behind the same interface, with no change to order, ledger or refund code, and passes T-PAY-005 and T-PAY-008.

### 7.12 Returns, refunds and disputes (FR-RET)

#### FR-RET-001 Admin-initiated refunds with invariants; manual transfer for COD

R1 · **Must** · J-14, J-20 · `createRefund`, `approveRefund`, `markRefundSucceeded` · T-SEC-004, T-RET area

- AC-FR-RET-001-1: Staff with `platform.refunds.create` create a refund for one shop order with a reason code, the items concerned and their quantities, and the refund total. Staff never send line amounts: the server computes each line's amount, and the rest of the total is the shipping part ([05 §6.7](05-order-payment-and-inventory-lifecycles.md#67-refund); cross-doc check decision, 2026-10-01). A total above what is refundable, or below the computed line amounts, returns 422 `REFUND_EXCEEDS_REFUNDABLE` ([06 §13.6](06-api-design.md#136-admin)): refundable is the amount collected or captured, minus the shop order's refunds on that payment that are not `cancelled` (a failed refund still counts until it is cancelled), and shipping is refunded at most once per shop order ([05 §3.3](05-order-payment-and-inventory-lifecycles.md#33-shipping-fee-per-shop-order)). A database CHECK backs this up (T-SEC-004).
- AC-FR-RET-001-2: Staff with `platform.refunds.approve` approve it. The approver must differ from the creator, unless `single_operator_mode` is on, in which case approval needs a fresh TOTP code and is flagged in the audit log [A-20, Open OD-14].
- AC-FR-RET-001-3: COD refunds use `manual_transfer`. The customer's bank or wallet details are stored encrypted; the full value is returned only by the audited staff reveal `revealRefundRecipient` of [07 §5.5](07-security-threat-model-and-permissions.md#55-encryption) (proposed) [Open OD-49]. `markRefundSucceeded` requires the transfer reference.
- AC-FR-RET-001-4: When the refund succeeds, the ledger receives `refund` and `commission_reversal` entries (FR-LED-002), and the customer is emailed and sees the refund on the order page.

#### FR-RET-002 Self-serve return requests

R2 · **Should** · J-20

- AC-FR-RET-002-1: From the order page, a customer can request a return for delivered items within the return window, choosing items, quantities and a reason. The request enters the same `requested` state and queue as a support-created one.

#### FR-RET-003 Gateway refunds with retry and unknown-outcome handling

R1.1 · **Must** · J-14 · `retryRefund` · T-PAY-008, T-RET-004

- AC-FR-RET-003-1: For a provider with a refund API (`gateway_api`, for example Khalti), the refund call carries a provider idempotency key. A timeout leaves the refund `processing`; `refunds.verify` looks it up at 1, 5, 15 and 60 minutes, then hourly, and after 5 inconclusive lookups it moves to `needs_review` ([05 §6.7](05-order-payment-and-inventory-lifecycles.md#67-refund), [§8.8](05-order-payment-and-inventory-lifecycles.md#88-refund-failure-and-retry-including-esewa-without-a-refund-api), [§9.4](05-order-payment-and-inventory-lifecycles.md#94-reconciliation-schedule)).
- AC-FR-RET-003-2: If the request times out after the provider processed it, the refund ends `succeeded` after the lookup, and no second refund is sent (T-PAY-008).
- AC-FR-RET-003-3: For a provider without a refund API (`gateway_manual`, for example eSewa), staff refund in the merchant portal and record the provider reference. Reconciliation then confirms it.
- AC-FR-RET-003-4: A failed refund can be retried up to 3 times [Assumption], then cancelled and replaced by a `manual_transfer`.

#### FR-RET-004 Disputes workflow

R2 · **Could** · J-19

- AC-FR-RET-004-1: A shop can contest a refund or return decision within 7 days with evidence. A `platform_admin` decides, and any money consequence is posted as a ledger adjustment with the case number.

#### FR-RET-005 Support notes on orders

R1 · **Must** · J-19 · `addOrderNote` · T-ADM area

- AC-FR-RET-005-1: Staff add internal notes to an order or shop order. Notes are append-only, record author and time, and are never shown to customers or shops.

#### FR-RET-006 Support-mediated returns

R1 · **Must** · J-20 · `createReturnRequest`, `approveReturnRequest`, `rejectReturnRequest`, `recordReturnReceived`, `adminRecordReturnReceived` · T-RET area

CPA 2075 s14 gives a 7-day return right, and E-Commerce Act s10 requires non-conforming goods to be taken back [Verify-external VX-04, VX-02]. Customers therefore need a return path at launch, even though self-service comes in R2.

- AC-FR-RET-006-1: Staff with `platform.returns.manage` create a return for delivered items until the shipment's stored `return_window_ends_at` (set at delivery as `delivered_at` + `return_window_days`, default 7 [A-05, Open OD-06]; [05 §6.6](05-order-payment-and-inventory-lifecycles.md#66-returnrequest-r1-support-created-r2-self-serve)), or later with an admin override and a written reason when the goods do not conform to the listing (E-Commerce Act s10), with a reason (`not_as_described`, `damaged`, `wrong_item`, `size_issue`, `changed_mind`, `other`). The quantity of each item cannot exceed its kept units minus units already returned, units in open returns and units on the shop order's `goodwill` or `other` refunds that are not `cancelled` ([05 §6.6](05-order-payment-and-inventory-lifecycles.md#66-returnrequest-r1-support-created-r2-self-serve)), so no unit is refunded twice.
- AC-FR-RET-006-2: Approving (`requested` → `approved`) sets `refund_due_at` = approval time + 7 days and notifies the customer and the shop with return instructions. Rejecting (`requested` → `rejected`) needs a reason that the customer sees, with the grievance route.
- AC-FR-RET-006-3: The return moves to `in_transit` when the item is handed over, and to `received` when the shop (`recordReturnReceived`) or staff (`adminRecordReturnReceived`) record receipt. After inspection, staff move it to `closed`, or to `rejected_after_inspection` with a case note (used, damaged by the customer, or the wrong item returned). State machine: [05 §6.6](05-order-payment-and-inventory-lifecycles.md#66-returnrequest-r1-support-created-r2-self-serve).
- AC-FR-RET-006-4: Closing the return creates a refund in `requested` for the returned items (including tax, since prices are tax-inclusive), all in one transaction. Shipping is included for `not_as_described`, `damaged` and `wrong_item` [Assumption; Open OD-07]. Units marked resaleable at inspection are restocked with a `return_restock` movement; others are not restocked and the condition is noted per item.
- AC-FR-RET-006-5: No restocking fee or other deduction is taken from the refund (CPA s14(2) [Verify-external VX-04]).

#### FR-RET-007 Refund SLA monitoring

R1 · **Must** · J-14, J-20 · T-RET area, T-OPS area

- AC-FR-RET-007-1: A refund linked to a return is due at the return's `refund_due_at` (approval time + 7 days). Any other refund is due 7 days after the refund is created (`refunds.due_at`). Directive 2082 s9(3) says the refund "must be made within 7 days" but does not state when the 7 days start. The approval start is the conservative reading used by [05 §11](05-order-payment-and-inventory-lifecycles.md#11-legal-overlays) and [04a](04a-data-dictionary-tables.md) [Assumption on the start point; Verify-external VX-02].
- AC-FR-RET-007-2: The admin refunds queue sorts by due date, highlights refunds with 2 days or less left, and raises an alert for each overdue refund.
- AC-FR-RET-007-3: The share of refunds completed on time is reported monthly (section 10).

### 7.13 Ledger, commission and payouts (FR-LED)

Posting rules are owned by [05](05-order-payment-and-inventory-lifecycles.md).

#### FR-LED-001 Commission snapshot per item

R1 · **Must** · J-15 · `placeOrder` · T-SEC-003, T-LED area

- AC-FR-LED-001-1: At placement each order item stores `commission_rate_bp` (shop override, else platform default) and `commission_minor` = line total × rate / 10,000, rounded half-up, on the basis in A-04.
- AC-FR-LED-001-2: Changing a rate later never changes existing order items.

#### FR-LED-002 Ledger postings

R1 · **Must** · J-13, J-15 · T-LED area, T-PAY-005

- AC-FR-LED-002-1: A COD shop order recorded as delivered and collected produces `sale`, `shipping_income`, `commission` and `cod_cash_held` entries exactly once, even if the event is processed twice (unique `dedupe_key`). Their sum equals minus the commission.
- AC-FR-LED-002-2: The entries of one delivery posting share one `available_at`. If their net is positive (the platform owes the vendor, typical for gateway orders), it is `delivered_at` + `ledger_hold_days` (default 7 [A-06, Open OD-06], never below `return_window_days`). If the net is zero or negative (COD, where the vendor owes commission), the entries are available at once. Refund, remittance, payout and adjustment entries are available at once ([05 §7.2](05-order-payment-and-inventory-lifecycles.md#72-entry-types-and-posting-rules)).
- AC-FR-LED-002-3: Ledger rows cannot be updated or deleted, by application or database role. Corrections are new entries.

#### FR-LED-003 Vendor balance and statement

R1 · **Must** · J-15 · `getShopBalance`, `listShopLedgerEntries` · T-SEC-001, T-LED area

- AC-FR-LED-003-1: Members with `shop.finance.view` see the total balance and the available balance. A negative balance reads "You owe DripNepal Rs X".
- AC-FR-LED-003-2: The statement lists entries by date range with the order or remittance they relate to, and prints as a monthly statement [Assumption].
- AC-FR-LED-003-3: The seller's balance equals the admin view of the same shop to the paisa.

#### FR-LED-004 Vendor remittances (R1) and manual payouts with approval (R1.1)

R1.1 · **Must** (R1: remittance recording is **Must**) · J-15 · `recordVendorRemittance`, `createPayout`, `approvePayout`, `markPayoutPaid`, `markPayoutFailed`, `listShopPayouts` · T-LED area

- AC-FR-LED-004-1 (R1): Staff with `platform.ledger.adjust` record a vendor remittance (amount > 0, method, reference, date received). This adds a `vendor_remittance` entry and emails the owner a receipt.
- AC-FR-LED-004-2 (R1.1): Staff create a payout draft for at most the shop's available balance, and only if the shop has a verified payout account. A second person (or TOTP in single-operator mode) approves it.
- AC-FR-LED-004-3 (R1.1): `markPayoutPaid` needs the bank reference. `markPayoutFailed` reverses the payout entry with `payout_reversal`, and a new payout must be created.
- AC-FR-LED-004-4 (R1.1): Advance tax withholding on payouts is posted as `tax_withholding` once [Open OD-27] defines the base and timing. No payout is released before OD-27 is decided.

#### FR-LED-005 Adjustments by reversal entries, with a reason

R1 · **Must** · J-15 · `createLedgerAdjustment` · T-LED area

- AC-FR-LED-005-1: Staff with `platform.ledger.adjust` post a signed `adjustment` with a reason of at least 20 characters, optionally reversing a named entry. It is audited, and existing entries are never edited.

#### FR-LED-006 Category commission rates

R2 · **Could** · J-15

- AC-FR-LED-006-1: A rate can be set per category. The precedence is shop override, then category, then platform default, and the resolved rate is snapshotted per item.

#### FR-LED-007 Automated payouts

R3 · **Could** · J-15

- AC-FR-LED-007-1: Approved payouts are sent through a bank or PSP API with an idempotency key, and the result is reconciled automatically. Manual approval stays in place above a set amount.

### 7.14 Notifications (FR-NOT)

#### FR-NOT-001 Account emails

R1 · **Must** · J-04, J-08, J-09, J-17, J-18 · T-NOT area

- AC-FR-NOT-001-1: Templates exist for: verify email, account already exists, password reset, password changed, sessions revoked, two-step verification turned on (staff, [07 §3.9](07-security-threat-model-and-permissions.md#39-mfa-totp-for-platform-staff)), account suspended or reinstated, deletion request received, staff invitation, shop application received, approved or rejected, payout account changed.
- AC-FR-NOT-001-2: Emails are sent by a job after the transaction commits, once per event and recipient (`dedupe_key`), with the retries of [03 §9](03-system-architecture.md#9-asynchronous-work) (8 for `notifications.send_email`) [Assumption]. 95% are handed to the provider within 2 minutes.
- AC-FR-NOT-001-3: Each email has a plain-text part and works with images blocked. Logs hold neither the address nor a hash of it ([09 §7.2](09-code-structure-and-engineering-standards.md#72-redaction-paths)); the delivery record keeps only a keyed hash of the address (`notification_deliveries.to_address_hash`, [04a §14.3](04a-data-dictionary-tables.md#143-notification_deliveries)).

#### FR-NOT-002 Order event emails to customers and shops

R1 · **Must** · J-05, J-07, J-12, J-13, J-14, J-19, J-20 · T-NOT area

- AC-FR-NOT-002-1: The customer is emailed on: order placed (one email, grouped by shop), accepted, fully or partly rejected, shipped (with tracking), delivered, COD payment `collected` (a receipt with the order number, items, amount paid and shop), delivery failed, cancelled (with reason), return approved or rejected, refund succeeded, and support case opened or replied to.
- AC-FR-NOT-002-2: The shop owner and shop contact address are emailed on: new order, customer cancellation, a courier booking refused for good and a returned parcel that is back ([05 §6.3](05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment)), SLA reminder, return approved, and refund affecting the shop.
- AC-FR-NOT-002-3: No email is sent for a transaction that rolls back, and no event produces two emails to the same recipient.

Since R1-S part 5b the customer's order-placed email links the order's tracking page: for a guest, a signed link that opens it in any browser for 90 days [Assumption A-68]; for an account, since part 5c, the account's order page `/account/orders/{orderNumber}`, which asks a signed-out customer to sign in ([07 §4.6](07-security-threat-model-and-permissions.md#46-resource-ownership-rules-customers)). The order-placed emails of AC-FR-NOT-002-1 and the new-order email of AC-FR-NOT-002-2 are built in R1-S part 4f-iii: a guest order's customer email goes to the email given, and none is sent when the guest gave none (AC-FR-CHK-001-6); a shop whose owner's email is its contact address gets one new-order email; the new-order email carries no customer contact data ([07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data)). Since R1-S part 6b-i the customer's "accepted" and "fully or partly rejected" emails are built, one for each shop order, to the address the order keeps (a guest who gave none gets none); both link the order's page as the order-placed email does, and the rejected email gives the reason as a sentence and never the vendor's note ([05 note 49](05-order-payment-and-inventory-lifecycles.md#consistency-notes-for-editor)). Since R1-S part 6d-iii the customer is also emailed, for each shop order, when the parcel is shipped (with the courier and tracking), its tracking is corrected, it is delivered (with the last day to ask for a return), a delivery attempt fails (with the reason), it goes out again, it is sent back, the shop order is cancelled by the return to origin, and the cash is collected (a receipt with the order number, the lines, the amount paid and the shop); a parcel booked with Nepal Can Move sends the same emails from the courier's updates (shipped, delivered, failed, sent back). A failed attempt or another attempt each has its own email. Since part 6e-ii the shop owner and contact address are reminded by email 24 hours after a delivery whose cash is not recorded, or after cash recorded for a parcel the shop has not marked delivered (AC-FR-PAY-001-3; [05 §8.9](05-order-payment-and-inventory-lifecycles.md#89-cod-refusal-and-collection-reconciliation)). The other events follow with the parts that build them. Since 2026-12-24 an order-placed or new-order email that has not left yet when the order ends is not sent: the email of the cancellation or rejection says what holds ([05 §8.14](05-order-payment-and-inventory-lifecycles.md#814-email-outage)).

#### FR-NOT-003 Seller new-order indicator by polling

R1 · **Should** · J-12 · `listShopOrders` · T-NOT area

- AC-FR-NOT-003-1: While a seller dashboard tab is visible, it polls every 60 seconds and shows the number of orders awaiting acceptance. It stops polling while the tab is hidden.

#### FR-NOT-004 SMS

R1-S before its public launch (AC 1 to 4, 6 and 7), R2 (AC 5) · **Should** · J-05, J-07, J-12, J-13 · T-NOT-010 to T-NOT-012

- AC-FR-NOT-004-1: While order texts are on (`order_sms_enabled`, proposed), a text goes to the phone number of an order's delivery address when the order is placed, when a parcel is shipped and when a delivery failed. Everybody gets them: a guest who gave no email, and also a customer who gets the email. An order gets one "order placed" text, however many shops it has, and each of its parcels has its own texts (AC 6 and 7). No other step sends a text.
- AC-FR-NOT-004-2: The "order placed" text says that DripNepal got the order, and gives its number, the amount to pay in cash on delivery and the address of the tracking page `/track/{orderNumber}`. The address is plain: never a signed link, a token or a short link. Nothing that a person typed is in the text, and it is short enough to be charged as one text:

  > DripNepal: we got your order DN-4K7Q2M9. Pay Rs 3,600 in cash on delivery. Track it: https://\<domain\>/track/DN-4K7Q2M9

- AC-FR-NOT-004-3: A text is never sent twice. One that may have gone out is not sent again, and one that could not be sent within 2 hours of the order, or of the time we recorded the parcel's step, is dropped [Assumption A-80]. No order, page or email waits for a text or fails with it ([05 §8.14](05-order-payment-and-inventory-lifecycles.md#814-email-outage)).
- AC-FR-NOT-004-4: An "order placed" text is not sent to a phone number that has had 3 texts in 24 hours, and a parcel's text not to one that has had 5; both count the texts of all kinds [Assumption A-79]. All numbers together get at most `order_sms_per_day` (proposed), 300 by default [Assumption A-81]. The 24 hours run from the time a text is made, which is at most 2 hours before it goes out.
- AC-FR-NOT-004-5: (R2) A second provider takes over when the first fails, and delivery reports are stored. Marketing SMS needs consent (FR-IAM-013); until it is built, only texts about the customer's own order are sent.
- AC-FR-NOT-004-6: The "shipped" text goes out when a parcel leaves: the shop records it as shipped, or the courier reports the pickup. A parcel gets one, however often a pickup is reported, and a corrected tracking number sends none. It gives the order number, the cash still due for that parcel and the address of the tracking page. When no cash is due, the sentence about cash is left out. It says "your parcel" and not "your order", because an order of two shops has two parcels:

  > DripNepal: your parcel is on its way (order DN-4K7Q2M9). Keep Rs 3,600 ready in cash. Track it: https://\<domain\>/track/DN-4K7Q2M9

- AC-FR-NOT-004-7: The "delivery failed" text goes out for each failed attempt that is recorded as one, but for the last one allowed (below). Today the shop records them, for a parcel it ships itself. Nepal Can Move reports none, so its parcels have no such text ([05 §6.3](05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment) "Two steps from one return reading"). The shop or support arranges another try, as the email says, so the text sends the customer to the tracking page, which must show how to reach them ([11 §10.20](11-deployment-and-operations.md#1020-order-texts-by-sms)). After the last attempt allowed [Assumption A-47] there is no other try to arrange, and no text; the email goes. The text:

  > DripNepal: the courier could not deliver your parcel (order DN-4K7Q2M9). To arrange another try, open https://\<domain\>/track/DN-4K7Q2M9

  Like the first text, these two hold nothing that a person typed, so neither names the courier, the tracking number or the shop, and each is short enough to be charged as one text. A text that the parcel has overtaken is dropped ([05 §8.14](05-order-payment-and-inventory-lifecycles.md#814-email-outage) "Texts"): the "shipped" text of a parcel that is delivered, or the "delivery failed" text of one that goes back to the shop.

Edited 2026-12-01 ([risks §2.3](risks-and-open-decisions.md#23-decision-log), OD-69): order SMS moves ahead of R2, to before the R1-S public launch, because a guest may give no email while every order has a mobile number.

Edited 2026-12-23 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)): the product owner decided which messages go out and to whom. The provider is Nest SMS. The "order placed" text is built with order SMS part 1; part 2 lets the text's link open the tracking page's form with the number filled in, and part 3 brings the texts of a shipped parcel and a failed delivery. All three were built that day ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)). Texts stay off until the provider's account is live and the other conditions of [11 §10.20](11-deployment-and-operations.md#1020-order-texts-by-sms) are met.

#### FR-NOT-005 Notification preferences

R2 · **Could** · J-07

- AC-FR-NOT-005-1: Users can turn off non-essential notification types per channel. Security and legally required messages cannot be turned off.

### 7.15 Reviews, wishlist and promotions (FR-REV, FR-WISH, FR-PROMO)

#### FR-REV-001 Verified-purchase reviews with moderation

R2 · **Should** · J-02

- AC-FR-REV-001-1: Only a customer with a delivered order item can review it, once per item, and only while not every delivered unit of it has been returned (`returned_quantity` below `quantity − rejected_quantity − cancelled_quantity`) [Assumption: otherwise buying, reviewing and returning would make a fake review free; [07 TM-21](07-security-threat-model-and-permissions.md#tm-21-review-abuse-and-fake-reviews-r2)]. Shop owners and members cannot review their own shop's products, and every review is moderated before it appears (E-Commerce Act s16(f) prohibits fake reviews [Verify-external VX-02]).

#### FR-WISH-001 Wishlist

R2 · **Could** · J-01, J-02

- AC-FR-WISH-001-1: A signed-in customer can save up to 200 products and sees each one's current price and availability.

#### FR-PROMO-001 Compare-at price display with validation

R1 · **Should** · J-02 · `replaceProductVariants` · T-CAT area

- AC-FR-PROMO-001-1: A compare-at price is shown struck through only if it is greater than the price. The discount percentage is rounded down.
- AC-FR-PROMO-001-2: The seller agreement requires that a compare-at price is a genuine earlier selling price. Moderators can remove a compare-at price, and that removal is audited (CPA s16(2) on misleading prices [Verify-external VX-04]).

#### FR-PROMO-002 Platform coupons

R2 · **Could** · J-05

- AC-FR-PROMO-002-1: A platform-funded coupon has a code, validity dates, a minimum order value and a usage cap. The discount is allocated to lines by largest remainder, and the platform funds it in the ledger, so vendor income is unchanged.

#### FR-PROMO-003 Shop coupons

R3 · **Could** · J-05

- AC-FR-PROMO-003-1: A shop-funded coupon applies only to that shop's lines and reduces the commission base.

### 7.16 Administration (FR-ADM)

#### FR-ADM-001 Admin queues and overview

R1 · **Must** · J-16 · several admin list operations · T-ADM area

- AC-FR-ADM-001-1: `/admin` shows counts with links for: shop applications waiting, moderation queue, shop orders past their acceptance SLA, refunds due within 2 days or overdue, support cases due within 3 days or overdue, payments in `needs_review` (R1.1), dead-letter jobs, stock drift alerts, and shops with a negative balance older than 30 days.
- AC-FR-ADM-001-2: Each count matches its list page exactly and loads within the NFR-PERF-003 read target.

#### FR-ADM-002 User suspension (admin side)

R1 · **Must** · J-17 · `listUsers`, `getUser`, `suspendUser`, `reinstateUser` · T-SEC-010

- AC-FR-ADM-002-1: Staff with `platform.users.view` search users by exact email or name. The user page shows status, owned shops, memberships and order count. Phone numbers and addresses are masked on this page. Which roles may unmask them is set by the permission matrix in [07](07-security-threat-model-and-permissions.md); unmasking is the audited reveal `revealUserContact` (proposed; [07 §4.5](07-security-threat-model-and-permissions.md#45-operation--permission-condensed), [§5.5](07-security-threat-model-and-permissions.md#55-encryption)).
- AC-FR-ADM-002-2: Suspension behaves as FR-IAM-006.

#### FR-ADM-003 Audit log and viewer

R1 · **Must** · J-16, J-17 · `listAuditLogs` · T-ADM area

- AC-FR-ADM-003-1: Every privileged action (the admin API, seller membership and finance changes, auth events, settings changes) writes one `audit_logs` row with actor, role, action, subject, shop, request ID, hashed IP, redacted before and after values, and reason.
- AC-FR-ADM-003-2: Audit rows cannot be updated or deleted by the application's database role.
- AC-FR-ADM-003-3: Staff with `platform.audit.view` filter by actor, action, subject, shop and date range, with cursor pagination.

#### FR-ADM-004 Platform staff roles

R1 · **Must** · J-16 · `listPlatformStaff`, `setPlatformStaffRole`, `revokePlatformStaff` · T-ADM area

- AC-FR-ADM-004-1: Only `platform_admin` grants or revokes the four fixed roles. Changes take effect on the staff member's next request.
- AC-FR-ADM-004-2: The last active `platform_admin` cannot be revoked (409).

#### FR-ADM-005 Safe production bootstrap

R1 · **Must** · — (operations) · T-OPS area · Fixes RF-05

- AC-FR-ADM-005-1: `node ace platform:create-admin --email <email>` creates the first admin without any password in shell history, and requires TOTP enrolment at first login.
- AC-FR-ADM-005-2: Development seeders refuse to run when `NODE_ENV=production`. Reference seeders are idempotent and create no users.

#### FR-ADM-006 Reference data admin UI

R2 · **Should** · J-16

- AC-FR-ADM-006-1: Staff with `platform.catalog.manage` create and edit categories, attributes, values and brands in the UI. Values in use cannot be deleted, only deactivated.

#### FR-ADM-007 Basic reports: GMV and orders

R1 · **Should** · J-16 · T-ADM area

- AC-FR-ADM-007-1: A report shows, per day, week and month (Asia/Kathmandu) and per shop: orders placed, GMV (grand totals of placed orders, excluding fully cancelled or rejected ones), average order value, COD collection rate and return rate.
- AC-FR-ADM-007-2: Finance can export orders, refunds, remittances and support cases as CSV for a date range, to answer an inspection under Directive 2082 s11 [Verify-external VX-02]. The operations and permissions that serve the report and the export are [Open OD-45].

#### FR-ADM-008 No impersonation (non-goal, enforced as a constraint)

R1 · **Must** (constraint) · — · T-ADM area

- AC-FR-ADM-008-1: No route, command or UI lets staff sign in as, or act as, another user. A route-inventory test fails the build if an operation with "impersonat" in its name or path appears.

#### FR-ADM-009 Grievance and support case register

R1 · **Must** · J-19 · `openSupportCase`, `listMySupportCases`, `getMySupportCase`, `replyToMySupportCase`, `listShopSupportCases`, `replyToShopSupportCase`, `listSupportCases`, `adminGetSupportCase`, `updateSupportCase`, `addSupportCaseMessage` · T-ADM area

E-Commerce Act s33 requires complaints to be registered, acknowledged immediately, decided within 15 days and answered in writing, through an online mechanism [Verify-external VX-02].

- AC-FR-ADM-009-1: A signed-in customer opens a case from the order page or `/account` with a category and description. The case number is shown at once, and an acknowledgement email is sent (95% within 2 minutes). Staff can open a case for an account holder who contacted them by phone or email; the operation and permission for that are [Open OD-45], and until it is decided staff do not open cases ([risks §5](risks-and-open-decisions.md#5-decisions-that-block-implementation-by-milestone), M6). In R1, complaints from people without an account (for example a brand owner, or a visitor who writes to the grievance officer) are handled by the grievance officer by email outside the system [Assumption: needs a legal check].
- AC-FR-ADM-009-2: `due_at` = creation time + 15 days. The queue sorts by due date, warns at 3 days left, and alerts on overdue cases.
- AC-FR-ADM-009-3: Resolving requires a written `resolution_summary` that the customer sees. If the complaint cannot be resolved, the summary gives the reasons and names the escalation route (DoCSCP).
- AC-FR-ADM-009-4: Messages have a visibility of customer, shop or internal. Shop members see only shop-visible messages for their own shop's cases.
- AC-FR-ADM-009-5: A public page `/grievance` shows the grievance officer's name, email, phone and postal address, and how to escalate.

#### FR-ADM-010 Checkout kill switch and maintenance banner

R1 · **Must** · — (incident) · `updatePlatformSetting` · T-OPS-021

Directive 2082 s8(2) requires the platform to stop transactions after unauthorised access or a data leak, resume only after recovery, and inform the public [Verify-external VX-02].

- AC-FR-ADM-010-1: A `platform_admin` with a fresh MFA verification sets `checkout_enabled = false`. Within 60 seconds, checkout operations are refused (FR-CHK-001) and every storefront page shows a banner with admin-supplied text.
- AC-FR-ADM-010-2: While the switch is off, payouts (R1.1) are also blocked [Assumption]: `approvePayout`, `markPayoutPaid` and the payout-account reveal `revealPayoutAccount` (proposed) answer 503 `PROVIDER_UNAVAILABLE`, and finance makes no payout transfer; `markPayoutFailed` and `cancelPayout` (proposed) stay available ([07 §6.3](07-security-threat-model-and-permissions.md#63-first-hour-checklist-sev-1) step 2, [§6.4](07-security-threat-model-and-permissions.md#64-the-kill-switch-and-directive-2082-s82)). Whether refunds stop too is a counsel question under VX-02. Browsing and shops' processing of existing orders continue unless the incident runbook says otherwise.
- AC-FR-ADM-010-3: Each change is audited with a reason. The switch has been tested in a rehearsal before launch (gate G10).

#### FR-ADM-011 Platform legal disclosures page

R1 · **Must** · — · `listPlatformSettings`, `updatePlatformSetting` · T-UI-033

E-Commerce Act s4(2) lists the platform identity details to display, and s4(3) requires changes within 48 hours [Verify-external VX-02].

- AC-FR-ADM-011-1: A page linked from every storefront footer shows: platform name; business name, address, registering authority and registration number; registered and head office; any special licence; that DripNepal is an intermediary platform; PAN/VAT number; contact details; grievance officer details; and the DoCSCP listing number.
- AC-FR-ADM-011-2: Values come from `platform_settings`, edited by `platform_admin`. Each change is audited with a timestamp, so a 48-hour update can be evidenced.

---

## 8. Non-functional requirements

Every target in this section is an [Assumption] (A-25, and others as marked) unless it carries a [Verified-doc] source. Each is reversible, is owned by the lead developer, and is revisited after the first month of production metrics (section 10). Targets are sized for the launch load of 50 shops and 1–2k orders per month and tested at 10× that load [A-02]: 20,000 orders per month, 100 orders in the peak hour, bursts of 10 `placeOrder` per minute, and about 20 storefront requests per second. Where a row claims a protection, it names the mechanism, the cost we accept, and the test. Controls are designed in [07](07-security-threat-model-and-permissions.md) and [11](11-deployment-and-operations.md). Tests are defined in [10](10-testing-and-quality-gates.md).

### 8.1 Security (NFR-SEC)

| ID          | Requirement                                                                                                                                                                                                                                 | Mechanism and accepted cost                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Verified by                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| NFR-SEC-001 | **Tenant isolation.** A shop member can never read or change another shop's products, orders, inventory, members, returns, cases or ledger.                                                                                                 | Every seller request resolves `{shopSlug}` on the server, checks ownership or active membership, then the permission, then the shop status. Every query is filtered by the resolved `shop_id`. Composite `(id, shop_id)` foreign keys stop cross-shop links in the database. Resources of other shops return 404. Cost: one extra lookup per request.                                                                                                                                                                                        | T-SEC-001 (every seller endpoint), T-ARCH-001                                                        |
| NFR-SEC-002 | **Customer isolation.** A customer can never read or act on another customer's orders, addresses or support cases.                                                                                                                          | The owner filter (`customer_user_id = current user`) is part of the query, not a check after loading. Others' resources return 404.                                                                                                                                                                                                                                                                                                                                                                                                          | T-SEC-002 (orders), T-SEC-006 (addresses, support cases, cart lines, checkout `address_id`)          |
| NFR-SEC-003 | **Server-authoritative values.** Prices, totals, commission, shop IDs, statuses and roles never come from the client.                                                                                                                       | Validators accept only allowlisted fields. Transformers emit only allowlisted fields. Totals are recomputed at commit time, and refund limits are backed by DB CHECKs.                                                                                                                                                                                                                                                                                                                                                                       | T-SEC-003, T-SEC-004                                                                                 |
| NFR-SEC-004 | **Revocable sessions.** Suspension, password change and "sign out everywhere" take effect on the next request.                                                                                                                              | Database session store. Cookie `httpOnly; Secure; SameSite=Lax`. The session ID is regenerated at login, after the MFA challenge, at a password change and on privilege gained in the user's own request; privilege changes by staff rotate the stamp ([07 §3.1](07-security-threat-model-and-permissions.md#31-guard-store-and-cookie)). `security_stamp` is compared on every request. Lifetimes per A-23 (customer idle 7 d and absolute 30 d; seller 12 h idle; admin 2 h idle with MFA every 12 h). Cost: one indexed read per request. | T-SEC-010                                                                                            |
| NFR-SEC-005 | **Authentication abuse resistance.**                                                                                                                                                                                                        | scrypt password hashing. Passwords of 10–128 characters with no composition rules [A-22]. Rate limits on login, signup, reset and verification [A-24]. Identical responses for known and unknown emails. Cost: users locked out briefly after repeated mistakes.                                                                                                                                                                                                                                                                             | T-IAM area, T-SEC area                                                                               |
| NFR-SEC-006 | **Privileged access.**                                                                                                                                                                                                                      | TOTP for all platform staff, re-verified every 12 h. Four least-privilege roles. Maker-checker for refunds and payouts [A-20]. Admin API only for MFA-verified sessions.                                                                                                                                                                                                                                                                                                                                                                     | T-SEC area, T-ADM area                                                                               |
| NFR-SEC-007 | **Browser protections.**                                                                                                                                                                                                                    | CSRF token on every unsafe method (webhooks exempt by exact route). Content-Security-Policy with per-request nonces, report-only from M0 and enforced from M7 (RF-34). HSTS. `frame-ancestors 'none'`. Only relative return URLs are accepted (RF-37). Cost: inline scripts must carry the nonce.                                                                                                                                                                                                                                            | T-SEC area (header and CSRF tests), CSP violation reports reviewed weekly                            |
| NFR-SEC-008 | **Encryption of sensitive personal fields.** Phone numbers, address lines, payout account numbers, refund recipient details and TOTP secrets are stored encrypted by the application (Directive 2082 s8(1) [Verify-external VX-02, VX-03]). | AES-256-GCM with a key from the host secret store. HMAC blind index where lookup is needed (for example `phone_hash`). Last-4 columns for display. Cost: these fields cannot be searched by substring or sorted in SQL, and key rotation needs a re-encryption job.                                                                                                                                                                                                                                                                          | T-IAM-103: a test reads raw columns and asserts no plaintext mobile number (`9[678]\d{8}`) is stored |
| NFR-SEC-009 | **Upload safety.**                                                                                                                                                                                                                          | Presigned direct upload to a private bucket. The worker checks magic bytes and the 40-megapixel limit, strips metadata, and writes derivatives with a patched image library (sharp ≥ 0.35.4). SVG and HEIC are rejected [A-31]. Cost: iPhone HEIC photos must be converted by the vendor.                                                                                                                                                                                                                                                    | T-MED area with oversized, polyglot and mislabelled fixtures                                         |
| NFR-SEC-010 | **Secrets, logs and dependencies.**                                                                                                                                                                                                         | No secrets in the repository (secret scanning in CI). Log redaction of passwords, tokens, cookies, phone numbers, emails, addresses and account numbers. Dependency audit in CI blocks known high-severity advisories [Assumption].                                                                                                                                                                                                                                                                                                          | CI gates ([10](10-testing-and-quality-gates.md)), log-redaction unit test                            |

### 8.2 Performance (NFR-PERF)

| ID           | Requirement                                                        | Target                                                                                                                                                | Verified by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-PERF-001 | Storefront loading and responsiveness on a mid-range Android phone | LCP p75 ≤ 2.5 s, INP p75 ≤ 200 ms, CLS ≤ 0.1, on home, listing, product and cart pages, as p75 figures of real phones on mobile networks [A-25]       | The targets are p75 figures of real phones. Before launch, Lighthouse CI on each PR (throttled), report only and not a merge gate, because shared CI runners make timings noisy, is a regression guard with its own lab budget: LCP ≤ 4.5 s and CLS ≤ 0.1 per page (product owner, 2026-12-10, note 62; [08 §10.1](08-ui-ux-and-design-system.md#101-budgets); T-PERF-003, [10 §3.7](10-testing-and-quality-gates.md#37-contract-accessibility-and-performance)). After launch, a weekly report: no document defines how real-user data is collected yet, and [07 §5.8](07-security-threat-model-and-permissions.md#58-analytics-and-third-party-processors) forbids third-party analytics, so until 08 and 10 define a first-party mechanism the weekly figure is a throttled Lighthouse run against production, read against the lab budget of [08 §10.1](08-ui-ux-and-design-system.md#101-budgets), plus the TTFB of the Nepal latency probe ([11 §12.3](11-deployment-and-operations.md#123-performance-targets)) [Assumption] |
| NFR-PERF-002 | JavaScript weight                                                  | Initial storefront JavaScript ≤ 250 KB gzip per route [A-25]. Dashboard routes ≤ 500 KB gzip [Assumption]. No devtools in production bundles (RF-30). | CI bundle-size check fails the build over budget                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| NFR-PERF-003 | Read latency                                                       | Server time p95 ≤ 300 ms for catalog, product, cart, order and dashboard reads at 20 requests/s [A-25, A-02]                                          | T-PERF-001 (k6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| NFR-PERF-004 | Order placement latency                                            | `placeOrder` p95 ≤ 800 ms at bursts of 10 per minute with contention on popular variants, with zero oversells                                         | T-PERF-001, T-INV-003                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| NFR-PERF-005 | Background work latency                                            | Job pickup p95 ≤ 5 s. Email handed to provider within 2 min for 95% of messages. Listing read model stale for at most 60 s at p95.                    | Job metrics (NFR-OBS-003), T-PERF area                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

### 8.3 Availability and recovery (NFR-AVAIL)

| ID            | Requirement                          | Target                                                                                                                                                                                                                                                                                                                                                                     | Verified by                                                                                                                                                           |
| ------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NFR-AVAIL-001 | Storefront and checkout availability | 99.5% per calendar month (about 3.6 h of downtime), including maintenance [A-25]. Measured by an external check every minute on `/health/live` and one listing page; `/health/ready` stays internal ([11 §7.1](11-deployment-and-operations.md#71-endpoints)).                                                                                                             | Monthly uptime report ([11](11-deployment-and-operations.md))                                                                                                         |
| NFR-AVAIL-002 | Data recovery                        | RPO ≤ 15 min, RTO ≤ 4 h [A-25]. The provisional managed PostgreSQL takes daily backups and offers 7 days of point-in-time recovery, and a restore creates a new cluster [Verified-doc: https://docs.digitalocean.com/products/databases/postgresql/how-to/restore-from-backups/, accessed 2026-09-25]. An independent daily copy is kept at another provider [Assumption]. | T-OPS-001 restore drill before launch and every quarter, plus a monthly dump-restore check ([11 §11.6](11-deployment-and-operations.md#116-restore-drills-t-ops-001)) |
| NFR-AVAIL-003 | Graceful degradation                 | An email provider outage never blocks order placement (jobs retry, then dead-letter). A gateway outage never blocks COD. The kill switch stops checkout without taking the site down.                                                                                                                                                                                      | T-NOT-001 (email outage), T-OPS-022 (gateway outage, R1.1), T-OPS-021 (kill switch)                                                                                   |

### 8.4 Accessibility (NFR-A11Y)

Target: WCAG 2.2 Level AA [Verified-doc: https://www.w3.org/TR/WCAG22/, accessed 2026-09-25]. The component-level checklist is in [08](08-ui-ux-and-design-system.md).

| ID           | Requirement                                                                                                                                           | Target                                                                                                                                                                                                                                                                                                                  | Verified by                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| NFR-A11Y-001 | Core flows conform to WCAG 2.2 AA: browse, product, cart, sign-up and sign-in, checkout, order tracking, support case, seller product and order pages | No serious or critical automated violations. A manual keyboard and screen-reader pass on each release                                                                                                                                                                                                                   | T-A11Y-001 (axe), manual checklist |
| NFR-A11Y-002 | Pointer and focus                                                                                                                                     | Targets at least 24×24 CSS px (SC 2.5.8). No action that needs dragging (SC 2.5.7). Focus never hidden by the sticky header or the mobile cart bar (SC 2.4.11). Visible focus everywhere. Fixes RF-28.                                                                                                                  | T-A11Y-001, T-UI-004, T-UI-032     |
| NFR-A11Y-003 | Forms and authentication                                                                                                                              | Every input labelled, with `autocomplete` tokens for name, email, phone and address (SC 1.3.5). Errors identified in text. A review step before placing an order (SC 3.3.4). Saved addresses reused, not re-typed (SC 3.3.7). Paste allowed and no puzzle CAPTCHA at sign-in (SC 3.3.8). `<html lang="en">` (SC 3.1.1). | T-UI-005, T-UI-032                 |

### 8.5 Internationalisation and locale (NFR-I18N)

| ID           | Requirement                                                                                                                                                                                                          | Target                                                                                                                                                                                                                                    | Verified by                                           |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| NFR-I18N-001 | Every UI string comes from message catalogs (`resources/lang/en`) from M0 [A-10]. Adding Nepali in R2 needs catalogs, not code changes.                                                                              | A lint rule rejects raw text in page and component JSX [Assumption]. A pseudo-locale renders every core page with 30% longer strings without clipping.                                                                                    | CI lint, T-UI area                                    |
| NFR-I18N-002 | Money is integer paisa end to end. One shared formatter shows NPR with lakh grouping, Latin digits and "Rs" [A-11; Verify-external VX-12]. Fixes RF-25.                                                              | Server and client render identical strings, with no hydration mismatch.                                                                                                                                                                   | Unit tests of the formatter, SSR/client snapshot test |
| NFR-I18N-003 | Time is stored in UTC and shown in Asia/Kathmandu (UTC+05:45). SLA deadlines (48 h acceptance, 15-day grievance, 7-day refund) are computed in Kathmandu time. Bikram Sambat display comes with the Nepali UI in R2. | No deadline is off by the 45-minute offset.                                                                                                                                                                                               | Unit tests at day boundaries                          |
| NFR-I18N-004 | Nepali text in product content works everywhere                                                                                                                                                                      | Devanagari titles and descriptions are stored, searched (FR-SRCH-002), rendered with a Devanagari-capable font, and appear in emails. Slugs stay ASCII, and a product with an all-Devanagari title is still reachable by its `public_id`. | T-UI area fixture with Devanagari content             |

### 8.6 Observability (NFR-OBS)

| ID          | Requirement                       | Target                                                                                                                                                                                                                                                                                                                                                    | Verified by                                                                     |
| ----------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| NFR-OBS-001 | Structured logs with a request ID | Every log line, audit row, problem response and outbound provider call carries the request ID. Sensitive fields are redacted (NFR-SEC-010).                                                                                                                                                                                                               | Log-redaction unit test, T-API-001 (problem bodies)                             |
| NFR-OBS-002 | Error monitoring                  | Unhandled errors from `web` and `worker` reach an error tracker within 1 minute, tagged with release and request ID. User identifiers are hashed. The provisional tool's free tier allows 5k errors per month as published on 2026-09-25 [Verified-doc: https://sentry.io/pricing/]. The tool choice belongs to [11](11-deployment-and-operations.md).    | Deliberate error in staging after each deploy                                   |
| NFR-OBS-003 | Operational and business alerts   | Alerts for: 5xx above 1% for 5 min, job dead-letter queue above 0, job pickup p95 above 5 s, email failures above 5% per hour, payments in `needs_review`, overdue refunds and support cases, acceptance SLA breaches, stock drift. Alerts go to the developers, with out-of-hours paging only for site down, checkout errors or suspected breach [A-30]. | T-OPS area: each alert fires in staging                                         |
| NFR-OBS-004 | Complete audit trail              | 100% of admin mutations, seller membership, payout-account and finance changes, auth events and settings changes write an audit row.                                                                                                                                                                                                                      | T-ADM area: a route-inventory test asserts an audit row for each mutating route |

### 8.7 Data (NFR-DATA)

| ID           | Requirement                                     | Target                                                                                                                                                                                                                                                                                                                                                                | Verified by                                                                          |
| ------------ | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| NFR-DATA-001 | Money integrity                                 | `bigint` paisa with a currency CHECK. Order total arithmetic enforced by CHECK. Refunded never exceeds captured or collected. Ledger append-only, and balances always derived by summing.                                                                                                                                                                             | T-SEC-004, T-LED area                                                                |
| NFR-DATA-002 | Referential integrity and tenancy in the schema | No `ON DELETE CASCADE` into orders, order items, payments, ledger or audit. Composite shop foreign keys. Every status column has a CHECK list. Fixes RF-06, RF-13, RF-23.                                                                                                                                                                                             | T-ARCH area schema tests                                                             |
| NFR-DATA-003 | Retention and minimisation                      | Orders, payments, refunds, ledger, invoice-related records and support cases are kept at least 6 years (VAT Rules 2053 r23(7); Directive 2082 s14 requires at least 5) [Verify-external VX-08]. Personal data not needed for those records is removed on anonymization (FR-IAM-009). The retention schedule is owned by [04](04-domain-model-and-data-dictionary.md). | Retention job tests                                                                  |
| NFR-DATA-004 | Backups                                         | Encrypted backups, the managed provider's point-in-time recovery, plus an independent daily copy (NFR-AVAIL-002)                                                                                                                                                                                                                                                      | T-OPS-001                                                                            |
| NFR-DATA-005 | Portability                                     | The system runs from one Docker image on vanilla PostgreSQL 18 (standard extensions only) and S3-compatible storage, so it can move to a DoIT-listed Nepal provider if VX-09 requires it ([ADR-0016](adr/0016-hosting-single-region-portable.md))                                                                                                                     | A quarterly from-scratch staging deploy using only the documented steps (T-OPS area) |

### 8.8 Network resilience (NFR-NET)

| ID          | Requirement                             | Target                                                                                                                                                                                                                                                                             | Verified by                                                        |
| ----------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| NFR-NET-001 | Usable on slow, lossy mobile data       | Server-rendered storefront pages show products and prices without JavaScript. Images below the fold lazy-load, and responsive WebP derivatives are served from the CDN. First-load transfer of a listing page ≤ 1 MB [Assumption] (the current home page loads about 5 MB, RF-30). | Lighthouse CI transfer budget (T-PERF-003, report only), T-UI area |
| NFR-NET-002 | Every retry is safe                     | Every operation that creates or moves orders, stock or money takes an `Idempotency-Key`. Clients reuse the key after a timeout. Disabling the button is a courtesy, not the protection.                                                                                            | T-CHK-004, T-API area                                              |
| NFR-NET-003 | Small payloads and recoverable failures | Inertia props for storefront pages ≤ 100 KB uncompressed [Assumption]. Filters use partial reloads. Forms keep the user's input after a failed submit. Timeouts show a retry action. The gateway return page (R1.1) recovers by polling.                                           | T-UI area, prop-size assertion in functional tests                 |

---

## 9. Regulatory and compliance requirements

### 9.1 How to read this section

This section turns the laws researched for DripNepal into requirement statements, REG-01 to REG-32. Each statement gives the instrument and section, the external check it depends on, the evidence we read, the FRs and NFRs that implement it, and the owner who must confirm it.

- **No compliance claim.** This section states what the product must do so that counsel and the accountant can confirm in writing whether it is enough. It does not say that DripNepal complies with any law. Every statement stays [Verify-external] until its owner closes the named VX item.
- **Translations.** Several sources are English translations, some official and some secondary copies. The Nepali text governs, and counsel reads it before sign-off.
- **Owners.** _Legal_ means counsel. _Accountant_ means DripNepal's appointed accountant. _Tech_ means the lead developer. The _product owner_ signs off business processes.
- **Abbreviations.** ECA: Electronic Commerce Act 2081 (Act No. 13 of 2081, assented 2081.12.03 / 16 March 2025, in force from the 31st day after assent). ECD: E-Commerce Directive 2082. CPA: Consumer Protection Act 2075. PA: Privacy Act 2075. ARA: Advertisement (Regulation) Act 2076. PSA: Payment and Settlement Act 2075. ITA: Income Tax Act 2058. EIP: IRD Electronic Invoice Procedure 2082. DCCS: Data Center and Cloud Service (Operation and Management) Directives 2081.
- **Why these block launch.** DoCSCP notice 06/083-84 says the ECA and ECD are in force and warns unlisted platforms of strict legal action. ECA s22 sets a fine of Rs 20,000 to Rs 100,000, imposed by an inspection officer, for operating without a platform or listing, for missing s6 listing details, and for breaching s14(a), (b) and (e) or s16(a)–(d). ECA s23 sets a fine of Rs 50,000 to Rs 500,000, or 6 months to 3 years' imprisonment, or both, for breaching s14(c), (d) and (f) or s16(e)–(g) [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf, accessed 2026-09-25].
- **Stable IDs.** REG-01 to REG-32 are requirement-statement IDs, not FR IDs. They are never renumbered. A statement that is withdrawn keeps its ID and is marked "withdrawn". Other documents cite them by ID: the threat model in [07](07-security-threat-model-and-permissions.md), the traceability matrix in [12](12-roadmap-and-backlog.md) and the legal question packs in [risks-and-open-decisions.md](risks-and-open-decisions.md).

### 9.2 Electronic Commerce Act 2081 and E-Commerce Directive 2082

#### REG-01 Operate as an intermediary, not a list-based seller

ECA s2(g), s14, s15 · [Verify-external VX-02] · Owner: legal · Implemented by: FR-ADM-011 (AC-1), section 5.4 non-goal "DripNepal-owned stock"

DripNepal must operate only as an intermediary business entity, meaning a platform through which sellers sell their goods to buyers. It must not sell its own stock. The s14 intermediary duties apply (REG-04 to REG-13). Selling its own listed goods would make it a "list-based" entity and add the s15 duties. The legal disclosures page states that DripNepal is an intermediary.

Conflict, 2026-11-23: the single-seller launch (section 5.5) has the product owner sell their own goods through their own shop. Whether this statement holds for it, and how, is [Open OD-63] (a separately registered selling entity keeps it; DripNepal selling its own stock withdraws or changes it). Counsel answers before R1-S goes live, and this statement and the disclosures page follow the answer.

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf; Nepali text, https://lawcommission.gov.np/content/13517/electricity-trade--e-workers--act--2081/; accessed 2026-09-25]

#### REG-02 Publish the platform's identity details and update them within 48 hours

ECA s4(2)–(4) · [Verify-external VX-02] · Owner: legal, product owner · Implemented by: FR-ADM-011, gate G3

Every storefront page must link to a page that shows at least the following:

- the platform name;
- the business name and address, and the registering authority and registration number;
- the registered office, the head office and any branches;
- any special licence;
- whether DripNepal is an intermediary or list-based entity;
- the VAT or PAN number;
- contact and customer-service details;
- the grievance officer or unit, with an address;
- the DoCSCP portal listing number.

These details must be complete, clear and easy to reach (s4(4)). Any change must appear within 48 hours (s4(3)). Each change is audited with a timestamp.

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf, accessed 2026-09-25]

#### REG-03 Be listed on the DoCSCP portal before taking orders, and keep the listing current

ECA s5; ECD s3(2)–(3), s4(3), s5, s7(2); DoCSCP notice 06/083-84 · [Verify-external VX-02] · Owner: product owner, legal · Implemented by: FR-ADM-011; gates G3, G4

Once the platform is set up, DripNepal must apply electronically for listing. It must not take orders until the listing number is issued. The Department issues the number within 7 days of a complete application.

The application must include:

- the firm registration certificate and proof that it is current;
- proof of e-invoice permission, if DripNepal issues electronic bills;
- proof of domain ownership;
- a published privacy policy and a published return policy;
- a system test report, if the Government has issued a cyber-security standard.

Changes to name, address, ownership, share structure, nature of business or outlets must be re-filed within 7 days (ECD s3(3); ECA s5(4)). Listing is free.

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf; ECD signed scan, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf; DoCSCP notice, https://doc.gov.np/content/470/urgent-notice-regarding-mandatory-listing-e-commerce-2083-05-01/; accessed 2026-09-25]

#### REG-04 Sign a seller agreement before any listing goes live

ECA s14(e), s16(a) · [Verify-external VX-02] · Owner: legal · Implemented by: FR-SHOP-013, FR-SHOP-002, FR-CAT-005; gate G5

Each shop must accept the current version of a written or electronic seller agreement before any of its products can be published. The acceptance record keeps the version, the user who accepted it and the time (`shop_agreements`). When a new version is issued, the shop must accept it before it can publish more products. The agreement also carries the COD commission remittance terms [Open OD-05] and the ban on charging extra at the door (REG-16).

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf, accessed 2026-09-25]

#### REG-05 Collect seller documents before a shop becomes active

ECA s16(b) · [Verify-external VX-02] · Owner: legal · Implemented by: FR-SHOP-001, FR-SHOP-013, FR-SHOP-014; [Open OD-16]

Before approval, a shop must provide:

- evidence of business registration and the related documents;
- its full name and address;
- its grievance mechanism;
- its return and refund details;
- its PAN or VAT details.

Documents are kept in private storage. Only the owner and staff who review shops can see them. OD-16 decides the exact list for individuals and for registered businesses.

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf, accessed 2026-09-25]

#### REG-06 Show the legally required details on every listing

ECA s6, s14(a), s16(c) · [Verify-external VX-02] · Owner: legal, product owner · Implemented by: FR-CAT-012, FR-CAT-005, FR-SRCH-004, FR-CART-003, FR-CHK-002

Each product page must show:

- the name, nature, design, trademark or brand, image, and weight or substance;
- the final selling price including tax, and any extra delivery charges;
- usage precautions;
- the delivery date or time estimate;
- the accepted payment methods;
- the warranty or guarantee, with its duration and conditions;
- the producer, and the country of origin for imported goods;
- the post-purchase conditions;
- whether the item can be returned, and if so the conditions and the period;
- whether the order can be cancelled before dispatch;
- the key contract terms, in language the general public understands;
- how to review, rate, complain and give feedback.

Sellers supply these details. The platform shows them accurately and refuses to publish a listing that is missing a required field. Manufacture and expiry dates (also in s6) are treated as not applicable to R1 fashion goods [Assumption; counsel to confirm].

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf, accessed 2026-09-25]

#### REG-07 Keep the order's terms, and give an invoice and receipt after payment

ECA s7, s8(1), s8(3); ECD s9(2) · [Verify-external VX-02, VX-05] · Owner: legal, accountant · Implemented by: FR-ORD-001, FR-ORD-007, FR-PAY-001, FR-FUL-002; [Open OD-26]

The terms that applied at checkout must be kept with the order and linked from the order page: delivery, cancellation, return, exchange, warranty and refund. Paying the delivery provider counts as paying the business (s8(1)), so a COD collection is a payment. Since 2026-12-24 `placeOrder` keeps the shop's return terms on the shop order and the product's warranty on each line ([04a §11.2](04a-data-dictionary-tables.md#112-shop_orders), [§11.3](04a-data-dictionary-tables.md#113-order_items)), beside the delivery estimate; the order page does not link them yet, and the version of the platform's own policy is added with the policy pages. An invoice (electronic or paper) and a payment receipt must be given immediately after payment, and a record kept (s8(3)). ECD s9(2) requires an electronic invoice for cash payments.

In R1, vendors issue their own bills [A-16]. If OD-26 decides that the platform must issue the receipt or invoice, FR-ORD-007 moves from R2 to R1.

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf; ECD, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf; accessed 2026-09-25]

#### REG-08 Deliver within the promised window, and allow cancellation and a refund when late

ECA s9(1), s14(f), s16(d), s16(g) · [Verify-external VX-02] · Owner: legal · Implemented by: FR-SHOP-004, FR-CAT-012, FR-ORD-001, FR-ORD-005, FR-RET-001

Every shop order must carry the delivery estimate shown at checkout, which comes from the shop's zone rates, and the customer sees it on the order page. The seller must deliver on time, except in force majeure (s16(d)). If delivery is late, the seller must accept cancellation or return and refund the customer (s16(g)). In R1, support staff cancel the late shop order, or create the return and refund, when the customer asks. We found no fixed statutory delivery period.

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf, accessed 2026-09-25]

#### REG-09 Take back nonconforming goods and refund within 7 days

ECA s10(1)–(4), s14(f); ECD s9(3) · [Verify-external VX-02] · Owner: legal, tech · Implemented by: FR-RET-006, FR-RET-007, FR-RET-001, FR-RET-003

If goods do not match their listing, the customer may return them unused and undamaged, and the business must accept them unconditionally. It must exchange the goods if the customer asks, or otherwise refund the amount paid including taxes. The refund must be made within 7 days (ECD s9(3)). The platform tracks a due date for each refund, alerts before and after that date, and reports the share completed on time (SM-13). When the 7 days start is an [Assumption] in FR-RET-007.

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf; ECD, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf; accessed 2026-09-25]

#### REG-10 Register every complaint and decide it within 15 days

ECA s20, s33; ECD s12, s13 · [Verify-external VX-02] · Owner: product owner (support), legal · Implemented by: FR-ADM-009, FR-RET-005, FR-NOT-001

The platform must run an online complaint mechanism. Each complaint is registered and acknowledged immediately. It is investigated and decided within 15 days, and answered in writing within 15 days, with reasons if it cannot be resolved. The platform may not refuse a complaint because it did not make or supply the goods (s20).

The written answer names the escalation routes: the Department, which must resolve a complaint within 15 days (ECD s12), and the mediation committee (ECD s13). Case history is kept for the retention period (REG-18).

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf; ECD, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf; accessed 2026-09-25]

#### REG-11 Keep search and ranking seller-neutral

ECA s14(d) · [Verify-external VX-02] · Owner: legal · Implemented by: FR-SRCH-001 (AC-5), FR-SRCH-002, section 5.4 non-goal "Sponsored or boosted listings"

The platform must not treat sellers of the same category differently. Any special preference given to a seller must be shown clearly to buyers. R1 ranking has no paid placement. Counsel must review any future sponsored placement first, and it must be labelled. Breaching s14(d) is one of the offences under s23.

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf, accessed 2026-09-25]

#### REG-12 Prevent fake reviews and misleading claims

ECA s15(c)–(d), s16(f), s19; ECD s10(1) · [Verify-external VX-02] · Owner: legal, product owner · Implemented by: FR-REV-001, FR-CAT-005, FR-CAT-006, FR-PROMO-001

Sellers must not post reviews, ratings or feedback while posing as fictitious consumers (s16(f)). The platform must not publish misleading or exaggerated information or advertisements (ECD s10(1)). R1 has no reviews. From R2, the following rules apply:

- Only customers with a verified purchase can post reviews.
- Shop members cannot review their own products.
- Reviews are moderated.

New shops start with product pre-moderation [A-19], and compare-at prices are validated (FR-PROMO-001). The s15 prohibitions bind list-based entities and s16 binds sellers. The ECD s10(1) ban covers the platform.

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf; ECD, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf; accessed 2026-09-25]

#### REG-13 Keep personal information confidential and let users control it

ECA s12(1)–(3) · [Verify-external VX-02, VX-03] · Owner: legal · Implemented by: FR-IAM-009, FR-IAM-012, FR-SHOP-013 (AC-4), FR-ORD-008, NFR-SEC-001, NFR-SEC-002; [Open OD-17]

Personal information must not be disclosed or used except as the law allows. The buyer, the business and the delivery provider may exchange transaction information. Shops therefore see the recipient details they need for delivery, masked after the period in A-18. Users must be able to use the platform, enter and change their personal information, and deactivate their account (s12(3)). Closing an account anonymizes data that is not part of a transaction. The records required by REG-18 are kept.

Evidence: [Verified-doc: ECA English translation, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf, accessed 2026-09-25]

#### REG-14 Store authentication-related personal details in encrypted form

ECD s8(1) · [Verify-external VX-02, VX-03] · Owner: tech, legal · Implemented by: NFR-SEC-008, NFR-SEC-005, FR-IAM-001, FR-IAM-012, FR-SHOP-010

Passwords, phone numbers, addresses, dates of birth and other sensitive details used for authentication must be stored in encrypted form. Other personal details must be protected against unauthorised access, misuse and leakage.

- **Mechanism.** Passwords are stored as one-way scrypt hashes (NFR-SEC-005), not reversible encryption: a password that can be decrypted can also be leaked. The application encrypts the fields listed in NFR-SEC-008 (phone numbers, recipient names, address lines, payout account numbers, refund recipient details and TOTP secrets) with AES-256-GCM before they reach the database, in `*_enc` columns. An HMAC blind index (for example `phone_hash`) supports exact-match lookups, and last-4 columns support display.
- **Tradeoff.** SQL cannot search or sort encrypted columns, and losing the key loses the data. Keys are therefore kept in the host secret store, outside the database, and backed up separately.
- **Verification.** Test T-IAM-103 in [10](10-testing-and-quality-gates.md) reads the raw columns and asserts that no plaintext mobile number (`9[678]\d{8}`) is stored (NFR-SEC-008).

R1 collects no date of birth, only an 18+ confirmation [A-26]. **Question for counsel (VX-02):** the Directive says "encrypted form" for passwords. Does a one-way salted hash satisfy it? The design keeps hashing whatever the answer, because reversible password storage would weaken security; if counsel says the wording must be met literally, the answer is recorded in [risks-and-open-decisions.md](risks-and-open-decisions.md) with the reasoning.

Evidence: [Verified-doc: ECD, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf, accessed 2026-09-25]

#### REG-15 After a breach, stop transactions, recover, then inform the public

ECD s8(2); DCCS cl. 8(3) · [Verify-external VX-02, VX-09] · Owner: tech, legal · Implemented by: FR-ADM-010, FR-ADM-003, NFR-AVAIL-003; gate G10

After unauthorised access, a leak of user information or a platform fault, the business must stop transactions immediately, resume only after recovery, and inform the public. Setting `checkout_enabled = false` stops checkout within 60 seconds, blocks payouts (`approvePayout`, `markPayoutPaid` and `revealPayoutAccount` are refused, and finance makes no payout transfer; AC-FR-ADM-010-2) and shows a banner. The incident runbook in [11](11-deployment-and-operations.md) adds a public-notice template. Where a forensic investigation is needed, it also adds written notice to the hosting provider and to the National Cyber Security Center (DCCS cl. 8(3)). Counsel decides whether halting only part of the platform is acceptable.

Evidence: [Verified-doc: ECD, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf; DCCS unofficial translation, https://giwmscdnone.gov.np/media/pdf_upload/data%20center%20translation_bhnhhri.pdf; accessed 2026-09-25]

#### REG-16 Collect nothing at handover beyond the agreed price and delivery fee

ECD s8(3) · [Verify-external VX-02] · Owner: product owner, legal · Implemented by: FR-CHK-002, FR-CHK-005, FR-SHOP-004, FR-FUL-002, FR-CAT-012 (AC-4)

After handover, the only payment-related amounts that may be collected are the price and the transport cost fixed before the sale. The delivery fee is fixed at checkout [A-27]. There is no COD fee, gateway surcharge or failed-delivery fee. The COD amount recorded as collected must equal the shop order total. The seller agreement forbids shops and their couriers from charging extra at the door.

Evidence: [Verified-doc: ECD, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf, accessed 2026-09-25]

#### REG-17 Take digital payments only through NRB-approved gateways

ECD s9(1); ECA s8(2) · [Verify-external VX-01, VX-06, VX-07] · Owner: tech, legal · Implemented by: FR-CHK-006, FR-PAY-002, FR-PAY-005; [Open OD-03]

Only digital payment gateways approved by Nepal Rastra Bank may be used. Before signing with a gateway, and again before adding any further gateway (FR-PAY-005), staff check the provider's licence against NRB's current PSO/PSP list. The list dated Asar 32, 2083 names eSewa and Khalti as licensed PSPs.

Evidence: [Verified-doc: ECD, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf; NRB licensed PSO/PSP list, https://www.nrb.org.np/psd/licensed-list-of-payment-system-operator-pso-and-payment-service-provider-psp-9/; accessed 2026-09-25]

#### REG-18 Keep transaction, invoice and complaint records for at least 5 years

ECD s14; ECA s14(b) · [Verify-external VX-02, VX-08] · Owner: legal, tech · Implemented by: NFR-DATA-003, NFR-DATA-002, FR-IAM-009, FR-ADM-003, FR-ADM-009

Records must be kept for at least five years. They cover transactions, bills and invoices, consumer complaints and how they were heard, and Department inspections and supervision. The intermediary must also keep transaction records for as long as tax law requires (ECA s14(b)). That period is longer: 6 years (REG-31). So orders, payments, refunds, ledger entries, invoice-related records and support cases are kept for at least 6 years. The retention schedule of [04 §19.3](04-domain-model-and-data-dictionary.md#193-retention-schedule) counts 7 years from the closing event, which is always at least as long [A-37]. None of them is hard-deleted before then, and anonymization never removes them.

Department inspection and supervision records (ECD s11) are paper or PDF documents: the inspection order, the documents handed over and any finding. R1 keeps them outside the application, in a restricted company document folder owned by the product owner, one folder per inspection, for at least 5 years from the inspection date [Assumption]. The folder also lists every report and database extract handed over under REG-19, with who produced it and when. No table is added for them unless inspections become frequent.

Evidence: [Verified-doc: ECD, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf, accessed 2026-09-25]

#### REG-19 Be able to answer an inspection

ECD s11(3)–(4) · [Verify-external VX-02] · Owner: product owner · Implemented by: FR-ADM-001, FR-ADM-003, FR-ADM-007

Inspection officers may check:

- compliance with the ECA and ECD;
- whether goods match their labels;
- delivery and return arrangements;
- cyber-security practices;
- protection of personal information;
- payment arrangements.

The business must provide the documents and records they ask for. For any date range, staff must be able to produce orders, returns, refunds, support cases and the audit log. In R1 this means admin reports plus database extracts run by the lead developer [Assumption]. Self-serve exports come in R2.

Evidence: [Verified-doc: ECD, https://giwmscdnone.gov.np/media/pdf_upload/ecommerce-directives_8errkt4.pdf, accessed 2026-09-25]

### 9.3 Consumer Protection Act 2075

#### REG-20 Accept returns within 7 days without deductions

CPA s14(1)–(5); ECA s10(5), s31 · [Verify-external VX-04] · Owner: legal · Implemented by: FR-RET-006, FR-RET-001, FR-ORD-006; [Open OD-06], [Open OD-07]; A-05

A buyer who is unhappy with goods may return them within seven days, for similar goods of the same price or for a refund. The seller may not deduct anything or charge extra, and the buyer must produce the bill.

The seller may refuse a return if the buyer altered the goods, a use-by date has passed, the goods are perishable or used, or a seal is broken. Sealed goods with the seal intact may be returned within 15 days.

ECA s31 applies consumer protection law to online sales, but counsel must say how CPA s14 works alongside ECA s10. The R1 defaults are a 7-day window after delivery [A-05], returns handled by support staff, and no restocking fee. OD-06 decides whether a second, 15-day window for sealed goods is needed. OD-07 decides who pays return shipping; because s14(2) bars deductions and extra charges, counsel confirms that charging the customer return shipping on a change-of-mind return is allowed before the policy says so.

Evidence: [Verified-doc (secondary copy): CPA English translation, https://faolex.fao.org/docs/pdf/NEP225788.pdf; official text, https://lawcommission.gov.np/content/12167/12167-the-consumer-protection-act-2/; accessed 2026-09-25]

#### REG-21 Show tax-inclusive prices and give a bill

CPA s6(2)(j), s11, s16(2)(j); ECA s6(b) · [Verify-external VX-04, VX-05] · Owner: legal, accountant · Implemented by: FR-CAT-012, FR-SRCH-004, FR-CART-003, FR-CHK-002, FR-PROMO-001, FR-ORD-007

Prices must be clearly visible and easy to understand, and the buyer must get a bill or receipt. Refusing a bill, or charging for one, is an unfair practice. Product labels show the maximum retail price including all taxes. So every price on the product, cart and checkout pages is the final, tax-inclusive price, labelled as such. A compare-at price must be higher than the price, and reference-price rules are checked under VX-04.

Evidence: [Verified-doc (secondary copy): https://faolex.fao.org/docs/pdf/NEP225788.pdf; ECA, https://giwmscdnone.gov.np/media/files/E-Commerce%20Act%2C%202081_yr7k9o5.pdf; accessed 2026-09-25]

#### REG-22 Avoid unfair trade practices in listings

CPA s16(2) · [Verify-external VX-04] · Owner: legal, product owner · Implemented by: FR-CAT-005, FR-CAT-006, FR-PROMO-001, FR-ADM-009; section 4.1 (new goods only); [Open OD-21]

The following are unfair trade practices:

- misrepresenting quality, quantity, price or composition;
- false or misleading advertising;
- selling old or reproduced goods as new;
- pricing that includes the cost of contests, lotteries or "free" gifts (relevant to R2 promotions);
- selling fake goods;
- refusing to give a bill.

In R1, DripNepal lists only new goods and moderates listings. Customers and staff can report a suspected counterfeit through a support case, and listings found to be fake are blocked. OD-21 sets the brand-authenticity policy for sneakers and watches.

Evidence: [Verified-doc (secondary copy): https://faolex.fao.org/docs/pdf/NEP225788.pdf, accessed 2026-09-25]

### 9.4 Privacy and marketing

#### REG-23 Collect personal data with consent, and use it only for the stated purpose

PA s12(2)–(3), s23 · [Verify-external VX-03] · Owner: legal · Implemented by: FR-IAM-001 (AC-6), FR-SHOP-001, FR-IAM-013; gate G4

Collecting personal data needs consent, and data collected with consent may be used only for its stated purpose. The privacy notice covers the s23(4) points: what is collected, why and when, how it is processed, and how it is protected. Signup and the shop application record which notice version was accepted. Order data is not reused for marketing, or shared with third parties, without separate consent.

Counsel decides whether s23(1) restricts private companies. The Act sets no retention period and no duty to notify a breach. Retention therefore follows REG-18 and REG-31, and breach handling follows REG-15.

Evidence: [Verified-doc: PA English translation, http://giwmscdnone.gov.np/media/app/public/275/posts/1721034328_44.pdf, accessed 2026-09-25]

#### REG-24 Disclose personal data only with consent or on a written legal demand

PA s26(1), s12(4) · [Verify-external VX-03] · Owner: legal · Implemented by: FR-ORD-003, FR-ORD-008, FR-FUL-001, FR-ADM-003, FR-ADM-008, NFR-SEC-010; [Open OD-17]; A-18

Personal information may not be used or given to anyone without consent, except in the narrow cases the Act lists, such as a written demand in a criminal investigation or a court order. A person's transaction details are protected information (s12(4)). The platform therefore:

- keeps a register of processors that receive personal data (the email provider, the host and the error tracker);
- shares with shops only what delivery needs, masked after the period in A-18;
- keeps personal data out of metrics (section 10.1);
- acts on law-enforcement requests only when they are in writing, and records each one in the audit log.

Evidence: [Verified-doc: PA English translation, http://giwmscdnone.gov.np/media/app/public/275/posts/1721034328_44.pdf, accessed 2026-09-25]

#### REG-25 Do not rely on consent from minors

PA s33 · [Verify-external VX-03] · Owner: legal · Implemented by: FR-IAM-001 (AC-1); OD-24 (decided 2026-11-22 for the build); A-26

Where the Act allows disclosure with consent and the person is under 18, only a guardian's consent counts, and only if the disclosure benefits the minor. In R1, customers confirm at signup that they are 18 or older [A-26], and there is no guardian flow. OD-24, decided for the build on 2026-11-22, keeps R1 to adults; counsel's VX-03 answer can reopen it before the M1 exit.

Evidence: [Verified-doc: PA English translation, http://giwmscdnone.gov.np/media/app/public/275/posts/1721034328_44.pdf, accessed 2026-09-25]

#### REG-26 Send marketing email and SMS only with consent

ARA s9, s10(1) · [Verify-external VX-03] · Owner: legal, product owner · Implemented by: FR-IAM-013, FR-NOT-004, FR-NOT-005

Advertising messages must not be sent by email or SMS without the recipient's consent (s10(1)). Ads must state the advertiser's name and address (s9(1)) and carry any warning message the Act requires (s9(2)). Breaching ss7–12 carries a fine of up to Rs 1 lakh (s25(3)). The consolidated text includes the amendment by the Some Nepal Laws Amendment Act 2082. Consent is captured separately for each channel, through unticked boxes. It is stored with a timestamp and its source, checked at send time, and can be withdrawn with one click. Transactional messages are kept separate from marketing. Counsel decides whether push, Viber or WhatsApp messages count as advertising by SMS or email.

VX-03 covers this Act as well as the Privacy Act 2075 ([risks §3.1](risks-and-open-decisions.md#31-register)).

Evidence: [Verified-doc: ARA Nepali consolidated text, https://lawcommission.gov.np/content/13398/ad--regulation--act-act--2076/, accessed 2026-09-25]

### 9.5 Payments

#### REG-27 Do not collect money on vendors' behalf until NRB licensing is confirmed

PSA s5; NRB National Payment Switch reference document (third-party payment aggregators) · [Verify-external VX-01] · Owner: legal · Implemented by: FR-CHK-006, FR-PAY-002, FR-LED-004, FR-LED-007, FR-RET-003; [Open OD-02]; blocks M8

No one may act as a payment system operator or payment service provider without an NRB licence. NRB defines third-party payment aggregators as institutions that pool their clients' transactions into one merchant account, and says it "may" make provision for them later. A marketplace that collects all vendors' sales and pays the vendors later looks similar.

So the R1.1 model in which the platform collects payment (section 4.4) does not go live without counsel's written opinion (OD-02). Until then:

- COD is the only payment method, and vendors collect the cash [Confirmed Q3–Q5].
- There is no customer wallet, store credit or refund-to-balance (section 5.4).

If counsel rules out platform collection, the alternatives are a merchant account per vendor, or a merchant-of-record model reviewed by counsel. We have not read the official English text of PSA s5. The wording comes from NRB's reference document.

Evidence: [Verified-doc: NRB NPS reference document, https://www.nrb.org.np/contents/uploads/2025/10/National-Payment-Switch-NPS-and-the-National-Payment-Ecosystem-Master-Reference-Document-2025.pdf, accessed 2026-09-25]

### 9.6 Tax

#### REG-28 Record each vendor's tax status, and never show VAT a vendor may not charge

VAT Act s7, s15; VAT Rules r6–r7; ECA s6(b) · [Verify-external VX-05] · Owner: accountant · Implemented by: FR-SHOP-013 (AC-2), FR-CAT-012, FR-ORD-007; [Open OD-11]; A-16

The VAT Act sets a 13% rate. After Finance Act 2083, it allows multiple rates of up to 13%. Registration is required above Rs 50 lakh of turnover in 12 months for goods, or Rs 30 lakh for services or mixed supplies. An unregistered person may not issue a document that shows tax collected. The product must therefore:

- record each shop's VAT-registered flag and its PAN or VAT number;
- display prices tax-inclusive;
- never print a VAT line for a vendor with PAN only;
- never hard-code a rate (tax columns stay nullable in R1 [A-16]).

OD-11 decides who issues tax invoices, the VAT on DripNepal's commission, and ITA s88 TDS on that commission.

Evidence: [Verified-doc: VAT Act, https://ird.gov.np/content/7798/thevalueaddedtaxact19962052/; as amended, https://ird.gov.np/content/13407/value-added-tax-act--2052--as-amended/; Finance Act 2083 information booklet (multiple rates), https://ird.gov.np/content/13632/economic-act--2083---information-booklet-on/; VAT Rules, https://lawcommission.gov.np/content/12816/price-increment-tax-rules--2053/; accessed 2026-09-25]

#### REG-29 Decide the invoicing model before launch, and host any e-invoicing in Nepal

VAT Act s14A; EIP s4, s6, s7, s8; IRD notice of 4 Baishakh 2083; ECD s9(2) · [Verify-external VX-05, VX-09] · Owner: accountant, legal, tech · Implemented by: FR-ORD-007; [Open OD-26]; gate G7

E-invoices need IRD permission and IRD-listed software. A taxpayer with e-invoice permission may not also issue manual invoices (EIP s4, s8(c)). IRD requires taxpayers with annual turnover above Rs 20 crore to issue e-invoices linked to CBMS at the time of issue. Secondary reports say the FY 2083/84 budget lowers this threshold to Rs 10 crore. Until IRD issues a new notice, Rs 20 crore is the operative figure, and the threshold is treated as configuration, not code.

If DripNepal issues e-invoices, the system must:

- make invoices unmodifiable, with cancellations only by reverse entry and returns in a separate sales-return register;
- number invoices sequentially from 1 in each fiscal year;
- keep an audit trail;
- print each invoice once, and mark any reprint "Copy of Original" with a print count;
- print a QR code on each invoice;
- send each invoice to CBMS by API at the moment of issue, if IRD designates DripNepal (EIP s8(e));
- run on a server located in Nepal: either on DripNepal's own premises, or with a Nepal-registered cloud provider under a tripartite agreement (EIP s6, s7).

ECD s9(2) requires an electronic invoice for cash payments, so COD may need e-invoicing before turnover alone would require it. OD-26 decides whether vendors, DripNepal or an IRD-listed provider issues the invoices.

Evidence: [Verified-doc: EIP 2082, https://giwmscdntwo.gov.np/media/pdf_upload/%E0%A4%B5%E0%A4%BF%E0%A4%A6%E0%A5%8D%E0%A4%AF%E0%A5%81%E0%A4%A4%E0%A5%80%E0%A4%AF%20%E0%A4%AC%E0%A5%80%E0%A4%9C%E0%A4%95%20%E0%A4%B8%E0%A4%AE%E0%A5%8D%E0%A4%AC%E0%A4%A8%E0%A5%8D%E0%A4%A7%E0%A5%80%20%E0%A4%95%E0%A4%BE%E0%A4%B0%E0%A5%8D%E0%A4%AF%E0%A4%B5%E0%A4%BF%E0%A4%A7%E0%A4%BF,%20%E0%A5%A8%E0%A5%A6%E0%A5%AE%E0%A5%A8_ab3ktjz.pdf; IRD notice, https://ird.gov.np/content/13488/cbms-notice-01-04/; secondary report, https://english.clickmandu.com/2026/05/9187/; accessed 2026-09-25]

#### REG-30 Withhold advance tax on vendor payouts once the accountant defines it

ITA s95A(6e), s95A(8)–(11), s88 · [Verify-external VX-05] · Owner: accountant · Implemented by: FR-LED-004 (AC-4), FR-LED-002, FR-LED-003; [Open OD-27]; blocks M8 payouts

A resident e-commerce operator must collect 1% advance tax when it pays the sellers on its platform. It is treated as having collected the tax even if it did not. It must file and pay within 25 days after the end of each month, and it is jointly liable with the payee.

The ledger reserves the `tax_withholding` entry type. No payout is released until OD-27 settles:

- the base: gross or net of commission, and with or without VAT;
- the timing;
- how COD sales are treated, since they involve no payout.

Monthly withholding reports and vendor certificates follow OD-27.

Evidence: [Verified-doc: ITA as amended, https://ird.gov.np/content/13405/income-tax-act--2058--as-amended-by/, accessed 2026-09-25]

#### REG-31 Keep tax records for 6 years

VAT Rules r23(7); ITA s81(2), s2(i) · [Verify-external VX-05, VX-08] · Owner: accountant, tech · Implemented by: NFR-DATA-003, NFR-DATA-004, FR-LED-002, FR-LED-005

VAT-registered persons must keep records for 6 years. ITA s81(2) requires tax documents to be kept for 5 years after the end of the income year. The platform keeps orders, payments, refunds, ledger entries, remittances, payouts and invoice records for at least 6 years. These records are append-only, and corrections are made by reversal entries. Fiscal-year keys follow the Bikram Sambat income year defined in ITA s2(i), from Shrawan 1 (about 15 July) to the end of Ashad (about 14 July); the Gregorian dates move each year, so a BS conversion table sets the boundaries.

Evidence: [Verified-doc: VAT Rules, https://lawcommission.gov.np/content/12816/price-increment-tax-rules--2053/; ITA (English), https://ird.gov.np/content/7792/theincometaxact20022058/; accessed 2026-09-25]

### 9.7 Hosting and data location

#### REG-32 Host with a provider that meets the DCCS Directive, or be ready to move

DCCS cl. 3(1), 8(1)–(2) · [Verify-external VX-09] · Owner: legal, tech · Implemented by: NFR-DATA-005, NFR-AVAIL-002; [ADR-0016](adr/0016-hosting-single-region-portable.md); [Open OD-09]; gate G8

Under the Directive, any client must obtain data-centre and cloud services only from providers listed by the Department of Information Technology, and must move if its provider is delisted. "Client" is not defined, and we found no explicit ban on storing private-sector data offshore. The provisional hosting [A-13] is offshore, so counsel confirms before launch whether it is acceptable.

- **Mechanism.** The system runs from one Docker image on standard PostgreSQL 18 and S3-compatible storage.
- **Tradeoff.** We give up provider-specific features.
- **Verification.** A restore drill into a new environment (T-OPS-001).

Invoice data has its own firm requirement to be stored in Nepal (REG-29).

Evidence: [Verified-doc: DCCS unofficial translation, https://giwmscdnone.gov.np/media/pdf_upload/data%20center%20translation_bhnhhri.pdf; DoIT page, https://doit.gov.np/content/12100/data-center-and-cloud-service--operation-and/; accessed 2026-09-25]

### 9.8 Sign-off summary

| Owner                 | Statements to confirm                                                  | Needed by                                                                                                                                                                                 |
| --------------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Legal (counsel)       | REG-01 to REG-18, REG-20 to REG-27, REG-29, REG-32                     | M1 for REG-23 and REG-25 (VX-03, OD-24); M2 for REG-04 and REG-05 (seller agreement, KYC); M3 for REG-06 (listing fields); launch (gates G3, G4, G5, G8, G10) for the rest; M8 for REG-27 |
| Accountant            | REG-07, REG-21, REG-28 to REG-31                                       | M2 for "who invoices" in the seller agreement (OD-11); launch (gate G7); M8 for REG-30 payouts                                                                                            |
| Tech (lead developer) | REG-09, REG-14, REG-15, REG-17, REG-18, REG-29, REG-31, REG-32         | M0 (audit log), M1 (field encryption), M6 (refund due dates), M7 (retention, runbook, restore drill), M8 (REG-17 gateway licence check)                                                   |
| Product owner         | REG-02, REG-03, REG-06, REG-10, REG-12, REG-16, REG-19, REG-22, REG-26 | M3 for REG-06, REG-12 and REG-22 (listing fields, moderation); launch (gates G3, G4, G10) for the rest                                                                                    |

---

## 10. Success metrics

### 10.1 Measurement principles

- **First-party data, aggregates only.** Metrics are computed with SQL over DripNepal's own tables and from its own request logs, and stored as daily counts per platform, shop and category. R1 uses no third-party analytics, ad pixels, session replay or cross-site identifiers [Assumption].
  - _Why:_ sharing browsing or transaction data with a third party needs consent (REG-23, REG-24), and third-party scripts add page weight (NFR-PERF-002).
  - _Tradeoff:_ there are no per-person funnels and no marketing attribution. Ratios of daily totals are approximate, but good enough for trend decisions at launch scale.
- **No personal data in metrics.** Metric stores and dashboards hold counts, sums, durations, and shop, product and category IDs only. Log counts are taken after redaction (NFR-SEC-010), without IP addresses or user IDs. Bots are excluded by user agent [Assumption].
- **Access follows tenancy.** A shop sees only its own metrics (NFR-SEC-001). Reports shared outside the team show "–" for any cell with fewer than 5 orders [Assumption].
- **Baselines are unknown.** No production data exists [A-01]. The first 8 weeks after R1 launch set the baselines. Every target below is a proposal [Assumption]. At the week-8 review, the product owner confirms or replaces each one.
- **Page-view counts (SM-03, SM-05).** No event table exists. The `web` process counts successful storefront product-page and checkout-review responses in memory, skipping bots and partial reloads, and adds them every 60 seconds to daily totals per platform, shop and category in a daily aggregate table, `page_view_daily_totals` (proposed), defined in [04a §15.6](04a-data-dictionary-tables.md#156-page_view_daily_totals-proposed); [11 §9.4](11-deployment-and-operations.md#94-where-sm-03-and-sm-05-page-view-totals-live) chose the table and the counting. A product-page view adds to the platform, shop and leaf-category totals; a checkout-review view adds to the platform total only, because a checkout can span shops [Assumption]. Only the daily totals are kept, with no per-person data [Assumption].
- **Stable IDs.** SM-01 to SM-21 are metric IDs, not FR IDs. They are never renumbered; a dropped metric keeps its ID and is marked "dropped".
- **Where metrics appear.** Business metrics extend FR-ADM-001 and FR-ADM-007. Operational metrics come from NFR-OBS-003 monitoring. Each shop's metrics appear on its dashboard.

### 10.2 Product and business metrics

| ID    | Metric                            | Definition and how measured                                                                                                                                    | Baseline | Proposed target [Assumption]                                        | Cadence | Owner                   |
| ----- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------- | ------- | ----------------------- |
| SM-01 | Customer activation               | Accounts created in a week that verify their email within 7 days                                                                                               | Unknown  | ≥ 70%                                                               | Weekly  | Product owner           |
| SM-02 | Shop activation                   | Shops approved in a month that publish at least one product within 14 days, and that receive a shop order within 30 days                                       | Unknown  | ≥ 80%; ≥ 50%                                                        | Monthly | Product owner           |
| SM-03 | Browse to cart                    | Carts that get their first item on a day ÷ product-page views that day (successful responses, bots excluded). A ratio of daily totals, not a per-person funnel | Unknown  | ≥ 5%                                                                | Weekly  | Product owner           |
| SM-04 | Cart to order                     | Parent orders placed in a week ÷ distinct carts that held at least one item that week                                                                          | Unknown  | ≥ 15%                                                               | Weekly  | Product owner           |
| SM-05 | Checkout completion               | Orders placed ÷ checkout review pages shown. Also the share of `placeOrder` attempts refused with `PRICE_CHANGED` or out-of-stock                              | Unknown  | ≥ 60%; refusals ≤ 5%                                                | Weekly  | Product owner           |
| SM-06 | Delivered GMV and orders          | Item and shipping totals, and the count, of shop orders with a delivered shipment, per month and per shop (FR-ADM-007)                                         | Unknown  | Tracked only until the week-8 review                                | Monthly | Product owner           |
| SM-07 | COD refusal rate                  | COD shop orders whose payment ends `not_collected` ÷ COD shop orders whose shipment reached `shipped`, by zone and shop                                        | Unknown  | ≤ 10%; above that, revisit the A-08 caps                            | Weekly  | Product owner           |
| SM-08 | Vendor acceptance time            | Median and p90 time from `awaiting_acceptance` to `accepted` or `rejected`, plus the share cancelled with `acceptance_timeout`                                 | Unknown  | Median ≤ 12 h, p90 ≤ 36 h, timeouts ≤ 5% (A-07 trigger)             | Weekly  | Product owner           |
| SM-09 | Time to ship                      | Median and p90 days from the shop order becoming `accepted` to its shipment becoming `shipped`. The data is entered by vendors, so outliers are spot-checked   | Unknown  | Median ≤ 2 days, p90 ≤ 4 days                                       | Weekly  | Product owner           |
| SM-10 | Delivery promise kept             | Shop orders delivered on or before the latest estimate shown at checkout ÷ all delivered shop orders (REG-08)                                                  | Unknown  | ≥ 90%                                                               | Weekly  | Product owner           |
| SM-11 | Return rate                       | Units in returns that reach `received` ÷ units delivered, over a rolling 30 days, by category and shop, with reason codes                                      | Unknown  | No platform target. Investigate any shop above 2× its category rate | Monthly | Product owner           |
| SM-12 | Complaints decided within 15 days | Support cases resolved on or before `due_at` ÷ cases due in the period. Also the median time to first reply                                                    | Unknown  | 100% (REG-10); first reply within 1 business day                    | Weekly  | Product owner (support) |
| SM-13 | Refunds within 7 days             | Refunds `succeeded` by their due date ÷ refunds due in the period (FR-RET-007)                                                                                 | Unknown  | 100% (REG-09)                                                       | Weekly  | Product owner (finance) |
| SM-14 | COD commission remitted on time   | Overdue share: shops whose negative balance is older than the remittance terms (OD-05) ÷ all shops with a negative balance, from `ledger_entries` sums         | Unknown  | 0 at month end                                                      | Monthly | Product owner (finance) |

### 10.3 Operational metrics

| ID    | Metric                  | Definition and how measured                                                                                                                   | Baseline | Proposed target [Assumption]                                             | Cadence          | Owner                         |
| ----- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------ | ---------------- | ----------------------------- |
| SM-15 | Server latency          | p95 server time for catalog, product, cart, order and dashboard reads, and for `placeOrder`, taken from request logs                          | Unknown  | ≤ 300 ms reads; ≤ 800 ms `placeOrder` (NFR-PERF-003, NFR-PERF-004)       | Weekly           | Lead developer                |
| SM-16 | Availability            | Successful 1-minute external checks of `/health/live` and one listing page, per calendar month. The checker receives no personal data         | Unknown  | ≥ 99.5% (NFR-AVAIL-001)                                                  | Monthly          | Lead developer                |
| SM-17 | Dead-letter queue size  | Jobs in the dead-letter queue                                                                                                                 | Unknown  | 0 at every daily check; each job fixed or redriven within 1 business day | Daily            | Lead developer                |
| SM-18 | Stock-drift incidents   | Variants where the FR-INV-005 job finds the stock projection differs from the sum of movements; oversells counted too                         | Unknown  | 0 and 0; root cause of each incident found within 2 business days        | Weekly           | Lead developer                |
| SM-19 | Reservation expiries    | `held` reservations released on expiry ÷ `held` reservations created. COD reservations are `committed` at once, so this metric starts in R1.1 | Unknown  | ≤ 20%; above that, review gateway failures and the A-09 TTL              | Weekly from R1.1 | Lead developer                |
| SM-20 | Email hand-off          | Transactional emails handed to the provider within 2 minutes; provider bounce rate                                                            | Unknown  | ≥ 95% (NFR-PERF-005); bounces ≤ 2%                                       | Weekly           | Lead developer                |
| SM-21 | Payments needing review | Payments and refunds in `needs_review` for more than 24 h                                                                                     | Unknown  | 0                                                                        | Daily from R1.1  | Lead developer, product owner |

### 10.4 Review cadence

- **Launch period.** Weekly for 12 weeks after the R1 launch, then fortnightly. The product owner and lead developer review SM-07 to SM-10, SM-12 to SM-14 and all operational metrics.
- **Monthly.** All metrics, plus the revisit triggers in [00 section 6](00-context-assumptions-and-questions.md): A-07, A-08, A-19 and A-29.
- **Quarterly.** Targets are reset. A metric that has not informed any decision for two quarters is dropped.
- **Compliance misses.** If SM-12 or SM-13 falls below 100% in any month, a written cause and fix is recorded in [risks-and-open-decisions.md](risks-and-open-decisions.md).

---

## 11. Dependencies and constraints

### 11.1 External dependencies

| Dependency                       | Tracked as                                                                                                               | What is needed                                                                                                                                                                                                                                                                                                                                                  | Blocks                                                                                                                                                                                                                                                                                                                                                  | Fallback while open                                                                                                | Owner                     |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| Transactional email provider     | OD-08, VX-14, A-12                                                                                                       | Authenticated sending domain; test mail delivered to Gmail and to a Nepali ISP mailbox                                                                                                                                                                                                                                                                          | M1 exit (FR-IAM-002, FR-IAM-004, FR-NOT-001); gate G9                                                                                                                                                                                                                                                                                                   | SMTP through @adonisjs/mail, with Mailpit in development; the transport is swapped by config                       | Lead developer            |
| Hosting provider and region      | OD-09, VX-09, VX-15, A-13, [ADR-0016](adr/0016-hosting-single-region-portable.md)                                        | Provider confirmed by counsel against REG-32; prices only as published on 2026-09-25                                                                                                                                                                                                                                                                            | M7 launch readiness; gate G8 (does not block development)                                                                                                                                                                                                                                                                                               | Portability (NFR-DATA-005)                                                                                         | Lead developer, counsel   |
| NRB licensing opinion            | OD-02, VX-01                                                                                                             | Written opinion on whether the platform may collect payments (REG-27)                                                                                                                                                                                                                                                                                           | M8                                                                                                                                                                                                                                                                                                                                                      | COD only; per-vendor merchant accounts                                                                             | Counsel                   |
| Payment gateway and merchant KYC | OD-03, VX-06, VX-07                                                                                                      | Gateway choice, contract and credentials. Khalti caps a merchant at NPR 200 per transaction until KYC is complete [Verified-doc: https://docs.khalti.com/getting-started/, accessed 2026-09-25]. eSewa lists required documents by entity type [Verified-doc: https://blog.esewa.com.np/documents-required-esewa-merchant-api-integration, accessed 2026-09-25] | M8 go-live                                                                                                                                                                                                                                                                                                                                              | COD only. Start KYC as soon as OD-03 is decided                                                                    | Product owner             |
| DoCSCP listing                   | REG-03                                                                                                                   | Listing number. The application needs the privacy and return policies, proof of domain ownership and, if DripNepal issues e-invoices, IRD permission                                                                                                                                                                                                            | Launch (gate G3)                                                                                                                                                                                                                                                                                                                                        | None: no orders before listing                                                                                     | Product owner             |
| Legal confirmations              | VX-02, VX-03, VX-04, OD-07, OD-16, OD-17, OD-21, OD-24, OD-35                                                            | Written opinions; the first seller agreement; privacy notice; terms of use; return and refund policy                                                                                                                                                                                                                                                            | M1 (OD-24; VX-03 consent and encryption wording), M2 (OD-16; VX-02 agreement and KYC), M3 (OD-21; VX-02 listing fields), M6 (OD-07, OD-17; VX-04), M6 exit (VX-03 vendor visibility, with OD-17), M7 code (OD-35, with OD-07), M7 launch (VX-02 listing number, VX-04, OD-07 policies published); gates G4, G5                                          | Conservative defaults A-05, A-18, A-19, A-26                                                                       | Counsel                   |
| Accountant confirmations         | OD-11, OD-26, OD-27, OD-36, VX-05, VX-08                                                                                 | Written advice on price display, invoicing, e-invoicing, withholding and retention                                                                                                                                                                                                                                                                              | M2 (OD-11 "who invoices" goes into the seller agreement); M6 exit (OD-26: receipt or invoice at `delivered` and COD `collected`; code proceeds on the order-receipt default); M7 launch, gate G7 (OD-11, OD-26, OD-27 COD question, VX-05, VX-08); M8 payouts (OD-27 computation and OD-36, VX-05)                                                      | A-16: no VAT computation, and vendors issue invoices                                                               | Accountant                |
| Location dataset                 | VX-10                                                                                                                    | 7 provinces, 77 districts, 753 local levels and ward counts (Nepal Post, MoFAGA), seeded 2026-11-22 with English names from the Central Bureau of Statistics (CC BY) and the Survey Department (CC BY-IGO), both credited ([04 §21.4](04-domain-model-and-data-dictionary.md#214-locations-dataset-vx-10)); Nepal Post's reuse terms have not been checked      | M1 (FR-IAM-012), M2 (FR-SHOP-004)                                                                                                                                                                                                                                                                                                                       | Seed from the published list. Store the ward as a number, checked against the local level's maximum                | Lead developer            |
| Mobile numbering plan            | VX-11                                                                                                                    | NTA structure `^9[678]\d{8}$`                                                                                                                                                                                                                                                                                                                                   | M1                                                                                                                                                                                                                                                                                                                                                      | Validate the pattern, not operator lists                                                                           | Lead developer            |
| UI kit licence                   | OD-22, VX-13                                                                                                             | Written answer on the free-tier terms for a public repository                                                                                                                                                                                                                                                                                                   | M2 seller dashboard UI (only if kit dashboard blocks are wanted) and M4 storefront UI; VX-13 before any kit file is committed                                                                                                                                                                                                                           | shadcn/ui core plus free kit items only [Confirmed Q7]                                                             | Product owner             |
| SMS provider                     | VX-14                                                                                                                    | Nest SMS, chosen 2026-12-23: a live account with a sender ID and a balance; its delivery to Nepali numbers seen once with a real text                                                                                                                                                                                                                           | Turning order texts on, before the R1-S public launch (FR-NOT-004); M9 (FR-IAM-010)                                                                                                                                                                                                                                                                     | Email only: `order_sms_enabled` stays off                                                                          | Product owner             |
| Product-owner business decisions | OD-04, OD-05, OD-06, OD-14, OD-15, OD-18, OD-19, OD-20; OD-28 to OD-54                                                   | Commission rate and basis, COD remittance terms, hold and return days, approval rule, reference data, COD limits, acceptance SLA, moderation mode; the owner decisions that the deep audits of 05, 07 and 04 left open                                                                                                                                          | M2 (OD-04 rate and OD-05 go into the seller agreement), M3 (OD-15, OD-20), M5 (OD-04 basis; OD-18 at exit), M6 (OD-19; OD-06 values at exit), M7 (OD-14; OD-05 remittance flow), M8 exit (OD-06 hold revision); OD-28 to OD-54 at the milestones of [risks §5](risks-and-open-decisions.md#5-decisions-that-block-implementation-by-milestone); gate G6 | The register's recommended defaults, read from `platform_settings`                                                 | Product owner             |
| Paying foreign-currency invoices | VX-15 (card and FX part), VX-05                                                                                          | A way to pay USD or EUR cloud, email and SaaS invoices from Nepal within NRB foreign-exchange rules and card limits, plus the 13% reverse-charge VAT on services bought from abroad (VAT Act s8(2)) in the cost model                                                                                                                                           | M5 exit (FX route, before the staging server and the first paid plan of any provider, [11 §1.8](11-deployment-and-operations.md#18-paying-for-it-from-nepal-r-32-vx-15)); M7 launch readiness (prices, limits, latency)                                                                                                                                 | Free tiers until the staging server (M5); OD-09 option (c), a DoIT-listed Nepal provider billed in NPR             | Product owner, accountant |
| Courier account and API          | OD-56, VX-16; OD-58, VX-17, VX-18 before the first live booking on a platform-owned account (in R1 every booking is COD) | A Nepal Can Move merchant account with API documentation and a sandbox; written answers on pickups from many vendors and on COD remittance                                                                                                                                                                                                                      | M6 code (adapter); R1 launch (FR-FUL-004 is Must)                                                                                                                                                                                                                                                                                                       | `manual` mode until launch; live COD off platform-owned accounts (`platform_account_cod_enabled` (proposed) false) | Product owner, tech lead  |

In the `manual` mode couriers depend on vendors, not on the platform. Courier booking and tracking (FR-FUL-004) depend on the Nepal Can Move row above.

The single-seller launch (R1-S, section 5.5) needs, before it goes live, the email, hosting, DoCSCP listing, legal (with OD-63), accountant (OD-11, OD-26), location, foreign-currency, courier and SMS rows; for the courier row, the production rate and branch list of VX-16 on the shop's own account. The NRB licensing, gateway and UI kit rows (unless kit blocks are wanted) do not apply to it ([risks §5](risks-and-open-decisions.md#5-decisions-that-block-implementation-by-milestone)).

### 11.2 Constraints

| Constraint                     | Source                                                                 | Effect on requirements                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Team of 1–2 developers         | [Confirmed Q1]                                                         | Scope is cut by release (section 5), never by skipping quality gates. PostgreSQL is the only stateful service [A-17]. There is no 24/7 on-call [A-30]. `single_operator_mode` is used for approvals [A-20]. "Could" items slip first                                                                                                                                                                                                                                                    |
| Small budget                   | [Confirmed Q1]                                                         | Entry-tier managed services, using prices only as published on 2026-09-25 [VX-15]. No paid service where PostgreSQL can do the job: search, jobs, sessions and rate limits                                                                                                                                                                                                                                                                                                              |
| Launch scale                   | [Confirmed Q1]                                                         | Fewer than about 50 shops and 1–2k orders a month. Load targets are 10× that [A-02]                                                                                                                                                                                                                                                                                                                                                                                                     |
| Public repository and licences | [Confirmed Q7]; OD-22, OD-23, VX-13                                    | Premium kit code never enters the repository. The code is proprietary, all rights reserved, with the source public (OD-23, re-decided 2026-11-26 as option (b); MIT from 2026-09-30 until then): `LICENSE` says so, and `package.json` says `UNLICENSED`. Every control must hold with the source public: no secrets in the repository (NFR-SEC-010), and no protection that depends on hidden code                                                                                     |
| Nepal mobile networks          | Section 2.2; NFR-NET                                                   | Slow, lossy mobile data. Pages are server-rendered and usable without JavaScript, payloads are small and retries are safe (NFR-NET-001 to NFR-NET-003, NFR-PERF-001, NFR-PERF-002). Latency from Nepal to the provisional region has not been measured [VX-15]                                                                                                                                                                                                                          |
| COD-first money flow           | [Confirmed Q3–Q5]                                                      | In R1, vendors hold the cash and DripNepal holds no customer funds. Vendors owe commission, so shop balances can be negative and remittances are recorded (OD-05)                                                                                                                                                                                                                                                                                                                       |
| English UI at launch           | [Confirmed Q8]                                                         | Message catalogs from M0; Nepali UI in R2 (NFR-I18N-001)                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Framework baseline             | [Verified-repo] ([00](00-context-assumptions-and-questions.md)); OD-25 | AdonisJS 7 with `@adonisjs/inertia` 4.2.0 installed; OD-25 (decided 2026-09-30) upgrades to adapter 5, Inertia 3 and `@adonisjs/vite` 6 in a time-boxed spike at the start of M0, and stays on 4.2.0 if the spike fails. Edited 2026-11-20: the spike passed; adapter 5, Inertia 3 and `@adonisjs/vite` 6 are installed ([ADR-0020](adr/0020-inertia-3-adapter-5.md)). There is no OpenAPI generator, so `openapi.yaml` is maintained by hand and checked by contract tests (T-API-001) |
| Legal limits on the design     | REG-16, REG-17, REG-27, REG-29                                         | No fees at the door. NRB-approved gateways only. No platform collection before OD-02 is decided. If DripNepal issues e-invoices, invoice data is held in Nepal                                                                                                                                                                                                                                                                                                                          |

---

## 12. Glossary

| Term                    | Meaning in DripNepal                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Acceptance SLA          | The time a shop has to accept or reject a new shop order: `vendor_acceptance_sla_hours`, default 48 [A-07]. After it, the order is cancelled with `acceptance_timeout` (FR-ORD-004)                                                                                                                                                                                                                    |
| Advance tax             | The 1% that an e-commerce operator collects when paying sellers (ITA s95A(6e)). Posted as a `tax_withholding` ledger entry once OD-27 is decided (REG-30)                                                                                                                                                                                                                                              |
| BS fiscal year          | Bikram Sambat calendar. Nepal's income year runs from Shrawan 1 to the end of Ashad (REG-31)                                                                                                                                                                                                                                                                                                           |
| CBMS                    | IRD's Central Billing Monitoring System, which e-invoices are linked to (REG-29)                                                                                                                                                                                                                                                                                                                       |
| COD (cash on delivery)  | The customer pays cash to the shop's courier at delivery. The only R1 payment method. Each shop order has its own COD `payments` row, because each parcel is paid for separately. The payment goes `awaiting_collection` → `collected` or `not_collected`. In R1 the vendor holds the cash, not DripNepal                                                                                              |
| Commission basis        | The amount the commission rate applies to: item totals after shop-funded discounts, VAT-inclusive, excluding shipping [A-04; Open OD-04]. The rate and amount are snapshotted on each order item (FR-LED-001)                                                                                                                                                                                          |
| Compare-at price        | An optional higher "was" price, shown struck through. It must be above the price (FR-PROMO-001)                                                                                                                                                                                                                                                                                                        |
| Dead-letter queue (DLQ) | Where a background job goes after its last retry fails. Any entry raises an alert (NFR-OBS-003)                                                                                                                                                                                                                                                                                                        |
| Default variant         | The single variant of a product that has no option axes (`is_default = true`). Its option signature is empty. A product with one or two axes has no default variant                                                                                                                                                                                                                                    |
| DoCSCP                  | Department of Commerce, Supplies and Consumer Protection. It runs the e-commerce listing portal (REG-03)                                                                                                                                                                                                                                                                                               |
| Grievance case          | A `support_cases` row for a complaint. `due_at` is set to 15 days after the case is opened, and the case closes with a written `resolution_summary` that the customer sees (FR-ADM-009)                                                                                                                                                                                                                |
| Idempotency key         | A client-generated key sent in the `Idempotency-Key` header of every request that creates or moves orders, stock or money. It is stored in `idempotency_keys` (unique per actor scope, operation and key), together with a fingerprint of the request. Repeating the request returns the first result; the same key with a different body is rejected. Keys are kept 24 h, or 72 h for checkout [A-32] |
| Intermediary            | ECA s2(g): a platform through which other businesses sell. This is DripNepal's role (REG-01)                                                                                                                                                                                                                                                                                                           |
| Kill switch             | The `checkout_enabled` platform setting. Setting it to false stops checkout within 60 seconds and shows a banner; payouts are also blocked [Assumption] (FR-ADM-010)                                                                                                                                                                                                                                   |
| Ledger entry            | An append-only `ledger_entries` row for one shop, with a signed `amount_minor` (positive means the platform owes the vendor). Balances are sums of entries, and errors are fixed with reversal entries (FR-LED-002, FR-LED-005)                                                                                                                                                                        |
| Ledger hold             | The number of days after delivery before a sale becomes payable: `ledger_hold_days`, default 7 [A-06]                                                                                                                                                                                                                                                                                                  |
| Listing read model      | `product_listings`: a denormalised table that storefront listings and search read from. Jobs rebuild it and it may lag by up to 60 s at p95 (NFR-PERF-005)                                                                                                                                                                                                                                             |
| Maker-checker           | A refund or payout is approved by a different staff member from the one who created it. `single_operator_mode` allows self-approval with TOTP re-entry, and flags it in the audit log, while only one person holds the approval permission [A-20; Open OD-14]. Payout-account verification is never self-approved, even in that mode                                                                   |
| Minor units (paisa)     | NPR 1 = 100 paisa. Every money column is an integer `*_minor` in paisa, so Rs 250 is stored as 25000 ([ADR-0007](adr/0007-money-integer-minor-units.md))                                                                                                                                                                                                                                               |
| MRP                     | Maximum retail price, including all taxes (CPA s6(2)(j))                                                                                                                                                                                                                                                                                                                                               |
| Option axis             | An attribute a product's variants differ by, such as `apparel_size` or colour (`product_option_axes`). A product has 0–2 axes in R1                                                                                                                                                                                                                                                                    |
| Option signature        | The variant's option values as sorted `attribute_code:value_code` pairs joined by `\|`, empty for the default variant. It is unique among a product's active variants, so no two variants can have the same size and colour                                                                                                                                                                            |
| Order number            | `DN-XXXXXXX` for a parent order. Its shop orders are `DN-XXXXXXX-1`, `-2` and so on                                                                                                                                                                                                                                                                                                                    |
| Parent order            | An `orders` row: one checkout, by one customer, with one payment method. A gateway order (R1.1) has one payment, allocated across its shop orders; a COD order has one payment per shop order. Its status is derived from its shop orders                                                                                                                                                              |
| Payout                  | From R1.1: an approved transfer of a shop's positive balance to its verified payout account (`payouts`, `payout_entries`). Status goes `draft` → `approved` → `paid` or `failed`, or `draft` → `cancelled`                                                                                                                                                                                             |
| Platform settings       | `platform_settings`: tunable values such as SLAs, limits, rates and legal disclosures. Admins change them, and every change is audited                                                                                                                                                                                                                                                                 |
| Public ID               | An 8-character Crockford base32 product ID used in URLs (`/p/{slug}-{public_id}`), so a slug can change without breaking links                                                                                                                                                                                                                                                                         |
| Reservation             | Stock held for an order line (`inventory_reservations`). `held`: temporary during a gateway payment (R1.1); it expires at the provider session expiry plus 10 minutes [A-09]. `committed`: belongs to a placed order (COD commits at once, with no timer). `consumed`: used up when the shipment is shipped. `released`: returned to available stock on expiry, cancellation or rejection              |
| RTO (return to origin)  | An undelivered shipment going back to the shop: `delivery_failed` → `returning` → `returned_to_origin`. Resaleable units are restocked (FR-FUL-003)                                                                                                                                                                                                                                                    |
| Return window           | The number of days after delivery during which a return can be opened: `return_window_days`, default 7 [A-05]. Its end is stored on the shipment at delivery (`return_window_ends_at`), so a later change of the setting does not move it. The shop order completes after the window closes (FR-ORD-006)                                                                                               |
| Seller agreement        | The versioned contract between DripNepal and a shop. Acceptance is recorded in `shop_agreements` and is required before publishing (FR-SHOP-013)                                                                                                                                                                                                                                                       |
| Shop, vendor, seller    | A _shop_ is the storefront and tenant (`shops`). The _vendor_ is the business behind it. A _seller_ is an owner or staff member working in the shop's dashboard                                                                                                                                                                                                                                        |
| Shop order              | A `shop_orders` row: one shop's part of a parent order. It has its own status, shipment, commission and ledger entries, and shops see only their own                                                                                                                                                                                                                                                   |
| Stock drift             | A difference between the stock projection in `inventory_items` and the sum of `inventory_movements`. The FR-INV-005 job detects it                                                                                                                                                                                                                                                                     |
| Tax-inclusive price     | The final price the customer pays, including any VAT. It is the only price shown (REG-21)                                                                                                                                                                                                                                                                                                              |
| Vendor remittance       | A payment from a shop to DripNepal of the commission owed on COD sales, recorded in `vendor_remittances` with a `vendor_remittance` ledger entry (FR-LED-004; OD-05)                                                                                                                                                                                                                                   |

---

## Consistency notes for editor

1. **FR-ORD-007 stays R2; the R1 receipt is an email (resolved in 01, conditional item for [12](12-roadmap-and-backlog.md)).** ECA s8(3) and ECD s9(2) call for an invoice and receipt right after payment, including COD. R1 now covers the receipt through the COD `collected` receipt email ([05 §6.5](05-order-payment-and-inventory-lifecycles.md#65-payment-cod); AC-FR-NOT-002-1, AC-FR-ORD-007-2), and vendors issue tax bills [A-16]. If [Open OD-26] makes DripNepal the issuer, FR-ORD-007 moves to R1 and [12](12-roadmap-and-backlog.md) must move its milestone (OD-26 blocks R1 launch in [risks-and-open-decisions.md](risks-and-open-decisions.md)).
2. **Advertisement (Regulation) Act 2076 has no VX item (partly resolved in 01; item for [risks-and-open-decisions.md](risks-and-open-decisions.md)).** REG-26 now states the s9(1), s9(2), s10(1) and s25(3) facts from the research ([research: nepal-regulatory-locale](research/nepal-regulatory-locale.md)) and says why it cites VX-03. The register's VX-03 asks only about the Privacy Act 2075, and its §3.2 legal question pack does not mention the Advertisement Act. The register should either widen VX-03 to "Privacy Act 2075 and Advertisement (Regulation) Act 2076 consent rules" or add a new VX item, and then REG-26 and FR-IAM-013 follow it. Done in the consistency review, 2026-09-30: the register widened VX-03 to the Advertisement (Regulation) Act 2076 and lists the Act in its §3.2 question pack ([risks §3.1](risks-and-open-decisions.md#31-register)), so REG-26 now cites VX-03 without the caveat.
3. **ECD s8(1) "encrypted" versus one-way password hashing (resolved in 01; item for [risks-and-open-decisions.md](risks-and-open-decisions.md)).** REG-14 now states the question for counsel, the design choice (scrypt hashing is kept whatever the answer) and the verification test, and cites VX-02 and VX-03 as NFR-SEC-008 and the register do. The register's §3.2 legal question pack does not yet list "does a one-way salted hash meet 'encrypted form' for passwords (Directive 2082 s8(1))?". It should be added under VX-02. Done in the consistency review, 2026-09-30: the register's VX-02 row and its §3.2 question pack now ask it. Done in the consistency review, 2026-09-30: NFR-SEC-008 cited only VX-03, so the first sentence of this note was wrong until this review; it now cites VX-02 and VX-03, as REG-14 does ([07](07-security-threat-model-and-permissions.md) note 13).
4. **CPA s14(5) 15-day window for sealed goods (resolved in 01, conditional item for [04a](04a-data-dictionary-tables.md)).** The question belongs to OD-06, not OD-07: the register lists "15 days for sealed goods" among the OD-06 options. Section 4.6 now says so. If OD-06 adopts it, [04a §15.1](04a-data-dictionary-tables.md#151-platform_settings) needs a second key (for example `sealed_return_window_days`) and a product-level "sealed" flag, and [05 §6.6](05-order-payment-and-inventory-lifecycles.md#66-returnrequest-r1-support-created-r2-self-serve) needs the matching precondition.
5. **Late-delivery cancellation (ECA s16(d), s16(g)) now has an acceptance criterion (AC-FR-ORD-005-4).** A shop order is late when it is not `delivered` by `est_max_days_snapshot` days after entering `awaiting_acceptance` [Assumption on the start point]. [02](02-user-journeys-and-acceptance-criteria.md) J-07 and J-19 need a "delivery is late" step, and [05](05-order-payment-and-inventory-lifecycles.md) should confirm the start point and the support-case category `delivery`. Done in the consistency review, 2026-09-30, for 01 and 05: [05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder) decided the start point (`orders.placed_at` for COD, the paying capture for gateway orders), the category `delivery` and that a same-day promise counts as one 24-hour period (T-ORD-010); AC-FR-ORD-005-4 now cites it and drops the start-point assumption. 02 J-07 and J-19 have the step and the entry point; J-07 step 5 still says "[Assumption on the start point, owned by 01]" and should cite 05 §6.1. Done in the consistency review, 2026-09-30: 02 J-07 step 5 cites 05 §6.1 (note 18).
6. **ECD s14 inspection and supervision records (resolved in 01; small item for [11](11-deployment-and-operations.md)).** REG-18 now says they are kept outside the application in a restricted company document folder, one folder per inspection, for at least 5 years, owned by the product owner, with a list of the extracts handed over under REG-19 [Assumption]. No table is needed in [04](04-domain-model-and-data-dictionary.md). [11](11-deployment-and-operations.md) should name the folder's location and access rule in the operations runbook. Done in the consistency review, 2026-09-30: [11](11-deployment-and-operations.md) keeps them in the `Records/Inspections/` folder of its company document folder, with owner and access rules.
7. **REG and SM ID series (resolved in 01; items for [07](07-security-threat-model-and-permissions.md), [12](12-roadmap-and-backlog.md) and [risks-and-open-decisions.md](risks-and-open-decisions.md)).** Sections 9.1 and 10.1 now declare REG-01 to REG-32 and SM-01 to SM-21 as stable, never-renumbered IDs that are not FR IDs. The threat model in [07](07-security-threat-model-and-permissions.md) should cite REG-13, REG-14, REG-15, REG-24 and REG-32. The traceability matrix in [12](12-roadmap-and-backlog.md) should map each REG ID to its implementing FRs and milestone. The register currently cites no REG IDs; its VX-02 to VX-05, VX-08 and VX-09 rows could cite the REG statements they close. Status in the consistency review, 2026-09-30: 07 cites REG-13, REG-14, REG-15, REG-24 and REG-32, and the register's VX-02 to VX-05, VX-08 and VX-09 rows name the REG IDs they close. 12 has no REG → FR mapping yet; that item stays open. Done in the consistency review, 2026-09-30, as a decision: [12 §8](12-roadmap-and-backlog.md#8-expanding-this-document) (12 note 14 (a)) gives the full version's traceability matrix a REG column, and its REG and SM map lists each REG ID with the FRs and NFRs its section 9 statement names and its milestone, checked against section 9.8. The map itself is still a full-version item of 12.
8. **Browse-to-cart counting has no event table (decided in 01; item for [11](11-deployment-and-operations.md) and [04](04-domain-model-and-data-dictionary.md)).** Section 10.1 now says a daily job counts product-page and checkout-review responses in the redacted request logs and keeps only daily totals per platform, shop and category, with no per-person data. Where those totals live is open: [11](11-deployment-and-operations.md) either keeps them in the log or metrics tool, or [04](04-domain-model-and-data-dictionary.md) adds a daily aggregate table (for example `metric_daily_counts`). SM-03 and SM-05 cannot be computed for the week-8 review unless request logs are kept at least 1 day and the daily totals at least 8 weeks. Done in the consistency review, 2026-09-30: [11 §9.4](11-deployment-and-operations.md#94-where-sm-03-and-sm-05-page-view-totals-live) chose a daily aggregate table (proposed `page_view_daily_totals`, kept for the life of the platform) filled by in-memory counters in `web`, not a count over the logs. Section 10.1 now describes that mechanism. [04](04-domain-model-and-data-dictionary.md) and [04a](04a-data-dictionary-tables.md) still need the table. Done in the consistency review, 2026-09-30: [04a §15.6](04a-data-dictionary-tables.md#156-page_view_daily_totals-proposed) defines the proposed table (rows per platform, shop or leaf category; checkout-review rows are platform only [Assumption]), 04 lists it, and section 10.1 links 04a §15.6 as the definition.
9. **Whole-order rejection reason.** 01 now uses `cannot_fulfil`, as [04a](04a-data-dictionary-tables.md) (`shop_orders.rejection_reason` CHECK) and [05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder) do. [02](02-user-journeys-and-acceptance-criteria.md) J-12 step 5 still lists `cannot_deliver`. Done in the consistency review, 2026-09-30: 02 J-12 step 5 now lists `cannot_fulfil`.
10. **Refund deadline start point.** AC-FR-RET-007-1 said 7 days after the return is `received`. It now follows [05 §11](05-order-payment-and-inventory-lifecycles.md#11-legal-overlays) and [04a](04a-data-dictionary-tables.md) (`return_requests.refund_due_at` = approval + 7 days; `refunds.due_at` = creation + 7 days for other refunds). The research ([research: nepal-regulatory-locale](research/nepal-regulatory-locale.md)) quotes Directive 2082 s9(3) only as "must be made within 7 (seven) days", with no start point, so counsel must confirm the start under [Verify-external VX-02]. [02](02-user-journeys-and-acceptance-criteria.md) already says "within 7 days of acceptance", which matches. Done in the consistency review, 2026-09-30: the register's VX-02 row asks when the 7 days start.
11. **Acceptance-timeout scheduling.** 01 follows [05 §8.11](05-order-payment-and-inventory-lifecycles.md): a delayed job at `acceptance_due_at` plus a 15-minute sweeper, and a reminder at `acceptance_due_at − least(24 h, vendor_acceptance_sla_hours / 2)` ([05 §4.7](05-order-payment-and-inventory-lifecycles.md#47-what-runs-after-commit)). [03](03-system-architecture.md) (job table: `orders.acceptance-timeout`, cron every 5 min) and [02](02-user-journeys-and-acceptance-criteria.md) J-12 step 10 (every 5 minutes) differ. Job names also differ in separator: 05 uses `orders.acceptance_timeout`, 03 uses `orders.acceptance-timeout`. Done in the consistency review, 2026-09-30, except one item: 03 now names `orders.acceptance_timeout` with the 15-minute sweeper and the reminder formula, and 02 J-12 uses the sweeper. 02 J-12 step 10 still sends the reminder at `acceptance_due_at − 24 h`. Done in the consistency review, 2026-09-30: 02 J-12 step 10 uses the reminder formula (note 18).
12. **Drift-check time.** 01 now says 02:30 Asia/Kathmandu, as [05 §5.10](05-order-payment-and-inventory-lifecycles.md#510-drift-detection-and-repair) does. [03](03-system-architecture.md) lists `inventory.drift-check` at 03:00. Done in the consistency review, 2026-09-30: 03 lists `inventory.drift_check` at 02:30.
13. **Inventory adjustment reasons.** 01 now uses the [05 §5.2](05-order-payment-and-inventory-lifecycles.md#52-movement-kinds) list (`received_stock`, `damaged`, `lost`, `found`, `sold_offline`, `data_entry_error`). `correction` is a movement kind reserved for `platform_admin` drift repair, not a vendor adjustment reason. [04a](04a-data-dictionary-tables.md) should check `inventory_movements.reason_code` against this list. Done in the consistency review, 2026-09-30: [04a](04a-data-dictionary-tables.md) `inventory_movements_reason_code_check` follows the 05 §5.2 list, with `correction` (reason `drift_repair`) for admins only.
14. **Delivery estimate range.** AC-FR-SHOP-004-1 said 1–30 days; [04a](04a-data-dictionary-tables.md) allows `est_min_days` ≥ 0 (same-day). 01 now says 0–30. Done: 01, 04a and 05 agree (0 means same-day).
15. **Paying foreign-currency invoices (new; item for [risks-and-open-decisions.md](risks-and-open-decisions.md)).** Every provisional provider (hosting, database, storage, email, error tracking) bills in USD or EUR by card, as recorded in VX-15. Whether DripNepal can pay them from Nepal within NRB foreign-exchange rules and card limits is unconfirmed. The register mentions it only inside the VX-15 evidence text ("paying from Nepal under NRB foreign-exchange limits is unconfirmed"; verifier "product owner (card and FX)"). There is no OD, no risk row, and no entry in the §3.2 question packs, and VX-15's question ("hosting prices, limits, latency and billing feasibility") does not name it. Section 11.1 now lists it as a dependency blocking M7 launch readiness. The register should add a risk row (launch blocked, or an unpaid bill suspends production) and either a separate VX item or an explicit VX-15 sub-question for the product owner and the bank. The reverse-charge VAT on these bills (VAT Act s8(2)) is already covered by R-26 and VX-05. Done in the consistency review, 2026-09-30: the register added risk R-32 and a card-and-FX sub-question to VX-15. Done in the consistency review, 2026-09-30: the section 11.1 row now blocks the M5 exit for the FX route (before the staging server and the first paid plan, [11 §1.8](11-deployment-and-operations.md#18-paying-for-it-from-nepal-r-32-vx-15)) and M7 launch readiness for prices, limits and latency, with free tiers until the staging server, as [risks §5](risks-and-open-decisions.md#5-decisions-that-block-implementation-by-milestone) (M5 exit) and 00 VX-15 do; [ADR-0016](adr/0016-hosting-single-region-portable.md) follows in the cross-doc check.
16. **Blocking milestones in section 11.1 now follow [risks-and-open-decisions.md](risks-and-open-decisions.md).** The legal, accountant and UI-kit rows previously gave only part of the register's "Blocks" column (for example "M4 UI work" for OD-22 and VX-13, where the register says M2 dashboard UI and M4 storefront UI). A product-owner business-decisions row (OD-04, OD-05, OD-06, OD-14, OD-15, OD-18, OD-19, OD-20, gate G6) was added. OD-05 and OD-11 block M2 exit as well as launch, because they go into the seller-agreement text ([risks §5](risks-and-open-decisions.md#5-decisions-that-block-implementation-by-milestone)). Done in the consistency review, 2026-09-30: three cells still differed from the register and now follow [risks §2.2](risks-and-open-decisions.md#22-decision-table) and §5. The business-decisions row gives OD-06 at the M6 exit (values) and the M8 exit (hold revision) instead of M7; the accountant row gives OD-26 at the M6 exit, with code proceeding on the order-receipt default, instead of blocking M6 code; and the legal row adds VX-03 at the M6 exit (vendor visibility, with OD-17).
17. **Parent-order payment cardinality in the glossary.** The glossary said a parent order has "one payment". [05 §4](05-order-payment-and-inventory-lifecycles.md) (placeOrder step 9) creates one COD `payments` row per shop order, and one gateway payment per parent order with allocations. The glossary now says "one payment method" and states both cases. Other documents that say "one payment per order" without the COD exception should be checked by the editor. Done in the consistency review, 2026-09-30: no other document says "one payment per order" without the COD case.
18. **Consistency review follow-ups for other documents (2026-09-30).** This document now carries the audit 1 and audit 4 follow-ups and the doc 10 and doc 12 requests: the reminder formula (A1-021), the drift reservation check and repair (A1-036, A1-038), the stored return window (A1-042), `not_collected` timing (A1-048), late capture (A1-047), the remittance default (A1-064), the `below_reserved` split (A1-082), the same-day late rule (A1-084), refund timeouts (A1-013), session ID rotation (A4-063), reinstatement (A4-083), the MFA lock (A4-077), `acceptSellerAgreement` (A4-089), the reveals (A4-007), the payouts the kill switch blocks (A4-010), the two-path T-SEC-010 result, the T-UI and T-IAM-103 IDs, and "M9 and later". Still needed elsewhere:
    - [02](02-user-journeys-and-acceptance-criteria.md): AC-J00-03 and AC-J17-01 take the two-path T-SEC-010 result of AC-FR-IAM-006-2. The J-17 recovery step reinstates to `pending_verification` when the email was never verified (AC-FR-IAM-006-4). J-13 step 5, AC-J13-09 and the J-20 preconditions read the stored `shipments.return_window_ends_at`. J-11 (stock below reserved) gives `reserved_committed` with order links and `reserved_held` as a count only. AC-J14-10 takes the OD-49 wording of AC-FR-SHOP-010-2. J-12 step 10 uses the reminder formula of AC-FR-ORD-004-2. J-07 step 5 cites 05 §6.1 for the late start point (note 5). Done in the consistency review, 2026-09-30: 02 carries all of these (AC-J00-03 and AC-J17-01 give the two-path result, J-17 reinstates to `pending_verification`, J-13, AC-J13-09 and J-20 read the stored window, J-11 gives the `below_reserved` split, AC-J14-10 uses the OD-49 wording, J-12 step 10 uses the reminder formula, and J-07 step 5 cites 05 §6.1).
    - [04a](04a-data-dictionary-tables.md): §6.4 names `acceptSellerAgreement` as a writer of `shop_agreements` besides `applyForShop`. §6.7 (`account_number_last4`, "only the owner can read") and §12.4 take the OD-49 wording. 04 and 04a add the proposed `page_view_daily_totals` table of [11 §9.4](11-deployment-and-operations.md#94-where-sm-03-and-sm-05-page-view-totals-live) (note 8). Done in the consistency review, 2026-09-30: §6.4 names `acceptSellerAgreement`, §6.7 and §12.4 name the audited staff reveals [Open OD-49], and §15.6 defines the table.
    - [05](05-order-payment-and-inventory-lifecycles.md): §5.10 names the stock-drift drill `T-OPS-003`, its number in [10 §6.8](10-testing-and-quality-gates.md#68-notifications-administration-and-operations-t-not-t-adm-t-ops), not `T-OPS-002`. Done in the consistency review, 2026-09-30: 05 no longer cites `T-OPS-002`, and its traceability row for FR-INV-005 cites `T-OPS-003`.
    - [06](06-api-design.md) and `openapi.yaml`: the `below_reserved` 409 of `adjustInventory` and `stocktakeInventory` carries `reserved_committed` and `reserved_held` ([05 §8.13](05-order-payment-and-inventory-lifecycles.md#813-stock-adjusted-below-reserved)). `RefundRecipientDetails` ("never returned in full") takes the OD-49 wording. Done in the consistency review, 2026-09-30: [06 §5.1](06-api-design.md#51-shape) and [§14.3](06-api-design.md#143-inventory-adjustment-and-a-stocktake-conflict) and `openapi.yaml` (`ProblemErrorItem` and the `adjustInventory` and `stocktakeInventory` descriptions) give `reserved_committed`, `committed_shop_orders` (proposed) and `reserved_held`, and `RefundRecipientDetails` names the audited `revealRefundRecipient` (proposed) [Open OD-49] instead of "never returned in full".
19. **Decisions taken in the consistency review, 2026-09-30 [Assumption; the product owner may reverse them].** (a) Gate G1 adds T-SEC-006, so customer ownership of addresses, support cases, cart lines and the checkout `address_id` gates launch as orders (T-SEC-002) do, and NFR-SEC-002 cites both (A4-105). T-SEC-006 is already an M1, M5 and M6 exit test in [12](12-roadmap-and-backlog.md), so the gate adds no work. [10 §5.2](10-testing-and-quality-gates.md#52-release-gates) (R1 launch G1 row), [12 §5.7](12-roadmap-and-backlog.md#57-m7-ledger-admin-ops--launch-readiness-r1-launch-gate) (the G1 list in the exit criteria) and [07 §7.5](07-security-threat-model-and-permissions.md#75-pre-release-security-checklist) item 1 should add T-SEC-006. (b) AC-FR-REV-001-1 adopts the 07 exclusion of order items whose delivered units were all returned (A4-049), because a buy, review and return cycle would make fake reviews free (ECA s16(f)). [07 TM-21](07-security-threat-model-and-permissions.md#tm-21-review-abuse-and-fake-reviews-r2) can drop "proposed, not in 01". (c) AC-FR-IAM-007-4 (per-account MFA lock) and AC-FR-SHOP-010-2 and AC-FR-RET-001-3 (staff reveals) follow the recommended options of OD-50 and OD-49, which are still Proposed. If the product owner picks option (b) of either, these criteria revert. Done in the consistency review, 2026-09-30: for (a), [10 §5.2](10-testing-and-quality-gates.md#52-release-gates) (the G1 row), [12 §5.7](12-roadmap-and-backlog.md#57-m7-ledger-admin-ops--launch-readiness-r1-launch-gate) (the G1 list) and [07 §7.5](07-security-threat-model-and-permissions.md#75-pre-release-security-checklist) item 1 list T-SEC-006; for (b), [07 TM-21](07-security-threat-model-and-permissions.md#tm-21-review-abuse-and-fake-reviews-r2) cites AC-FR-REV-001-1 and no longer says "proposed, not in 01". (c) stays open with OD-49 and OD-50.
20. **Requests from finished documents, applied in the consistency review (2026-09-30).** AC-FR-IAM-001-4 and AC-FR-CHK-002-3 now reject server-owned fields with 422 `unknown_field`, as [06 §3.5](06-api-design.md#35-input-validators-are-allowlists) decided (06 note 6). AC-FR-CHK-001-4 names the kill-switch answer, 503 `PROVIDER_UNAVAILABLE` ([06 §5.2](06-api-design.md#52-codes); 03 note 12). AC-FR-MED-001-1 uses the 10-minute upload URL of [03 §3.5](03-system-architecture.md#35-object-storage-layout) and ADR-0013 (08 note 5). NFR-AVAIL-001 and SM-16 measure `/health/live`, because [11 §7.1](11-deployment-and-operations.md#71-endpoints) keeps `/health/ready` internal (11 notes 35 and 82). Those notes, 06 notes 7 and 25 and the 06 §4.2 sentence on AC-FR-IAM-006-2, and 08 note 30 can be marked done in a later pass. Still open: 07 note 3 asks for a requirement on vendor visibility of customer contact ([07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data)); section 1.3 adds no new FR IDs, so the product owner decides whether an acceptance criterion under an existing FR carries it. Done in the consistency review, 2026-09-30: the product owner decided on 2026-10-01 to add an FR. FR-ORD-008 states the 07 §5.2 rule without changing it, section 1.3 records the exception, and REG-13 and REG-24 list it.
21. **Leftover follow-ups applied in the consistency review (2026-09-30), with the decisions of 2026-10-01.** FR-ORD-008 is new (product owner decision, 2026-10-01; note 20). AC-FR-CAT-011-1 uses the strong `ETag: "<version>"` and strong `If-Match` comparison of the tech lead decision of 2026-10-01 ([06 §8](06-api-design.md#8-concurrent-edits-etag-and-if-match)). NFR-SEC-008 cites VX-02 and VX-03 (note 3). NFR-PERF-001 and NFR-NET-001 call the Lighthouse run report only (T-PERF-003), as [10 §3.7](10-testing-and-quality-gates.md#37-contract-accessibility-and-performance) and [08 §10.1](08-ui-ux-and-design-system.md#101-budgets) do. NFR-AVAIL-002 adds the monthly dump-restore check of [11 §11.6](11-deployment-and-operations.md#116-restore-drills-t-ops-001), as ADR-0016 does. FR-ADM-010, FR-ADM-011 and NFR-AVAIL-003 cite T-OPS-021, T-UI-033, T-NOT-001 and T-OPS-022 instead of test areas. AC-FR-ADM-007-2 and AC-FR-ADM-009-1 point to [Open OD-45]. Section 10.1 links [04a §15.6](04a-data-dictionary-tables.md#156-page_view_daily_totals-proposed) as the definition of `page_view_daily_totals` (note 8). Still needed elsewhere:
    - [07](07-security-threat-model-and-permissions.md): §5.2 opens with "No FR in 01 states this rule"; it can cite FR-ORD-008 instead, and notes 3 and 13 can be marked done. Done in the consistency review, 2026-09-30: [07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data) cites FR-ORD-008, and 07 notes 3 and 13 are marked done.
    - [12](12-roadmap-and-backlog.md): the §5.6 M6 vendor bullet can list FR-ORD-008 beside the customer-contact masking it already schedules. Done in the consistency review, 2026-09-30: [12 §5.6](12-roadmap-and-backlog.md#56-m6-order-processing--fulfillment-r1) lists FR-ORD-008 beside the masking.
    - [10](10-testing-and-quality-gates.md): the §6.4 `T-SEC-033` row can name FR-ORD-008 beside 07 §5.2. Done in the consistency review, 2026-09-30: the `T-SEC-033` row names FR-ORD-008.
    - [02](02-user-journeys-and-acceptance-criteria.md): the J-12 row of the §2 journey index and the J-12 "Related FRs" row can add FR-ORD-008, and AC-J12-02 can cite it. Done in the consistency review, 2026-09-30: all three name FR-ORD-008.
    - [06](06-api-design.md) and `openapi.yaml`: the note 18 bullet is still open in part. The `below_reserved` 409 of `adjustInventory` and `stocktakeInventory` (06 §14.3 and the two operation descriptions in `openapi.yaml`) does not yet give `reserved_committed` and `reserved_held`. `RefundRecipientDetails` in `openapi.yaml` already says "a staff reveal is proposed (OD-49)"; it can name the audited reveal `revealRefundRecipient` (proposed) of [07 §5.5](07-security-threat-model-and-permissions.md#55-encryption). Done in the consistency review, 2026-09-30: [06 §5.1](06-api-design.md#51-shape), [§14.3](06-api-design.md#143-inventory-adjustment-and-a-stocktake-conflict) and `openapi.yaml` give the three `below_reserved` members, and `RefundRecipientDetails` names `revealRefundRecipient` (proposed) [Open OD-49] (note 18).
22. **Cross-doc check (2026-10-01).** Applied here, following the owners and the decisions of the cross-doc check (2026-10-01). AC-FR-RET-001-1 takes the refundable amount of [05 §6.7](05-order-payment-and-inventory-lifecycles.md#67-refund) (the shop order's refunds not `cancelled` are subtracted, and shipping is refunded at most once) and the decision that the server computes every line amount. AC-FR-RET-006-1 takes the return quantity limit of [05 §6.6](05-order-payment-and-inventory-lifecycles.md#66-returnrequest-r1-support-created-r2-self-serve). AC-FR-ORD-005-2 lets staff cancel only from `awaiting_acceptance`, or from `accepted` with the shipment `pending` or `packed` ([05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder)). AC-FR-SHOP-007-3 follows [05 §8.10](05-order-payment-and-inventory-lifecycles.md#810-shop-suspension-while-orders-remain-open) for a frozen shop, and AC-FR-SHOP-007-1 names `suspension_mode`. AC-FR-PAY-003-1 uses the lookup cadence of [05 §9.4](05-order-payment-and-inventory-lifecycles.md#94-reconciliation-schedule). Decisions of 2026-10-01: AC-FR-IAM-007-5 makes the host-access procedure of [11 §14.6](11-deployment-and-operations.md#146-recovery-procedures-that-need-host-access) the only R1 reset of a lost staff authenticator; AC-FR-IAM-001-6 says the `/legal` terms and privacy pages ship in M1 with draft versions; AC-FR-CAT-005-1 names the 409 for product, variant and media edits while `pending_review`, `archived` or `blocked`; AC-FR-CHK-001-3 gives `quoteCheckout` a 200 with a per-shop `delivery_not_available` problem and keeps the 422 on `placeOrder`. AC-FR-ADM-002-1 names the reveal `revealUserContact` (proposed in [07 §4.5](07-security-threat-model-and-permissions.md#45-operation--permission-condensed)). AC-FR-SHOP-002-3 gives the 20 to 2,000 characters of [04a §6.5](04a-data-dictionary-tables.md#65-shop_review_decisions), and gate G5 and section 11.1 name the first seller agreement by its effective date ([04a §6.4](04a-data-dictionary-tables.md#64-shop_agreements)) instead of "version 1". Section 11.1 follows the register (notes 15 and 16). NFR-PERF-001 and P4 follow [11 §12.3](11-deployment-and-operations.md#123-performance-targets) for the weekly figure until a real-user mechanism is defined. REG-18 cites the [04 §19.3](04-domain-model-and-data-dictionary.md#193-retention-schedule) schedule (7 years after the closing event, A-37), so [11](11-deployment-and-operations.md) note 11 can be marked done. AC-FR-SHOP-010-3 already agreed with the decision to verify payout accounts on `/admin/payouts` (finance holds `platform.payouts.approve` and no shops permission); 01 names no page. Done in the consistency review, 2026-09-30: AC-FR-SHOP-007-1 gives the suspension reason 20 to 2,000 characters, as the [04a §6.5](04a-data-dictionary-tables.md#65-shop_review_decisions) `CHECK` and `suspendShop` in [06 §13.6](06-api-design.md#136-admin) do (low finding A2-131). Still needed elsewhere:
    - [06](06-api-design.md) and `openapi.yaml`: §13.8 had no row for `revealUserContact` ([07](07-security-threat-model-and-permissions.md#consistency-notes-for-editor) notes 16 and 25). Done in the consistency review, 2026-09-30: [06 §13.8](06-api-design.md#138-proposed-operations) adds the proposed row (`POST /api/v1/admin/users/{userId}/contact-reveal`, `allOf` of `platform.users.view` and `platform.support_cases.manage`, no `Idempotency-Key`, no step-up, audit `user.contact_reveal` (proposed), R1·M1). Done in the consistency review, 2026-09-30: in the cross-doc check, stage B follow-up (2026-10-01), `openapi.yaml` lists `revealUserContact` in `x-pending-operations` (its notes 38 and 41).
    - [12](12-roadmap-and-backlog.md): §5.1 should schedule the `/legal/{documentSlug}` terms and privacy pages with draft versions in M1, as [08 §2.2](08-ui-ux-and-design-system.md#22-storefront-and-public-pages) already does. Done in the consistency review, 2026-09-30: [12 §5.1](12-roadmap-and-backlog.md#51-m1-identity--accounts-r1) schedules them in M1, with the final texts in M7 (gate G4).
23. **Final review of the consistency review (2026-09-30, with the decisions of 2026-10-04).** AC-FR-SHOP-002-5 adds the rule that a shop-application decision is checked against the version the reviewer loaded: `approveShopApplication` and `rejectShopApplication` are ⟳ on `shops.version`, so an owner edit made during review answers 412 `VERSION_CONFLICT` and is reviewed again (decision of 2026-10-04; [06 §8](06-api-design.md#8-concurrent-edits-etag-and-if-match), [02](02-user-journeys-and-acceptance-criteria.md) J-08, [10 §6.5](10-testing-and-quality-gates.md#65-shops-catalog-and-media-t-shop-t-cat-t-med) `T-SHOP-110`). The §6 capability row 10 gives FR-ORD-001…008, because FR-ORD-008 was added on 2026-10-01 (§1.3).
24. **Courier integration and order verification (2026-11-05).** OD-56 moves FR-FUL-004 from R3 to R1 (Must) with a reduced scope, and OD-57 adds FR-ORD-009 (Should) ([risks §2.3](risks-and-open-decisions.md#23-decision-log), [ADR-0019](adr/0019-courier-integration-in-r1.md)). Applied here: §2.4 item 4, the §2.5 principle, the §4.1 assumption row, §4.3 consequence 6 (platform-owned accounts, OD-58), §4.5, §4.7, §5.1, the §5.2 Orders row, the §5.4 non-goal (now courier selection and more couriers), §6 row 10 and §11.1. FR-FUL-004 keeps its heading so that links to its anchor still work. Their operations are designed with M6 and added then to [06 §13](06-api-design.md#13-endpoint-catalogue) and `openapi.yaml`; the journeys of 02 (J-12, J-13) and the test IDs of 10 §6 follow with the data-model change.
25. **Courier path follow-ups (2026-11-05).** AC-FR-INV-005-1 now says "whose shipment has left (`shipped` or later)", because a courier booking keeps its reservations until pickup, and AC-FR-ORD-005-2 says a courier booking not yet picked up is cancelled first, as [05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder) owns (OD-56).
26. **Framework baseline (2026-11-20).** The §9 framework-baseline row says the OD-25 spike passed: adapter 5, Inertia 3 and `@adonisjs/vite` 6 are installed ([ADR-0020](adr/0020-inertia-3-adapter-5.md)).
27. **R1 offers shop-owned courier accounts only (2026-11-21).** OD-58 was decided for R1 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)): §2 consequence 6, the M6 paragraph after it, AC-FR-FUL-004-1, AC-FR-FUL-004-5 and the §11.1 courier row say that R1 offers the `manual` and `vendor` modes, and that platform-owned accounts wait for a later release. FR-FUL-004 keeps its scope and priority.
28. **Locations dataset (2026-11-22).** The VX-10 row of the external-dependency table records that the location seeds are built, the licences of the English-name sources, and that Nepal Post's reuse terms are still unchecked ([04 §21.4](04-domain-model-and-data-dictionary.md#214-locations-dataset-vx-10)).
29. **OD-58 re-decided (2026-11-22).** §4.3 item 6, §4.5, AC-FR-FUL-004-1 and AC-FR-FUL-004-5 and the courier row of §11.1 follow the product owner's new R1 ruling ([risks §2.3](risks-and-open-decisions.md#23-decision-log)): a platform-owned NCM account for shops with no active account of their own, COD remitted to DripNepal (option (b)), and live COD on it off behind `platform_account_cod_enabled` (proposed) until OD-58's conditions are met. The product owner's answers on VX-17 and VX-18 are recorded as [Confirmed]; NCM's written answers are still awaited.
30. **OD-24 and OD-50 decided (2026-11-22).** The product owner chose the recommended options ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). §4.1's 18+ row and §9.4's REG-25 drop the `[Open OD-24]` label; OD-24 is decided for the build, and counsel's VX-03 answer can reopen it before the M1 exit. AC-FR-IAM-007-4 keeps "for that account" and drops `[Open OD-50]`, which closes the OD-50 part of note 19 (c); the OD-49 part stays open.
31. **Account email retries and logs (2026-11-22).** AC-FR-NOT-001-2 said "up to 5 retries"; [03 §9](03-system-architecture.md#9-asynchronous-work), which owns the retry settings, gives `notifications.send_email` 8, so the AC cites it. AC-FR-NOT-001-3 said logs hold a hash of the address; [09 §7.2](09-code-structure-and-engineering-standards.md#72-redaction-paths) logs neither the address nor its hash, and the hash is kept only in `notification_deliveries.to_address_hash`, so the AC follows 09. Found while building M1 part 1b ([09 note 115](09-code-structure-and-engineering-standards.md#consistency-notes-for-editor)).
32. **Verification links (2026-11-23, M1 part 2a).** AC-FR-IAM-002-4 said an expired or consumed link shows the resend page, while [02 AC-J04-06](02-user-journeys-and-acceptance-criteria.md#j-04-sign-up--verify) answers the same link again with "already verified" (200), as J-04's concurrency row does for a double click. The AC now separates the two: an expired or replaced link of an account still waiting shows the resend page; any link of an account already verified says so ([06 note 56](06-api-design.md#consistency-notes-for-editor)). FR-IAM-001 and FR-IAM-002 name their tests, `T-IAM-001` and `T-IAM-002`, registered in [10 §6.4](10-testing-and-quality-gates.md#64-security-and-identity-t-sec-t-iam), instead of "T-IAM area". The same day the tech lead ruled, not as an OD, that a new link is for signed-in users only ([risks §2.3](risks-and-open-decisions.md#23-decision-log)), so the AC's page offers a new link after sign-in instead of a resend button for everyone.
33. **A repeated verification link (2026-11-23, M1 part 2b).** AC-FR-IAM-002-4 said any link of an account already verified "says the email is already verified". `confirmEmail` answers the same 200 for the first and a repeated link, so the page built in M1 part 2b shows "Your email is verified" for both ([02 note 28](02-user-journeys-and-acceptance-criteria.md#8-consistency-notes-for-editor)); the AC now says that.
34. **"Two-step verification turned on" email (2026-11-23, M1 part 5).** [07 §3.9](07-security-threat-model-and-permissions.md#39-mfa-totp-for-platform-staff) and the `confirmTotpEnrollment` row of [06 §13.3](06-api-design.md#133-auth-and-self) email the staff member when TOTP is turned on, but AC-FR-NOT-001-1 listed no such template. It now does, as the owners require; the email is built in M1 part 5 (`identity.mfa_enabled`, [06 note 59](06-api-design.md#consistency-notes-for-editor)).
35. **How the MFA lock counts (2026-11-23, M1 part 5).** AC-FR-IAM-007-4 is unchanged. As built, its "more than 5 failed MFA attempts in 5 minutes" reads as [07 §3.9](07-security-threat-model-and-permissions.md#39-mfa-totp-for-platform-staff) now states it: the limiter charges each attempt before the check, so after 5 wrong codes in 5 minutes the next attempt is refused unchecked, whether its code is right or wrong, and that attempt starts the 15-minute lock, as the password re-entry limiter refuses the attempt after its 5th wrong password. An attempt that fails for another reason (a data fault) is not counted ([07 note 52](07-security-threat-model-and-permissions.md#consistency-notes-for-editor)). If the product owner wants the sixth code checked before the lock, 07 says how to change it.
36. **Single-seller launch (2026-11-23).** New §5.5 defines the release stage R1-S, the product owner's decision of 2026-11-23 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)): its label (a stage of R1, so the FRs it includes keep R1 as their release), its scope by area with the FRs it includes, partly where marked, what waits, the legal duties that do not wait, its gates (which of G1 to G10 apply, which wait, and the new S1 for OD-63) and the requirements it changes. §5.1 adds the R1-S row and node, §5.2 and §5.3 point to §5.5, and §1.3 says how an FR's release reads. §4.7 is renamed (no link pointed to its old anchor) and adds the dated revision of Q6; the §3.1 persona and the §6 row 1 rationale follow. §5.4's "Guest checkout" row is withdrawn, and the "DripNepal-owned stock" row and REG-01 record the conflict and point to [Open OD-63], which counsel answers before R1-S goes live; neither is decided here. FR-CHK-001, FR-CHK-007, FR-ORD-001 and FR-ORD-009 carry a note dated 2026-11-23 rather than rewritten criteria: the guest-path criteria are written with launch parts 4 to 6 ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)), because they depend on design choices those parts make (how a guest order is stored and found, the limits' keys, who records the phone confirmation). §11.1 says which dependencies R1-S needs. Round 2, after the Fable review: FR-ORD-006 (auto-complete) moves into the launch's Orders row, because without it every delivered order stays open and blocks the COD limit; FR-SHOP-004 is in full (the fallback fee, the estimate and the publish gate's shipping condition), FR-SHOP-013 partly (the business details), FR-ADM-005 and FR-ADM-008 join the Platform row and FR-ADM-004 waits. Dated notes on FR-IAM-002 (who may place an order; the unverified signed-in user is a part 4 design point), FR-CAT-005 and FR-SHOP-013 (the agreement condition of the publish gate does not apply to the owner's own shop; OD-63 may change this) and FR-CAT-012 (cancellation by phone or email until FR-ORD-002 ships); FR-ORD-009's note follows OD-44, decided 2026-11-23. §5.1 says the launch follows M1 parts 1 to 6b. Round 3, after the second Fable review: the agreement waiver and its dated notes on FR-CAT-005 and FR-SHOP-013 are withdrawn, because the `shops_require_agreement` trigger (INV-18) refuses an `active` shop without an agreement row; instead the operator step of launch part 1 records the owner's acceptance of the current version before activating the shop, so the publish gate and INV-18 are unchanged (§5.5's Shop, G5 and waits text say so). FR-ORD-009's note no longer fixes the route of the phone confirmation: it is a part 6 design point between a seller operation (proposed, recommended) and the platform action under OD-44's exception (a fresh `totp_code` per order).
37. **Owner-only profile fields (2026-11-23, R1-S part 1b).** FR-SHOP-003 gains a dated paragraph: AC-FR-SHOP-003-1 lets members with `shop.profile.manage` edit the return policy and the grievance contact, while AC-FR-SHOP-013-4 shows them, with the other AC-FR-SHOP-013-2 business details, to the owner only. Decided 2026-11-23 for R1-S part 1b, following AC-FR-SHOP-013-4: the owner alone reads and writes them ([06 note 64](06-api-design.md#consistency-notes-for-editor)); in R1-S the owner is the only member, so no one loses an edit. The return policy's display on product pages (AC-FR-CAT-012-2) is still reconciled in launch part 3. Whether an approved vendor may change the business type and identifiers without review is [OD-64](risks-and-open-decisions.md#22-decision-table).
38. **Derivative widths (2026-11-25, R1-S part 2d-ii).** AC-FR-MED-001-2 says a derivative is never wider than the image, so an image narrower than 320 px gets one at its own width, as the worker builds it ([03 note 42](03-system-architecture.md#consistency-notes-for-editor)).
39. **The gallery's rules (2026-11-26, R1-S part 2d-iii).** AC-FR-MED-002-1 says how `replaceProductMedia` reads "1–12 images": positions 1 to n, none needed while a draft, at least one once live (`published` or `unpublished`); AC-FR-MED-002-3 says a colour must be one of an active variant ([06 note 71](06-api-design.md#consistency-notes-for-editor)).
40. **The alt-text fallback without a colour (2026-11-26, R1-S part 2e-i).** AC-FR-MED-002-2 says what the storefront uses when an image has neither alt text nor a colour: the title alone, as the listing read model builds it ([04a §7.12](04a-data-dictionary-tables.md#712-product_listings-read-model), [04 note 55](04-domain-model-and-data-dictionary.md#consistency-notes-for-editor)).
41. **The publication gate built (2026-11-26, R1-S part 2e-ii).** AC-FR-CAT-005-2 names the error fields `publishProduct` gives for each missing item, including the category's required axes, and records that a draft is also checked as a new product is ([06 note 72](06-api-design.md#consistency-notes-for-editor)). AC-FR-SHOP-013-3 records that the agreement item accepts a version the platform still accepts (the current one, or an older one up to its `acceptedUntil`), and that a new version must wait for `acceptSellerAgreement`, without which no shop could accept it. AC-FR-CAT-008-3 records when the watch list applies: a draft published, or a live product changing brand, not a product already live when its brand joins the list. AC-FR-CAT-005-2 now names the agreement as AC-FR-SHOP-013-3 does. Submit for review is not built in R1-S, whose owner's shop is in `post` mode.
42. **OD-23 re-decided (2026-11-26).** The §11.2 "Public repository and licences" row says the code is proprietary, all rights reserved, with the source public, after the product owner replaced the MIT ruling of 2026-09-30 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). Every control must still hold with the source public.
43. **Paginated listings and private paths (2026-11-26).** AC-FR-SRCH-005-2 says that a later page of an unfiltered listing names itself as canonical, because Google advises against using the first page as the canonical of a paginated sequence; a non-default `per_page` counts like a filter, and a page past the last one, or a filtered view with no matches, is `noindex`. [ADR-0017](adr/0017-product-urls-public-id.md) decision 8 owns the rules and records, in a dated note, that the private and non-content pages now answer with `X-Robots-Tag: noindex` instead of being disallowed in `robots.txt`, where a crawler would never see the `noindex`.
44. **Search as built (2026-11-27, R1-S part 3b).** AC-FR-SRCH-002-1 is partly built: the search document, 04a §7.12's `search_tsv`, holds the title, the brand, the category names and the shop name, not the attribute labels the criterion names. ADR-0014 decision 2 and 04a never had them, so narrowing the criterion or adding them to the generated column is the new [OD-66](risks-and-open-decisions.md#22-decision-table). AC-FR-SRCH-002-2 records the typo fallback's word similarity and its threshold (00 A-64). AC-FR-SRCH-002-3 is built with one sample on the test database, a Devanagari word found in a title and in a brand name by an exact query (`T-CAT-003`); ADR-0014 decision 5's real samples remain ([06 note 74](06-api-design.md#consistency-notes-for-editor)).
45. **The seller product form's choices (2026-11-27, R1-S part 2f-ii).** FR-CAT-002's header named `listAttributes` as the operation of J-10. The seller form reads its choices as page props (the active leaves with their effective attribute rules, the attributes they name, the active brands; [08 §2.5](08-ui-ux-and-design-system.md#25-seller-dashboard-sellershopslug)), because `listAttributes`, built in R1-S part 3a, serves the storefront's filterable attributes without the rules' `usage` and `is_required`. The header now says so; 02 J-10 follows (02 note 35).
46. **The return policy on the storefront (2026-11-27, R1-S part 3c).** AC-FR-SHOP-013-4 kept every AC-FR-SHOP-013-2 business detail, the return policy text among them, off public pages, while FR-SHOP-003, AC-FR-CAT-012-2 and AC-FR-SRCH-003-1 show the shop's return text on the product and shop pages. The product owner decided on 2026-11-27 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)) that the storefront shows it; the other business details and the grievance contact stay owner-only, and in the seller area the return policy is still the owner's alone (the decision of 2026-11-23, note 37), so `getSellerShop` and the settings page are unchanged. FR-SHOP-003's dated paragraph records the outcome. `getProduct` answers it ([06 note 76](06-api-design.md#consistency-notes-for-editor), [07 note 69](07-security-threat-model-and-permissions.md#consistency-notes-for-editor)).
47. **Filters the path sets (2026-11-27, R1-S part 3d-i-a).** AC-FR-SRCH-001-1 says a page does not offer a filter its path already sets: `/men`, `/women` and the navigation entries such as `/men/t-shirts` fix the audience, so their pages take no `audience` parameter ([08 note 98](08-ui-ux-and-design-system.md#consistency-notes-for-editor)).
48. **JSON-LD offers of a product with axes (2026-11-27, R1-S part 3d-ii-a).** AC-FR-SRCH-005-4 asks for a price; a product with option axes has no default variant, so its `offers` is an `AggregateOffer` with the lowest and highest variant prices ([02 note 38](02-user-journeys-and-acceptance-criteria.md#8-consistency-notes-for-editor), [08 note 102](08-ui-ux-and-design-system.md#consistency-notes-for-editor)).
49. **The sitemap as built (2026-11-27, R1-S part 3d-iii-a).** AC-FR-SRCH-005-3 is built: `catalog.generate_sitemap` writes, nightly, the home page, the navigation entries whose page answers, the listed categories and the listed products, on canonical URLs, in files of at most 50,000 URLs under an index. Active shops are left out while `/shops/{shopSlug}` waits for other vendors (08 §2.2); they join it with that page. The home page is listed while it is still the interim page; its storefront home comes with R1-S part 3d-iii-b, before go-live (built 2026-11-27, 08 note 108) ([03 note 47](03-system-architecture.md#consistency-notes-for-editor)).
50. **The quote's guest path and COD availability (2026-11-29, R1-S part 4e).** AC-FR-CHK-001-5 and AC-FR-CHK-007-4 are new, and FR-IAM-002's note records the decision that a signed-in user never takes the guest path ([06 note 82](06-api-design.md#consistency-notes-for-editor), [risks §2.3](risks-and-open-decisions.md#23-decision-log)).
51. **What `placeOrder` enforces of a cart notice (2026-11-30, R1-S part 4f-i).** AC-FR-CART-002-2 says that the review step blocks every flagged line, while `placeOrder` refuses unavailable and short lines and guards a changed price through the confirmed total, as AC-J05-06 requires ([risks §2.3](risks-and-open-decisions.md#23-decision-log), [05 note 43](05-order-payment-and-inventory-lifecycles.md#consistency-notes-for-editor)).
52. **The guest's placement criteria (2026-11-30, R1-S part 4f-ii).** AC-FR-CHK-001-6 states the guest placement (the body with `guest.age_confirmed`, the order without an account, the consent in the audit row, the replay and the cleared cookie), and AC-FR-CHK-007-5 the per-network cap on placed guest orders of A-60 ([05 note 44](05-order-payment-and-inventory-lifecycles.md#consistency-notes-for-editor), [07 note 80](07-security-threat-model-and-permissions.md#consistency-notes-for-editor)).
53. **The account phone is required (2026-11-30).** AC-FR-IAM-001-1 and -5 say that sign-up requires a Nepal mobile number and that the account page may change it but not remove it, as the product owner decided ([risks §2.3](risks-and-open-decisions.md#23-decision-log)); `placeOrder` keeps refusing an account without one, and the checkout page of launch part 4g asks for it before the review step (AC-FR-CHK-001-2) ([06 note 85](06-api-design.md#consistency-notes-for-editor)).
54. **The order-placed emails built (2026-11-30, R1-S part 4f-iii).** FR-NOT-002 says which of its emails are built and what a guest without an email gets ([05 note 46](05-order-payment-and-inventory-lifecycles.md#consistency-notes-for-editor)).
55. **Order SMS before the R1-S public launch (2026-12-01).** FR-NOT-004 gains a dated note: the product owner decided OD-69, so order SMS comes before the R1-S public launch instead of R2 ([risks note 75](risks-and-open-decisions.md#consistency-notes-for-editor)).
56. **The tracking link in the order-placed email (2026-12-03, R1-S part 5b).** FR-NOT-002 says that the customer's order-placed email links the tracking page, by a signed link for a guest ([07 note 88](07-security-threat-model-and-permissions.md#consistency-notes-for-editor)).
57. **The account's order pages (2026-12-03, R1-S part 5c).** FR-ORD-001 records that the order list and detail are built for signed-in customers, and FR-NOT-002 that an account's order-placed email links the account's order page ([08 note 123](08-ui-ux-and-design-system.md#consistency-notes-for-editor)).
58. **Accepting and rejecting built (2026-12-03, R1-S part 6b-i).** FR-ORD-003 records that accepting and rejecting the whole shop order are built and that rejecting some items waits, as section 5.5 says, and FR-NOT-002 that the customer's accepted and rejected emails are built ([06 note 92](06-api-design.md#consistency-notes-for-editor), [08 note 125](08-ui-ux-and-design-system.md#consistency-notes-for-editor)). The phone confirmation of guest orders (FR-ORD-009) is the other half of part 6b, built in its own pull request.
59. **The phone confirmation of guest orders built (2026-12-04, R1-S part 6b-ii).** FR-ORD-009 records the product owner's choice of the seller operation and that it is built, AC-FR-ORD-009-1 names the shop as a setter of `verified` for a guest order, and AC-FR-ORD-009-3 adds that a guest order still `pending` is not booked or shipped ([05 note 50](05-order-payment-and-inventory-lifecycles.md#consistency-notes-for-editor), [06 note 93](06-api-design.md#consistency-notes-for-editor)).
60. **The COD-outcome reminder built (2026-12-04, R1-S part 6e-ii).** FR-NOT-002's status paragraph says the shop's reminder of AC-FR-PAY-001-3 is built ([05 note 55](05-order-payment-and-inventory-lifecycles.md#consistency-notes-for-editor)).
61. **Three more derivative widths (2026-12-10, go-live speed work).** AC-FR-MED-001-2 adds 480, 800 and 1280 px between the widths it had, so a phone's two-column card and gallery photo fetch a file closer to their size: the home card on Lighthouse's lab phone (about 184 CSS px at a device pixel ratio of 1.75, 322 device pixels) took the 640 px file and now takes the 480 px one ([08 note 135](08-ui-ux-and-design-system.md#consistency-notes-for-editor)). Photos processed before keep their four widths and still work, because `srcset` lists the widths each photo has; no production photo exists yet, so ADR-0013's backfill job is not needed.
62. **Real-phone targets and a lab guard (2026-12-10, product owner).** NFR-PERF-001's targets are p75 figures of real phones and are unchanged [A-25]; the Lighthouse run on each pull request is a regression guard with its own budget, LCP ≤ 4.5 s and CLS ≤ 0.1 per page, to be tightened after the storefront redesign cuts JavaScript ([08 note 136](08-ui-ux-and-design-system.md#consistency-notes-for-editor), [risks §2.3](risks-and-open-decisions.md#23-decision-log)). The Target cell no longer says "under Fast 3G/4G throttling", a lab condition, and the weekly figure after launch is read against the lab budget. How real-user figures are collected is still undefined, as the row says.

63. **Cancel until dispatch (2026-12-14).** FR-ORD-002 and AC-FR-CAT-012-2 change: a customer, signed in or a guest, cancels a package until a courier is asked, and in a second part a booked one through the courier's staff (product owner). The heading keeps its words so that its anchor stays. Restated in [02 J-07](02-user-journeys-and-acceptance-criteria.md), [05 §6.1](05-order-payment-and-inventory-lifecycles.md#61-shoporder), [06 §13.4](06-api-design.md#134-customer) and `openapi.yaml`, [07](07-security-threat-model-and-permissions.md), [08](08-ui-ux-and-design-system.md) and [10 §6](10-testing-and-quality-gates.md#6-test-id-registry) (`T-ORD-112` to `T-ORD-114`, `T-ORD-002`).
64. **A booked parcel (2026-12-14).** AC-FR-ORD-002-5 is new: cancelling a booked parcel asks the courier first. Restated in [02 J-07](02-user-journeys-and-acceptance-criteria.md), [05 §6.1 and §6.3](05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment), [06 §13](06-api-design.md#13-endpoint-catalogue) and `openapi.yaml`, [04a](04a-data-dictionary-tables.md), [08](08-ui-ux-and-design-system.md) and [10 §6](10-testing-and-quality-gates.md#6-test-id-registry) (`T-FUL-111`).
65. **The shop records the courier's answer (2026-12-14).** For a parcel on its own courier account the shop records whether the courier cancelled it (AC-FR-ORD-002-5; [risks §2.3](risks-and-open-decisions.md#23-decision-log)). Restated in [02 J-07](02-user-journeys-and-acceptance-criteria.md), [05 §6.3](05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment), [06 §13.8](06-api-design.md#13-endpoint-catalogue) and `openapi.yaml`, [07 §4](07-security-threat-model-and-permissions.md), [08](08-ui-ux-and-design-system.md) and [10 §6](10-testing-and-quality-gates.md#6-test-id-registry) (`T-FUL-115`).
66. **Shop social links (2026-12-15).** AC-FR-SHOP-003-4 is new ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). Restated in [04a §6.1](04a-data-dictionary-tables.md#61-shops), [06 §13.5](06-api-design.md#135-seller) and `openapi.yaml`, [08](08-ui-ux-and-design-system.md) and [10 §6](10-testing-and-quality-gates.md#6-test-id-registry) (`T-SHOP-119`, `T-UI-070`).
67. **Customer–shop chat (2026-12-15, product owner).** FR-SHOP-015 (proposed) is new, the third FR added after the documents were written (section 1.3): customers, guests among them, chat with a shop on DripNepal ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). The launch waits for it, so section 5.5 adds it to the R1-S table, its Report button to what waits, and chat to gates G1 (its criteria), G2 (the chat pages under `T-A11Y-001`) and G4 (the privacy notice); sections 1.3, 5.2 and 6 list it too. AC-FR-ORD-008-4 follows [07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data) rule 5: customers also write to the shop directly in chat ([07 note 105](07-security-threat-model-and-permissions.md#consistency-notes-for-editor)). [12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s) schedules its six parts ([12 note 134](12-roadmap-and-backlog.md#consistency-notes-for-editor)), and [10 §6](10-testing-and-quality-gates.md#6-test-id-registry) registers the first part's tests, `T-OPS-026` and `T-SHOP-011` to `T-SHOP-013` ([10 note 189](10-testing-and-quality-gates.md#consistency-notes-for-editor)). 02 (J-21, proposed), 03, 04, 04a, 06 and `openapi.yaml`, 07, 08, 09 and 11 change with the chat parts that build them.
68. **Chat part C1 (2026-12-15).** AC-FR-SHOP-015-4 links [ADR-0021](adr/0021-live-updates-transmit-sse.md), which records the live updates chat part C1 built. AC-FR-SHOP-015-1 says guests start chats from chat part C3, and AC-FR-SHOP-015-3 says a message is text of 1 to 2,000 characters (emoji allowed), up to 5 photos, or both. Section 5.5 marks FR-SHOP-015 and `chat_enabled` as proposed in its opening, its chat row and gates G1 and G4 ([12 note 135](12-roadmap-and-backlog.md#consistency-notes-for-editor), [risks note 82](risks-and-open-decisions.md#consistency-notes-for-editor)).
69. **Chat part C2, the conversations (2026-12-16).** FR-SHOP-015's header names its nine operations (proposed, [06 §13.8](06-api-design.md#138-proposed-operations)) and the tests of chat part C2. AC-FR-SHOP-015-1 adds the cart and the delivery step of checkout as entry points, with no item card, and the place where each conversation began, both part of the chat design the product owner approved on 2026-12-15 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)); section 5.5's chat row says the same. AC-FR-ORD-008-4 follows [07 §5.2](07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data) rule 5, which now says what the shop sees of a customer in chat: a signed-in customer's first name and last initial, a guest's typed name ([07 note 109](07-security-threat-model-and-permissions.md#consistency-notes-for-editor)). AC-FR-SHOP-015-10 says that a live-update stream needs a signed-in user and is refused while `chat_enabled` (proposed) is off, linking [07 §4.8](07-security-threat-model-and-permissions.md#48-how-policies-are-implemented), which owns the rules; the review of chat part C2's first pull request asked for this. [02 J-21](02-user-journeys-and-acceptance-criteria.md#j-21-a-signed-in-customer-asks-the-shop-proposed) is new ([02 note 63](02-user-journeys-and-acceptance-criteria.md#8-consistency-notes-for-editor)); this document never gave the range of the journeys, so only 00 and 02 needed to say J-21.
70. **Chat part C2's screens (2026-12-16).** FR-SHOP-015's header adds the tests of the chat screens, `T-UI-071` to `T-UI-073` (proposed), and `T-A11Y-001`, which covers the chat pages ([10 note 198](10-testing-and-quality-gates.md#consistency-notes-for-editor)). The criteria are unchanged: [08 §3.1](08-ui-ux-and-design-system.md#31-r1-mvp-m1m7) now shows where AC-FR-SHOP-015-1's entry points sit and how AC-FR-SHOP-015-10 hides them ([08 note 166](08-ui-ux-and-design-system.md#consistency-notes-for-editor)). On 2026-12-18 the header also gains `T-UI-074` (proposed), Back closing the chat window without remounting the page.
71. **Chat part C3, guests on the server (2026-12-18).** FR-SHOP-015's header adds J-22 (proposed) and the tests `T-SHOP-019`, `T-SHOP-122` and `T-SEC-046`. AC-FR-SHOP-015-2 says that a guest gives their details once for each shop, that the shop is told the customer is a guest, and how long the browser keeps the chats; AC-FR-SHOP-015-6 that a new account takes its chats in once its email is confirmed; AC-FR-SHOP-015-10 that a guest browser opens a stream; and AC-FR-SHOP-015-11 is new, the limits on new guest chats, which the product owner moved from chat part C6 to C3 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). The email code and the move into an account come with C3's second pull request, and the screens with its third ([02 J-22](02-user-journeys-and-acceptance-criteria.md#j-22-a-guest-asks-the-shop-proposed), [06 §13.8](06-api-design.md#138-proposed-operations), [12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)).
72. **Chat part C3, the email code and the move into an account (2026-12-20).** FR-SHOP-015's header adds `requestChatCode` and `verifyChatCode` (proposed) and the tests `T-SEC-047` and `T-SHOP-020`; AC-FR-SHOP-015-6 names A-72 for the code's numbers. No criterion changes ([06 note 119](06-api-design.md#consistency-notes-for-editor), [02 J-22](02-user-journeys-and-acceptance-criteria.md#j-22-a-guest-asks-the-shop-proposed)).
73. **Chat part C3, the guest's screens (2026-12-20).** AC-FR-SHOP-015-12 is new: a guest's Messages page, and closing the chats on a device. FR-SHOP-015's header adds `closeGuestChats` (proposed) and `T-UI-075`. Built 2026-12-20 ([08 note 167](08-ui-ux-and-design-system.md#consistency-notes-for-editor), [06 note 120](06-api-design.md#consistency-notes-for-editor), [02 J-22](02-user-journeys-and-acceptance-criteria.md#j-22-a-guest-asks-the-shop-proposed)).
74. **Chat part C4, the reply emails (2026-12-20).** Written before the code and brought in line with it when it was built, the same day. AC-FR-SHOP-015-5 follows the product owner's decisions of 2026-12-20 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)): a shop gets one email for all its chats in the gap, where the criterion had one for each conversation and side, and an address that nobody has proved gets a limited number; it names [Assumption A-73] in place of the two figures. AC-FR-SHOP-015-6 says that an emailed link opens one chat and no other, and that the account also takes its chats in when its owner opens such a link, and AC-FR-SHOP-015-12 that such a link opens a closed chat again. FR-SHOP-015's header adds `openChatLink` and `setChatEmails` (proposed) and the tests `T-NOT-006` to `T-NOT-008`, `T-SEC-048`, `T-SHOP-123` and `T-UI-076` ([06 note 121](06-api-design.md#consistency-notes-for-editor), [02 note 70](02-user-journeys-and-acceptance-criteria.md#8-consistency-notes-for-editor)).
75. **Chat part C5, photos on the server (2026-12-20).** Written before the code. AC-FR-SHOP-015-3 follows the product owner's decisions of 2026-12-20 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)): the first message of a conversation is text only, where the criterion allowed photos in it, and only small copies of a photo are kept. It also says who can open one. AC-FR-SHOP-015-4 says who deletes a sent photo, and AC-FR-SHOP-015-8 that photos go with their conversation. FR-SHOP-015's header adds the eight photo operations (proposed) and the tests `T-SHOP-021`, `T-SHOP-124`, `T-MED-008`, `T-SEC-049` and `T-OPS-029` ([06 note 122](06-api-design.md#consistency-notes-for-editor), [02 note 71](02-user-journeys-and-acceptance-criteria.md#8-consistency-notes-for-editor)).
76. **Chat part C6, blocking and limits (2026-12-22).** Written before the code and brought in line with it when it was built, the same day. AC-FR-SHOP-015-7 says what a block refuses, that the customer's covers all their chats with the shop, and whom the shop's stops, the product owner's decision of 2026-12-22 ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). AC-FR-SHOP-015-13 is new: the limits on messages and on the conversations an account starts [Assumption A-77]. AC-FR-SHOP-015-5 says that the emails can also be stopped inside chat. FR-SHOP-015's header adds the seven operations (proposed) and the tests `T-SHOP-022`, `T-SHOP-023`, `T-SHOP-125`, `T-NOT-009`, `T-SEC-050` and `T-SEC-051` ([06 note 125](06-api-design.md#consistency-notes-for-editor), [02 note 74](02-user-journeys-and-acceptance-criteria.md#8-consistency-notes-for-editor)).
77. **The deletion of old chats (2026-12-22, chat part C6).** AC-FR-SHOP-015-8 says that the 12 months are a setting [Assumption A-78], what counts as activity, and that a hold keeps a chat, which until the reports of M7 an operator sets by hand. It said "unless a report holds it". FR-SHOP-015's header adds `T-OPS-031` ([04 note 96](04-domain-model-and-data-dictionary.md#consistency-notes-for-editor), [11 note 155](11-deployment-and-operations.md#consistency-notes-for-editor)).
78. **The load test (2026-12-22).** The G2 row of the single-seller launch says that `T-PERF-001` passed at 10× the launch load ([12 note 155](12-roadmap-and-backlog.md#consistency-notes-for-editor)). No requirement changed.
79. **Order texts (2026-12-23, order SMS part 1).** FR-NOT-004 has the product owner's decisions of the day: which three messages go by SMS, that everybody gets the "order placed" text, its words, that a text is never sent twice, and the limits. AC 5 keeps the second provider and the delivery reports in R2. Sections 5.1, 5.4, 5.5 and 6 and the table of dependencies no longer put all SMS in R2, and the R1-S list of what the launch needs includes the SMS provider ([risks note 100](risks-and-open-decisions.md#consistency-notes-for-editor), [12 note 156](12-roadmap-and-backlog.md#consistency-notes-for-editor), [04 note 98](04-domain-model-and-data-dictionary.md#consistency-notes-for-editor)).
80. **The texts of a parcel (2026-12-23, order SMS part 3).** FR-NOT-004 gains AC 6 and 7, the "shipped" and the "delivery failed" text with their words, numbered after AC 5 so that the older numbers stay. AC 1, 3 and 4 say who gets them, from when the 2 hours run, and the two limits for one number [Assumption A-79, A-80] ([00 note 65](00-context-assumptions-and-questions.md#consistency-notes-for-editor), [02 note 78](02-user-journeys-and-acceptance-criteria.md#8-consistency-notes-for-editor), [05 note 63](05-order-payment-and-inventory-lifecycles.md#consistency-notes-for-editor), [12 note 158](12-roadmap-and-backlog.md#consistency-notes-for-editor)).
81. **Two emails to the shop (2026-12-24, engineering audit).** AC-FR-NOT-002-2 names the two notices that [05 §6.3](05-order-payment-and-inventory-lifecycles.md#63-shipment-fulfillment) already gave the shop and that were never built ([05 note 71](05-order-payment-and-inventory-lifecycles.md#consistency-notes-for-editor)).
82. **Three sentences behind the code (2026-12-24, engineering audit).** §5.5 no longer lists customer cancellation among what waits (note 63), and AC-FR-CAT-008-1 names the brand line as built ([08 note 102](08-ui-ux-and-design-system.md#consistency-notes-for-editor)).
83. **Three product owner decisions (2026-12-24, engineering audit).** AC-FR-CHK-007-2 says which orders of an account are open; AC-FR-CAT-007-2 lets a draft be archived; REG-07 says which terms are kept with an order and what is still missing ([risks §2.3](risks-and-open-decisions.md#23-decision-log)). A fourth the same day: FR-NOT-002 says that the first emails of an order that has ended are not sent.
84. **Stores of their own (2026-12-24).** FR-SHOP-016 (proposed) is new, and AC-FR-SRCH-003-2 names the draft. Section 5.5 moves the shop page out of what waits for other vendors, by product-owner decision ([risks §2.3](risks-and-open-decisions.md#23-decision-log)).
85. **A cart in each store (2026-12-24, store part S2).** AC-FR-SHOP-016-7 says that the marketplace and each store have a cart of their own and what an order's channel is, and AC-FR-CART-001-3 that the sign-in merges each on its own ([04a §10.1](04a-data-dictionary-tables.md#101-carts), [06 §13.4](06-api-design.md#134-customer)).
86. **The store page built (2026-12-24, store part S3a).** FR-SRCH-003 is built. AC-FR-SRCH-003-1 names what the page shows beyond its first wording, and the stores of the marketplace join the sitemap, which note 49 had left waiting for this page. The products still open on the marketplace's product page; the store's own product page, cart and checkout are store part S3b ([12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)).
87. **Shopping inside a store built (2026-12-24, store part S3b).** AC-FR-SHOP-016-7 is built in the pages: the product, the cart, the checkout, the confirmation and the tracking each have an address under the store's link. AC-FR-SHOP-016-4 says what the marketplace's product page and cart do with a store it does not list, which nothing said before ([08 note 199](08-ui-ux-and-design-system.md#consistency-notes-for-editor)).
88. **The name, the logo and the cover (2026-12-24, store part S4a).** AC-FR-SHOP-003-5 is new, from the product owner's plan of 2026-12-24, which has the owner set the store's name; AC-FR-SHOP-003-1 never listed it. It is the owner's alone, like the business details, because the name is what customers know the seller by. Nothing makes a name unique (AC-FR-SHOP-001-3), so each change is in the audit log with the name before and after, and a name holds only characters a reader can see: one that shows nothing could pass for another shop's. AC-FR-MED-003-1 says how a small picture is refused; the cover also needs 400 px of height, or a thin strip would be stretched over the band it fills.
89. **The owner's setup built (2026-12-24, store part S4b).** AC-FR-SHOP-016-8 is new: the table of FR-SHOP-016 said "Preview for its members only" and nothing said what a preview is. It has an address of its own, because the store's link must answer the same to everybody: a link that opened for a signed-in member would look published to the one person who has to know that it is not.
90. **What a shop sold (2026-12-24, workspace part V1).** FR-SHOP-017 is new, from the product owner's plan and prompt of 2026-12-24, whose definitions its criteria keep: orders by the time they were placed, net sales without delivery fees and commission, returns on the day of the order. Section 5.5 names it, and FR-INV-004's flag, among what is built before the launch. V1 builds the calculation of AC-FR-SHOP-017-2 to -7 as one query; the pages, the permission check and the list of what came back follow. V2a builds the counts of AC-FR-SHOP-017-10 and the list filters they open. V2b builds the page: AC-FR-SHOP-017-11 is new with it, and the cash and the permission check of AC-FR-SHOP-017-8 and -9 are built. V4a builds the queue: AC-FR-SHOP-017-12 is new with it. V4b builds the server's side of the comments: AC-FR-SHOP-017-13 is new with it. V4c shows them on the order's page.
91. **The reports (2026-12-24, workspace part V6a).** AC-FR-SHOP-017-15 and -16 are new, from the product owner's prompt of 2026-12-24. Decided in the build: the week is Nepal's, Sunday to Saturday; the period is of up to a year, where the first page keeps its 92 days; and the CSV has the lines of the orders and not the rows of the page, since only those let a total be checked. What the ledger must record first is in none of it (AC-FR-SHOP-017-8).
92. **The cash of each order (2026-12-24, workspace part V6b).** AC-FR-SHOP-017-17 is new, from the product owner's prompt of 2026-12-24, which asks for a settlement ledger "where recorded": the cash is recorded and the settlement is not, so the page shows the first and names the second. "Collected by the courier" does not say that the shop has the money, and nor does "Collected on your own deliveries": a courier the shop chose outside DripNepal may still hold it, and the page says so.
93. **The delivery estimate on the seller's pages (2026-12-25).** AC-FR-SHOP-017-12 asked for no date, because the courier gives none. The shop's own estimate, which the customer saw at checkout (REG-08), is a date the shop has to keep, so the queue and the order's page show it (product owner, 2026-12-25).
94. **Rejecting some items of an order (2026-12-25).** FR-ORD-003 is built in full for COD orders, and section 5.5 says so: the product owner chose on 2026-12-25 to build the item-level rejection before the launch ([06](06-api-design.md#135-seller), [08](08-ui-ux-and-design-system.md#consistency-notes-for-editor), [12 §9](12-roadmap-and-backlog.md#9-single-seller-launch-r1-s)). This changes note 58.
95. **Parcel labels (2026-12-25).** AC-FR-FUL-001-5 is new, by the product owner's choice of 2026-12-25 ([08](08-ui-ux-and-design-system.md#consistency-notes-for-editor), [12](12-roadmap-and-backlog.md#consistency-notes-for-editor)).
96. **Sign-ups and guest orders of one network, and the account's own number (2026-12-25, whole-code review).** AC-FR-IAM-001-3 allows 30 sign-ups an hour from one IP instead of 5, and AC-FR-CHK-007-5 has the default 30 ([00 A-60](00-context-assumptions-and-questions.md#6-proposed-defaults-and-assumptions-register)). AC-FR-IAM-012-7 is new.
97. **A store's home and catalogue (2026-12-26, product owner).** The owner asked for a home page like an e-commerce shop's and a full products page. FR-SRCH-003 names both pages, with AC-FR-SRCH-003-3 new, and AC-FR-SHOP-016-8 previews both ([risks §2.3](risks-and-open-decisions.md#23-decision-log), [08](08-ui-ux-and-design-system.md#consistency-notes-for-editor)). No table, setting or API operation changes.
