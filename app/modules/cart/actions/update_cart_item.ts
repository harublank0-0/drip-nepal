import { DomainError } from '#exceptions/domain_error'
import type { CartOwner } from '#modules/cart/domain/cart_owner'
import type { CartView } from '#modules/cart/domain/cart_view'
import { lockCartOfLine, touchCart } from '#modules/cart/internal/active_cart'
import { cartView } from '#modules/cart/queries'
import { withTx } from '#modules/platform/tx'

/*
 * `updateCartItem` (docs/06 §13.4; 04a §10.2; 05 §8.2; 01 AC-FR-CART-002-2),
 * the cart entry action that sets one line's quantity. The caller's active
 * cart that holds the line, the marketplace's or a store's, is locked first
 * (`lockCartOfLine`: none is 404), then the line is
 * updated by `cart_items.id = :id AND cart_id = :activeCartId` in the
 * statement itself, so a line of another cart, a missing one and a cart that
 * does not exist all answer 404 `NOT_FOUND` alike and change nothing
 * (T-SEC-006, 07 §4.6).
 *
 * The update also reads `unit_price_minor_at_add` again from the variant's
 * current `price_minor`, which is how a call with the unchanged quantity
 * accepts a `price_changed` notice (05 §8.2: lines are refreshed when the
 * customer acknowledges). The quantity is not checked against stock: a line
 * above the available stock stays flagged `insufficient_stock`. The cart's
 * `version` and `expires_at` move. Answers the cart as the transaction
 * leaves it.
 */
export type UpdateCartItemCommand = { cartItemId: string; quantity: number }

export async function updateCartItem(
  owner: CartOwner,
  command: UpdateCartItemCommand
): Promise<CartView> {
  return withTx(async (trx) => {
    const cart = await lockCartOfLine(trx, owner, command.cartItemId)
    if (!cart) throw new DomainError('NOT_FOUND')
    const updated = await trx.rawQuery(
      `UPDATE cart_items ci
          SET quantity = ?, unit_price_minor_at_add = pv.price_minor
         FROM product_variants pv
        WHERE ci.id = ? AND ci.cart_id = ? AND pv.id = ci.variant_id
        RETURNING ci.id`,
      [command.quantity, command.cartItemId, cart.id]
    )
    if (updated.rows.length === 0) throw new DomainError('NOT_FOUND')
    await touchCart(trx, cart.id, owner)
    return cartView({ ...owner, shopId: cart.shopId }, { client: trx })
  })
}
