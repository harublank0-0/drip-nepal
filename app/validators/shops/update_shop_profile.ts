import vine from '@vinejs/vine'
import { BUSINESS_TYPES } from '#modules/shops/domain/business_type'
import { SHOP_LIMITS } from '#shared/constants/limits'
import { socialValue, type SocialPlatform } from '#shared/ui/social_links'
import { accountEmail } from '#validators/support/account_email'
import { nepalShopPhone } from '#validators/support/nepal_mobile'
import { blankToNull, clearableNfcText, nfcText } from '#validators/support/nfc_text'
import { shopName } from '#validators/support/shop_name'

/*
 * `updateShopProfile` (docs/06 §13.5; 01 AC-FR-SHOP-003-1, AC-FR-SHOP-013-2;
 * R1-S part 1b). The members are the whole input, each optional and named
 * as `getSellerShop` names them, flat: anything else (`slug`,
 * `status`, `commission_rate_bp`, `version`, `shop_id`, an encrypted column,
 * the addresses and the categories)
 * is refused with `unknown_field` before this runs (`assertKnownMembers`,
 * T-SEC-003). The rules are those of `platform:create-shop`, the CHECKs of
 * docs/04a §6.1:
 * - `name`: 2 to 60 code points, trimmed, NFC (`shops_name_check`); the web
 *   address does not follow it (FR-SHOP-012).
 * - `logo_media_id`, `banner_media_id`: the ID of an upload of that kind, or
 *   null, which takes the picture away (FR-MED-003). Whether it is the shop's
 *   own and `ready` is the action's check.
 * - `description`: trimmed, NFC, up to 2,000 code points, or null, which
 *   clears it; the JSON body parser reads `""` as null, and a value of
 *   spaces clears it too (`clearableNfcText`, 06 §3.5).
 * - `contact_email`: the account email rule, lower-cased
 *   (`shops_contact_email_check`).
 * - `contact_phone`, `grievance_contact_phone`: a Nepali mobile or landline,
 *   handed on in E.164 (`nepalShopPhone`, AC-FR-SHOP-001-3).
 * - `return_policy_text`: 1 to 5,000 code points; `grievance_contact_name`
 *   2 to 100.
 * - `business_type`: `individual` or `registered_business`.
 * - `registration_number` (1 to 50), `registration_authority` (2 to 100):
 *   or null; `pan_vat_number`: 9 digits while the IRD format is unconfirmed
 *   (VX-05), or null. A value of spaces clears each of the three, as `""`
 *   does. Whether the result needs them is the action's check, on the saved
 *   values with the changes laid over them.
 * - `is_vat_registered`: a strict boolean.
 * - `whatsapp`, `instagram`, `tiktok`, `facebook` (01 AC-FR-SHOP-003-4): a
 *   handle or profile address, or a mobile number for WhatsApp, kept as
 *   `socialValue` keeps it (shared/ui/social_links.ts); blank or null clears.
 *
 * The members of `NOT_NULL_MEMBERS` may be left out but never sent as null
 * or `""`: VineJS's `optional()` reads null as missing (vine 4.4), so the
 * controller refuses them first with `assertNotNull`, 422 `required`.
 */
export const SHOP_PROFILE_MEMBERS = [
  'name',
  'logo_media_id',
  'banner_media_id',
  'description',
  'contact_email',
  'contact_phone',
  'return_policy_text',
  'business_type',
  'registration_number',
  'registration_authority',
  'pan_vat_number',
  'is_vat_registered',
  'grievance_contact_name',
  'grievance_contact_phone',
  'whatsapp',
  'instagram',
  'tiktok',
  'facebook',
] as const

/*
 * The members only the owner may send (decision of 2026-11-23, R1-S part
 * 1b; docs/06 §13.5, 07 §4.3): the business details of 01 AC-FR-SHOP-013-2,
 * which AC-FR-SHOP-013-4 shows to the owner alone, the return policy among
 * them, the grievance contact, and since store part S4a the shop's name
 * (01 AC-FR-SHOP-003-5). A member with `shop.profile.manage` who
 * is not the owner gets 403 `FORBIDDEN` for any of them.
 */
export const OWNER_ONLY_PROFILE_MEMBERS = [
  'name',
  'return_policy_text',
  'business_type',
  'registration_number',
  'registration_authority',
  'pan_vat_number',
  'is_vat_registered',
  'grievance_contact_name',
  'grievance_contact_phone',
] as const

export const NOT_NULL_MEMBERS = [
  'name',
  'contact_email',
  'contact_phone',
  'return_policy_text',
  'business_type',
  'is_vat_registered',
  'grievance_contact_name',
  'grievance_contact_phone',
] as const

// The PAN/VAT pattern, after a blank has become null (the built-in `regex` would test `null`).
const panVatPattern = vine.createRule((value, _options, field) => {
  if (typeof value === 'string' && !SHOP_LIMITS.panVat.pattern.test(value)) {
    field.report('The {{ field }} field format is invalid', 'regex', field)
  }
})

const SOCIAL_HINTS: Record<SocialPlatform, string> = {
  whatsapp: 'Enter a Nepali mobile number.',
  instagram: 'Enter your Instagram handle or profile link, like instagram.com/yourshop.',
  tiktok: 'Enter your TikTok handle or profile link, like tiktok.com/@yourshop.',
  facebook: 'Enter your page’s address, like facebook.com/yourshop.',
}
const socialRule = vine.createRule((value, platform: SocialPlatform, field) => {
  if (typeof value !== 'string') return
  const kept = socialValue(platform, value)
  if (kept === null) {
    field.report(SOCIAL_HINTS[platform], 'socialLink', field)
    return
  }
  field.mutate(kept, field)
})
// A social link: blank or null clears it; else what `socialValue` keeps of it (T-SHOP-119).
const socialLink = (platform: SocialPlatform) =>
  vine
    .string()
    .trim()
    .maxLength(200)
    .use(blankToNull())
    .use(socialRule(platform))
    .nullable()
    .optional()

export const updateShopProfileValidator = vine.create({
  name: shopName().optional(),
  logo_media_id: vine.string().toLowerCase().uuid().nullable().optional(),
  banner_media_id: vine.string().toLowerCase().uuid().nullable().optional(),
  description: clearableNfcText({ min: 1, max: SHOP_LIMITS.description.max }).nullable().optional(),
  contact_email: accountEmail().optional(),
  contact_phone: nepalShopPhone().optional(),
  return_policy_text: nfcText(SHOP_LIMITS.returnPolicyText).optional(),
  business_type: vine.enum(BUSINESS_TYPES).optional(),
  registration_number: clearableNfcText(SHOP_LIMITS.registrationNumber).nullable().optional(),
  registration_authority: clearableNfcText(SHOP_LIMITS.registrationAuthority).nullable().optional(),
  pan_vat_number: vine
    .string()
    .trim()
    .use(blankToNull())
    .use(panVatPattern())
    .nullable()
    .optional(),
  is_vat_registered: vine.boolean({ strict: true }).optional(),
  grievance_contact_name: nfcText(SHOP_LIMITS.grievanceContactName).optional(),
  grievance_contact_phone: nepalShopPhone().optional(),
  whatsapp: socialLink('whatsapp'),
  instagram: socialLink('instagram'),
  tiktok: socialLink('tiktok'),
  facebook: socialLink('facebook'),
})
