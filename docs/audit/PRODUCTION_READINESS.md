# Production readiness audit: can the shop open?

Audit of 2026-12-26 ([plan](AUDIT_PLAN.md), [findings](FINDINGS.md)).

**For the owner's own shop with cash on delivery: yes, once the seven points of §2 are done.** The code has no open P0 or P1. What is left needs the owner's accounts, hands or decisions.

**For other vendors: no.** Nobody could be paid: the ledger, settlement, refunds and payouts are not built.

## 1. By area

| Area            | State        | In a sentence                                                             |
| --------------- | ------------ | ------------------------------------------------------------------------- |
| Money and stock | Ready        | No lost or doubled rupee found; a check for production is there           |
| Security        | Ready        | No hole found; one shop cannot reach another                              |
| Orders          | Ready        | A whole order was placed on a phone screen; double taps and races hold    |
| Courier         | To be tried  | Built and tested against a stand-in; no real parcel yet                   |
| Speed           | Ready        | Main content in 1.3 to 2.3 s on a slow phone; a year's data is no problem |
| Accessibility   | Mostly ready | No fault found by tools; not tried with a screen reader                   |
| Operations      | Almost ready | Built; two addresses and one practice restore are missing                 |
| Legal           | Not ready    | Terms and privacy notice are drafts                                       |

## 2. Before opening

1. **An uptime monitor.** Make a heartbeat check (every 5 minutes) and an address check of `/health/ready`, and put the first address into `HEARTBEAT_URL` in `worker.env` (PA-01).
2. **A place for alerts.** Make a webhook, in Slack for example, put it into `alerts.env`, install the cron line, and run `./alerts.sh --test` (PA-02).
3. **One practice restore** on the server (PA-07).
4. **One real parcel** with Nepal Can Move, from booking to cash, with a small product. Then compare what they paid with the order.
5. **The legal texts** approved, and a decision how a customer returns something: the emails already mention it ([FINANCIAL_INTEGRITY.md](FINANCIAL_INTEGRITY.md) §4).
6. **One order on a real Android phone** over mobile data, and one printed label.
7. **The money check** [11 §10.22](../11-deployment-and-operations.md#1022-do-money-and-stock-still-add-up-r1-s) says 0 everywhere, before checkout is turned on.

## 3. In the first month

- Run the money check each week.
- Compare each payment of Nepal Can Move with the list of cash by hand, and write down what does not match: this decides how OD-05 and OD-07 should be.
- Open accounts for the log service and the error tracker of 11 §9.1.

## 4. Before the first other vendor

Ledger and commission, settlement, refunds and returns, payouts, the sign-up of vendors, a page for held courier updates, and a security test by an outside person.
