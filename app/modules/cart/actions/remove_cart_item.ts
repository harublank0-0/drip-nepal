import { DomainError } from '#exceptions/domain_error'
import type { CartOwner } from '#modules/cart/domain/cart_owner'
import type { CartView } from '#modules/cart/domain/cart_view'
import { lockCartOfLine, touchCart } from '#modules/cart/internal/active_cart'
import { cartView } from '#modules/cart/queries'
import { withTx } from '#modules/platform/tx'

/*
 * `removeCartItem` (docs/06 §13.4; 04a §10.2), the cart entry action that
 * deletes one line. Scoped as `updateCartItem` is: the caller's active cart
 * that holds the line is locked, and the line is deleted by `id = :id AND cart_id = :activeCartId`,
 * so a line outside that cart, one another tab already removed and a missing
 * cart are all 404 `NOT_FOUND` (T-SEC-006, 07 §4.6). The cart's `version`
 * and `expires_at` move. Answers 200 with the cart, which is the useful
 * result (06 §13.4).
 */
export async function removeCartItem(owner: CartOwner, cartItemId: string): Promise<CartView> {
  return withTx(async (trx) => {
    const cart = await lockCartOfLine(trx, owner, cartItemId)
    if (!cart) throw new DomainError('NOT_FOUND')
    const removed = await trx.rawQuery(
      'DELETE FROM cart_items WHERE id = ? AND cart_id = ? RETURNING id',
      [cartItemId, cart.id]
    )
    if (removed.rows.length === 0) throw new DomainError('NOT_FOUND')
    await touchCart(trx, cart.id, owner)
    return cartView({ ...owner, shopId: cart.shopId }, { client: trx })
  })
}
