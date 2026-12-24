import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { cartShopId, type CartOwner } from '#modules/cart/domain/cart_owner'
import {
  assessCart,
  emptyCartView,
  type CartView,
  type CartViewLine,
  type CartViewShop,
  type LineFacts,
} from '#modules/cart/domain/cart_view'

/*
 * The cart module's reads for other layers (docs/09 §2.2: a module's public
 * surface is `actions/`, `queries.ts` and `events.ts`). The pure parts the
 * controllers and transformers need are re-exported from here.
 */
export type { CartOwner } from '#modules/cart/domain/cart_owner'
export { CART_LIFETIME_DAYS } from '#modules/cart/domain/cart_owner'
export {
  GUEST_CART_COOKIE,
  guestActorScope,
  guestTokenHash,
  newGuestToken,
} from '#modules/cart/domain/guest_token'
export { emptyCartView, mergeCappedNotice } from '#modules/cart/domain/cart_view'
export type {
  CartNotice,
  CartView,
  CartViewLine,
  CartViewShop,
} from '#modules/cart/domain/cart_view'

type ReadOptions = { client?: QueryClientContract }

// What `activeCart` finds: the cart's ID and its version.
export type ActiveCart = { id: string; version: number }

/*
 * The owner's active cart, found as docs/07 §4.6 says: by `user_id`, or by
 * `guest_token_hash`, among `active` carts only (the unique indexes of 04a
 * §10.1 cover those), and by the store `owner.shopId` names, or the marketplace
 * without one. Null when there is none; a read never creates one.
 */
export async function activeCart(
  owner: CartOwner,
  options: ReadOptions = {}
): Promise<ActiveCart | null> {
  const client = options.client ?? db.connection()
  const query = client.from('carts').where('status', 'active')
  if (owner.kind === 'user') query.where('user_id', owner.userId)
  else query.where('guest_token_hash', owner.tokenHash)
  const shopId = cartShopId(owner)
  if (shopId === null) query.whereNull('shop_id')
  else query.where('shop_id', shopId)
  const row: ActiveCart | null = await query.select('id', 'version').first()
  return row
}

// One of a guest token's active carts: the store it belongs to, or null for the marketplace's.
export type GuestCart = ActiveCart & { shopId: string | null }

/*
 * Every active cart of a guest's token, the marketplace's and each store's, in one
 * query: whether the token is one of ours, for the limits and the cookie, and the
 * cart that is meant once the request's `shop` is read (store part S2).
 */
export async function guestCarts(
  tokenHash: Buffer,
  options: ReadOptions = {}
): Promise<GuestCart[]> {
  const client = options.client ?? db.connection()
  const rows: { id: string; version: number; shop_id: string | null }[] = await client
    .from('carts')
    .where({ guest_token_hash: tokenHash, status: 'active' })
    .select('id', 'version', 'shop_id')
  return rows.map((row) => ({ id: row.id, version: row.version, shopId: row.shop_id }))
}

/*
 * The units in the owner's active cart, for the storefront header's count
 * (docs/08 §2.7, RF-28; R1-S part 4c): the sum of the quantities of every
 * line, the number `cartView` calls `itemCount`, in one query without the
 * lines' catalog rows. 0 without an active cart. It reads only: it creates no
 * cart and touches no cookie or session.
 */
export async function cartItemCount(owner: CartOwner, options: ReadOptions = {}): Promise<number> {
  const client = options.client ?? db.connection()
  const query = client
    .from('carts as c')
    .join('cart_items as ci', 'ci.cart_id', 'c.id')
    .where('c.status', 'active')
  if (owner.kind === 'user') query.where('c.user_id', owner.userId)
  else query.where('c.guest_token_hash', owner.tokenHash)
  const shopId = cartShopId(owner)
  if (shopId === null) query.whereNull('c.shop_id')
  else query.where('c.shop_id', shopId)
  const row: { count: number } | null = await query
    .select(client.raw('COALESCE(SUM(ci.quantity), 0)::int AS count'))
    .first()
  return row?.count ?? 0
}

export type BuyableVariant = { id: string; priceMinor: number; available: number }

/*
 * A variant the storefront offers, for `addCartItem`: active, of a
 * `published` product of an open store (an `active` shop whose storefront is
 * published, FR-SHOP-016), as `getProduct` shows it (06 §13.4). In a store's own cart it is
 * of that shop (`shopId`); in the marketplace's, of a store the marketplace lists (AC-FR-SHOP-016-7,
 * store part S3b). Null otherwise, which answers 404. `available` is
 * `on_hand − reserved`, not below 0; a variant without a stock row has none, as the
 * listing counts it.
 */
export async function buyableVariant(
  variantId: string,
  options: ReadOptions & { shopId: string | null }
): Promise<BuyableVariant | null> {
  const client = options.client ?? db.connection()
  const query = client
    .from('product_variants as pv')
    .join('products as p', 'p.id', 'pv.product_id')
    .join('shops as s', 's.id', 'pv.shop_id')
    .leftJoin('inventory_items as ii', 'ii.variant_id', 'pv.id')
    .where('pv.id', variantId)
    .where('pv.status', 'active')
    .where('p.status', 'published')
    .where('s.status', 'active')
    .whereNotNull('s.storefront_published_at')
  if (options.shopId === null) query.where('s.marketplace_listed', true)
  else query.where('pv.shop_id', options.shopId)
  const row: { id: string; price_minor: number; available: number } | null = await query
    .select(
      'pv.id',
      'pv.price_minor',
      client.raw('COALESCE(GREATEST(ii.on_hand - ii.reserved, 0), 0)::int AS available')
    )
    .first()
  return row ? { id: row.id, priceMinor: row.price_minor, available: row.available } : null
}

type LineRow = {
  id: string
  variant_id: string
  quantity: number
  unit_price_minor_at_add: number
  price_minor: number
  compare_at_price_minor: number | null
  variant_status: string
  product_id: string
  public_id: string
  slug: string
  title: string
  product_status: string
  shop_id: string
  shop_slug: string
  shop_name: string
  shop_status: string
  storefront_published_at: Date | null
  available: number
}

type OptionRow = {
  variant_id: string
  attribute_code: string
  axis_name: string
  value_id: string
  label: string
}

type MediaRow = {
  product_id: string
  color_value_id: string | null
  alt_text: string | null
  derived_keys: Record<string, string>
  color_label: string | null
}

/*
 * The owner's cart as `getCart` and every cart write answer it (docs/06
 * §13.4; 01 FR-CART-002, FR-CART-003 without the shipping estimate), read
 * from the source tables: each line with its variant's current price and
 * available stock (`on_hand − reserved`, not below 0, none without a stock
 * row), its product and shop, the variant's option values (colour first,
 * then the product's axis order) and an image. The image is the first
 * ready one of the variant's colour, else the product's first, with the
 * alt text or the fallback of 04a §7.14 ("{title}, {colour}", or the title),
 * as the product page builds it. Lines run by `created_at` then `id`, and
 * the shops by their earliest line. The notices and totals are the pure
 * rules of `domain/cart_view.ts`. An owner without an active cart gets the
 * empty cart with `version` 0.
 *
 * A write passes its transaction as `client`, so the answer is the state it
 * has just made. Separate reads otherwise, not one snapshot (as
 * `storefrontProduct`): a catalog change between them shows on the next read.
 * A caller that has just found the cart (a guest's admission, which reads it
 * to key its limit) passes it as `cart`, so it is not read twice: `null` is
 * "found none", `undefined` is "look".
 */
export async function cartView(
  owner: CartOwner,
  options: ReadOptions & { cart?: ActiveCart | null } = {}
): Promise<CartView> {
  const client = options.client ?? db.connection()
  // A handed-over cart was found active moments ago; a merge or checkout in between is caught by
  // `placeOrder`, which locks and re-checks the cart, so a read may price it once more.
  const cart = options.cart !== undefined ? options.cart : await activeCart(owner, { client })
  if (!cart) return emptyCartView()

  const lines: LineRow[] = await client
    .from('cart_items as ci')
    .join('product_variants as pv', 'pv.id', 'ci.variant_id')
    .join('products as p', 'p.id', 'pv.product_id')
    .join('shops as s', 's.id', 'pv.shop_id')
    .leftJoin('inventory_items as ii', 'ii.variant_id', 'ci.variant_id')
    .where('ci.cart_id', cart.id)
    .orderBy([{ column: 'ci.created_at' }, { column: 'ci.id' }])
    .select(
      'ci.id',
      'ci.variant_id',
      'ci.quantity',
      'ci.unit_price_minor_at_add',
      'pv.price_minor',
      'pv.compare_at_price_minor',
      'pv.status as variant_status',
      'p.id as product_id',
      'p.public_id',
      'p.slug',
      'p.title',
      'p.status as product_status',
      's.id as shop_id',
      's.slug as shop_slug',
      's.name as shop_name',
      's.status as shop_status',
      's.storefront_published_at',
      client.raw('COALESCE(GREATEST(ii.on_hand - ii.reserved, 0), 0)::int AS available')
    )
  if (lines.length === 0) {
    return { ...emptyCartView(), version: cart.version }
  }

  const variantIds = lines.map((line) => line.variant_id)
  const productIds = [...new Set(lines.map((line) => line.product_id))]
  const optionRows: OptionRow[] = await client
    .from('variant_option_values as o')
    .join('product_option_axes as ax', (join) => {
      join.on('ax.product_id', 'o.product_id').andOn('ax.attribute_id', 'o.attribute_id')
    })
    .join('attributes as a', 'a.id', 'o.attribute_id')
    .join('attribute_values as v', 'v.id', 'o.attribute_value_id')
    .whereIn('o.variant_id', variantIds)
    .orderByRaw(`(a.code = 'color') DESC, ax.position`)
    .select(
      'o.variant_id',
      'a.code as attribute_code',
      'a.name as axis_name',
      'v.id as value_id',
      'v.label'
    )
  const mediaRows: MediaRow[] = await client
    .from('product_media as pm')
    .join('media_assets as ma', 'ma.id', 'pm.media_asset_id')
    .leftJoin('attribute_values as cv', 'cv.id', 'pm.color_value_id')
    .whereIn('pm.product_id', productIds)
    .where('ma.status', 'ready')
    .orderBy('pm.position')
    .select(
      'pm.product_id',
      'pm.color_value_id',
      'pm.alt_text',
      'ma.derived_keys',
      'cv.label as color_label'
    )

  // A line whose variant is archived, whose product is not published or whose store is not open.
  const unavailable = lines.map(
    (line) =>
      line.variant_status !== 'active' ||
      line.product_status !== 'published' ||
      line.shop_status !== 'active' ||
      line.storefront_published_at === null
  )
  // What can be bought now: nothing, for an unavailable line.
  const sellable = lines.map((line, index) => (unavailable[index] ? 0 : line.available))

  const assessment = assessCart(
    lines.map(
      (line, index): LineFacts => ({
        id: line.id,
        shopId: line.shop_id,
        quantity: line.quantity,
        storedUnitPriceMinor: line.unit_price_minor_at_add,
        unitPriceMinor: line.price_minor,
        available: sellable[index],
        unavailable: unavailable[index],
      })
    )
  )

  const shops = new Map<string, CartViewShop>()
  lines.forEach((line, index) => {
    const variantOptions = optionRows.filter((option) => option.variant_id === line.variant_id)
    const colorValueId = variantOptions.find(
      (option) => option.attribute_code === 'color'
    )?.value_id
    const gallery = mediaRows.filter((media) => media.product_id === line.product_id)
    const picked =
      (colorValueId === undefined
        ? undefined
        : gallery.find((media) => media.color_value_id === colorValueId)) ?? gallery[0]
    const assessed = assessment.lines[index]
    const item: CartViewLine = {
      id: line.id,
      variantId: line.variant_id,
      product: { publicId: line.public_id, slug: line.slug, title: line.title },
      options: variantOptions.map((option) => ({ name: option.axis_name, label: option.label })),
      image: picked
        ? {
            alt:
              picked.alt_text ??
              (picked.color_label === null ? line.title : `${line.title}, ${picked.color_label}`),
            keys: picked.derived_keys,
          }
        : null,
      quantity: line.quantity,
      unitPriceMinor: line.price_minor,
      compareAtMinor: line.compare_at_price_minor,
      lineTotalMinor: assessed.lineTotalMinor,
      available: sellable[index],
    }
    let shop = shops.get(line.shop_id)
    if (!shop) {
      shop = {
        id: line.shop_id,
        slug: line.shop_slug,
        name: line.shop_name,
        status: line.shop_status,
        items: [],
        itemsSubtotalMinor: assessment.shopSubtotalsMinor.get(line.shop_id) ?? 0,
      }
      shops.set(line.shop_id, shop)
    }
    shop.items.push(item)
  })

  return {
    version: cart.version,
    itemCount: assessment.itemCount,
    shops: [...shops.values()],
    itemsSubtotalMinor: assessment.itemsSubtotalMinor,
    notices: assessment.notices,
  }
}
