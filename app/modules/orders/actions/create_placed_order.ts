import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import { withSavepoint } from '#modules/platform/tx'
import type { PurchaseChannel } from '#modules/orders/domain/purchase_channel'
import type { ShippingFeeSource } from '#modules/orders/domain/shipping_fee_source'

/*
 * Inserts a placed order (docs/05 §4.3 step 9; 04a §11.1 to §11.4; R1-S part
 * 4f): `orders`, then `shop_orders`, `order_items` and `order_events`, each in
 * one multi-row `INSERT` so the statement count does not grow with the lines,
 * and in that order so every foreign key already exists. A step action: it runs
 * in the transaction of `placeOrder`, which has priced the cart, reserved the
 * stock and holds the idempotency key. Ids are the database's (`uuidv7()`), read
 * with `RETURNING` and matched to their rows by natural key (a shop order by its
 * shop, an item by its shop order and variant), never by position.
 *
 * - The order is `placed` (COD), with the totals as placed, the address
 *   snapshot, the district it copies, the account's email (a guest's, if they
 *   gave one) and the recipient phone's blind index (A-60), the customer's
 *   note, the key row and the request ID (kept only in the shape
 *   `orders_request_id_check` accepts). `placed_at` is the transaction's
 *   `now()`. The number is random: a collision on `orders_number_key` is
 *   retried in a savepoint, up to 3 attempts, so the transaction survives
 *   (04 §2.1).
 * - Each shop order is `awaiting_acceptance`, numbered `<order number>-<position>`
 *   (positions 1..N in cart order), with the fee, its source, the zone and the
 *   estimate as priced, and `acceptance_due_at = now() + <hours>`, computed in
 *   SQL so it equals `placed_at` plus the hours exactly (AC-J05-01). R1 has no
 *   discount and no tax (05 §3.4, A-16): each item says so. The shop order
 *   keeps the shop's return terms and each item its product's warranty, so an
 *   edit after the sale changes no order (01 REG-07).
 * - The events are `order.placed` (visible to the customer, on the order) and
 *   `shop_order.placed` for each shop order (visible to its shop), by the
 *   customer (a guest's have no user, R1-S part 4f-ii), each with
 *   `{ from: null, to: <status> }`. No contact data.
 */
export type NewOrderItem = {
  productId: string
  variantId: string
  productTitle: string
  variantLabel: string
  sku: string
  brandName: string | null
  imageUrl: string | null
  categoryPath: string
  // The product's warranty terms at placement.
  warranty: string | null
  unitPriceMinor: number
  compareAtPriceMinor: number | null
  quantity: number
  lineSubtotalMinor: number
  lineTotalMinor: number
  commissionRateBp: number
  commissionMinor: number
}

export type NewShopOrder = {
  shopId: string
  shopName: string
  // The shop's return terms at placement.
  returnPolicy: string
  position: number
  itemsSubtotalMinor: number
  shippingFeeMinor: number
  totalMinor: number
  commissionTotalMinor: number
  shippingFeeSource: ShippingFeeSource
  deliveryZoneCode: string
  estMinDays: number
  estMaxDays: number
  items: NewOrderItem[]
}

export type NewOrder = {
  // Null for a guest's order, whose events then have the actor `customer` and no user (04a §11.4).
  customerUserId: string | null
  // Where it is bought: a store's own checkout or the marketplace's (04a §11.1).
  purchaseChannel: PurchaseChannel
  // COD only until the gateways of R1.1, which place `awaiting_payment` orders (05 §4.3).
  paymentMethod: 'cod'
  itemsSubtotalMinor: number
  shippingTotalMinor: number
  grandTotalMinor: number
  // The snapshot of 04a §11.1, ready to store.
  shippingAddress: object
  districtCode: string
  email: string | null
  contactPhoneHash: Buffer
  customerNote: string | null
  idempotencyKeyId: string | null
  requestId: string | null
  acceptanceHours: number
  shopOrders: NewShopOrder[]
}

export type CreatedOrder = {
  id: string
  number: string
  placedAt: Date
  // In the order of `NewOrder.shopOrders`.
  shopOrders: { id: string; number: string; shopId: string; totalMinor: number }[]
  // In the order of the shop orders' items.
  items: {
    id: string
    shopOrderId: string
    shopId: string
    productId: string
    variantId: string
    quantity: number
  }[]
}

const ORDER_NUMBER_ATTEMPTS = 3
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/

async function insertOrder(
  trx: TransactionClientContract,
  order: NewOrder,
  newNumber: () => string
): Promise<{ id: string; number: string; placedAt: Date }> {
  for (let attempt = 1; ; attempt++) {
    const number = newNumber()
    try {
      const [row] = await withSavepoint(trx, async (savepoint) =>
        savepoint
          .table('orders')
          .insert({
            number,
            customer_user_id: order.customerUserId,
            status: 'placed',
            purchase_channel: order.purchaseChannel,
            payment_method: order.paymentMethod,
            items_subtotal_minor: order.itemsSubtotalMinor,
            shipping_total_minor: order.shippingTotalMinor,
            grand_total_minor: order.grandTotalMinor,
            shipping_address: JSON.stringify(order.shippingAddress),
            shipping_district_code: order.districtCode,
            customer_email_snapshot: order.email,
            contact_phone_hash: order.contactPhoneHash,
            customer_note: order.customerNote,
            idempotency_key_id: order.idempotencyKeyId,
            request_id:
              order.requestId !== null && REQUEST_ID.test(order.requestId) ? order.requestId : null,
          })
          .returning(['id', 'placed_at'])
      )
      return { id: row.id as string, number, placedAt: row.placed_at as Date }
    } catch (error) {
      const pg = error as { code?: string; constraint?: string }
      const collided = pg.code === '23505' && pg.constraint === 'orders_number_key'
      if (!collided || attempt >= ORDER_NUMBER_ATTEMPTS) throw error
    }
  }
}

function idOf(ids: ReadonlyMap<string, string>, key: string, what: string): string {
  const id = ids.get(key)
  if (!id) throw new InvariantViolation(`the insert of ${what} returned no row for ${key}`)
  return id
}

export async function createPlacedOrder(
  trx: TransactionClientContract,
  order: NewOrder,
  newNumber: () => string
): Promise<CreatedOrder> {
  const created = await insertOrder(trx, order, newNumber)

  const shopOrderRows = await trx
    .table('shop_orders')
    .insert(
      order.shopOrders.map((shopOrder) => ({
        order_id: created.id,
        shop_id: shopOrder.shopId,
        number: `${created.number}-${shopOrder.position}`,
        status: 'awaiting_acceptance',
        items_subtotal_minor: shopOrder.itemsSubtotalMinor,
        shipping_fee_minor: shopOrder.shippingFeeMinor,
        discount_minor: 0,
        total_minor: shopOrder.totalMinor,
        commission_total_minor: shopOrder.commissionTotalMinor,
        shipping_fee_source: shopOrder.shippingFeeSource,
        delivery_zone_code_snapshot: shopOrder.deliveryZoneCode,
        est_min_days_snapshot: shopOrder.estMinDays,
        est_max_days_snapshot: shopOrder.estMaxDays,
        shop_name_snapshot: shopOrder.shopName,
        return_policy_snapshot: shopOrder.returnPolicy,
        acceptance_due_at: trx.raw('now() + make_interval(hours => ?)', [order.acceptanceHours]),
      }))
    )
    .returning(['id', 'shop_id', 'number'])
  const shopOrderIds = new Map<string, string>(
    shopOrderRows.map((row) => [row.shop_id as string, row.id as string])
  )
  const shopOrderNumbers = new Map<string, string>(
    shopOrderRows.map((row) => [row.shop_id as string, row.number as string])
  )

  const newItems = order.shopOrders.flatMap((shopOrder) =>
    shopOrder.items.map((item) => ({
      shopId: shopOrder.shopId,
      shopOrderId: idOf(shopOrderIds, shopOrder.shopId, 'shop_orders'),
      item,
    }))
  )
  const itemRows = await trx
    .table('order_items')
    .insert(
      newItems.map(({ shopId, shopOrderId, item }) => ({
        order_id: created.id,
        shop_order_id: shopOrderId,
        shop_id: shopId,
        product_id: item.productId,
        variant_id: item.variantId,
        product_title_snapshot: item.productTitle,
        variant_label_snapshot: item.variantLabel,
        sku_snapshot: item.sku,
        brand_name_snapshot: item.brandName,
        image_url_snapshot: item.imageUrl,
        category_path_snapshot: item.categoryPath,
        warranty_snapshot: item.warranty,
        unit_price_minor: item.unitPriceMinor,
        compare_at_price_minor_snapshot: item.compareAtPriceMinor,
        quantity: item.quantity,
        line_subtotal_minor: item.lineSubtotalMinor,
        discount_minor: 0,
        tax_minor: 0,
        tax_rate_bp: null,
        tax_inclusive: true,
        line_total_minor: item.lineTotalMinor,
        commission_rate_bp: item.commissionRateBp,
        commission_minor: item.commissionMinor,
      }))
    )
    .returning(['id', 'shop_order_id', 'variant_id'])
  const itemIds = new Map<string, string>(
    itemRows.map((row) => [`${row.shop_order_id}:${row.variant_id}`, row.id as string])
  )

  const placed = { from: null, to: 'placed' }
  await trx.table('order_events').insert([
    {
      order_id: created.id,
      shop_order_id: null,
      type: 'order.placed',
      visibility: 'customer',
      data: JSON.stringify(placed),
      actor_type: 'customer',
      actor_user_id: order.customerUserId,
    },
    ...order.shopOrders.map((shopOrder) => ({
      order_id: created.id,
      shop_order_id: idOf(shopOrderIds, shopOrder.shopId, 'shop_orders'),
      type: 'shop_order.placed',
      visibility: 'shop',
      data: JSON.stringify({ from: null, to: 'awaiting_acceptance' }),
      actor_type: 'customer',
      actor_user_id: order.customerUserId,
    })),
  ])

  return {
    id: created.id,
    number: created.number,
    placedAt: created.placedAt,
    shopOrders: order.shopOrders.map((shopOrder) => ({
      id: idOf(shopOrderIds, shopOrder.shopId, 'shop_orders'),
      number: idOf(shopOrderNumbers, shopOrder.shopId, 'shop_orders'),
      shopId: shopOrder.shopId,
      totalMinor: shopOrder.totalMinor,
    })),
    items: newItems.map(({ shopId, shopOrderId, item }) => ({
      id: idOf(itemIds, `${shopOrderId}:${item.variantId}`, 'order_items'),
      shopOrderId,
      shopId,
      productId: item.productId,
      variantId: item.variantId,
      quantity: item.quantity,
    })),
  }
}
