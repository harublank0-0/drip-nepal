import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { cartLifetimeDays, type CartOwner } from '#modules/cart/domain/cart_owner'

/*
 * What the cart writes share (docs/04a §10.1; 05 §4.4 level 2, `carts`:
 * "checkout and cart mutations only"; 06 §13.4).
 *
 * - `lockActiveCart`: the owner's active cart `FOR UPDATE` (its `id` and
 *   `version`), or null. The lock serialises one cart's writers, so the
 *   50-line count and the quantity cap are read on rows nobody else changes,
 *   and a line's `version` bump is never lost. A cart row is the only lock a
 *   cart write takes (no `inventory_items` row, which `addCartItem` only
 *   reads), so it fits the order of 05 §4.4 whatever else the transaction
 *   holds. `placeOrder` takes the same lock (`lockCartForCheckout`) and
 *   compares the `version` with the one the customer reviewed (05 §4.3 step 3).
 * - `lockOrCreateCart`: `INSERT … ON CONFLICT (…) WHERE status = 'active' DO
 *   NOTHING`, then `lockActiveCart`, so two first writes of one owner end
 *   with one cart: the loser's insert waits for the winner to commit, does
 *   nothing, and its select finds the winner's cart (T-CART-101). The
 *   conflict target is the unique index of the owner's kind
 *   (`carts_active_user_key`, `carts_active_guest_key`); a guest token whose
 *   cart is no longer active inserts a new one, as those indexes cover active
 *   carts only. If the cart that blocked the insert stops being active before
 *   the select (checkout or the expiry job), the pair runs again, up to three
 *   times, then answers 409 `CONFLICT`.
 * - `touchCart`: `version + 1` and `expires_at` pushed to now plus the
 *   owner's lifetime (30 days a guest, 90 a user), after every line change.
 *
 * A guest's `addCartItem` that races the sign-in's merge of that guest cart
 * (`mergeGuestCart`) waits on the cart lock; once the merge has committed it
 * finds no active guest cart, creates a new one for the same token and sets
 * the cookie again, so the sign-in's cleared cookie is replaced. That line is
 * kept in the new guest cart and merges at the next sign-in.
 */

const LOCK_CART = {
  user: `SELECT id, version FROM carts WHERE user_id = ? AND status = 'active' FOR UPDATE`,
  guest: `SELECT id, version FROM carts WHERE guest_token_hash = ? AND status = 'active' FOR UPDATE`,
} as const

const ownerValue = (owner: CartOwner) => (owner.kind === 'user' ? owner.userId : owner.tokenHash)

export async function lockActiveCart(
  trx: TransactionClientContract,
  owner: CartOwner
): Promise<{ id: string; version: number } | null> {
  const result = await trx.rawQuery(LOCK_CART[owner.kind], [ownerValue(owner)])
  const row: { id: string; version: number } | undefined = result.rows[0]
  return row ?? null
}

const INSERT_CART = {
  user: `INSERT INTO carts (user_id, expires_at)
         VALUES (?, now() + make_interval(days => ?))
         ON CONFLICT (user_id) WHERE status = 'active' DO NOTHING`,
  guest: `INSERT INTO carts (guest_token_hash, expires_at)
          VALUES (?, now() + make_interval(days => ?))
          ON CONFLICT (guest_token_hash) WHERE status = 'active' DO NOTHING`,
} as const

export async function lockOrCreateCart(
  trx: TransactionClientContract,
  owner: CartOwner
): Promise<{ id: string }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    await trx.rawQuery(INSERT_CART[owner.kind], [ownerValue(owner), cartLifetimeDays(owner)])
    const cart = await lockActiveCart(trx, owner)
    if (cart) return cart
  }
  throw new DomainError('CONFLICT', {
    detail: 'Your cart is changing right now. Try again in a moment.',
  })
}

export async function touchCart(
  trx: TransactionClientContract,
  cartId: string,
  owner: CartOwner
): Promise<void> {
  await trx.rawQuery(
    `UPDATE carts SET version = version + 1, expires_at = now() + make_interval(days => ?)
      WHERE id = ? AND status = 'active'`,
    [cartLifetimeDays(owner), cartId]
  )
}
