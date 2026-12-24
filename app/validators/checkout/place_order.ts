import vine from '@vinejs/vine'
import { QUOTE_PAYMENT_METHODS } from '#modules/checkout/domain/quote'
import { ORDER_LIMITS } from '#shared/constants/limits'
import {
  QUOTE_GUEST_CONTACT_MEMBERS,
  guestAddress,
  guestContactRules,
} from '#validators/checkout/quote_checkout'
import { clearableNfcText } from '#validators/support/nfc_text'
import { storeSlug } from '#validators/support/store_slug'
import { ticked } from '#validators/support/ticked'

/*
 * `placeOrder` (docs/06 §13.4, §14.4; `PlaceOrderRequest` in openapi.yaml; 05
 * §4.1; 01 FR-CHK-003, §4.7; R1-S part 4f). Two shapes, chosen by the controller
 * from whether a user is signed in, as `quoteCheckout`'s are (decided
 * 2026-11-29): each refuses the other's members with `unknown_field` before the
 * validator runs (`assertKnownMembers`, `assertKnownObjectMembers`, T-SEC-003).
 * The members are the whole input: anything else, a price, a total, a
 * `shop_id` or a commission rate included, is refused the same way; the server
 * reads every amount from the cart and the catalog.
 *
 * - Signed-in: `address_id`, a UUID. Whether it is the caller's own, not
 *   archived, is the action's check (404, T-SEC-006).
 * - Guest (part 4f-ii): `guest` and `address` as `quoteCheckout`'s guest path
 *   takes them (same rules, `guestContactRules` and `guestAddress`), and in
 *   `guest` also `age_confirmed`, the 18+ confirmation: the JSON value `true`
 *   (a strict boolean, as `signUp`'s is), so `false` is 422 `accepted` and a
 *   missing one `required`.
 * - `payment_method`: `cod` only in R1; any other value is 422 `enum`.
 * - `expected_grand_total_minor`: a JSON integer, 0 or more, the total of the
 *   quote the customer saw. It is only compared with the server's total
 *   (`PRICE_CHANGED`) and never stored.
 * - `cart_version`: a JSON integer from 1 (the `int` column), the version of
 *   the quote's cart.
 * - `shop`: optional, the store whose own cart is ordered (`storeSlug`), which is
 *   also what makes the order's channel `storefront`; without it the marketplace's
 *   cart is. The channel itself is no member.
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
  'shop',
] as const

export const PLACE_ORDER_GUEST_MEMBERS = [
  'guest',
  'address',
  'payment_method',
  'expected_grand_total_minor',
  'cart_version',
  'customer_note',
  'shop',
] as const

export const PLACE_ORDER_GUEST_CONTACT_MEMBERS = [
  ...QUOTE_GUEST_CONTACT_MEMBERS,
  'age_confirmed',
] as const

// The members of both shapes that say what is bought and how it is paid.
const placementRules = () => ({
  payment_method: vine.enum(QUOTE_PAYMENT_METHODS),
  expected_grand_total_minor: vine
    .number({ strict: true })
    .withoutDecimals()
    .range([0, Number.MAX_SAFE_INTEGER]),
  cart_version: vine.number({ strict: true }).withoutDecimals().range([1, 2_147_483_647]),
  customer_note: clearableNfcText({ min: 1, max: ORDER_LIMITS.customerNote }).nullable().optional(),
  shop: storeSlug(),
})

// Built apart from `vine.create`, so that the spreads are not read as a mass assignment
// (eslint.config.js).
const signedIn = { address_id: vine.string().uuid(), ...placementRules() }

const asGuest = {
  guest: vine.object({
    ...guestContactRules(),
    age_confirmed: vine.boolean({ strict: true }).use(ticked()),
  }),
  address: guestAddress(),
  ...placementRules(),
}

export const placeOrderValidator = vine.create(signedIn)

export const placeOrderGuestValidator = vine.create(asGuest)
