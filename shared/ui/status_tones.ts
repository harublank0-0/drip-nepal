/*
 * The tones of `StatusBadge` (docs/08 §7.5, §5.2): for each entity it maps,
 * every state the 04a CHECK allows, with its tone. Labels live in
 * resources/lang/en/status.json under `<entity>.<state>`. T-UI-008 checks
 * each entity against its domain vocabulary and the catalog, so a new state
 * cannot ship without a label. Entities join with the pages that show them:
 * courier accounts since the admin courier pages (M6), shops since the
 * seller overview (R1-S part 1a), products since the seller product pages
 * (R1-S part 2f-i), shop orders, shipments and COD payments since the seller's
 * order pages (R1-S part 6a), with the staff labels of 08 §7.5.
 */
export type Tone = 'neutral' | 'info' | 'warning' | 'success' | 'destructive'

export const STATUS_TONES = {
  cod_payment: {
    awaiting_collection: 'warning',
    collected: 'success',
    not_collected: 'destructive',
    cancelled: 'neutral',
  },
  courier_account: {
    pending: 'warning',
    active: 'success',
    invalid: 'destructive',
    suspended: 'destructive',
    disabled: 'neutral',
  },
  product: {
    draft: 'neutral',
    pending_review: 'warning',
    published: 'success',
    unpublished: 'neutral',
    rejected: 'destructive',
    archived: 'neutral',
    blocked: 'destructive',
  },
  // A switch of the admin settings page; no lifecycle, so no vocabulary in a module.
  setting: { on: 'success', off: 'neutral' },
  shipment: {
    pending: 'neutral',
    packed: 'info',
    booking_requested: 'info',
    booked: 'info',
    booking_failed: 'destructive',
    needs_reconciliation: 'warning',
    shipped: 'info',
    out_for_delivery: 'info',
    delivered: 'success',
    delivery_failed: 'warning',
    returning: 'warning',
    returned_to_origin: 'destructive',
    cancelled: 'neutral',
  },
  shop: {
    pending_review: 'warning',
    active: 'success',
    rejected: 'destructive',
    suspended: 'destructive',
    closed: 'neutral',
  },
  shop_order: {
    awaiting_payment: 'warning',
    awaiting_acceptance: 'warning',
    accepted: 'info',
    completed: 'success',
    cancelled: 'neutral',
    rejected: 'destructive',
  },
} as const satisfies Record<string, Record<string, Tone>>

export type StatusEntity = keyof typeof STATUS_TONES

/** The tone of `state`, or null for a state the map does not know. */
export function toneOf(entity: StatusEntity, state: string): Tone | null {
  const tones: Record<string, Tone> = STATUS_TONES[entity]
  return Object.hasOwn(tones, state) ? tones[state] : null
}
