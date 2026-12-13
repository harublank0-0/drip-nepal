/*
 * The mustard tag on a product card (docs/08 §4.3): a reduced price, or a
 * recent listing. Pure, so the server render and the tests read it alike.
 */

// How long a listing is "New" [Assumption].
export const NEW_FOR_DAYS = 14

/** `percent` is null where the prices differ, or the reduction is under 1 %. */
export type ProductTag = { kind: 'sale'; percent: number | null } | { kind: 'new' }

type Priced = { amount_minor: number }

export function productTag(
  card: {
    price_min: Priced
    price_max: Priced
    compare_at: Priced | null
    in_stock: boolean
    published_at: string
  },
  now: Date
): ProductTag | null {
  if (!card.in_stock) return null
  const low = card.price_min.amount_minor
  const was = card.compare_at?.amount_minor
  if (was !== undefined && was > low) {
    // Whole percents, never rounded up, and only where one price makes it true.
    const percent = Math.floor(((was - low) * 100) / was)
    const one = card.price_max.amount_minor === low
    return { kind: 'sale', percent: one && percent >= 1 ? percent : null }
  }
  const age = now.getTime() - Date.parse(card.published_at)
  return age < NEW_FOR_DAYS * 86_400_000 ? { kind: 'new' } : null
}
