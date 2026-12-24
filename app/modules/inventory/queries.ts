import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'
import {
  listShopProducts,
  shopProductCounts,
  stockVariantsOf,
  type ProductListItem,
  type ShopProductSort,
  type ShopProductTableFilters,
  type StockVariant,
} from '#modules/catalog/queries'
import type { MovementKind } from '#modules/inventory/domain/movement_kind'
import {
  cappedCount,
  COUNTED_UP_TO,
  readListPage,
  type CappedCount,
  type ListEnd,
  type ListSeek,
} from '#modules/platform/list_page'
import { inListOrder, sortedTime, type ListOrder } from '#modules/platform/table_query'

/*
 * The inventory module's reads (docs/09 §2.2; R1-S part 2a). Stock is
 * shop-confidential: `on_hand` appears only in seller views (docs/04a §8.1).
 */

// `on_hand` per variant of the shop; a variant without a row is absent. Pool by default.
export async function onHandOf(
  shopId: string,
  variantIds: readonly string[],
  client: QueryClientContract = db.connection()
): Promise<Map<string, number>> {
  if (variantIds.length === 0) return new Map()
  const rows: { variant_id: string; on_hand: number }[] = await client
    .from('inventory_items')
    .where('shop_id', shopId)
    .whereIn('variant_id', [...variantIds])
    .select('variant_id', 'on_hand')
  return new Map(rows.map((row) => [row.variant_id, row.on_hand]))
}

/*
 * The variants among `variantIds` that have history: an inventory movement
 * (`inventory_movements_variant_history_idx`) or an order line
 * (`order_items_variant_idx`). Such a variant is archived, never deleted,
 * keeps its options, and fixes its product's axes (docs/04a §7.8, §7.9).
 * `replaceProductVariants` calls it with the variants' stock rows locked, so
 * a concurrent stock adjustment either committed first and shows here, or
 * waits; the seller views read it through `variantStock` without locks, as
 * a snapshot (R1-S part 2f-ii).
 */
export async function variantsWithHistory(
  client: QueryClientContract,
  variantIds: readonly string[]
): Promise<Set<string>> {
  if (variantIds.length === 0) return new Set()
  const ids = [...variantIds]
  const result = await client.rawQuery(
    `SELECT DISTINCT variant_id FROM inventory_movements WHERE variant_id = ANY(?::uuid[])
     UNION
     SELECT DISTINCT variant_id FROM order_items WHERE variant_id = ANY(?::uuid[])`,
    [ids, ids]
  )
  return new Set((result.rows as { variant_id: string }[]).map((row) => row.variant_id))
}

/*
 * The units each product can still sell, for the products table (docs/06 §13.5
 * `listShopProducts`): on hand less reserved, over its active variants, which are the ones
 * customers can buy. A product without an active variant is absent.
 */
export async function availableOf(
  shopId: string,
  productIds: readonly string[]
): Promise<Map<string, number>> {
  if (productIds.length === 0) return new Map()
  const rows: { product_id: string; available: string }[] = await db
    .from('product_variants as v')
    .join('inventory_items as i', 'i.variant_id', 'v.id')
    .where('v.shop_id', shopId)
    .where('v.status', 'active')
    .whereIn('v.product_id', [...productIds])
    .groupBy('v.product_id')
    .select('v.product_id')
    .select(db.raw('sum(i.on_hand - i.reserved) AS available'))
  return new Map(rows.map((row) => [row.product_id, Number(row.available)]))
}

/*
 * What the seller views show of a product's variants' stock (docs/06 §13.5
 * `SellerVariant`; R1-S part 2f-ii): `on_hand` per variant, and the
 * variants with history, whose options the variant editor keeps (04a §7.9).
 */
export type VariantStock = {
  onHand: ReadonlyMap<string, number>
  history: ReadonlySet<string>
}

export async function variantStock(
  shopId: string,
  variantIds: readonly string[],
  client: QueryClientContract = db.connection()
): Promise<VariantStock> {
  return {
    onHand: await onHandOf(shopId, variantIds, client),
    history: await variantsWithHistory(client, variantIds),
  }
}

export type LastMovement = {
  kind: MovementKind
  reasonCode: string
  onHandDelta: number
  reservedDelta: number
  createdAt: Date
}

type ProductStatus = ProductListItem['status']

export type InventoryListVariant = StockVariant & {
  onHand: number
  reserved: number
  version: number
  lastMovement: LastMovement | null
}

export type InventoryListItem = {
  productId: string
  publicId: string
  title: string
  status: ProductStatus
  updatedAt: Date
  variants: InventoryListVariant[]
}

// The filters every tab of the stock table shares: all but the status.
export type StockTableFilters = {
  shopId: string
  q?: string
  outOfStock?: boolean
  // How few units left the shop calls running low: only the products with such a size.
  runsLowAt?: number
}

/*
 * The products with a size that has at most `units` left to sell, reserved ones not counted: none
 * for a sold-out size (`out_of_stock`, docs/06 §6.3), the shop's own number for one running low
 * (`low_stock`, 01 AC-FR-INV-004-1), which a sold-out size is too. Only an active variant counts.
 * One without a stock row (none should exist) has none, as the list shows it.
 */
const withSizeAtMost = (units: number) => (products: DatabaseQueryBuilderContract) => {
  products.whereExists((variant) => {
    variant
      .from('product_variants as sv')
      .whereColumn('sv.product_id', 'p.id')
      .where('sv.status', 'active')
      .whereNotExists((stock) => {
        stock
          .from('inventory_items as si')
          .whereColumn('si.variant_id', 'sv.id')
          .whereRaw('si.on_hand - si.reserved > ?', [units])
      })
  })
}

const stockProducts = (filters: StockTableFilters): ShopProductTableFilters => ({
  shopId: filters.shopId,
  q: filters.q,
  // A sold-out size is a low one too, so both filters together are the narrower of the two.
  among: filters.outOfStock
    ? withSizeAtMost(0)
    : filters.runsLowAt === undefined
      ? undefined
      : withSizeAtMost(filters.runsLowAt),
})

// The numbers on the tabs of the stock table (`meta.status_counts`, docs/06 §6.2).
export const stockTableCounts = (filters: StockTableFilters, options: { upTo?: number } = {}) =>
  shopProductCounts(stockProducts(filters), options)

/*
 * `listInventory` (docs/06 §13.5, §6.3; 02 J-11 step 1; R1-S part 2c): the
 * shop's stock by product, with the product list's filters, sorts and
 * cursors (`listShopProducts`: newest change first unless `sort` says
 * otherwise, `status`, `q`), `outOfStock` and `runsLowAt`, each product with its active
 * variants and, after them, its archived variants that still hold stock
 * (`on_hand` or `reserved` above 0), each with its status: an archived
 * variant keeps its stock row, which may still be adjusted or counted
 * (docs/05 §5.9; R1-S part 2f-iv-b). Each has its SKU, label, `on_hand`,
 * `reserved` and the latest movement, read by
 * `inventory_movements_variant_history_idx`. A variant without a stock row
 * (none should exist) shows 0 and 0, so an archived one is left out.
 */
export async function listInventory(
  filters: StockTableFilters & {
    status?: ProductStatus
    sort?: ShopProductSort
    limit: number
    seek: ListSeek | null
  }
): Promise<{ items: InventoryListItem[]; previous: ListEnd | null; next: ListEnd | null }> {
  const client = db.connection()
  const { status, sort, limit, seek } = filters
  const page = await listShopProducts({ ...stockProducts(filters), status, sort, limit, seek })
  const variants = await stockVariantsOf(
    client,
    filters.shopId,
    page.items.map((item) => item.id)
  )
  const variantIds = [...variants.values()].flat().map((variant) => variant.id)
  const stock = new Map<string, Record<string, unknown>>()
  if (variantIds.length > 0) {
    const result = await client.rawQuery(
      `SELECT i.variant_id, i.on_hand, i.reserved, i.version,
              m.kind, m.reason_code, m.on_hand_delta, m.reserved_delta, m.created_at
         FROM inventory_items i
         LEFT JOIN LATERAL (
           SELECT kind, reason_code, on_hand_delta, reserved_delta, created_at
             FROM inventory_movements
            WHERE variant_id = i.variant_id
            ORDER BY created_at DESC, id DESC
            LIMIT 1) m ON true
        WHERE i.shop_id = ? AND i.variant_id = ANY(?::uuid[])`,
      [filters.shopId, variantIds]
    )
    for (const row of result.rows as Record<string, unknown>[]) {
      stock.set(row.variant_id as string, row)
    }
  }
  return {
    items: page.items.map((item) => ({
      productId: item.id,
      publicId: item.publicId,
      title: item.title,
      status: item.status,
      updatedAt: item.updatedAt,
      variants: (variants.get(item.id) ?? []).flatMap((variant) => {
        const row = stock.get(variant.id)
        const onHand = (row?.on_hand as number | undefined) ?? 0
        const reserved = (row?.reserved as number | undefined) ?? 0
        // An archived variant is listed only while it holds stock.
        if (variant.status === 'archived' && onHand === 0 && reserved === 0) return []
        const listed: InventoryListVariant = {
          ...variant,
          onHand,
          reserved,
          version: (row?.version as number | undefined) ?? 1,
          lastMovement: row?.kind
            ? {
                kind: row.kind as MovementKind,
                reasonCode: row.reason_code as string,
                onHandDelta: row.on_hand_delta as number,
                reservedDelta: row.reserved_delta as number,
                createdAt: row.created_at as Date,
              }
            : null,
        }
        return [listed]
      }),
    })),
    previous: page.previous,
    next: page.next,
  }
}

export type VariantOnSale = {
  variantId: string
  title: string
  sku: string
  label: string
  isDefault: boolean
  status: StockVariant['status']
  available: number
}

/*
 * These sizes of the shop as they are now: the product's title, the SKU, the label and the units left
 * to sell, for a list of what sold (docs/08 §2.5 root row). An order keeps the words of its day, but
 * what leads to the stock page has to be what stands there. One of another shop is not in the answer.
 */
export async function variantsOnSale(
  shopId: string,
  variantIds: readonly string[]
): Promise<Map<string, VariantOnSale>> {
  if (variantIds.length === 0) return new Map()
  const client = db.connection()
  const rows: {
    id: string
    product_id: string
    title: string
    on_hand: number | null
    reserved: number | null
  }[] = await client
    .from('product_variants as v')
    .join('products as p', 'p.id', 'v.product_id')
    .leftJoin('inventory_items as i', 'i.variant_id', 'v.id')
    .where('v.shop_id', shopId)
    .whereIn('v.id', [...variantIds])
    .select('v.id', 'v.product_id', 'p.title', 'i.on_hand', 'i.reserved')
  const variants = await stockVariantsOf(
    client,
    shopId,
    rows.map((row) => row.product_id)
  )
  const known = new Map([...variants.values()].flat().map((variant) => [variant.id, variant]))
  return new Map(
    rows.flatMap((row) => {
      const variant = known.get(row.id)
      if (!variant) return []
      const { sku, label, isDefault, status } = variant
      const available = (row.on_hand ?? 0) - (row.reserved ?? 0)
      return [
        [row.id, { variantId: row.id, title: row.title, sku, label, isDefault, status, available }],
      ]
    })
  )
}

// At most this many shop-order numbers in a `below_reserved` item.
export const COMMITTED_SHOP_ORDERS_SHOWN = 20

/*
 * The open reservations of a variant of the shop, split as a
 * `below_reserved` item shows them (docs/05 §8.13, 06 §5.1): units
 * `committed` and the numbers of their shop orders that the vendor can act
 * on (`awaiting_acceptance`, `accepted`; oldest first, at most 20), and
 * units `held` for gateway payments in progress, as a count only, because a
 * vendor never sees an `awaiting_payment` shop order (07 §5.2 rule 0). A
 * shop order appears once: it has one line per variant
 * (`order_items_shop_order_variant_key`) and a line one open reservation
 * (`inventory_reservations_open_item_key`). Read by
 * `inventory_reservations_open_variant_idx`.
 */
export async function reservedSplit(
  client: QueryClientContract,
  shopId: string,
  variantId: string
): Promise<{ committed: number; committedShopOrders: string[]; held: number }> {
  const result = await client.rawQuery(
    `SELECT r.status, r.quantity, so.number, so.status AS shop_order_status
       FROM inventory_reservations r
       JOIN order_items oi ON oi.id = r.order_item_id
       JOIN shop_orders so ON so.id = oi.shop_order_id
      WHERE r.variant_id = ? AND r.shop_id = ? AND r.status IN ('held', 'committed')
      ORDER BY so.created_at, so.id`,
    [variantId, shopId]
  )
  const rows = result.rows as {
    status: string
    quantity: number
    number: string
    shop_order_status: string
  }[]
  const committed = rows.filter((row) => row.status === 'committed')
  const numbers = committed
    .filter((row) => ['awaiting_acceptance', 'accepted'].includes(row.shop_order_status))
    .map((row) => row.number)
  return {
    committed: committed.reduce((sum, row) => sum + row.quantity, 0),
    committedShopOrders: numbers.slice(0, COMMITTED_SHOP_ORDERS_SHOWN),
    held: rows.filter((row) => row.status === 'held').reduce((sum, row) => sum + row.quantity, 0),
  }
}

export type StockMovement = {
  id: string
  kind: MovementKind
  reasonCode: string
  onHandDelta: number
  reservedDelta: number
  note: string | null
  actorUserId: string | null
  requestId: string | null
  createdAt: Date
}

const NEWEST_MOVEMENT_FIRST: ListOrder = {
  by: sortedTime('created_at', 'id'),
  direction: 'desc',
}

/*
 * A variant's stock and its movement history, newest first, one cursor page
 * at a time in either direction (02 J-11 step 4: who changed what, why, and
 * with which request ID; R1-S part 2f-iv-b), read by
 * `inventory_movements_variant_history_idx`, and how many movements there
 * are, counted no further than `countUpTo`. All are scoped to the shop. The
 * stock is 0 and 0 without a stock row.
 */
export async function variantStockHistory(filters: {
  shopId: string
  variantId: string
  limit: number
  seek: ListSeek | null
  countUpTo?: number
}): Promise<{
  stock: { onHand: number; reserved: number; version: number }
  movements: StockMovement[]
  previous: ListEnd | null
  next: ListEnd | null
  total: CappedCount
}> {
  const { shopId, variantId, limit, seek, countUpTo = COUNTED_UP_TO } = filters
  const client = db.connection()
  const ofVariant = { shop_id: shopId, variant_id: variantId }
  const counted = client
    .from('inventory_movements')
    .where(ofVariant)
    .select(db.raw('1'))
    .limit(countUpTo + 1)
    .as('counted')
  const [item, page, [{ found }]] = await Promise.all([
    client
      .from('inventory_items')
      .where(ofVariant)
      .select('on_hand', 'reserved', 'version')
      .first() as Promise<{ on_hand: number; reserved: number; version: number } | null>,
    readListPage<Record<string, unknown> & { id: string; sort_key: string }>(
      limit,
      seek,
      async (from, rows) =>
        inListOrder(
          client
            .from('inventory_movements')
            .where(ofVariant)
            .select(
              'id',
              'kind',
              'reason_code',
              'on_hand_delta',
              'reserved_delta',
              'note',
              'actor_user_id',
              'request_id',
              'created_at'
            ),
          NEWEST_MOVEMENT_FIRST,
          from,
          rows
        )
    ),
    client.query().from(counted).count('* as found') as Promise<{ found: string }[]>,
  ])
  return {
    stock: {
      onHand: item?.on_hand ?? 0,
      reserved: item?.reserved ?? 0,
      version: item?.version ?? 1,
    },
    movements: page.rows.map((row) => ({
      id: row.id,
      kind: row.kind as MovementKind,
      reasonCode: row.reason_code as string,
      onHandDelta: row.on_hand_delta as number,
      reservedDelta: row.reserved_delta as number,
      note: (row.note as string | null) ?? null,
      actorUserId: (row.actor_user_id as string | null) ?? null,
      requestId: (row.request_id as string | null) ?? null,
      createdAt: row.created_at as Date,
    })),
    previous: page.previous,
    next: page.next,
    total: cappedCount(Number(found), countUpTo),
  }
}
