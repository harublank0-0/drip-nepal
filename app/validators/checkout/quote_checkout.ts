import vine from '@vinejs/vine'
import { QUOTE_PAYMENT_METHODS } from '#modules/checkout/domain/quote'
import { ADDRESS_LIMITS } from '#shared/constants/limits'
import { optionalAccountEmail } from '#validators/support/account_email'
import { nepalMobile } from '#validators/support/nepal_mobile'
import { nfcText } from '#validators/support/nfc_text'
import { storeSlug } from '#validators/support/store_slug'
import {
  districtCode,
  localLevelCode,
  locationPin,
  provinceCode,
  wardNo,
} from '#validators/identity/address'

/*
 * `quoteCheckout` (docs/06 §13.4, §14.4; 01 FR-CHK-001, FR-IAM-002; R1-S part
 * 4e). Two shapes, chosen by the controller from whether a user is signed in:
 * a signed-in user never checks out as a guest (decided 2026-11-29), so each
 * shape refuses the other's members with `unknown_field` before the validator
 * runs (`assertKnownMembers`, T-SEC-003). No price, total, `shop_id` or
 * quantity is a member: the server reads them (05 §4.1).
 *
 * - `payment_method`: `cod` only in R1 (`esewa` and `khalti` are R1.1); any
 *   other value is 422 `enum` on `payment_method`.
 * - `shop`: optional, the store whose own cart is priced (`storeSlug`); without it
 *   the marketplace's cart is.
 * - Signed-in: `address_id`, a UUID; whether it is the caller's own, not
 *   archived, is the action's check (404, T-SEC-006).
 * - Guest: `guest.name` as `recipient_name` is (`nfcText`, 1 to 100 code
 *   points); `guest.phone` as `recipient_phone` is (`nepalMobile`, E.164, item
 *   code `nepal_mobile`); `guest.email` optional, with the account email rule
 *   (`optionalAccountEmail`: trimmed, lower-cased, at most 254 characters), and a
 *   blank one, `""` or spaces, reads as none. `address` has the code, ward,
 *   area and landmark members of `createAddress`, with its rules; whether the
 *   codes form one active chain and the ward is in range is the action's check
 *   (`location_mismatch`, `ward_out_of_range`).
 */
export const QUOTE_MEMBERS = ['address_id', 'payment_method', 'shop'] as const
export const QUOTE_GUEST_MEMBERS = ['guest', 'address', 'payment_method', 'shop'] as const
export const QUOTE_GUEST_CONTACT_MEMBERS = ['name', 'phone', 'email'] as const
export const QUOTE_GUEST_ADDRESS_MEMBERS = [
  'province_code',
  'district_code',
  'local_level_code',
  'ward_no',
  'area_tole',
  'street_landmark',
  'location',
] as const

export const quoteCheckoutValidator = vine.create({
  address_id: vine.string().uuid(),
  payment_method: vine.enum(QUOTE_PAYMENT_METHODS),
  shop: storeSlug(),
})

// The rules of the guest's name, number and email, which a guest's `placeOrder` takes too.
export const guestContactRules = () => ({
  name: nfcText(ADDRESS_LIMITS.recipientName),
  phone: nepalMobile(),
  email: optionalAccountEmail().nullable().optional(),
})

// The rules of the guest's address, which a guest's `placeOrder` takes too.
export const guestAddress = () =>
  vine.object({
    province_code: provinceCode(),
    district_code: districtCode(),
    local_level_code: localLevelCode(),
    ward_no: wardNo(),
    area_tole: nfcText(ADDRESS_LIMITS.areaTole),
    street_landmark: nfcText(ADDRESS_LIMITS.streetLandmark).nullable().optional(),
    location: locationPin().nullable().optional(),
  })

export const quoteGuestCheckoutValidator = vine.create({
  guest: vine.object(guestContactRules()),
  address: guestAddress(),
  payment_method: vine.enum(QUOTE_PAYMENT_METHODS),
  shop: storeSlug(),
})
