/*
 * Whose cart an operation reads or writes (docs/07 §4.6 "Carts"): the active
 * cart of a signed-in user, or the active cart whose `guest_token_hash` is
 * the hash of the guest cookie's token. A signed-in user's cart is found by
 * user only: a guest cookie they still hold is ignored (the sign-in has
 * merged that guest cart already: `mergeGuestCart`, R1-S part 4b).
 */
export type CartOwner = { kind: 'user'; userId: string } | { kind: 'guest'; tokenHash: Buffer }

/*
 * Days a cart lives after its last write (docs/04a §10.1, AC-FR-CART-001-1):
 * 30 for a guest, 90 for a signed-in user [Assumption]. Every write pushes
 * `expires_at` forward, and the expiry job (`cart.expire_abandoned`, R1-S part 4b)
 * abandons the active carts it has passed.
 */
export const CART_LIFETIME_DAYS = { guest: 30, user: 90 } as const

export const cartLifetimeDays = (owner: CartOwner) => CART_LIFETIME_DAYS[owner.kind]
