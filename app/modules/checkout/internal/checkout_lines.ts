import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { mediaPublicUrl } from '#config/storefront'
import {
  imageSnapshotUrl,
  inCartOrder,
  type CheckoutLine,
} from '#modules/checkout/domain/placement'
import { variantLabel } from '#modules/checkout/domain/quote'

/*
 * The lines of the cart `placeOrder` has locked, with everything an order
 * snapshots (docs/05 §4.3 step 4; 04a §11.3; R1-S part 4f). Plain reads on the
 * transaction's connection, no lock: a vendor who unpublishes a product or an
 * admin who suspends a shop between this read and the commit blocks nothing
 * and is not blocked (05 §4.3, "Step 4 detail"). The tables of other modules
 * are read in SQL, never written, as `cartView` reads them.
 *
 * The lines come back in cart order (`inCartOrder`): read by `created_at` then
 * `id`, and the shops by their earliest line, as `cartView` lists them, so the
 * `lines.N` of a refusal names the line the customer sees at that place.
 *
 * - The label is the variant's option values as the quote shows them
 *   (`variantLabel`), "" for a default variant (04a §11.3).
 * - The category path is the names of the category and its ancestors,
 *   "Clothing > Tops > T-Shirts", found by `categories.path`, which holds the
 *   slugs of the chain.
 * - The image is the first ready one of the variant's colour, else the
 *   product's first, as the cart picks it, as a public HTTPS URL
 *   (`imageSnapshotUrl`).
 * - The shop's return terms and the product's warranty are the texts of this
 *   moment, which the order keeps (01 REG-07; 04a §11.2, §11.3).
 * - `available` is `on_hand - reserved` of the variant's stock row (0 without
 *   one), read without a lock: `placeOrder` refuses a line already short with
 *   `OUT_OF_STOCK` before it compares the total, because the quote left a
 *   sold-out line out of that total (05 §4.3, "Step 4 as built"). The
 *   conditional update of step 8 stays the guard against a sale in between.
 */

type LineRow = {
  cart_item_id: string
  quantity: number
  variant_id: string
  product_id: string
  shop_id: string
  shop_slug: string
  shop_name: string
  shop_status: string
  storefront_published_at: Date | null
  return_policy_text: string
  commission_rate_bp: number | null
  product_status: string
  title: string
  variant_status: string
  price_minor: number
  compare_at_price_minor: number | null
  sku: string
  brand_name: string | null
  category_path: string
  warranty_text: string | null
  available: number
}

type OptionRow = {
  variant_id: string
  attribute_code: string
  axis_name: string
  label: string
  value_id: string
}
type MediaRow = {
  product_id: string
  color_value_id: string | null
  derived_keys: Record<string, string>
}

export async function checkoutLines(
  trx: TransactionClientContract,
  cartId: string
): Promise<CheckoutLine[]> {
  const rows: LineRow[] = await trx
    .from('cart_items as ci')
    .join('product_variants as pv', 'pv.id', 'ci.variant_id')
    .join('products as p', 'p.id', 'pv.product_id')
    .join('shops as s', 's.id', 'pv.shop_id')
    .join('categories as c', 'c.id', 'p.category_id')
    .leftJoin('brands as b', 'b.id', 'p.brand_id')
    .leftJoin('inventory_items as ii', 'ii.variant_id', 'pv.id')
    .where('ci.cart_id', cartId)
    .orderBy([{ column: 'ci.created_at' }, { column: 'ci.id' }])
    .select(
      'ci.id as cart_item_id',
      'ci.quantity',
      'pv.id as variant_id',
      'pv.sku',
      'pv.status as variant_status',
      'pv.price_minor',
      'pv.compare_at_price_minor',
      'p.id as product_id',
      'p.title',
      'p.status as product_status',
      'p.warranty_text',
      's.id as shop_id',
      's.slug as shop_slug',
      's.name as shop_name',
      's.status as shop_status',
      's.storefront_published_at',
      's.return_policy_text',
      's.commission_rate_bp',
      'b.name as brand_name',
      trx.raw('COALESCE(ii.on_hand - ii.reserved, 0)::int AS available'),
      trx.raw(
        `(SELECT string_agg(anc.name, ' > ' ORDER BY anc.depth)
            FROM categories anc WHERE c.path LIKE anc.path || '%') AS category_path`
      )
    )
  if (rows.length === 0) return []

  const optionRows: OptionRow[] = await trx
    .from('variant_option_values as o')
    .join('product_option_axes as ax', (join) => {
      join.on('ax.product_id', 'o.product_id').andOn('ax.attribute_id', 'o.attribute_id')
    })
    .join('attributes as a', 'a.id', 'o.attribute_id')
    .join('attribute_values as v', 'v.id', 'o.attribute_value_id')
    .whereIn(
      'o.variant_id',
      rows.map((row) => row.variant_id)
    )
    .orderByRaw(`(a.code = 'color') DESC, ax.position`)
    .select(
      'o.variant_id',
      'a.code as attribute_code',
      'a.name as axis_name',
      'v.id as value_id',
      'v.label'
    )
  const mediaRows: MediaRow[] = await trx
    .from('product_media as pm')
    .join('media_assets as ma', 'ma.id', 'pm.media_asset_id')
    .whereIn('pm.product_id', [...new Set(rows.map((row) => row.product_id))])
    .where('ma.status', 'ready')
    .orderBy('pm.position')
    .select('pm.product_id', 'pm.color_value_id', 'ma.derived_keys')

  const lines = rows.map((row): CheckoutLine => {
    const options = optionRows.filter((option) => option.variant_id === row.variant_id)
    const colorValueId = options.find((option) => option.attribute_code === 'color')?.value_id
    const gallery = mediaRows.filter((media) => media.product_id === row.product_id)
    const picked =
      (colorValueId === undefined
        ? undefined
        : gallery.find((media) => media.color_value_id === colorValueId)) ?? gallery[0]
    return {
      cartItemId: row.cart_item_id,
      quantity: row.quantity,
      variantId: row.variant_id,
      productId: row.product_id,
      shopId: row.shop_id,
      shopSlug: row.shop_slug,
      shopName: row.shop_name,
      shopStatus: row.shop_status,
      storefrontPublished: row.storefront_published_at !== null,
      returnPolicy: row.return_policy_text,
      commissionRateBp: row.commission_rate_bp,
      productStatus: row.product_status,
      title: row.title,
      variantStatus: row.variant_status,
      priceMinor: row.price_minor,
      compareAtPriceMinor: row.compare_at_price_minor,
      sku: row.sku,
      variantLabel: variantLabel(
        options.map((option) => ({ name: option.axis_name, label: option.label }))
      ),
      brandName: row.brand_name,
      categoryPath: row.category_path,
      imageUrl: imageSnapshotUrl(picked?.derived_keys ?? null, mediaPublicUrl),
      warranty: row.warranty_text,
      available: row.available,
    }
  })
  return inCartOrder(lines)
}
