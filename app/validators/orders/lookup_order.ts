import vine from '@vinejs/vine'
import { ORDER_NUMBER_PATTERN } from '#shared/constants/orders'
import { nepalMobile } from '#validators/support/nepal_mobile'

/*
 * `lookupOrder` (name proposed; 01 §4.7, 07 §4.6; R1-S part 5a). The members are
 * the whole input: anything else is refused with `unknown_field` before this
 * runs (`assertKnownMembers`, T-SEC-003).
 *
 * - `order_number`: trimmed and upper-cased, then the shape of an order number
 *   (`ORDER_NUMBER_PATTERN`, `DN-` and seven characters of Crockford's base 32),
 *   so `dn-4k7q2m9 ` and `DN-4K7Q2M9` are one number. The controller charges the
 *   limiter of this normalised number.
 * - `phone`: the number given at checkout, as `nepalMobile` reads it (with or
 *   without `+977`, `977` or a leading `0`, spaces and hyphens), handed on in
 *   E.164, the form `placeOrder` hashes into `orders.contact_phone_hash`.
 *
 * A malformed value is 422 as anywhere; a well-formed pair that finds no order is
 * the one 404 of `lookupOrder`, which tells nothing about which part was wrong.
 */
export const LOOKUP_ORDER_MEMBERS = ['order_number', 'phone'] as const

export const lookupOrderValidator = vine.create({
  order_number: vine.string().trim().toUpperCase().regex(ORDER_NUMBER_PATTERN),
  phone: nepalMobile(),
})
