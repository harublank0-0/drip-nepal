import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { MAX_DELIVERY_ATTEMPTS } from '#modules/orders/domain/shipment_machine'
import { decryptField } from '#modules/platform/crypto/field_decrypter'

/*
 * What the order texts need of an order (01 FR-NOT-004), for the
 * `notifications` jobs, which may not decrypt (07 §5.5): this file is on the
 * allowlist instead. Of the delivery address it reads the recipient's phone
 * alone, never a name, a street or a product. `phoneE164` is null when the
 * snapshot no longer holds it (the redaction of 04a §11.1). `client` reads
 * inside the caller's transaction (docs/09 §3.9).
 *
 * `orderText` is for the "order placed" text: `live` is false once every shop
 * order is cancelled or rejected. Null for a missing order.
 */
export type OrderText = {
  id: string
  number: string
  placedAt: Date
  customerUserId: string | null
  phoneE164: string | null
  grandTotalMinor: number
  live: boolean
}

const phoneOf = (sealed: string | null) =>
  sealed ? decryptField(sealed, 'orders.shipping_address.recipient_phone_enc') : null

export async function orderText(
  orderId: string,
  options: { client?: QueryClientContract } = {}
): Promise<OrderText | null> {
  const client = options.client ?? db.connection()
  const row: {
    id: string
    number: string
    placed_at: Date
    customer_user_id: string | null
    grand_total_minor: string | number
    phone_enc: string | null
  } | null = await client
    .from('orders')
    .where('id', orderId)
    .select('id', 'number', 'placed_at', 'customer_user_id', 'grand_total_minor')
    .select(db.raw(`shipping_address ->> 'recipient_phone_enc' AS phone_enc`))
    .first()
  if (!row) return null

  const live = await client
    .from('shop_orders')
    .where('order_id', orderId)
    .whereNotIn('status', ['cancelled', 'rejected'])
    .select('id')
    .first()
  return {
    id: row.id,
    number: row.number,
    placedAt: row.placed_at,
    customerUserId: row.customer_user_id,
    phoneE164: phoneOf(row.phone_enc),
    grandTotalMinor: Number(row.grand_total_minor),
    live: Boolean(live),
  }
}

/*
 * The same for the text of a parcel's step, by its `shipment_events` row. The
 * parcel is the row's own shipment, so one cancelled and booked again never
 * answers for the old one. `recordedAt` is when we learned of the step
 * (`created_at`), not when it happened. `attemptsLeft` is false once the parcel
 * has had the most delivery attempts allowed. `codDueMinor` is the cash still to
 * pay for this shop order, null once none is. `live` is false once that shop order
 * is cancelled or rejected. Null for a missing row.
 */
export type ParcelText = {
  shipmentEventId: string
  shipmentId: string
  shopOrderId: string
  event: string
  trackingCorrected: boolean
  recordedAt: Date
  shipmentStatus: string
  attemptsLeft: boolean
  number: string
  customerUserId: string | null
  phoneE164: string | null
  codDueMinor: number | null
  live: boolean
}

export async function parcelText(
  shipmentEventId: string,
  options: { client?: QueryClientContract } = {}
): Promise<ParcelText | null> {
  const client = options.client ?? db.connection()
  const row: {
    shipment_id: string
    event: string
    metadata: { tracking_corrected?: boolean } | null
    created_at: Date
    shipment_status: string
    attempt_count: number
    shop_order_id: string
    shop_order_status: string
    number: string
    customer_user_id: string | null
    phone_enc: string | null
  } | null = await client
    .from('shipment_events as e')
    .join('shipments as s', 's.id', 'e.shipment_id')
    .join('shop_orders as so', 'so.id', 's.shop_order_id')
    .join('orders as o', 'o.id', 'so.order_id')
    .where('e.id', shipmentEventId)
    .select('e.shipment_id', 'e.event', 'e.metadata', 'e.created_at')
    .select('s.status as shipment_status', 's.attempt_count', 'so.id as shop_order_id')
    .select('so.status as shop_order_status', 'o.number', 'o.customer_user_id')
    .select(db.raw(`o.shipping_address ->> 'recipient_phone_enc' AS phone_enc`))
    .first()
  if (!row) return null

  const cod: { amount_minor: string | number } | null = await client
    .from('payments')
    .where({ shop_order_id: row.shop_order_id, method: 'cod', status: 'awaiting_collection' })
    .select('amount_minor')
    .first()
  return {
    shipmentEventId,
    shipmentId: row.shipment_id,
    shopOrderId: row.shop_order_id,
    event: row.event,
    trackingCorrected: row.metadata?.tracking_corrected === true,
    recordedAt: row.created_at,
    shipmentStatus: row.shipment_status,
    attemptsLeft: Number(row.attempt_count) < MAX_DELIVERY_ATTEMPTS,
    number: row.number,
    customerUserId: row.customer_user_id,
    phoneE164: phoneOf(row.phone_enc),
    codDueMinor: cod ? Number(cod.amount_minor) : null,
    live: !['cancelled', 'rejected'].includes(row.shop_order_status),
  }
}
