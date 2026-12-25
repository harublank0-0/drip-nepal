type Amount = { amount_minor: number }

/*
 * The total an order list shows, for the seller and the customer alike: the total as placed less
 * what the shop could not supply (`not_supplied`, null when nothing was taken off), so the list
 * agrees with the order's own page (docs/05 §3.6; T-ORD-003).
 */
export const listedTotalMinor = (placed: Amount, notSupplied: Amount | null) =>
  placed.amount_minor - (notSupplied?.amount_minor ?? 0)
