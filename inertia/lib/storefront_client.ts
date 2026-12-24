import type { PlaceOrderBody, QuoteBody } from '@shared/ui/checkout_review'
import { client } from '~/client'

/*
 * The shopping operations of the JSON API as the pages call them (docs/06 §13.4; docs/09 §13.4;
 * store part S3b): the cart's writes, the quote and the order, bound to the checkout the page is
 * in. In a store of its own (`store`, its slug) each names it as `shop`, so a page never has to
 * remember which cart it means; the marketplace's pages send none. A line is in one cart, so its
 * own two writes need no store. It returns the client's promise as it is: `useApiMutation` runs it
 * and reads the problems.
 */
const TIMEOUT_MS = 30_000

export function storefrontClient(store: string | null) {
  const inStore = store === null ? {} : { shop: store }
  return {
    addItem: (variantId: string, quantity: number) =>
      client.request('addCartItem', {
        body: { ...inStore, variant_id: variantId, quantity },
        timeout: TIMEOUT_MS,
      }),
    // Also accepts a new price: the unchanged quantity takes the variant's current one (06 §13.4).
    setQuantity: (lineId: string, quantity: number) =>
      client.request('updateCartItem', {
        params: { cartItemId: lineId },
        body: { quantity },
        timeout: TIMEOUT_MS,
      }),
    removeItem: (lineId: string) =>
      client.request('removeCartItem', { params: { cartItemId: lineId }, timeout: TIMEOUT_MS }),
    quote: (body: QuoteBody) =>
      client.request('quoteCheckout', { body: { ...inStore, ...body }, timeout: TIMEOUT_MS }),
    // `key` is the intent's: the same body goes out with it on every retry (06 §7).
    placeOrder: (body: PlaceOrderBody, key: string) =>
      client.request('placeOrder', {
        body: { ...inStore, ...body },
        headers: { 'Idempotency-Key': key },
        timeout: TIMEOUT_MS,
      }),
  }
}
