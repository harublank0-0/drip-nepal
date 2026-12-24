import { decryptField } from '#modules/platform/crypto/field_decrypter'
import type { SellerActor, SellerShopRow } from '#modules/shops/queries'

const image = (mediaAssetId: string | null, keys: Record<string, string> | null) =>
  mediaAssetId === null ? null : { media_asset_id: mediaAssetId, srcset_keys: keys ?? {} }

/*
 * The shop profile for its own members, as `getSellerShop` answers it
 * (docs/06 §13.5), and with it `updateShopProfile`'s answer and 412
 * `current` and the `/seller/{shopSlug}/settings` page's `shop` prop (R1-S
 * part 1b): the public profile (name, description, contact), the
 * status and `suspension_mode`, whether the shop has accepted the current
 * seller agreement version (04a §6.4), and `version`, which the ETag
 * repeats. The business details of 01 AC-FR-SHOP-013-2 (business type,
 * registration number and authority, PAN/VAT number, VAT flag, return
 * policy) and the grievance contact are the owner's only
 * (AC-FR-SHOP-013-4): for every other member both are `null`. This
 * transformer is the "shop profile transformer" of the docs/07 §5.5
 * decryption allowlist: it decrypts the grievance phone for the owner, and
 * nothing for anyone else (T-SEC-034). `storefront` says when the shop's own
 * storefront was published, null while it is a draft, and whether the marketplace
 * lists it (`updateStorefront`, FR-SHOP-016). `logo` and `banner` are the upload each came from
 * and its public derivatives by width, or null (FR-MED-003); `updateShopProfile` takes the IDs.
 */
export function sellerShopJson(row: SellerShopRow, actor: SellerActor) {
  const owner = actor === 'owner'
  return {
    slug: row.slug,
    name: row.name,
    status: row.status,
    suspension_mode: row.suspension_mode,
    description: row.description,
    logo: image(row.logo_media_id, row.logo_keys),
    banner: image(row.banner_media_id, row.banner_keys),
    contact_email: row.contact_email,
    contact_phone: row.contact_phone_e164,
    whatsapp: row.whatsapp_e164,
    instagram: row.instagram_handle,
    tiktok: row.tiktok_handle,
    facebook: row.facebook_page,
    storefront: {
      published_at: row.storefront_published_at?.toISOString() ?? null,
      marketplace_listed: row.marketplace_listed,
    },
    business_details: owner
      ? {
          business_type: row.business_type,
          registration_number: row.business_registration_number,
          registration_authority: row.business_registration_authority,
          pan_vat_number: row.pan_vat_number,
          is_vat_registered: row.is_vat_registered,
          return_policy_text: row.return_policy_text,
        }
      : null,
    grievance_contact:
      owner && row.grievance_contact_name !== null && row.grievance_contact_phone_enc !== null
        ? {
            name: row.grievance_contact_name,
            phone: decryptField(
              row.grievance_contact_phone_enc,
              'shops.grievance_contact_phone_enc'
            ),
          }
        : null,
    agreement: {
      version: row.agreement_version,
      is_final: row.agreement_is_final,
      accepted: row.agreement_accepted,
    },
    version: row.version,
  }
}
