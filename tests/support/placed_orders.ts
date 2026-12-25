import db from '@adonisjs/lucid/services/db'
import {
  insertCodPayment,
  insertOrder,
  insertOrderLine,
  shopOrderValues,
} from '#tests/support/schema_rows'

/*
 * Orders with the lines, the day, the channel and the end a test needs, as real rows: what the tests
 * of a shop's sales (T-ORD-117, T-ORD-122) and of its reports (T-ORD-123) start from.
 */
export type Line = {
  // The size bought; one of its own unless given.
  size?: { productId: string; variantId: string }
  price: number
  quantity: number
  discount?: number
  rejected?: number
  cancelled?: number
  returned?: number
  // What the order kept of the goods' names, in place of a kurta's.
  names?: { title: string; size: string; sku: string }
}

export type Placed = {
  at: string
  status?: string
  channel?: 'storefront' | 'marketplace' | null
  // Why it was cancelled or rejected, with those statuses.
  reason?: string
  // Its cash on delivery, collected or still to come; none is recorded unless asked for, which only
  // a list that shows the payment needs.
  cash?: 'to_collect' | 'collected'
}

// The columns `shop_orders` wants beside each status (its CHECKs, 04a §11.2).
const STATUS: Record<string, (at: Date, reason?: string) => Record<string, unknown>> = {
  awaiting_payment: () => ({ acceptance_due_at: null }),
  awaiting_acceptance: () => ({}),
  accepted: (at) => ({ accepted_at: at }),
  completed: (at) => ({ accepted_at: at, completed_at: at }),
  cancelled: (at, reason = 'customer_cancelled') => ({ cancel_reason: reason, cancelled_at: at }),
  rejected: (at, reason = 'out_of_stock') => ({ rejection_reason: reason, rejected_at: at }),
}

// One order with a shop order for each shop of `lines`, placed at `at`, with a delivery fee.
export async function placed(options: Placed, lines: [shopId: string, lines: Line[]][]) {
  const at = new Date(options.at)
  const order = await insertOrder({
    placed_at: at,
    purchase_channel: options.channel === undefined ? 'storefront' : options.channel,
  })
  const status = options.status ?? 'accepted'
  const made: { id: string; number: string }[] = []
  for (const [index, [shopId, items]] of lines.entries()) {
    const subtotal = items.reduce((total, line) => total + line.price * line.quantity, 0)
    const discount = items.reduce((total, line) => total + (line.discount ?? 0), 0)
    const number = `${order.number}-${index + 1}`
    const [row] = await db
      .table('shop_orders')
      .insert(
        shopOrderValues(order.id, shopId, number, {
          status,
          created_at: at,
          items_subtotal_minor: subtotal,
          discount_minor: discount,
          shipping_fee_minor: 15000,
          total_minor: subtotal + 15000 - discount,
          commission_total_minor: 0,
          ...STATUS[status](at, options.reason),
        })
      )
      .returning('id')
    const ref = { id: row.id, orderId: order.id, shopId, number, customerUserId: '' }
    made.push({ id: row.id, number })
    if (options.cash !== undefined) {
      await insertCodPayment(ref, options.cash === 'collected', subtotal + 15000 - discount)
    }
    for (const line of items) {
      await insertOrderLine(ref, {
        ...(line.size ? { product_id: line.size.productId, variant_id: line.size.variantId } : {}),
        unit_price_minor: line.price,
        quantity: line.quantity,
        line_subtotal_minor: line.price * line.quantity,
        discount_minor: line.discount ?? 0,
        line_total_minor: line.price * line.quantity - (line.discount ?? 0),
        rejected_quantity: line.rejected ?? 0,
        cancelled_quantity: line.cancelled ?? 0,
        returned_quantity: line.returned ?? 0,
        commission_minor: 0,
        ...(line.names
          ? {
              product_title_snapshot: line.names.title,
              variant_label_snapshot: line.names.size,
              sku_snapshot: line.names.sku,
            }
          : {}),
      })
    }
  }
  return made
}
