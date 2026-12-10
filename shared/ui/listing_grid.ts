/*
 * Which cards of a listing page's grid load how (docs/08 §10.4; T-UI-046).
 * The first card's photo is the page's LCP element, so it alone is high
 * priority; the first four load eagerly (the first row on a desktop, two rows
 * on a phone) and the rest lazily.
 */
export const LISTING_EAGER_CARDS = 4

export function listingCardPlacement(index: number) {
  return { eager: index < LISTING_EAGER_CARDS, priority: index === 0 }
}
