import checkout from '@lang/en/checkout.json'
import { createTranslator } from '@shared/i18n/translator'

/*
 * `t(key, values)` for the checkout pages (R1-S part 4g-i: the order-complete
 * page; the checkout page itself joins in part 4g-ii). The checkout catalog is
 * imported here, not in `i18n.ts`, so it is in the JavaScript of the checkout
 * routes and not in every page's (T-UI-012, the 250 KB storefront budget: the
 * base catalog is in every route's bundle). It holds only the checkout keys:
 * importing `common.json` and `storefront.json` here as well moved the base
 * catalog out of the shared vendor chunk into a chunk of its own, which made
 * every page about 0.7 KB larger (seen in CI on part 4g-i).
 */
export const t = createTranslator({ checkout })
