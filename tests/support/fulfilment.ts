import { recordFulfillmentEvent } from '#modules/orders/actions/record_fulfillment_event'
import type { Actor } from '#modules/platform/actor'
import type { CourierWorld } from '#tests/support/courier'

// The shop's own steps of a parcel, through the real action, for a `courierWorld`.

export const vendor = (world: CourierWorld): Actor => ({
  type: 'shop_member',
  userId: world.ownerId,
  role: `shop:${world.shopId}:owner`,
  requestId: null,
})

export async function shopStep(
  world: CourierWorld,
  event: string,
  extra: Record<string, unknown> = {}
) {
  await recordFulfillmentEvent(
    {
      shopId: world.shopId,
      shopOrderNumber: world.shopOrder.number,
      event: event as never,
      courierName: null,
      trackingNumber: null,
      trackingUrl: null,
      failureReason: null,
      note: null,
      items: null,
      ...extra,
    },
    { actor: vendor(world), idempotency: null, present: (outcome) => outcome }
  )
}
