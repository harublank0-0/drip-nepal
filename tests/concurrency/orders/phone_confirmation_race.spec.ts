import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { bookCourierShipment } from '#modules/orders/actions/book_courier_shipment'
import { recordPhoneConfirmation } from '#modules/orders/actions/record_phone_confirmation'
import type { Actor } from '#modules/platform/actor'
import {
  courierWorld,
  fakeCourier,
  type CourierWorld,
  type FakeCourier,
} from '#tests/support/courier'
import { useJobBoss } from '#tests/support/jobs'

/*
 * The races of a guest order's phone confirmation, committed for real on separate
 * connections (docs/10 §3.3; docs/05 §4.4, §6.3; R1-S part 6b-ii). Each round builds its
 * own shop and an accepted guest order still `pending`, with its `pending` shipment
 * (`courierWorld({ guest: true })`). The actions run without a key, so every call is a
 * request of its own. Both lock the parent order first, so they never interleave.
 *
 * - T-ORD-018, two confirmations at once: one records it, the other is 409
 *   `INVALID_STATE_TRANSITION`, and there is one audit row.
 * - T-ORD-011, a booking against the confirmation: the confirmation always succeeds; the
 *   booking either follows it and succeeds, or goes first and is 409 with the shipment left
 *   `pending`. A guest order is never booked while it is `pending`.
 */

const ROUNDS = 6

const vendor = (world: CourierWorld): Actor => ({
  type: 'shop_member',
  userId: world.ownerId,
  role: `shop:${world.shopId}:owner`,
  requestId: null,
})

const confirm = (world: CourierWorld) =>
  recordPhoneConfirmation(
    { shopId: world.shopId, shopOrderNumber: world.shopOrder.number },
    { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
  )

const book = (world: CourierWorld) =>
  bookCourierShipment(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      accountId: world.accountId,
      pickupAddressId: world.addressId,
      serviceCode: 'Door2Door',
      originBranchId: world.originBranchId,
      destinationBranchId: world.destinationBranchId,
    },
    { actor: vendor(world), idempotency: null, present: (shipment) => shipment }
  )

// The problem code of a refused call, or the error's own text when it is something else.
const codeOf = (result: PromiseRejectedResult) =>
  (result.reason as { problemCode?: string }).problemCode ?? String(result.reason)

test.group('T-ORD-018 T-ORD-011 the phone confirmation races', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-ORD-018 two confirmations at once: one records it, one is 409, one audit row', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const world = await courierWorld({ verification: 'pending', guest: true })
      const results = await Promise.allSettled([confirm(world), confirm(world)])
      const lost = results.filter(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      )
      assert.lengthOf(
        results.filter((result) => result.status === 'fulfilled'),
        1,
        `round ${round}: ${lost.map(codeOf).join(', ')}`
      )
      assert.deepEqual(lost.map(codeOf), ['INVALID_STATE_TRANSITION'], `round ${round}`)
      const order = await db.from('orders').where('id', world.orderId).firstOrFail()
      assert.equal(order.verification_status, 'verified', `round ${round}`)
      const audits = await db
        .from('audit_logs')
        .where({ subject_id: world.orderId, action: 'order.verify' })
      assert.lengthOf(audits, 1, `round ${round}`)
    }
  })

  test('T-ORD-011 a booking against the confirmation never books a pending guest order', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const world = await courierWorld({ verification: 'pending', guest: true })
      const [booking, confirmation] = await Promise.allSettled([book(world), confirm(world)])
      assert.equal(confirmation.status, 'fulfilled', `round ${round}`)
      const shipment = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
      if (booking.status === 'fulfilled') {
        assert.equal(shipment.status, 'booking_requested', `round ${round}`)
      } else {
        assert.equal(codeOf(booking), 'INVALID_STATE_TRANSITION', `round ${round}`)
        // Refused for the guest hold, not for anything else about the world.
        const refusal = booking.reason as { options?: { detail?: string } }
        assert.match(refusal.options?.detail ?? '', /confirm this order/, `round ${round}`)
        assert.equal(shipment.status, 'pending', `round ${round}`)
      }
      const order = await db.from('orders').where('id', world.orderId).firstOrFail()
      assert.equal(order.verification_status, 'verified', `round ${round}`)
    }
  })
})
