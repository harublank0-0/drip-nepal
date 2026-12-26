import db from '@adonisjs/lucid/services/db'
import type { SocialValues } from '#shared/ui/social_links'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import type { ShopMemberRole } from '#modules/shops/domain/shop_member_role'
import { hasShopSlugShape } from '#modules/shops/domain/shop_slug'
import {
  CURRENT_SELLER_AGREEMENT,
  SELLER_AGREEMENTS,
  versionsAcceptedOn,
  type SellerAgreementVersion,
} from '#modules/shops/domain/seller_agreements'
import {
  deliveryOffers,
  shopShipping,
  type DeliveryOffer,
  type ShopShippingView,
} from '#modules/logistics/queries'
import { settingIn, wholeNumberSetting } from '#modules/platform/settings'

/*
 * The shops module's reads for other layers (docs/09 §2.2: a module's
 * public surface is `actions/`, `queries.ts` and `events.ts`).
 */

export type SellerActor = 'owner' | ShopMemberRole

export type SellerContext = {
  id: string
  slug: string
  name: string
  status: string
  suspensionMode: string | null
  actor: SellerActor
  // Its store is open to customers: `active` and published (01 FR-SHOP-016).
  storeOpen: boolean
  // The request named a retired slug (docs/04a §6.10), not a case variant.
  viaRedirect: boolean
}

type SellerContextRow = {
  id: string
  slug: string
  name: string
  status: string
  suspension_mode: string | null
  actor: SellerActor
  store_open: boolean
  via_redirect: boolean
}

// The seller context of a row that `resolveSellerContext` or `sellerContextById` read.
function toSellerContext(row: SellerContextRow): SellerContext {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    suspensionMode: row.suspension_mode,
    actor: row.actor,
    storeOpen: row.store_open,
    viaRedirect: row.via_redirect,
  }
}

/*
 * Steps 1 and 2 of the seller authorization algorithm (docs/06 §4.4,
 * docs/09 §12.4): the shop `slug` names, by its current slug or a retired
 * one in `slug_redirects`, and the caller's place in it: its owner, or an
 * `active` member with that member's role. Null when the slug names no shop
 * or the caller is neither, so the two answer the same 404 (T-SEC-001).
 * `shops.slug` and `slug_redirects.old_slug` are citext, so a case variant
 * matches without counting as a redirect. One round trip on
 * `shops_slug_key`, `slug_redirects_pkey` and
 * `shop_memberships_shop_user_key` (T-SHOP-001). A value that is not
 * shaped like a slug is answered without a query.
 */
export async function resolveSellerContext(
  slug: string,
  userId: string
): Promise<SellerContext | null> {
  if (!hasShopSlugShape(slug)) return null
  const result = await db.rawQuery<{ rows: SellerContextRow[] }>(
    `SELECT s.id, s.slug, s.name, s.status, s.suspension_mode,
            CASE WHEN s.owner_user_id = :user THEN 'owner' ELSE m.role END AS actor,
            (s.status = 'active' AND s.storefront_published_at IS NOT NULL) AS store_open,
            (s.slug <> :slug) AS via_redirect
       FROM shops s
       LEFT JOIN shop_memberships m
              ON m.shop_id = s.id AND m.user_id = :user AND m.status = 'active'
      WHERE s.id = COALESCE(
              (SELECT id FROM shops WHERE slug = :slug),
              (SELECT entity_id FROM slug_redirects
                WHERE entity_type = 'shop' AND old_slug = :slug))
        AND (s.owner_user_id = :user OR m.id IS NOT NULL)`,
    { slug, user: userId }
  )
  const row = result.rows[0]
  return row ? toSellerContext(row) : null
}

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

/*
 * `resolveSellerContext` by the shop's ID instead of its slug, for a caller
 * that holds an ID, not a URL: the live-update channel `chat/shops/{shopId}`
 * (docs/07 §4.5, FR-SHOP-015, proposed). The same owner-or-`active`-member
 * rule and the same columns; there is no slug to redirect from, so
 * `viaRedirect` is always false. Null when the ID names no shop or the caller
 * is neither its owner nor an active member (the same answer for both,
 * T-SEC-001). A value that is not shaped like a UUID is answered without a
 * query, which PostgreSQL would refuse (T-SHOP-011).
 */
export async function sellerContextById(
  shopId: string,
  userId: string
): Promise<SellerContext | null> {
  if (!UUID.test(shopId)) return null
  const result = await db.rawQuery<{ rows: SellerContextRow[] }>(
    `SELECT s.id, s.slug, s.name, s.status, s.suspension_mode,
            CASE WHEN s.owner_user_id = :user THEN 'owner' ELSE m.role END AS actor,
            (s.status = 'active' AND s.storefront_published_at IS NOT NULL) AS store_open,
            false AS via_redirect
       FROM shops s
       LEFT JOIN shop_memberships m
              ON m.shop_id = s.id AND m.user_id = :user AND m.status = 'active'
      WHERE s.id = :shop
        AND (s.owner_user_id = :user OR m.id IS NOT NULL)`,
    { shop: shopId, user: userId }
  )
  const row = result.rows[0]
  return row ? toSellerContext(row) : null
}

/*
 * Which stores a customer-facing read shows (01 FR-SHOP-016, proposed; docs/04a
 * §6.1), as a condition on the row's `shop_id`:
 * - `storefront`: every store that is open, `active` and published. A store's own
 *   pages, its products by their address and its carts follow this.
 * - `marketplace`: the open stores that turned "Show in marketplace" on. Every
 *   surface where a customer finds products without naming the store follows this:
 *   the home page, the listings, search, the brand filter and the sitemap.
 * The condition reads `shops` in the same statement, so a store that turns the
 * switch off, or goes back to a draft, is gone from the next answer: no copy of
 * the choice is kept that could be stale. `IS TRUE` keeps it a filter: PostgreSQL reads
 * the stores once into a hash and checks each row against it. Without it, it may turn
 * the condition into a join or a search by shop, and then sort every listing to find
 * the newest (T-PERF-002). `shop_id` has no table name, so the condition serves a
 * query whose only table with that column is the filtered one.
 */
export type StoreAudience = 'storefront' | 'marketplace'

const OPEN_STORES = `SELECT s.id FROM shops s WHERE s.status = 'active' AND s.storefront_published_at IS NOT NULL`

export const STORES_SHOWN: Record<StoreAudience, string> = {
  storefront: `(shop_id IN (${OPEN_STORES})) IS TRUE`,
  marketplace: `(shop_id IN (${OPEN_STORES} AND s.marketplace_listed)) IS TRUE`,
}

export type ShopLabel = { id: string; slug: string; name: string }

/*
 * The slug and name of each shop in `ids`, for pages that show other
 * modules' rows by shop (the admin courier accounts, docs/08 §3.1). An ID
 * with no shop is left out.
 */
export async function shopLabels(ids: readonly string[]): Promise<Map<string, ShopLabel>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .from('shops')
    .whereIn('id', [...new Set(ids)])
    .select('id', 'slug', 'name')
  return new Map(rows.map((row) => [row.id, { id: row.id, slug: row.slug, name: row.name }]))
}

/*
 * The return policy text of each shop in `slugs`, by slug, as the product page shows
 * it with the shop (`return_policy_text`, docs/04a §6.1): the
 * checkout page's review shows it in each shop group (02 J-05 step 4; R1-S part
 * 4g-ii). It is public text the shop wrote for its customers. A slug with no shop
 * is left out; the shop's status does not matter, since a customer may still read
 * the policy of a shop whose lines have become unavailable.
 */
export async function shopReturnPolicies(slugs: readonly string[]): Promise<Map<string, string>> {
  if (slugs.length === 0) return new Map()
  const rows = await db
    .from('shops')
    .whereIn('slug', [...new Set(slugs)])
    .select('slug', 'return_policy_text')
  return new Map(rows.map((row) => [row.slug as string, row.return_policy_text as string]))
}

export type UserShop = { slug: string; name: string; status: string; role: SellerActor }

/*
 * The shops a user owns and those they are an `active` member of, for the
 * user's own `getMe` (docs/06 §13.3, "owned and member shops"),
 * `listMyShops` (§13.5) and the `seller_shops` shared prop (docs/03 §6.3):
 * each shop's slug, name and status, and the user's place in it, by name.
 * Shop IDs and other members are never part of it. At most
 * `MY_SHOPS_LIMIT` rows, the first by name, so the list is bounded
 * (06 §6.2 "Bounded lists") on every page that sends it. One round trip on
 * `shops_owner_idx` and `shop_memberships_user_active_idx`.
 */
export const MY_SHOPS_LIMIT = 20 // [Assumption A-63]

export async function shopsOfUser(userId: string): Promise<UserShop[]> {
  const result = await db.rawQuery(
    `SELECT s.slug, s.name, s.status, 'owner' AS role
       FROM shops s
      WHERE s.owner_user_id = :user
     UNION ALL
     SELECT s.slug, s.name, s.status, m.role
       FROM shop_memberships m
       JOIN shops s ON s.id = m.shop_id
      WHERE m.user_id = :user AND m.status = 'active'
     ORDER BY name, slug
     LIMIT :limit`,
    { user: userId, limit: MY_SHOPS_LIMIT }
  )
  return (result.rows as UserShop[]).map((row) => ({
    slug: row.slug,
    name: row.name,
    status: row.status,
    role: row.role,
  }))
}

/*
 * A shop as `getSellerShop` and the seller pages read it (docs/06 §13.5):
 * the profile columns of docs/04a §6.1, the status, the `version` of its
 * ETag, and whether the shop holds an agreement row for the current seller
 * agreement version (04a §6.4). The grievance phone stays ciphertext: only
 * the shop profile transformer decrypts it, for the owner (docs/07 §5.5,
 * T-SEC-034). Null for a missing shop.
 */
export type SellerShopRow = {
  id: string
  slug: string
  name: string
  status: string
  suspension_mode: string | null
  description: string | null
  contact_email: string
  contact_phone_e164: string
  whatsapp_e164: string | null
  instagram_handle: string | null
  tiktok_handle: string | null
  facebook_page: string | null
  return_policy_text: string
  storefront_published_at: Date | null
  marketplace_listed: boolean
  // The logo and the cover (01 FR-MED-003), with their derivatives' keys by width.
  logo_media_id: string | null
  logo_keys: Record<string, string> | null
  banner_media_id: string | null
  banner_keys: Record<string, string> | null
  business_type: string
  business_registration_number: string | null
  business_registration_authority: string | null
  pan_vat_number: string | null
  is_vat_registered: boolean
  grievance_contact_name: string | null
  grievance_contact_phone_enc: string | null
  version: number
  agreement_version: string
  agreement_is_final: boolean
  agreement_accepted: boolean
}

export async function sellerShop(
  shopId: string,
  options: { client?: QueryClientContract } = {}
): Promise<SellerShopRow | null> {
  // Inside `updateShopProfile`'s transaction, so the answer is the row it has locked.
  const client: QueryClientContract = options.client ?? db.connection()
  const result = await client.rawQuery(
    `SELECT s.id, s.slug, s.name, s.status, s.suspension_mode, s.description,
            s.contact_email, s.contact_phone_e164, s.return_policy_text, s.business_type,
            s.whatsapp_e164, s.instagram_handle, s.tiktok_handle, s.facebook_page,
            s.business_registration_number, s.business_registration_authority,
            s.pan_vat_number, s.is_vat_registered, s.grievance_contact_name,
            s.grievance_contact_phone_enc, s.version,
            s.storefront_published_at, s.marketplace_listed,
            s.logo_media_id, logo.derived_keys AS logo_keys,
            s.banner_media_id, banner.derived_keys AS banner_keys,
            EXISTS (SELECT 1 FROM shop_agreements a
                     WHERE a.shop_id = s.id AND a.agreement_version = :agreement)
              AS agreement_accepted
       FROM shops s
       LEFT JOIN media_assets logo ON logo.id = s.logo_media_id
       LEFT JOIN media_assets banner ON banner.id = s.banner_media_id
      WHERE s.id = :shop`,
    { shop: shopId, agreement: CURRENT_SELLER_AGREEMENT.version }
  )
  const row = result.rows[0]
  if (!row) return null
  return {
    ...row,
    agreement_version: CURRENT_SELLER_AGREEMENT.version,
    agreement_is_final: CURRENT_SELLER_AGREEMENT.isFinal,
  } as SellerShopRow
}

/*
 * The status of an upload of `kind` that is this shop's, or null for another shop's, another
 * kind's or an unknown ID, which the caller answers alike (T-SEC-001). For the logo and the cover
 * of `updateShopProfile`; `shops` may not import `media` (docs/09 §2.2), so it reads the table, as
 * `sellerShop` does for their keys.
 */
export async function shopImageStatus(
  client: QueryClientContract,
  shopId: string,
  image: { kind: 'shop_logo' | 'shop_banner'; id: string }
): Promise<string | null> {
  const row: { status: string } | null = await client
    .from('media_assets')
    .where({ id: image.id, shop_id: shopId, kind: image.kind })
    .select('status')
    .first()
  return row?.status ?? null
}

/*
 * Whether the shop has a default pickup address that is not archived
 * (docs/04a §6.6), the address approval and courier booking need; for the
 * overview's "before you can sell" list (docs/08 §2.5).
 */
export async function hasDefaultPickupAddress(shopId: string) {
  const row = await db
    .from('shop_addresses')
    .where({ shop_id: shopId, purpose: 'pickup', is_default: true })
    .whereNull('archived_at')
    .select('id')
    .first()
  return row !== null
}

/*
 * Whether the shop holds an agreement row for the current seller agreement
 * version (docs/04a §6.4): the overview's "before you can sell" item, read
 * alone so the page reads no profile column it does not show. During a
 * grace period it says the agreement is missing while the publish gate
 * (`holdsAcceptedAgreement`) still accepts the older one: the prompt to
 * accept the new version.
 */
export async function acceptedCurrentAgreement(shopId: string) {
  const row = await db
    .from('shop_agreements')
    .where({ shop_id: shopId, agreement_version: CURRENT_SELLER_AGREEMENT.version })
    .select('id')
    .first()
  return row !== null
}

const KATHMANDU_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kathmandu' })

/*
 * Whether the shop holds an agreement row for a version the platform still
 * accepts on the Kathmandu date of `at`, now by default (AC-FR-SHOP-013-3,
 * docs/04a §6.4): the publish gate's agreement item, read inside its
 * transaction (`client`). `registry` is for tests.
 */
export async function holdsAcceptedAgreement(
  shopId: string,
  options: {
    client?: QueryClientContract
    at?: Date
    registry?: readonly SellerAgreementVersion[]
  } = {}
) {
  const day = KATHMANDU_DAY.format(options.at ?? new Date())
  const row = await (options.client ?? db.connection())
    .from('shop_agreements')
    .where('shop_id', shopId)
    .whereIn('agreement_version', versionsAcceptedOn(day, options.registry ?? SELLER_AGREEMENTS))
    .select('id')
    .first()
  return row !== null
}

// The seeded default of `max_shops_per_owner` (04a §15.1) [Assumption A-21].
const MAX_SHOPS_PER_OWNER_DEFAULT = 3

/*
 * The limit `max_shops_per_owner` when the user is at it, else null (01
 * AC-FR-SHOP-001-2): it counts the shops the user owns in `pending_review`,
 * `active` or `suspended`, so a `rejected` or `closed` one does not count.
 * `platform:create-shop` asks before it asks anything (docs/09 §9.8), and
 * its action again in its own transaction, passed as `client`, under its
 * locks.
 */
export async function shopLimitReached(
  userId: string,
  client: QueryClientContract = db.connection()
): Promise<number | null> {
  const key = 'max_shops_per_owner'
  const limit = wholeNumberSetting(
    key,
    await settingIn<unknown>(client, key, MAX_SHOPS_PER_OWNER_DEFAULT),
    MAX_SHOPS_PER_OWNER_DEFAULT
  )
  const counted: unknown[] = await client
    .from('shops')
    .where('owner_user_id', userId)
    .whereIn('status', ['pending_review', 'active', 'suspended'])
    .select('id')
  return counted.length >= limit ? limit : null
}

/*
 * Which of `shopIds` the user owns or works in (an `active` membership),
 * in any shop status: OD-44's "their own shop" (docs/07 §4.1 item 4,
 * `ownShopCheck`). Read in the caller's transaction, without a lock: a
 * membership that changes during one admin action is not a race this check
 * has to win.
 */
export async function shopsWorkedIn(
  client: QueryClientContract,
  userId: string,
  shopIds: readonly string[]
): Promise<string[]> {
  if (shopIds.length === 0) return []
  const rows: { id: string }[] = await client
    .from('shops')
    .whereIn('id', [...shopIds])
    .where((query) => {
      query.where('owner_user_id', userId).orWhereExists((member) => {
        member
          .from('shop_memberships')
          .whereColumn('shop_memberships.shop_id', 'shops.id')
          .where('shop_memberships.user_id', userId)
          .where('shop_memberships.status', 'active')
      })
    })
    .select('id')
  return rows.map((row) => row.id)
}

/*
 * For the admin pages (R1-S part 1c-ii): which of `shopIds` an action by
 * this staff member would need a `totp_code` for, so a dialog asks for the
 * code with the first send (OD-44's exception, `ownShopCheck`): their own
 * shops while `single_operator_mode` is on, none while it is off (the
 * action then answers 403, which the dialog shows). The action checks again
 * in its transaction.
 */
export async function shopsNeedingCode(
  userId: string,
  shopIds: readonly string[]
): Promise<Set<string>> {
  const client = db.connection()
  const own = await shopsWorkedIn(client, userId, shopIds)
  if (own.length === 0) return new Set()
  const mode = await settingIn(client, 'single_operator_mode', false)
  return new Set(mode === true ? own : [])
}

/*
 * A shop's delivery configuration with the `version` of its ETag, as
 * `getShopShipping` answers it (docs/06 §13.5, §8; R1-S part 1c): the
 * coverage and rates are `logistics` rows (04a §9.6, §9.7), the version is
 * `shops.version`, which `replaceShopShipping` takes as `If-Match`. The
 * version is read first: a save that commits between the two reads then
 * leaves the version older than the rows, never newer, so a form built from
 * this answer gets 412 instead of overwriting the newer rows unseen. Inside
 * `replaceShopShipping`'s transaction (`client`) the shop row is locked and
 * the pair is exact.
 */
export type ShopShippingState = ShopShippingView & { version: number }

export async function shopShippingState(
  shopId: string,
  options: { client?: QueryClientContract } = {}
): Promise<ShopShippingState> {
  const client: QueryClientContract = options.client ?? db.connection()
  const shop: { version: number } | null = await client
    .from('shops')
    .where('id', shopId)
    .select('version')
    .first()
  // Callers pass the shop `seller_context` has just found; shops are never deleted while members remain.
  if (!shop) throw new InvariantViolation('the shop of a seller route was not found')
  const shipping = await shopShipping(shopId, { client })
  return { ...shipping, version: shop.version }
}

/*
 * A shop's ID by its current slug (any case: the column is `citext`), in any
 * status, or null; an old slug is not followed, as `slug_redirects` serve pages
 * only. The storefront listing's `shop` filter (docs/06 §6.3; R1-S part 3b)
 * then reads `product_listings` by `shop_id`, and only an active shop has
 * listing rows. A customer's `startConversation` (docs/06 §13.8; chat part C2)
 * finds the shop with it, answers a retry in any status, and then requires an
 * `active` shop with `shopIsActive`, and, unless it is about an order, a published
 * storefront with `storefrontPublished`, as customers are shown no other.
 */
export async function shopIdBySlug(slug: string): Promise<string | null> {
  const row = await db.from('shops').where('slug', slug).select('id').first()
  return row ? (row.id as string) : null
}

// The ID of an open store (`active` and published) by its current slug, or null (FR-SHOP-016).
export async function openStoreIdBySlug(slug: string): Promise<string | null> {
  const row = await db
    .from('shops')
    .where({ slug, status: 'active' })
    .whereNotNull('storefront_published_at')
    .select('id')
    .first()
  return row ? (row.id as string) : null
}

// The slugs of the stores the marketplace lists, for the sitemap (01 FR-SHOP-016; ADR-0017 decision 8).
export async function marketplaceStoreSlugs(): Promise<string[]> {
  const rows: { slug: string }[] = await db
    .from('shops')
    .where({ status: 'active', marketplace_listed: true })
    .whereNotNull('storefront_published_at')
    .orderBy('slug')
    .select('slug')
  return rows.map((row) => row.slug)
}

export type PublicStore = {
  id: string
  slug: string
  name: string
  description: string | null
  returnPolicy: string
  contactEmail: string
  contactPhoneE164: string
  social: SocialValues
  marketplaceListed: boolean
  // Whether anyone can open it: always in `publicStore`, not in `previewStore`.
  published: boolean
  // The processed image's keys by width, or null without one.
  logoKeys: Record<string, string> | null
  bannerKeys: Record<string, string> | null
  // The district of the default pickup address, or null without one; never the address itself.
  district: { code: string; name: string } | null
  delivery: DeliveryOffer[]
}

/*
 * One shop as a store's page shows it, its public columns: the open store at a slug, current or
 * retired, or the shop of an ID whatever its state. The owner, the business details and the
 * grievance contact are never read here.
 */
async function storePageOf(
  asked: { slug: string; shopId: null } | { slug: null; shopId: string }
): Promise<PublicStore | null> {
  const result = await db.rawQuery<{
    rows: (SocialColumns & {
      id: string
      slug: string
      name: string
      description: string | null
      return_policy_text: string
      contact_email: string
      contact_phone_e164: string
      marketplace_listed: boolean
      open: boolean
      logo_keys: Record<string, string> | null
      banner_keys: Record<string, string> | null
      district_code: string | null
      district_name: string | null
    })[]
  }>(
    `SELECT s.id, s.slug, s.name, s.description, s.return_policy_text, s.contact_email,
            s.contact_phone_e164, s.whatsapp_e164, s.instagram_handle, s.tiktok_handle,
            s.facebook_page, s.marketplace_listed,
            (s.status = 'active' AND s.storefront_published_at IS NOT NULL) AS open,
            logo.derived_keys AS logo_keys, banner.derived_keys AS banner_keys,
            d.code AS district_code, d.name_en AS district_name
       FROM shops s
       LEFT JOIN media_assets logo ON logo.id = s.logo_media_id AND logo.status = 'ready'
       LEFT JOIN media_assets banner ON banner.id = s.banner_media_id AND banner.status = 'ready'
       LEFT JOIN shop_addresses a
              ON a.shop_id = s.id AND a.purpose = 'pickup' AND a.is_default
             AND a.archived_at IS NULL
       LEFT JOIN districts d ON d.code = a.district_code
      WHERE s.id = COALESCE(
              CAST(:shopId AS uuid),
              (SELECT id FROM shops WHERE slug = :slug),
              (SELECT entity_id FROM slug_redirects
                WHERE entity_type = 'shop' AND old_slug = :slug))
        AND (CAST(:shopId AS uuid) IS NOT NULL
             OR (s.status = 'active' AND s.storefront_published_at IS NOT NULL))`,
    asked
  )
  const row = result.rows[0]
  if (!row) return null
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    returnPolicy: row.return_policy_text,
    contactEmail: row.contact_email,
    contactPhoneE164: row.contact_phone_e164,
    social: socialValuesOf(row),
    marketplaceListed: row.marketplace_listed,
    published: row.open,
    logoKeys: row.logo_keys,
    bannerKeys: row.banner_keys,
    district:
      row.district_code === null || row.district_name === null
        ? null
        : { code: row.district_code, name: row.district_name },
    delivery: await deliveryOffers(row.id),
  }
}

/*
 * A store as its own page and `getPublicShop` show it (docs/06 §13.2; 01 FR-SRCH-003,
 * AC-FR-SHOP-003-3): an open store, by its current slug or a retired one (`slug_redirects`,
 * FR-SHOP-012); the caller compares `slug` with the one asked for. Null for an unknown slug, a
 * draft and a shop that is not `active` alike, so a visitor cannot tell them apart.
 */
export async function publicStore(slug: string): Promise<PublicStore | null> {
  return hasShopSlugShape(slug) ? storePageOf({ slug, shopId: null }) : null
}

/*
 * The same page of a shop that may still be a draft, for its own members (01 FR-SHOP-016; store
 * part S4b): by the ID `seller_context` resolved, never by a slug a visitor could send.
 */
export const previewStore = (shopId: string) => storePageOf({ slug: null, shopId })

export type OpenStore = {
  id: string
  slug: string
  name: string
  marketplaceListed: boolean
  // The processed logo's keys by width, or null without one.
  logoKeys: Record<string, string> | null
}

/*
 * The store a page under `/shops/{shopSlug}/…` is in (01 FR-SHOP-016; store part S3b): what its
 * header shows and its cart needs, found as `publicStore` finds it, a retired slug included, so
 * the caller compares `slug`. Null for an unknown slug, a draft and a shop that is not `active`.
 */
export async function openStore(slug: string): Promise<OpenStore | null> {
  if (!hasShopSlugShape(slug)) return null
  const result = await db.rawQuery<{
    rows: {
      id: string
      slug: string
      name: string
      marketplace_listed: boolean
      logo_keys: Record<string, string> | null
    }[]
  }>(
    `SELECT s.id, s.slug, s.name, s.marketplace_listed, logo.derived_keys AS logo_keys
       FROM shops s
       LEFT JOIN media_assets logo ON logo.id = s.logo_media_id AND logo.status = 'ready'
      WHERE s.id = COALESCE(
              (SELECT id FROM shops WHERE slug = :slug),
              (SELECT entity_id FROM slug_redirects
                WHERE entity_type = 'shop' AND old_slug = :slug))
        AND s.status = 'active'
        AND s.storefront_published_at IS NOT NULL`,
    { slug }
  )
  const row = result.rows[0]
  return row
    ? {
        id: row.id,
        slug: row.slug,
        name: row.name,
        marketplaceListed: row.marketplace_listed,
        logoKeys: row.logo_keys,
      }
    : null
}

// Whether the shop is `active` now, for a write that the storefront's own rule gates (chat part C2).
export async function shopIsActive(shopId: string, client: QueryClientContract = db.connection()) {
  const row = await client
    .from('shops')
    .where({ id: shopId, status: 'active' })
    .select('id')
    .first()
  return row !== null
}

// Whether the shop's own storefront is published now, whatever the shop's status (01 FR-SHOP-016).
export async function storefrontPublished(
  shopId: string,
  client: QueryClientContract = db.connection()
) {
  const row = await client
    .from('shops')
    .where('id', shopId)
    .whereNotNull('storefront_published_at')
    .select('id')
    .first()
  return row !== null
}

/*
 * Who a shop's emails go to and where they link (01 AC-FR-NOT-002-2; R1-S part
 * 4f-iii), for the `notifications` jobs: the shop's slug and name, its
 * owner's account and its contact address (`contact_email`, stored lower-cased,
 * 04a §6.1). In any shop status: an order placed just before a suspension is
 * still announced. Null for a missing shop. `client` reads inside the caller's
 * transaction (docs/09 §3.9).
 */
export type ShopContact = {
  id: string
  slug: string
  name: string
  ownerUserId: string
  contactEmail: string
}

export async function shopContact(
  shopId: string,
  options: { client?: QueryClientContract } = {}
): Promise<ShopContact | null> {
  const client: QueryClientContract = options.client ?? db.connection()
  const row: {
    id: string
    slug: string
    name: string
    owner_user_id: string
    contact_email: string
  } | null = await client
    .from('shops')
    .where('id', shopId)
    .select('id', 'slug', 'name', 'owner_user_id', 'contact_email')
    .first()
  if (!row) return null
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    ownerUserId: row.owner_user_id,
    contactEmail: row.contact_email,
  }
}

/*
 * How the stock history names the people among `userIds` (R1-S part
 * 2f-iv-b): `owner` for the shop's owner, the member's role while the
 * membership is active, `former_member` once it is not, and nothing for
 * anyone else (staff). Roles only, never a name or an email address
 * (docs/07 §5.1 minimisation).
 */
export async function shopRolesOf(
  shopId: string,
  userIds: readonly string[]
): Promise<Map<string, string>> {
  const roles = new Map<string, string>()
  if (userIds.length === 0) return roles
  const shop: { owner_user_id: string } = await db
    .from('shops')
    .where('id', shopId)
    .select('owner_user_id')
    .firstOrFail()
  const rows: { user_id: string; role: string; status: string }[] = await db
    .from('shop_memberships')
    .where('shop_id', shopId)
    .whereIn('user_id', [...userIds])
    .select('user_id', 'role', 'status')
  for (const row of rows)
    roles.set(row.user_id, row.status === 'active' ? row.role : 'former_member')
  if (userIds.includes(shop.owner_user_id)) roles.set(shop.owner_user_id, 'owner')
  return roles
}

// How few units left of a size the shop calls running low (04a §6.1; 01 AC-FR-INV-004-1).
export async function lowStockThreshold(shopId: string): Promise<number> {
  const row: { low_stock_threshold: number } = await db
    .from('shops')
    .where('id', shopId)
    .select('low_stock_threshold')
    .firstOrFail()
  return row.low_stock_threshold
}

// The columns of a shop's social links (04a §6.1), as a row has them.
export type SocialColumns = {
  whatsapp_e164: string | null
  instagram_handle: string | null
  tiktok_handle: string | null
  facebook_page: string | null
}
export const socialValuesOf = (row: SocialColumns): SocialValues => ({
  whatsapp: row.whatsapp_e164,
  instagram: row.instagram_handle,
  tiktok: row.tiktok_handle,
  facebook: row.facebook_page,
})

// Each shop's social links as they are now, for the customer's order pages (T-SHOP-119).
export async function shopSocials(
  shopIds: string[],
  options: { client?: QueryClientContract | typeof db } = {}
): Promise<Map<string, SocialValues>> {
  if (shopIds.length === 0) return new Map()
  const rows: (SocialColumns & { id: string })[] = await (options.client ?? db)
    .from('shops')
    .whereIn('id', shopIds)
    .select('id', 'whatsapp_e164', 'instagram_handle', 'tiktok_handle', 'facebook_page')
  return new Map(rows.map((row) => [row.id, socialValuesOf(row)]))
}
