/*
 * What the search of the seller's tables looks for (06 §6.3 `q` of `listShopOrders` and
 * `listShopParcels`): an order that has any of them is found. Both starts are compared as text and
 * not as patterns, so `%` stands for itself. The four digits are those each row shows anyway; a
 * whole phone or a name is never searched (07 §5.2 rule 1).
 */
export type ShopOrderSearch = {
  numberStart: string
  // In lower case: a tracking number is found in any case.
  trackingStart: string
  // Only when four digits were typed.
  phoneLast4: string | null
}

// The live parcel's number, the one the order's page shows; a booking that was cancelled has none.
const TRACKING_SQL = `EXISTS (SELECT 1 FROM shipments AS qs WHERE qs.shop_order_id = so.id
  AND qs.status <> 'cancelled' AND starts_with(lower(qs.tracking_number), ?))`
const PHONE_LAST4_SQL = `EXISTS (SELECT 1 FROM orders AS qo WHERE qo.id = so.order_id
  AND qo.shipping_address ->> 'recipient_phone_last4' = ?)`

// The condition on the shop order `so`, with its bindings in order.
export function orderSearchSql({ numberStart, trackingStart, phoneLast4 }: ShopOrderSearch) {
  const found = ['starts_with(so.number, ?)', TRACKING_SQL]
  const bindings = [numberStart, trackingStart]
  if (phoneLast4 !== null) {
    found.push(PHONE_LAST4_SQL)
    bindings.push(phoneLast4)
  }
  return { sql: `(${found.join(' OR ')})`, bindings }
}
