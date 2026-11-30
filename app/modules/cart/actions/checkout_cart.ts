import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import type { CartOwner } from '#modules/cart/domain/cart_owner'
import { lockActiveCart } from '#modules/cart/internal/active_cart'

/*
 * The cart steps of `placeOrder` (docs/05 §4.3 steps 3 and 10, §4.4 level 2;
 * 04a §10.1; R1-S part 4f): two step actions that run inside the caller's
 * transaction, which is checkout's.
 *
 * - `lockCartForCheckout`: the owner's `active` cart `FOR UPDATE`, with its
 *   `version` for the comparison with the one the customer reviewed, or null
 *   when there is none, which is also what a cart that has already been
 *   converted looks like (the second checkout of a double submit, 05 §4.6). It
 *   is the lock every cart write takes, so a line change, a merge or the expiry
 *   job waits for the checkout and the checkout for them.
 * - `convertCart`: `UPDATE carts SET status = 'converted' WHERE id = :id AND
 *   status = 'active'`, a compare-and-set. The row is locked, so no other
 *   writer can have moved it: zero rows is a bug, not a race.
 */
export async function lockCartForCheckout(
  trx: TransactionClientContract,
  owner: CartOwner
): Promise<{ id: string; version: number } | null> {
  return lockActiveCart(trx, owner)
}

export async function convertCart(trx: TransactionClientContract, cartId: string): Promise<void> {
  const result = await trx.rawQuery(
    `UPDATE carts SET status = 'converted', updated_at = now()
      WHERE id = ? AND status = 'active'
      RETURNING id`,
    [cartId]
  )
  if (result.rows.length === 0) {
    throw new InvariantViolation(`cart ${cartId} was not active when its checkout converted it`)
  }
}
