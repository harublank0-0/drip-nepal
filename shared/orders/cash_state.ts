/*
 * Where the cash on delivery of a shop's order stands (01 AC-FR-SHOP-017-17, proposed; 06 note 154), for
 * the seller's Cash page and its CSV:
 *
 * - `to_collect`: the order is accepted and its cash is still to come;
 * - `by_courier`: collected on a parcel that went with a courier account of the shop's. Whether the
 *   courier has passed it on is recorded nowhere before the ledger (05 §7);
 * - `by_shop`: collected on a parcel that went with no courier account, so one the shop sent itself:
 *   by its own hand, or with a courier DripNepal does not know, which may still hold the cash;
 * - `not_collected`: the parcel was refused or never paid for.
 *
 * An order still to confirm, one that ended before its parcel was paid for, and one whose cash was
 * cancelled bring in nothing and are in none of them.
 */
export const CASH_STATES = ['to_collect', 'by_courier', 'by_shop', 'not_collected'] as const
export type CashState = (typeof CASH_STATES)[number]

// The states with a day of their own: the one the collection was recorded on.
export const COLLECTED_STATES = ['by_courier', 'by_shop'] as const satisfies readonly CashState[]

export const isCollectedState = (state: CashState | null) =>
  state === 'by_courier' || state === 'by_shop'
