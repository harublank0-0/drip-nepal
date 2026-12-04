import { test } from '@japa/runner'
import { canTransition } from '#modules/platform/state_machine'
import { MANUAL_SHIPMENT } from '#modules/orders/domain/shipment_machine'
import { SHIPMENT_EVENTS } from '#modules/orders/domain/shipment_event'
import { SHIPMENT_STATUSES, type ShipmentStatus } from '#modules/orders/domain/shipment_status'
import {
  EVENT_TARGET,
  FULFILLMENT_EVENTS,
  MAX_DELIVERY_ATTEMPTS,
  fulfillmentEventsFrom,
} from '#shared/orders/fulfillment_events'

/*
 * T-FUL-001 (docs/10 §6; 05 §6.3 manual path; R1-S part 6d-i): the shipment state table
 * of the shop's own steps, as a pure rule. Every event the rule allows is a transition of
 * `MANUAL_SHIPMENT`; the COD-collected guard and the attempt limit hold; a booked
 * parcel offers only `returned_to_origin` (R1-S part 6d-ii).
 */
const parcel = (
  status: string,
  values: Partial<Parameters<typeof fulfillmentEventsFrom>[0]> = {}
) =>
  fulfillmentEventsFrom({
    status,
    courierPath: false,
    codCollected: false,
    attemptCount: 1,
    ...values,
  })

test.group('T-FUL-001 the shop’s shipment steps', () => {
  test('T-FUL-001 the vendor events are shipment events of the schema', ({ assert }) => {
    for (const event of FULFILLMENT_EVENTS) assert.include(SHIPMENT_EVENTS, event)
  })

  test('T-FUL-001 each step the rule allows is a transition of the manual machine', ({
    assert,
  }) => {
    for (const status of SHIPMENT_STATUSES) {
      for (const codCollected of [false, true]) {
        for (let attemptCount = 0; attemptCount <= MAX_DELIVERY_ATTEMPTS; attemptCount++) {
          for (const event of parcel(status, { codCollected, attemptCount })) {
            assert.isTrue(
              canTransition(
                MANUAL_SHIPMENT,
                status as ShipmentStatus,
                EVENT_TARGET[event] as ShipmentStatus
              ),
              `${status} ${event}`
            )
          }
        }
      }
    }
  })

  test('T-FUL-001 the steps from each state of the manual path', ({ assert }) => {
    assert.deepEqual(parcel('pending'), ['packed', 'shipped'])
    assert.deepEqual(parcel('packed'), ['shipped'])
    assert.deepEqual(parcel('shipped'), ['delivered', 'delivery_failed', 'shipped'])
    assert.deepEqual(parcel('delivery_failed'), ['reattempt', 'returning'])
    assert.deepEqual(parcel('returning'), ['returned_to_origin'])
    for (const status of ['delivered', 'returned_to_origin', 'cancelled']) {
      assert.deepEqual(parcel(status), [], status)
    }
  })

  test('T-FUL-001 no reattempt once the parcel had its third attempt', ({ assert }) => {
    assert.deepEqual(parcel('delivery_failed', { attemptCount: 2 }), ['reattempt', 'returning'])
    assert.deepEqual(parcel('delivery_failed', { attemptCount: MAX_DELIVERY_ATTEMPTS }), [
      'returning',
    ])
  })

  test('T-FUL-004 while the cash is recorded as collected, only delivered follows shipped', ({
    assert,
  }) => {
    assert.deepEqual(parcel('shipped', { codCollected: true }), ['delivered', 'shipped'])
    assert.deepEqual(parcel('delivery_failed', { codCollected: true }), ['reattempt'])
    assert.deepEqual(parcel('returning', { codCollected: true }), [])
    assert.deepEqual(parcel('returning', { codCollected: true, courierPath: true }), [])
  })

  test('T-FUL-006 a parcel booked with a courier offers only its return to the shop', ({
    assert,
  }) => {
    for (const status of SHIPMENT_STATUSES) {
      assert.deepEqual(
        parcel(status, { courierPath: true }),
        status === 'returning' ? ['returned_to_origin'] : [],
        status
      )
    }
  })
})
