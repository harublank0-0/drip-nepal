# Production readiness audit: money

Part of the audit of 2026-12-26 ([plan](AUDIT_PLAN.md)). The rules are in [05](../05-order-payment-and-inventory-lifecycles.md). **No way was found in which money appears, disappears or is counted twice.** Nothing about commission, settlement, refunds or payouts was changed.

## 1. What holds, and how it is known

| Rule                                    | How it is kept                                                                                                                         | Shown by                   |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Whole paisa only                        | Every amount is an integer; a share is rounded half up once, by one formula (`A(c)`, 05 §3.2), so the parts always add up to the whole | `T-PAY-012`, unit tests    |
| The server sets the price               | A price, fee or total of the browser is refused; a price that changed since the quote stops the order and asks again                   | `T-SEC-003`, `T-CHK-014`   |
| An order keeps its prices               | Title, price, fee, commission rate and terms are copied into the order                                                                 | `T-CHK-014`                |
| One press, one order                    | An idempotency key, kept in the order's transaction. A double tap on a phone made one order                                            | `T-CHK-004`, tried by hand |
| All or nothing                          | Order, stock, payment, key and jobs are one transaction                                                                                | `T-CHK-004`, `T-CHK-014`   |
| The last piece is sold once             | The stock row is locked, in one order for everybody                                                                                    | `T-INV-003`                |
| Two people act at the same moment       | Each change says which state it leaves; the second finds another one and is refused                                                    | `T-PAY-012`                |
| Cash is recorded once, and only in full | A person records it, for a parcel that left the shop and did not come back                                                             | `T-PAY-011`                |
| States are not mixed                    | The order, the shop's part, the parcel, the payment and its method are separate columns; "delivered" does not mean "paid"              | 05 §3, `T-ORD-017`         |

## 2. The new test

`tests/concurrency/orders/money_and_stock.spec.ts` (`T-PAY-012`) places 30 orders at once in two shops for the same few sizes, one shop sending its own parcels and one with a courier. For 14 rounds each order gets two or three random steps at the same moment: accept, reject some, cancel, pack, ship, book, courier updates, failed delivery, return, cash, completion. After each round the 12 rules of `scripts/integrity/money_and_stock.sql` must hold.

- It passed with twelve different seeds. Its first version failed with about a third of them, not on a rule but because the drawn orders did not reach every end; since then six orders walk a fixed way beside the drawn ones, so each run holds the rules against orders that were delivered and paid, sent back, rejected and cancelled.
- To see that it can fail, a rejection was changed to lower the cash by one paisa too little: it failed.
- 11 of the 12 rules see a fault that is written into the tables on purpose. The twelfth, "never below zero", cannot be broken, because the database refuses it.

The same query runs in production, read-only: [11 §10.22](../11-deployment-and-operations.md#1022-do-money-and-stock-still-add-up-r1-s). On 20,000 orders it takes 0.4 seconds, and every rule was at 0.

## 3. Whose money is it

Today, with one shop and cash on delivery:

- **The customer's cash** is held by the shop, or by Nepal Can Move until it pays the shop. The software records that the cash was collected and never touches it.
- **The delivery fee** that the customer pays has its own column (`shipping_fee_minor`) and is in the cash to collect. What the courier charges the shop has a column on the parcel (`provider_cost_minor`) that nothing fills yet: the software does not know what the shop kept of a delivery.
- **The platform's commission** is computed and stored with each order, and nobody is charged: no ledger is built.

## 4. Controls that are missing

They are listed, not designed. Each needs a decision of the product owner first.

| Missing                                                     | Why it matters                                                                                                                 | Needed                                  | Decision     |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------- | ------------ |
| Nepal Can Move's payment compared with the orders it covers | Until then the shop compares its bank with the list "Cash to collect" by hand                                                  | Soon after launch; by hand until then   | OD-05        |
| Cash taken in part, or not matching                         | Only the whole amount can be recorded. PA-05 now tells when the courier's record differs                                       | Soon after launch                       | OD-07        |
| Refunds and returns                                         | The email says that a return can be asked for, but no page takes one. The shop refunds by hand, and the software does not know | Soon after launch; the policy at launch | OD-06, OD-07 |
| Ledger, commission charged, settlement, payouts             | No other vendor can be paid                                                                                                    | **Before the first other vendor**       | OD-04, OD-11 |
| The nightly comparison of stock with its journal            | The query of §2 does it by hand                                                                                                | With M7                                 | none         |
