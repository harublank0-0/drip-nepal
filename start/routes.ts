/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| The routes file is used for defining the HTTP routes.
|
*/

import router from '@adonisjs/core/services/router'
import app from '@adonisjs/core/services/app'
import { CHAT_PHOTO_SIZES } from '#modules/media/queries'
import { ORDER_NUMBER_PATTERN, SHOP_ORDER_NUMBER_PATTERN } from '#shared/constants/orders'

/*
 * Route parameters that are database ids must look like a UUID, or the
 * route doesn't match and the request answers 404: PostgreSQL would
 * otherwise reject the value in the query and the request would answer
 * 500. Adonis's own `router.matchers.uuid()` lets any letter through
 * (`[0-9a-zA-F]`), so this one is written out.
 */
const uuid = {
  match: /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i,
  cast: (value: string) => value.toLowerCase(),
}
router.where('id', uuid)
// The customer address routes (start/routes/api_v1/customer.ts); a route's own matcher wins.
router.where('addressId', uuid)
// The cart line routes (start/routes/api_v1/customer.ts).
router.where('cartItemId', uuid)
// The chat routes: the customer's (api_v1/customer.ts) and the shop's (api_v1/seller.ts).
router.where('conversationId', uuid)
// A chat photo's upload (chat part C5): the customer's and the shop's routes.
router.where('photoId', uuid)
// Which copy of a chat photo `viewChatPhoto` and `viewShopChatPhoto` open: any other word matches
// no route, so it is the 404 of an unknown address (06 §13.8 "Opening one"). The list is the one
// the media module reads its keys by.
router.where('size', { match: new RegExp(`^(?:${CHAT_PHOTO_SIZES.join('|')})$`) })

// Order and shop-order numbers match in any case (06 §3); stored numbers are upper case. A value not
// shaped like one becomes the empty string, which no order has: it gets the 404 of an unknown number,
// and a NUL never reaches PostgreSQL, whose refusal would be a 500.
const numberOf = (pattern: RegExp) => ({
  cast: (value: string) => {
    const number = value.toUpperCase()
    return pattern.test(number) ? number : ''
  },
})
router.where('orderNumber', numberOf(ORDER_NUMBER_PATTERN))
router.where('shopOrderNumber', numberOf(SHOP_ORDER_NUMBER_PATTERN))

// The JSON operations (docs/06 §13) and webhooks (§12).
await import('#start/routes/api_v1/auth')
await import('#start/routes/api_v1/public')
await import('#start/routes/api_v1/customer')
await import('#start/routes/api_v1/seller')
await import('#start/routes/api_v1/admin')
await import('#start/routes/webhooks')
// Transmit's three live-update routes, outside /api/v1 (ADR-0021).
await import('#start/routes/live')

// Pages (docs/08 §2), GET only.
await import('#start/routes/storefront')
await import('#start/routes/auth')
await import('#start/routes/account')
await import('#start/routes/seller')
await import('#start/routes/admin')

// Development-only routes (RF-40): never in the production route list.
// Test runs load them too, so the route types CI generates under
// NODE_ENV=test match what `pnpm dev` generates (T-ARCH-016).
if (!app.inProduction) await import('#start/routes/dev')
