import checkout from '@lang/en/checkout.json'
import { createTranslator } from '@shared/i18n/translator'

/*
 * `t(key, values)` for the checkout pages (R1-S part 4g-i: the order-complete
 * page; part 4g-ii: the checkout page). The checkout catalog is imported here,
 * not in `i18n.ts`, so it is in the JavaScript of the checkout routes and not in
 * every page's (T-UI-012, the 250 KB storefront budget: the base catalog is in
 * every route's bundle). It holds only the checkout keys: importing
 * `common.json` and `storefront.json` here as well moved the base catalog out of
 * the shared vendor chunk into a chunk of its own, which made every page about
 * 0.7 KB larger (seen in CI on part 4g-i). The address forms the checkout page
 * reuses keep their own `~/lib/i18n` and `account.*` messages, which are in the
 * base catalog already.
 */
export const t = createTranslator({ checkout })

/*
 * The delivery estimate as the customer's email words it (`estimate`,
 * `estimate_exact`, `estimate_within`): a single number of days when the range
 * is one day, "within" when it starts at 0. The product page words it the same
 * from its own catalog (T-UI-091). The review step, the order-complete page and
 * the account's order page all say it, so the wording is one function.
 */
export function estimateLabel(minDays: number, maxDays: number) {
  if (minDays === maxDays) return t('checkout.complete.estimate_exact', { days: maxDays })
  return minDays === 0
    ? t('checkout.complete.estimate_within', { days: maxDays })
    : t('checkout.complete.estimate', { min: minDays, max: maxDays })
}
