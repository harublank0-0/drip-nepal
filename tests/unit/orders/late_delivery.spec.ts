import { test } from '@japa/runner'
import { deliverBy, isShopOrderLate, type LateCheck } from '#modules/orders/queries'

/*
 * T-ORD-010: the late-delivery flag of docs/05 §6.1 (01 AC-FR-ORD-005-4; 02 J-07
 * step 5), as `getMyOrder` and the account's order page compute it on read (R1-S
 * part 5c, T-ORD-015). A shop order is late when it is `awaiting_acceptance` or
 * `accepted`, its shipment (if any) is not `delivered`, and the time is at or after
 * the moment it entered `awaiting_acceptance` (`placed_at` for COD) plus
 * `greatest(est_max_days_snapshot, 1)` periods of 24 hours: a same-day promise
 * counts as one day. The boundaries are checked to the millisecond.
 */

const PLACED = new Date('2026-11-30T06:00:00.000Z')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const at = (ms: number) => new Date(PLACED.getTime() + ms)

const check = (overrides: Partial<LateCheck> = {}): LateCheck => ({
  status: 'awaiting_acceptance',
  shipmentStatus: null,
  enteredAwaitingAcceptanceAt: PLACED,
  estMaxDays: 3,
  ...overrides,
})

test.group('T-ORD-010 the late-delivery flag', () => {
  test(
    'T-ORD-010 a promise of {days} day(s) is late from exactly {days} × 24 h after placement, not a millisecond before'
  )
    .with([{ days: 1 }, { days: 3 }, { days: 7 }])
    .run(({ assert }, { days }) => {
      const shopOrder = check({ estMaxDays: days })
      assert.isFalse(isShopOrderLate(shopOrder, PLACED))
      assert.isFalse(isShopOrderLate(shopOrder, at(days * DAY - 1)))
      assert.isTrue(isShopOrderLate(shopOrder, at(days * DAY)))
      assert.isTrue(isShopOrderLate(shopOrder, at(days * DAY + 1)))
    })

  test('T-ORD-010 a same-day promise (est_max_days_snapshot = 0) counts as one 24-hour period', ({
    assert,
  }) => {
    const sameDay = check({ estMaxDays: 0 })
    assert.isFalse(isShopOrderLate(sameDay, PLACED), 'not late the moment it is placed')
    assert.isFalse(isShopOrderLate(sameDay, at(23 * HOUR)))
    assert.isFalse(isShopOrderLate(sameDay, at(DAY - 1)))
    assert.isTrue(isShopOrderLate(sameDay, at(DAY)))
  })

  test('T-ORD-010 only a shop order the customer still waits on is late: {status} is {late}')
    .with([
      { status: 'awaiting_acceptance', late: true },
      { status: 'accepted', late: true },
      { status: 'awaiting_payment', late: false },
      { status: 'completed', late: false },
      { status: 'cancelled', late: false },
      { status: 'rejected', late: false },
    ])
    .run(({ assert }, { status, late }) => {
      assert.equal(isShopOrderLate(check({ status }), at(10 * DAY)), late)
    })

  test(
    'T-ORD-010 a delivered shipment is never late; any other shipment, or none, may be: {shipment}'
  )
    .with([
      { shipment: null, late: true },
      { shipment: 'packed', late: true },
      { shipment: 'shipped', late: true },
      { shipment: 'out_for_delivery', late: true },
      { shipment: 'delivery_failed', late: true },
      { shipment: 'delivered', late: false },
    ])
    .run(({ assert }, { shipment, late }) => {
      const shopOrder = check({ status: 'accepted', shipmentStatus: shipment })
      assert.equal(isShopOrderLate(shopOrder, at(10 * DAY)), late)
    })

  test('T-ORD-010 a shop order with no start yet (a gateway order not yet paid, R1.1) is not late', ({
    assert,
  }) => {
    assert.isFalse(isShopOrderLate(check({ enteredAwaitingAcceptanceAt: null }), at(100 * DAY)))
  })

  test('T-ORD-010 the day the estimate ends is the moment the flag turns on, and none when it cannot', ({
    assert,
  }) => {
    assert.deepEqual(deliverBy(check({ estMaxDays: 3 })), at(3 * DAY))
    assert.deepEqual(deliverBy(check({ estMaxDays: 0 })), at(DAY), 'a same-day promise')
    assert.deepEqual(
      deliverBy(check({ status: 'accepted', shipmentStatus: 'shipped' })),
      at(3 * DAY)
    )
    assert.isNull(deliverBy(check({ status: 'accepted', shipmentStatus: 'delivered' })))
    assert.isNull(deliverBy(check({ status: 'cancelled' })))
    assert.isNull(deliverBy(check({ enteredAwaitingAcceptanceAt: null })))
  })
})
