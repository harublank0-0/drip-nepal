import vine from '@vinejs/vine'
import { CART_LIMITS } from '#shared/constants/limits'

/*
 * The cart writes (docs/06 §13.4 `addCartItem`, `updateCartItem`; 01
 * FR-CART-001). The members are the whole input: anything else, a price or
 * `shop_id` included, is refused with `unknown_field` before this runs
 * (`assertKnownMembers`, T-SEC-003); the line's price is read from the
 * variant, never from the request.
 *
 * - `variant_id`: a UUID. Whether it names a variant the storefront offers is
 *   the action's check (404).
 * - `quantity`: a JSON integer from 1 to 10 (`cart_items_quantity_check`,
 *   AC-FR-CART-001-2); 0, 11, a decimal or a string is 422 `range`,
 *   `withoutDecimals` or `number`.
 */
export const ADD_CART_ITEM_MEMBERS = ['variant_id', 'quantity'] as const
export const UPDATE_CART_ITEM_MEMBERS = ['quantity'] as const

const quantity = () =>
  vine
    .number({ strict: true })
    .withoutDecimals()
    .range([CART_LIMITS.quantity.min, CART_LIMITS.quantity.max])

export const addCartItemValidator = vine.create({
  variant_id: vine.string().uuid(),
  quantity: quantity(),
})

export const updateCartItemValidator = vine.create({
  quantity: quantity(),
})
