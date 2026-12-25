import db from '@adonisjs/lucid/services/db'
import type { ShipmentEvent } from '#modules/orders/domain/shipment_event'
import { SHIPMENT_STATUSES, type ShipmentStatus } from '#modules/orders/domain/shipment_status'
import { insertAccountOrder } from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import { insertCourierAccount, insertPickupAddress, insertUser } from '#tests/support/schema_rows'
import { createOwnerShop } from '#tests/support/shops'

/*
 * A shop with orders whose parcels are in any status, on either path, as real rows: what the tests
 * of the work list (T-ORD-118) and of the delivery queue (T-ORD-120) start from.
 */
export type ParcelPath = 'manual' | 'courier'
type Courier = { accountId: string; addressId: string }
type CodStatus = 'awaiting_collection' | 'collected' | 'not_collected'

// The statuses each path can have (04a §11.5 `shipments_path_check`).
export const PARCELS_ON_PATH: Record<ParcelPath, ShipmentStatus[]> = {
  manual: SHIPMENT_STATUSES.filter(
    (status) =>
      ![
        'booking_requested',
        'booked',
        'booking_failed',
        'needs_reconciliation',
        'out_for_delivery',
        'cancelled',
      ].includes(status)
  ),
  courier: SHIPMENT_STATUSES.filter((status) => status !== 'pending' && status !== 'packed'),
}

const HANDED_OVER: ReadonlySet<ShipmentStatus> = new Set([
  'shipped',
  'out_for_delivery',
  'delivered',
  'delivery_failed',
  'returning',
  'returned_to_origin',
])
const NOT_BOOKED: ReadonlySet<ShipmentStatus> = new Set([
  'booking_requested',
  'booking_failed',
  'needs_reconciliation',
  'cancelled',
])

// A time of the day all of them happen on.
export const at = (time: string) => new Date(`2026-12-10T${time}:00Z`)

let references = 0

// The columns a parcel in `status` has (the CHECKs of 04a §11.5).
function parcelRow(status: ShipmentStatus, path: ParcelPath, courier: Courier, number: string) {
  references += 1
  const handedOver = HANDED_OVER.has(status)
  return {
    status,
    ...(path === 'courier'
      ? {
          logistics_account_id: courier.accountId,
          pickup_address_id: courier.addressId,
          merchant_reference: `${number}-S1`,
          cod_amount_minor: 110000,
          ...(NOT_BOOKED.has(status)
            ? {}
            : { external_shipment_id: `WORK-X${references}`, booked_at: at('05:00') }),
        }
      : {}),
    ...(handedOver
      ? { shipped_at: at('06:00'), courier_name: 'Test Courier', attempt_count: 1 }
      : {}),
    ...(status === 'delivered'
      ? { delivered_at: at('08:00'), return_window_ends_at: new Date('2026-12-20T08:00:00Z') }
      : {}),
    ...(status === 'cancelled' ? { cancelled_at: at('07:00') } : {}),
  }
}

export async function sellerWithParcels() {
  const shop = await createOwnerShop()
  const owner = await signIn(shop.ownerId)
  const customerId = await insertUser()
  const courier = {
    accountId: await insertCourierAccount(shop.shopId),
    addressId: await insertPickupAddress(shop.shopId),
  }
  const ask = (query: Record<string, string>) =>
    send(owner, 'GET', `/api/v1/seller/shops/${shop.slug}/orders?${new URLSearchParams(query)}`)

  const list = async (query: Record<string, string>) => {
    const response = await ask({ limit: '100', ...query })
    if (response.status !== 200) throw new Error(`listShopOrders answered ${response.text}`)
    const rows = response.body.data as { number: string }[]
    return {
      numbers: rows.map((row) => row.number).toSorted(),
      total: response.body.meta.total as number,
    }
  }

  const numbersOf = async (query: Record<string, string>) => {
    const { numbers } = await list(query)
    return numbers
  }

  // An accepted order with its parcel; the COD payment awaits collection unless told.
  const accepted = async (
    status: ShipmentStatus,
    path: ParcelPath,
    options: {
      cod?: CodStatus
      placedAt?: Date
      // When the cash was collected, with `cod: 'collected'`.
      collectedAt?: Date
      // Its goods cost Rs 1,000; the cash is that and this fee (default Rs 100).
      shippingMinor?: number
      channel?: 'storefront' | 'marketplace' | null
    } = {}
  ) => {
    const placedAt = options.placedAt ?? at('03:00')
    const order = await insertAccountOrder(customerId, [shop.shopId], {
      placedAt,
      ...(options.shippingMinor === undefined ? {} : { shippingMinor: options.shippingMinor }),
      ...(options.channel === undefined ? {} : { purchaseChannel: options.channel }),
    })
    const [shopOrder] = order.shopOrders
    await db
      .from('shop_orders')
      .where('id', shopOrder.id)
      .update({ status: 'accepted', accepted_at: at('04:00') })
    if (options.cod && options.cod !== 'awaiting_collection') {
      await db
        .from('payments')
        .where('shop_order_id', shopOrder.id)
        .update({
          status: options.cod,
          ...(options.cod === 'collected'
            ? {
                captured_minor: db.raw('amount_minor'),
                captured_at: options.collectedAt ?? at('09:00'),
              }
            : {}),
        })
    }
    const [shipment] = await db
      .table('shipments')
      .insert({
        shop_order_id: shopOrder.id,
        shop_id: shop.shopId,
        ...parcelRow(status, path, courier, shopOrder.number),
      })
      .returning('id')
    return { ...shopOrder, shipmentId: shipment.id as string }
  }

  // Another parcel of an order whose booking was cancelled, sent by the shop itself.
  const parcelAgain = (order: { id: string; number: string }, status: ShipmentStatus) =>
    db.table('shipments').insert({
      shop_order_id: order.id,
      shop_id: shop.shopId,
      ...parcelRow(status, 'manual', courier, order.number),
    })

  // A step of the parcel, by the shop unless the courier reported it.
  const event = (
    shipmentId: string,
    name: ShipmentEvent,
    occurredAt: Date,
    options: { byCourier?: boolean; note?: string; metadata?: Record<string, unknown> } = {}
  ) =>
    db.table('shipment_events').insert({
      shipment_id: shipmentId,
      shop_id: shop.shopId,
      event: name,
      status: name === 'picked_up' || name === 'reattempt' ? 'shipped' : name,
      occurred_at: occurredAt,
      note: options.note ?? null,
      metadata: options.metadata ? JSON.stringify(options.metadata) : null,
      ...(options.byCourier
        ? { actor_type: 'provider', raw_status: 'Status at the courier' }
        : { actor_type: 'shop_member', actor_user_id: shop.ownerId }),
      ...(name === 'delivery_failed' ? { reason_code: 'other' } : {}),
    })
  return { shop, owner, customerId, ask, list, numbersOf, accepted, parcelAgain, event }
}
