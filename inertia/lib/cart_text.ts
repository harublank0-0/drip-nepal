import common from '@lang/en/common.json'
import storefront from '@lang/en/storefront.json'
import cart from '@lang/en/cart.json'
import { createTranslator } from '@shared/i18n/translator'

/*
 * `t(key, values)` for the cart page and the product page's "Add to cart"
 * (R1-S part 4c). The cart catalog is imported here, not in `i18n.ts`, so it is
 * in the JavaScript of the two routes that use it and not in every page's
 * (T-UI-012, the 250 KB storefront budget: the base catalog is in every route's
 * bundle, and the address form is within 1 KB of the limit). `common.json` and
 * `storefront.json` are the base catalog's own modules, so they add nothing.
 * The header's cart link is on every storefront page, so its message is in the
 * base catalog (`storefront.header.cart_items`).
 */
export const t = createTranslator({ common, storefront, cart })
