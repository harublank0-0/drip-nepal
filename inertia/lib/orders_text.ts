import orders from '@lang/en/orders.json'
import { createTranslator } from '@shared/i18n/translator'

/*
 * `t(key, values)` for the account's order pages (R1-S part 5c: `/account/orders`
 * and `/account/orders/{orderNumber}`). The orders catalog is imported here, and
 * only here, so it is in the JavaScript of those two routes and not in every
 * page's (T-UI-012: the base catalog, account.json included, is in every route's
 * bundle). This module imports `orders.json` and nothing else of the catalogs, as
 * `track_text.ts` does with its own: the detail page takes a package's status,
 * its shipment's stage and its timeline's words from `track_text.ts`, so the
 * tracking page and the account's order page word them alike.
 */
export const t = createTranslator({ orders })

export type OrderStatus = 'awaiting_payment' | 'placed' | 'in_progress' | 'completed' | 'cancelled'

// The plain label of an order's derived status (05 §6.2).
export const orderStatusLabel = (status: OrderStatus) => t(`orders.status.${status}`)
