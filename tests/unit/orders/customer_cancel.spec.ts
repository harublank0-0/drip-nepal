import { test } from '@japa/runner'
import { SHIPMENT_STATUSES } from '#modules/orders/domain/shipment_status'
import { SHOP_ORDER_STATUSES } from '#modules/orders/domain/shop_order_status'
import { customerCancelAnswer } from '#modules/orders/domain/customer_cancel'

/*
 * T-ORD-112 (docs/05 §6.1; 01 FR-ORD-002, extended 2026-12-14): a customer can
 * cancel a package until it is dispatched.
 */
const LIVE_SHIPMENTS = [null, ...SHIPMENT_STATUSES.filter((status) => status !== 'cancelled')]

test.group('T-ORD-112 whether a customer can cancel a package', () => {
  test('T-ORD-112 before the shop accepts, always', ({ assert }) => {
    assert.equal(customerCancelAnswer('awaiting_acceptance', null), 'now')
  })

  test('T-ORD-112 once accepted, the parcel decides', ({ assert }) => {
    const expected: Record<string, string> = {
      null: 'now',
      pending: 'now',
      packed: 'now',
      booking_failed: 'now',
      booking_requested: 'booking_in_progress',
      needs_reconciliation: 'booking_in_progress',
      booked: 'ask_courier',
      shipped: 'dispatched',
      out_for_delivery: 'dispatched',
      delivered: 'dispatched',
      delivery_failed: 'dispatched',
      returning: 'dispatched',
      returned_to_origin: 'dispatched',
    }
    for (const shipment of LIVE_SHIPMENTS) {
      assert.equal(
        customerCancelAnswer('accepted', shipment),
        expected[String(shipment)],
        String(shipment)
      )
    }
  })

  test('T-ORD-112 a booked parcel is asked about once; the shop’s own request does not count', ({
    assert,
  }) => {
    assert.equal(customerCancelAnswer('accepted', 'booked', null), 'ask_courier')
    assert.equal(customerCancelAnswer('accepted', 'booked', 'vendor'), 'ask_courier')
    assert.equal(customerCancelAnswer('accepted', 'booked', 'shop_order'), 'requested')
  })

  test('T-ORD-112 a package that ended, or is not yet paid, has nothing to cancel', ({
    assert,
  }) => {
    const open = ['awaiting_acceptance', 'accepted']
    for (const status of SHOP_ORDER_STATUSES.filter((each) => !open.includes(each))) {
      for (const shipment of LIVE_SHIPMENTS) {
        assert.equal(customerCancelAnswer(status, shipment), 'closed', status)
      }
    }
  })
})
