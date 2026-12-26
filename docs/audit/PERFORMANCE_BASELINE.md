# Production readiness audit: speed

Part of the audit of 2026-12-26 ([plan](AUDIT_PLAN.md)). Measured on a production build at `b734058` (pages at `1a7b142`), in a cloud container with 4 CPUs. The figures are for comparing one run with the next. They are not figures of real phones in Nepal: nothing measures those yet ([08 §10.1](../08-ui-ux-and-design-system.md#101-budgets)).

## 1. What was asked for

LCP (the main content is visible) up to 2.5 s, INP (a press is answered) up to 200 ms, CLS (things jump) up to 0.1.

## 2. Pages on a slow phone

Chromium at 412 px with a processor four times slower, 1.4 Mbit/s and 150 ms delay, applied to the real loading, median of 3, with 24 products and real photo files:

| Page          | Main content | Buttons work | CLS   |
| ------------- | ------------ | ------------ | ----- |
| Home          | 1.36 s       | 4.1 s        | 0.003 |
| Men (listing) | 1.75 s       | 4.1 s        | 0.001 |
| Product       | 2.28 s       | 3.5 s        | 0.001 |

A press, with the same processor, one run each: filters 112 ms, menu 80 ms, colour and size up to 56 ms, "Add to cart" 64 ms; for a seller, a province 88 ms, "every district" 80 ms, opening an order 32 ms.

**Lighthouse** (`scripts/run_lighthouse.mjs`, one run, simulated): home 86 points and LCP 3.8 s, listing 80 and 4.5 s, product 91 and 3.2 s, cart 98 and 0.6 s, checkout 79 and 4.4 s. Its simulation assumes that all scripts hold up the main picture, so it says more than was measured above. Its figure for one page moved by 0.6 s from run to run.

**Three changes were tried and dropped**, because none was faster beyond the noise:

| Change                               | Home, main content | Home, buttons work |
| ------------------------------------ | ------------------ | ------------------ |
| As it is                             | 1.36 s             | 4.05 s             |
| Ask for the page's own scripts early | 1.36 s             | 4.08 s             |
| The same, and scripts after pictures | 1.33 s             | 4.06 s             |
| The same, and the font early         | 1.39 s             | 4.20 s             |

**Scripts:** storefront pages load 182 to 222 KB (limit 250 KB), seller pages 269 to 333 KB (limit 500 KB), compressed. Most is React, Inertia and the form library, which every page needs.

## 3. The server with a year of data

The seed of the load test: 5,000 products, 20,000 orders, 12,000 of them and 4,000 products in one shop. Eleven requests each, one after the other, in milliseconds, with the network of one machine:

| Page                 | Median | Worst |     | Page             | Median | Worst |
| -------------------- | ------ | ----- | --- | ---------------- | ------ | ----- |
| Home                 | 27     | 36    |     | Seller: today    | 49     | 62    |
| Men                  | 36     | 68    |     | Orders           | 31     | 35    |
| Men, page 40         | 39     | 45    |     | Orders, search   | 37     | 42    |
| Men, cheapest first  | 37     | 42    |     | Delivery         | 35     | 40    |
| Search               | 28     | 44    |     | Products         | 30     | 33    |
| A store's home       | 24     | 29    |     | Products, search | 56     | 67    |
| A store's products   | 33     | 45    |     | Stock            | 37     | 43    |
| Product              | 27     | 31    |     | Finance          | 37     | 40    |
| Sales file of a year | 99     | 123   |     | Messages         | 21     | 23    |

**One defect, fixed** (PA-16), the Reports page for that shop:

| Period       | Before | After  |
| ------------ | ------ | ------ |
| One month    | 0.49 s | 0.16 s |
| Three months | 5.24 s | 0.29 s |
| Six months   | 15.9 s | 0.32 s |
| A year       | 13.3 s | 0.41 s |

Each figure is one request, so read them as sizes, not to the second: that six months took longer than a year before the fix was not looked into.

The query of the money check went from 16.7 s to 0.4 s in the same data, by the same kind of fix.

The earlier audit read the query plans with 200,000 orders and found an index for each ([engineering-audit.md](../audits/engineering-audit.md)); that was not repeated.

## 4. To measure again

1. Pages: `PERF_CATALOGUE=1 node ace test perf` with SeaweedFS running fills the test database, then the steps of the `lighthouse` job in `.github/workflows/ci.yml`.
2. Volume: `scripts/load/seed.ts` as the `load` workflow runs it, then time the pages of §3. The whole load test with many people at once is the workflow `load`; it was not run for this audit.
