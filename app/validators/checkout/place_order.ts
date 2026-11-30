import vine from '@vinejs/vine'
import { QUOTE_PAYMENT_METHODS } from '#modules/checkout/domain/quote'
import { ORDER_LIMITS } from '#shared/constants/limits'
import { clearableNfcText } from '#validators/support/nfc_text'

/*
 * `placeOrder` (docs/06 §13.4, §14.4; `PlaceOrderRequest` in openapi.yaml; 05
 * §4.1; 01 FR-CHK-003; R1-S part 4f). The members are the whole input: anything
 * else, a price, a total, a `shop_id` or a commission rate included, is refused
 * with `unknown_field` before this runs (`assertKnownMembers`, T-SEC-003); the
 * server reads every amount from the cart and the catalog.
 *
 * - `address_id`: a UUID. Whether it is the caller's own, not archived, is the
 *   action's check (404, T-SEC-006).
 * - `payment_method`: `cod` only in R1; any other value is 422 `enum`.
 * - `expected_grand_total_minor`: a JSON integer, 0 or more, the total of the
 *   quote the customer saw. It is only compared with the server's total
 *   (`PRICE_CHANGED`) and never stored.
 * - `cart_version`: a JSON integer from 1 (the `int` column), the version of
 *   the quote's cart.
 * - `customer_note`: optional and nullable text of at most 500 characters
 *   (`orders_customer_note_check`, counted in code points after NFC); a blank
 *   one, `""` or spaces, is no note (06 §3.5).
 */
export const PLACE_ORDER_MEMBERS = [
  'address_id',
  'payment_method',
  'expected_grand_total_minor',
  'cart_version',
  'customer_note',
] as const

export const placeOrderValidator = vine.create({
  address_id: vine.string().uuid(),
  payment_method: vine.enum(QUOTE_PAYMENT_METHODS),
  expected_grand_total_minor: vine
    .number({ strict: true })
    .withoutDecimals()
    .range([0, Number.MAX_SAFE_INTEGER]),
  cart_version: vine.number({ strict: true }).withoutDecimals().range([1, 2_147_483_647]),
  customer_note: clearableNfcText({ min: 1, max: ORDER_LIMITS.customerNote }).nullable().optional(),
})
