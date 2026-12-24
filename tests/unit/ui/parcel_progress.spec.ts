import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import { SHIPMENT_STATUSES } from '#modules/orders/domain/shipment_status'
import { parcelProgress } from '#shared/ui/parcel_progress'

/*
 * T-UI-108 (docs/08 §4.3 `ParcelProgress`; docs/12 §9, workspace part V4c): how far an order's
 * parcel is, on the order's page.
 */
// The stops in order: a passed one with a tick, the one it is at in brackets.
const way = (order: string, parcel: string | null) =>
  parcelProgress(order, parcel)
    .map(({ stop, state }) => ({ done: `${stop}✓`, now: `[${stop}]`, to_come: stop })[state])
    .join(' ')

test.group('T-UI-108 how far the parcel is', () => {
  test('T-UI-108 from the order to the door', ({ assert }) => {
    assert.equal(way('awaiting_acceptance', null), '[placed] accepted ready on_the_way delivered')
    const accepted = 'placed✓ [accepted] ready on_the_way delivered'
    assert.equal(way('accepted', null), accepted)
    assert.equal(way('accepted', 'pending'), accepted)
    // A booking gone wrong is no step forward.
    assert.equal(way('accepted', 'booking_failed'), accepted)
    assert.equal(way('accepted', 'needs_reconciliation'), accepted)
    for (const status of ['packed', 'booking_requested', 'booked']) {
      assert.equal(way('accepted', status), 'placed✓ accepted✓ [ready] on_the_way delivered')
    }
    for (const status of ['shipped', 'out_for_delivery', 'delivery_failed']) {
      assert.equal(way('accepted', status), 'placed✓ accepted✓ ready✓ [on_the_way] delivered')
    }
    const arrived = 'placed✓ accepted✓ ready✓ on_the_way✓ delivered✓'
    assert.equal(way('accepted', 'delivered'), arrived)
    assert.equal(way('completed', 'delivered'), arrived)
  })

  test('T-UI-108 the way back is another way, and an order that ended with nothing sent has none', ({
    assert,
  }) => {
    assert.equal(way('accepted', 'returning'), 'placed✓ accepted✓ ready✓ [returning] returned')
    const back = 'placed✓ accepted✓ ready✓ returning✓ returned✓'
    assert.equal(way('accepted', 'returned_to_origin'), back)
    assert.equal(way('cancelled', 'returned_to_origin'), back)
    assert.equal(way('cancelled', 'returning'), 'placed✓ accepted✓ ready✓ [returning] returned')
    assert.equal(way('rejected', null), '')
    assert.equal(way('cancelled', null), '')
    assert.equal(way('cancelled', 'pending'), '')
    assert.equal(way('cancelled', 'packed'), '')
  })

  test('T-UI-108 no status leaves the page without a way, and each stop has a name', ({
    assert,
  }) => {
    const words = JSON.parse(
      readFileSync(new URL('../../../resources/lang/en/seller.json', import.meta.url), 'utf8')
    ) as Record<string, string>
    for (const status of [...SHIPMENT_STATUSES, 'something_new']) {
      const stops = parcelProgress('accepted', status)
      assert.lengthOf(stops, 5, status)
      for (const { stop, state } of stops) {
        assert.isString(words[`order.progress.${stop}`], stop)
        assert.isString(words[`order.progress.state_${state}`], state)
      }
      // Never two places at once.
      assert.isAtMost(stops.filter(({ state }) => state === 'now').length, 1, status)
    }
  })
})
