import { DomainError } from '#exceptions/domain_error'
import { CART_LIMITS } from '#shared/constants/limits'
import { cartShopId, type CartOwner } from '#modules/cart/domain/cart_owner'
import { quantityCappedNotice, type CartView } from '#modules/cart/domain/cart_view'
import { lockOrCreateCart, touchCart } from '#modules/cart/internal/active_cart'
import { buyableVariant, cartView } from '#modules/cart/queries'
import { withTx } from '#modules/platform/tx'

/*
 * `addCartItem` (docs/06 §13.4; 04a §10.1, §10.2; 01 FR-CART-001, AC-J02-05),
 * the cart entry action for a signed-in user or a guest. Not ⚷ (06 §7.7 does
 * not list it): adding twice adds twice, up to the line's maximum. One
 * transaction, in this order:
 *
 * 1. The variant, as the storefront offers it (`buyableVariant`): an unknown
 *    or archived variant, a product that is not `published` and a shop that
 *    is not open are 404 `NOT_FOUND`, as `getProduct` answers, and so are a variant
 *    of another shop in a store's own cart (`owner.shopId`) and, in the marketplace's,
 *    a variant of a store the marketplace does not list. A line already in the
 *    marketplace's cart stays when its store leaves the marketplace.
 * 2. Nothing available (`on_hand − reserved` ≤ 0, no stock row included) is
 *    409 `OUT_OF_STOCK` with one `insufficient_stock` item and `available`
 *    0 on `variant_id`. Both refusals come before any cart is created, so
 *    the cart, and a guest's cookie, are unchanged. A quantity above the
 *    stock is accepted and flagged by the cart's `insufficient_stock`
 *    notice.
 * 3. The cart is found or created and locked (`lockOrCreateCart`, T-CART-101).
 *    A variant not yet in it, in a cart of 50 lines, is 422
 *    `VALIDATION_FAILED` with `too_many` on `variant_id` (AC-FR-CART-001-2,
 *    T-CART-102); the count is read under the cart lock, which already
 *    serialises writers, so no trigger is needed.
 * 4. `INSERT … ON CONFLICT (cart_id, variant_id) DO UPDATE SET quantity =
 *    LEAST(10, cart_items.quantity + EXCLUDED.quantity)`: a new line takes
 *    the variant's current price as `unit_price_minor_at_add`, never a
 *    client value (T-SEC-003); an existing line changes only its quantity
 *    and keeps the stored price, so a `price_changed` notice stays until
 *    `updateCartItem` accepts it. If the sum went above 10, the answer
 *    carries a `quantity_capped` notice for the line.
 * 5. The cart's `version` and `expires_at` move (`touchCart`).
 *
 * Answers the cart as the transaction leaves it.
 */
export type AddCartItemCommand = { variantId: string; quantity: number }

export async function addCartItem(
  owner: CartOwner,
  command: AddCartItemCommand
): Promise<CartView> {
  return withTx(async (trx) => {
    const variant = await buyableVariant(command.variantId, {
      client: trx,
      shopId: cartShopId(owner),
    })
    if (!variant) throw new DomainError('NOT_FOUND')
    if (variant.available <= 0) {
      throw new DomainError('OUT_OF_STOCK', {
        detail: 'This item is sold out.',
        errors: [
          {
            field: 'variant_id',
            code: 'insufficient_stock',
            message: 'This item is sold out.',
            available: 0,
          },
        ],
      })
    }

    const cart = await lockOrCreateCart(trx, owner)
    const found = await trx.rawQuery(
      'SELECT quantity FROM cart_items WHERE cart_id = ? AND variant_id = ?',
      [cart.id, variant.id]
    )
    const existing: { quantity: number } | undefined = found.rows[0]
    if (!existing) {
      const counted = await trx.rawQuery(
        'SELECT count(*)::int AS lines FROM cart_items WHERE cart_id = ?',
        [cart.id]
      )
      const lines: number = counted.rows[0].lines
      if (lines >= CART_LIMITS.maxLines) {
        throw new DomainError('VALIDATION_FAILED', {
          detail: 'Some fields need attention.',
          errors: [
            {
              field: 'variant_id',
              code: 'too_many',
              message: `A cart holds at most ${CART_LIMITS.maxLines} different items.`,
            },
          ],
        })
      }
    }

    const upserted = await trx.rawQuery(
      `INSERT INTO cart_items (cart_id, variant_id, quantity, unit_price_minor_at_add)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (cart_id, variant_id)
       DO UPDATE SET quantity = LEAST(?, cart_items.quantity + EXCLUDED.quantity)
       RETURNING id`,
      [cart.id, variant.id, command.quantity, variant.priceMinor, CART_LIMITS.quantity.max]
    )
    const lineId: string = upserted.rows[0].id
    await touchCart(trx, cart.id, owner)

    const view = await cartView(owner, { client: trx })
    const capped =
      existing !== undefined && existing.quantity + command.quantity > CART_LIMITS.quantity.max
    return capped ? { ...view, notices: [...view.notices, quantityCappedNotice(lineId)] } : view
  })
}
