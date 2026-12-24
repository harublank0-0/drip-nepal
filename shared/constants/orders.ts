/*
 * The shape of an order number (docs/04a §11.1 `orders.number`; 05 §4.3 `placeOrder`):
 * `DN-` and seven characters of Crockford's base 32, which has no I, L, O or U,
 * so a number read aloud or copied from an email has few look-alikes. One rule
 * for the routes' matchers (`/checkout/complete/{orderNumber}`,
 * `/track/{orderNumber}`), the order lookup's validator (`lookupOrder`, R1-S
 * part 5a) and the lookup form, so none of them can disagree about what a
 * number is.
 */
export const ORDER_NUMBER_PATTERN = /^DN-[0-9A-HJKMNP-TV-Z]{7}$/

/*
 * The shape of a shop order's number (docs/04a §11.2 `shop_orders_number_check`):
 * the order's number, a hyphen and the shop order's position, 1 to 99. The matcher
 * of the seller's order page (`/seller/{shopSlug}/orders/{shopOrderNumber}`, R1-S
 * part 6a), so any other segment is the router's 404 page.
 */
export const SHOP_ORDER_NUMBER_PATTERN = /^DN-[0-9A-HJKMNP-TV-Z]{7}-[1-9][0-9]?$/

/*
 * The shape of the token of an order's tracking link (`/track/open/{token}`, the
 * link of a guest's order-placed email; 01 §4.7; R1-S part 5b): the order number
 * (`ORDER_NUMBER_PATTERN`'s shape), the expiry in whole epoch seconds (at most 11
 * digits) and the signature, 43 characters of unpadded base64url (32 bytes),
 * joined by dots. `verifyOrderLink` (app/modules/orders/domain/order_link.ts)
 * refuses any other shape before it computes a signature; the route
 * `/track/open/:token` takes any one segment, so a mangled link still gets the
 * lookup form with its notice.
 */
export const ORDER_LINK_TOKEN_PATTERN = /^DN-[0-9A-HJKMNP-TV-Z]{7}\.\d{1,11}\.[A-Za-z0-9_-]{43}$/

/*
 * A number as a buyer types it: trimmed and upper-cased, because the numbers
 * are upper-case and a reader copying from an email or a parcel slip may type
 * either case. It does not check the shape.
 */
export const normalizeOrderNumber = (value: string) => value.trim().toUpperCase()

/*
 * What a seller types into the search of the orders table (`q` of `listShopOrders`, docs/06
 * §6.3), as the start of a number: every number begins `DN-`, so a term without it is read as
 * the part after it, the way people say a number aloud.
 */
export function orderNumberStart(value: string) {
  const typed = normalizeOrderNumber(value)
  return typed.startsWith('DN-') || 'DN-'.startsWith(typed) ? typed : `DN-${typed}`
}

// Why a customer cancels a package (01 AC-FR-ORD-002-2); the event keeps the code.
export const CUSTOMER_CANCEL_REASONS = [
  'changed_mind',
  'ordered_by_mistake',
  'found_cheaper',
  'delivery_too_slow',
  'other',
] as const
export type CustomerCancelReason = (typeof CUSTOMER_CANCEL_REASONS)[number]
