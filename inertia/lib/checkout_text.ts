import common from '@lang/en/common.json'
import storefront from '@lang/en/storefront.json'
import checkout from '@lang/en/checkout.json'
import { createTranslator } from '@shared/i18n/translator'

/*
 * `t(key, values)` for the checkout pages (R1-S part 4g-i: the order-complete
 * page; the checkout page itself joins in part 4g-ii). The checkout catalog is
 * imported here, not in `i18n.ts`, so it is in the JavaScript of the checkout
 * routes and not in every page's (T-UI-012, the 250 KB storefront budget: the
 * base catalog is in every route's bundle). `common.json` and `storefront.json`
 * are the base catalog's own modules, so they add nothing.
 */
export const t = createTranslator({ common, storefront, checkout })
