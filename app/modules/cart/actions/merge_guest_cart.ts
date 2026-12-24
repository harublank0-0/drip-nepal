import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { CART_LIMITS } from '#shared/constants/limits'
import { CART_LIFETIME_DAYS } from '#modules/cart/domain/cart_owner'
import { mergeCappedNotice, type CartNotice } from '#modules/cart/domain/cart_view'
import { withSavepoint, withTx } from '#modules/platform/tx'

/*
 * `mergeGuestCart` (docs/04a §10.1 "Merge on login"; 01 AC-FR-CART-001-3;
 * 02 AC-J03-02; 03 §4.4 `cart` writes; R1-S part 4b), the cart action that
 * moves the carts of a guest's token into those of the user who has just
 * signed in: the marketplace's into the marketplace's, and each store's into
 * that store's (store part S2). The
 * `identity` module may not import `cart` (docs/09 §2.2), so the HTTP layer
 * calls it after `logIn` (app/controllers/support/cart_session.ts). One
 * transaction, in this order:
 *
 * 1. All active carts of both are locked `FOR UPDATE` in `id` order, in one
 *    statement: the user's by `user_id`, the guest's by the hash of the
 *    cookie's token. Two merges of one guest cart, a merge and a cart write
 *    of the same user, and two merges into one user cart all queue on these
 *    locks (a cart write takes one cart row only, 05 §4.4 level 2).
 * 2. No active guest cart (a second sign-in after the merge, a made-up or
 *    old token, or a concurrent merge that took it first) is nothing to do:
 *    the answer is no notices and no row changes, so merging is idempotent.
 *    The steps below are taken for each guest cart, with the user's cart of the
 *    same store.
 * 3. A user without an active cart there adopts the guest cart: `user_id` is set,
 *    `guest_token_hash` cleared, `version + 1` and `expires_at` pushed to the
 *    user lifetime (90 days). A user cart made at the same moment by a
 *    cart write makes the adoption fail on `carts_active_user_store_key`
 *    (23505); that statement runs in a savepoint, so the transaction
 *    survives, and the whole step runs once more, now finding that cart and
 *    merging into it. The violation never leaves this action; a second
 *    failure answers 409 `CONFLICT`.
 * 4. Otherwise the guest lines go through oldest first (`created_at`, `id`):
 *    - a variant the user cart has: `quantity = LEAST(10, a + b)`, the user
 *      line keeping its `unit_price_minor_at_add`; a sum above 10 gives a
 *      `merge_capped` notice for that user line;
 *    - a new variant while the user cart has fewer than 50 lines: a new
 *      line with the guest line's quantity and `unit_price_minor_at_add`, so
 *      a `price_changed` notice survives the move (the guest saw that price);
 *    - a new variant at 50 lines: dropped, with a `merge_capped` notice that
 *      has no line (`cart_item_id` null).
 *    The guest cart becomes `merged` (it keeps its hash, which `carts_owner_check`
 *    needs, and leaves the unique index of active guest carts), and the user
 *    cart gets `version + 1` and its `expires_at` pushed, unless the guest
 *    cart had no line.
 *
 * Returns the `merge_capped` notices, each with the store of its cart, which the caller keeps in the session
 * until the next cart read (06 §13.4 "Cart notices"). A line's stock and
 * price are not checked: the cart shows them as notices as it always does.
 */
// A notice of the merge, and the cart it is about: a store's, or the marketplace's (null).
export type MergeNotice = { shopId: string | null; notice: CartNotice }

export async function mergeGuestCart(
  userId: string,
  guestTokenHash: Buffer
): Promise<MergeNotice[]> {
  return withTx(async (trx) => {
    const notices: MergeNotice[] = []
    // The second attempt, after an adoption lost to a user cart made meanwhile, locks that cart
    // while still holding the guest cart, so `id` order is not guaranteed on that path. UUIDv7
    // gives the new cart the larger id in practice (the guest cart is older), so the order holds
    // anyway; and a deadlock only costs the merge: `withTx` retries once, then the sign-in keeps
    // the cookie and the guest cart merges at the next sign-in.
    for (let attempt = 0; attempt < 2; attempt++) {
      const carts = await lockAll(trx, userId, guestTokenHash)
      let blocked = false
      for (const guestCart of carts.guest) {
        const own = carts.user.find((cart) => cart.shopId === guestCart.shopId)
        if (own) {
          for (const notice of await mergeLines(trx, guestCart.id, own.id)) {
            notices.push({ shopId: guestCart.shopId, notice })
          }
        } else if (!(await adopt(trx, guestCart.id, userId))) {
          blocked = true
        }
      }
      // What the first attempt merged is no guest cart any more: the second sees only the rest.
      if (!blocked) return notices
    }
    throw new DomainError('CONFLICT', {
      detail: 'Your cart is changing right now. Try again in a moment.',
    })
  })
}

type LockedCart = { id: string; shopId: string | null }
type LockedCarts = { user: LockedCart[]; guest: LockedCart[] }

async function lockAll(
  trx: TransactionClientContract,
  userId: string,
  guestTokenHash: Buffer
): Promise<LockedCarts> {
  const result = await trx.rawQuery(
    `SELECT id, user_id, shop_id FROM carts
      WHERE status = 'active' AND (user_id = ? OR guest_token_hash = ?)
      ORDER BY id
        FOR UPDATE`,
    [userId, guestTokenHash]
  )
  const rows: { id: string; user_id: string | null; shop_id: string | null }[] = result.rows
  const cartsOf = (owner: string | null) =>
    rows
      .filter((row) => row.user_id === owner)
      .map((row): LockedCart => ({ id: row.id, shopId: row.shop_id }))
  // A guest cart has no user; the token of a cart that has one (never made) names no guest cart.
  return { user: cartsOf(userId), guest: cartsOf(null) }
}

const ADOPTION_BLOCKED = 'carts_active_user_store_key'

// True when the guest cart now belongs to the user; false when a user cart got there first.
async function adopt(
  trx: TransactionClientContract,
  guestCartId: string,
  userId: string
): Promise<boolean> {
  try {
    await withSavepoint(trx, (savepoint) =>
      savepoint.rawQuery(
        `UPDATE carts
            SET user_id = ?, guest_token_hash = NULL, version = version + 1,
                expires_at = now() + make_interval(days => ?)
          WHERE id = ? AND status = 'active'`,
        [userId, CART_LIFETIME_DAYS.user, guestCartId]
      )
    )
    return true
  } catch (error) {
    const pg = error as { code?: string; constraint?: string }
    if (pg.code === '23505' && pg.constraint === ADOPTION_BLOCKED) return false
    throw error
  }
}

type GuestLine = {
  id: string
  variant_id: string
  quantity: number
  unit_price_minor_at_add: number
}
type UserLine = { id: string; variant_id: string; quantity: number }

async function mergeLines(
  trx: TransactionClientContract,
  guestCartId: string,
  userCartId: string
): Promise<CartNotice[]> {
  const guestResult = await trx.rawQuery(
    `SELECT id, variant_id, quantity, unit_price_minor_at_add
       FROM cart_items WHERE cart_id = ? ORDER BY created_at, id`,
    [guestCartId]
  )
  const guestLines: GuestLine[] = guestResult.rows
  const userResult = await trx.rawQuery(
    'SELECT id, variant_id, quantity FROM cart_items WHERE cart_id = ?',
    [userCartId]
  )
  const userLines = new Map<string, UserLine>(
    (userResult.rows as UserLine[]).map((line) => [line.variant_id, line])
  )

  const notices: CartNotice[] = []
  for (const guestLine of guestLines) {
    const own = userLines.get(guestLine.variant_id)
    if (own) {
      const sum = own.quantity + guestLine.quantity
      if (sum > CART_LIMITS.quantity.max) notices.push(mergeCappedNotice(own.id))
      const merged = Math.min(CART_LIMITS.quantity.max, sum)
      if (merged !== own.quantity) {
        await trx.rawQuery('UPDATE cart_items SET quantity = ? WHERE id = ?', [merged, own.id])
      }
    } else if (userLines.size < CART_LIMITS.maxLines) {
      const inserted = await trx.rawQuery(
        `INSERT INTO cart_items (cart_id, variant_id, quantity, unit_price_minor_at_add)
         VALUES (?, ?, ?, ?)
         RETURNING id`,
        [userCartId, guestLine.variant_id, guestLine.quantity, guestLine.unit_price_minor_at_add]
      )
      userLines.set(guestLine.variant_id, {
        id: inserted.rows[0].id as string,
        variant_id: guestLine.variant_id,
        quantity: guestLine.quantity,
      })
    } else {
      notices.push(mergeCappedNotice(null))
    }
  }

  await trx.rawQuery(`UPDATE carts SET status = 'merged' WHERE id = ? AND status = 'active'`, [
    guestCartId,
  ])
  if (guestLines.length > 0) {
    await trx.rawQuery(
      `UPDATE carts SET version = version + 1, expires_at = now() + make_interval(days => ?)
        WHERE id = ? AND status = 'active'`,
      [CART_LIFETIME_DAYS.user, userCartId]
    )
  }
  return notices
}
