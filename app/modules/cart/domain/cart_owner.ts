/*
 * Whose cart an operation reads or writes (docs/07 §4.6 "Carts"): the active
 * cart of a signed-in user, or the active cart whose `guest_token_hash` is
 * the hash of the guest cookie's token. A signed-in user's cart is found by
 * user only: a guest cookie they still hold is ignored (the sign-in has
 * merged that guest cart already: `mergeGuestCart`, R1-S part 4b).
 *
 * `shopId` says which of the owner's carts (docs/04a §10.1; 01 FR-SHOP-016, store part S2):
 * the cart of that store's own checkout, which holds that shop's products only, or, null or
 * left out, the marketplace's cart, which may hold any shop's. An owner has at most one active
 * cart in each, and nothing moves between them.
 */
export type CartOwner = (
  | { kind: 'user'; userId: string }
  | { kind: 'guest'; tokenHash: Buffer }
) & {
  shopId?: string | null
}

// The `carts.shop_id` of the owner's cart: a store's ID, or null for the marketplace's.
export const cartShopId = (owner: CartOwner): string | null => owner.shopId ?? null

/*
 * Days a cart lives after its last write (docs/04a §10.1, AC-FR-CART-001-1):
 * 30 for a guest, 90 for a signed-in user [Assumption]. Every write pushes
 * `expires_at` forward, and the expiry job (`cart.expire_abandoned`, R1-S part 4b)
 * abandons the active carts it has passed.
 */
export const CART_LIFETIME_DAYS = { guest: 30, user: 90 } as const

export const cartLifetimeDays = (owner: CartOwner) => CART_LIFETIME_DAYS[owner.kind]
