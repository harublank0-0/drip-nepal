import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { mediaPublicUrl } from '#config/storefront'
import { variantPhotos } from '#modules/catalog/queries'
import { linePhoto, type LinePhoto } from '#modules/orders/domain/line_photo'

type Reader = TransactionClientContract | typeof db

// Each line's small photo (`linePhoto`), in the order of `rows`; the order pages and lists.
export async function photosOf(
  client: Reader,
  rows: { variant_id: string; image_url_snapshot: string | null }[]
): Promise<LinePhoto[]> {
  const photos = await variantPhotos(
    rows.map((row) => row.variant_id),
    { client }
  )
  return rows.map((row) =>
    linePhoto(row.image_url_snapshot, photos.get(row.variant_id) ?? [], mediaPublicUrl)
  )
}

// What a row of a seller's list knows an order by: its first line that keeps a unit, and the units of
// all of them, less those the shop rejected (05 §3.6). An order rejected whole counts as placed.
export type LeadItem = { title: string; variantLabel: string; photo: LinePhoto }
export type ShopOrderGoods = { leadItem: LeadItem; itemCount: number }

type LeadRow = {
  shop_order_id: string
  product_title_snapshot: string
  variant_label_snapshot: string
  variant_id: string
  image_url_snapshot: string | null
}

// The goods of each of these shop orders; one without a line is not in the answer.
export async function shopOrderGoods(
  client: Reader,
  shopOrderIds: string[]
): Promise<Map<string, ShopOrderGoods>> {
  if (shopOrderIds.length === 0) return new Map()
  const units: { shop_order_id: string; units: number }[] = await client
    .from('order_items')
    .whereIn('shop_order_id', shopOrderIds)
    .groupBy('shop_order_id')
    .select('shop_order_id')
    .select(
      db.raw('COALESCE(NULLIF(sum(quantity - rejected_quantity), 0), sum(quantity))::int AS units')
    )
  const unitsOf = new Map(units.map((row) => [row.shop_order_id, row.units]))
  const leads: LeadRow[] = await client
    .from('order_items')
    .whereIn('shop_order_id', shopOrderIds)
    .distinctOn('shop_order_id')
    .orderByRaw('shop_order_id, rejected_quantity >= quantity, created_at, id')
    .select(
      'shop_order_id',
      'product_title_snapshot',
      'variant_label_snapshot',
      'variant_id',
      'image_url_snapshot'
    )
  const photos = await photosOf(client, leads)
  return new Map(
    leads.map((lead, index) => [
      lead.shop_order_id,
      {
        leadItem: {
          title: lead.product_title_snapshot,
          variantLabel: lead.variant_label_snapshot,
          photo: photos[index],
        },
        itemCount: unitsOf.get(lead.shop_order_id) ?? 0,
      },
    ])
  )
}
