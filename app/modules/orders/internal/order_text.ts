import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { decryptField } from '#modules/platform/crypto/field_decrypter'

/*
 * What the "order placed" text needs of an order (01 FR-NOT-004), for the
 * `notifications` jobs, which may not decrypt (07 §5.5): this file is on the
 * allowlist instead. Of the delivery address it reads the recipient's phone
 * alone, never a name, a street or a product. `phoneE164` is null when the
 * snapshot no longer holds it (the redaction of 04a §11.1). `live` is false
 * once every shop order is cancelled or rejected. Null for a missing order.
 * `client` reads inside the caller's transaction (docs/09 §3.9).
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
    phoneE164: row.phone_enc
      ? decryptField(row.phone_enc, 'orders.shipping_address.recipient_phone_enc')
      : null,
    grandTotalMinor: Number(row.grand_total_minor),
    live: Boolean(live),
  }
}
