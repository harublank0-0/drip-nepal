import track from '@lang/en/track.json'
import { createTranslator } from '@shared/i18n/translator'
import { eventKeyOf, type ShipmentStage, type TrackedOrderStatus } from '@shared/ui/order_tracking'

/*
 * `t(key, values)` for the order-tracking pages (R1-S part 5a: `/track` and
 * `/track/{orderNumber}`). The track catalog is imported here, and only here, so
 * it is in the JavaScript of those two routes and not in every page's (T-UI-012,
 * the 250 KB storefront budget: the base catalog is in every route's bundle).
 * This module imports `track.json` and nothing else: importing `common.json` and
 * `storefront.json` here as well moved the base catalog out of the shared vendor
 * chunk once (the checkout catalog's file says how), which made every page larger.
 * A string of a shared component stays in that component's own catalog and `t`
 * (the form fields, `RateLimitNotice`, the parts of `order_parts.tsx`).
 *
 * The three label functions pick a key from a value of the server's vocabulary,
 * so a status, a shipment stage or an event type has one word in one place
 * (`shared/ui/order_tracking.ts` holds the vocabularies, T-ORD-013).
 */
export const t = createTranslator({ track })

// The plain label of a shop order's status.
export const statusLabel = (status: TrackedOrderStatus) => t(`track.status.${status}`)

// What the customer is told of a shipment (the stage the server reduced its status to).
export const stageLabel = (stage: ShipmentStage) => t(`track.shipment.stage.${stage}`)

// The line a timeline event is shown as; a type without a label of its own gets a general one.
export const eventLabel = (type: string) => t(`track.event.${eventKeyOf(type)}`)
