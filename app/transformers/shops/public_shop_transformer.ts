import type { OpenStore, PublicStore } from '#modules/shops/queries'
import { imageSources } from '#shared/ui/image_sources'

const image = (keys: Record<string, string> | null) =>
  keys === null ? null : { srcset_keys: keys }
const sources = (keys: Record<string, string> | null, mediaBase: string) =>
  keys === null ? null : imageSources(keys, mediaBase)

/*
 * An open store as `getPublicShop` answers it (docs/06 §13.2; openapi `PublicShop`, a
 * closed schema; 01 FR-SRCH-003, AC-FR-SHOP-003-3): what the store publishes about
 * itself. `contact` is the shop's own email and phone, which docs/04a §6.1 keeps
 * apart from the owner's. Never the owner, the business details, the grievance
 * contact, the shop's status or its ID.
 */
export function publicShopJson(store: PublicStore) {
  return {
    slug: store.slug,
    name: store.name,
    description: store.description,
    logo: image(store.logoKeys),
    banner: image(store.bannerKeys),
    district: store.district,
    return_policy: store.returnPolicy,
    contact: { email: store.contactEmail, phone: store.contactPhoneE164 },
    social: store.social,
    delivery: store.delivery.map((offer) => ({
      zone_code: offer.zoneCode,
      zone_name: offer.zoneName,
      fee: { amount_minor: offer.feeMinor, currency: offer.currency },
      est_min_days: offer.estMinDays,
      est_max_days: offer.estMaxDays,
    })),
  }
}

/*
 * The store as its own page shows it (docs/08 §2.2 `storefront/shop`; 01 FR-SRCH-003;
 * store part S3): what `getPublicShop` answers, with the logo and the cover as `<img>`
 * takes them, from the public bucket's base URL.
 */
export function storePageJson(store: PublicStore, mediaBase: string) {
  return {
    ...publicShopJson(store),
    logo: sources(store.logoKeys, mediaBase),
    banner: sources(store.bannerKeys, mediaBase),
  }
}

/*
 * The shared prop `current_store` of a page inside a store of its own (docs/09 §4.2; store part S3b): what
 * the store's header shows. Never the store's ID, and never whether the marketplace lists it.
 */
export function storeHeaderJson(store: OpenStore, mediaBase: string) {
  return { slug: store.slug, name: store.name, logo: sources(store.logoKeys, mediaBase) }
}
