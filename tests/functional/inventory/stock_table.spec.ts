import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { stockTableCounts, variantStockHistory } from '#modules/inventory/queries'
import { world, type World } from '#tests/support/catalog'
import { send } from '#tests/support/courier_http'
import { insertOrderLine, insertShopOrder } from '#tests/support/schema_rows'
import { setShopStatus } from '#tests/support/shops'
import { readyAsset } from '#tests/support/storefront_products'
import { archiveDefault, productOf, variantOf } from '#tests/support/table_products'
import { kathmanduDayOf, kathmanduDayStart } from '#shared/format/kathmandu'

/*
 * What the seller's stock table asks of `listInventory` (docs/06 §6.2, §6.3, §13.5; 08 §7.2): the
 * products with a sold-out size, the sorts, the page before as well as the next one, and the counts
 * of its tabs. The list itself (its variants, who may read it, `status`, the search) is
 * tests/functional/inventory/stock.spec.ts, and what it shares with the products table
 * tests/functional/catalog/product_table.spec.ts.
 *
 * - T-INV-010: the filter, the sorts, the counts and the total, and a variant's history back and
 *   forth; another shop has products that would match, and none of them ever shows in a row, a
 *   count or a total (T-SEC-001). And what a row says beside its stock (part V5): the photo, the
 *   price of each size, and the units it sold in the last 30 days.
 */
type Variant = {
  variant_id: string
  sku: string
  status: string
  price: { amount_minor: number; currency: string }
  on_hand: number
  reserved: number
  available: number
  sold_last_30_days: number
}

type ListBody = {
  data: {
    product_id: string
    title: string
    status: string
    primary_image_keys: Record<string, string> | null
    variants: Variant[]
  }[]
  meta: {
    limit: number
    next_cursor: string | null
    prev_cursor: string | null
    total: number
    total_is_capped: boolean
    status_counts: Record<string, { count: number; is_capped: boolean }>
  }
}

const ask = (w: World, query: Record<string, string>) =>
  send(
    w.owner,
    'GET',
    `/api/v1/seller/shops/${w.shop.slug}/inventory?${new URLSearchParams(query)}`
  )

async function list(w: World, query: Record<string, string> = {}): Promise<ListBody> {
  const response = await ask(w, query)
  if (response.status !== 200) throw new Error(`listInventory answered ${response.text}`)
  return response.body as ListBody
}

const titlesOf = (body: ListBody) => body.data.map((row) => row.title)

const countsOf = (body: ListBody) =>
  Object.fromEntries(
    Object.entries(body.meta.status_counts).map(([status, tab]) => [status, tab.count])
  )

type Size = Omit<Parameters<typeof variantOf>[2], 'priceMinor'>

// A product sold in these sizes only: its default variant, which has no stock, is put away.
async function sizedProduct(
  w: World,
  title: string,
  sizes: Size[],
  options: Parameters<typeof productOf>[2] = {}
) {
  const id = await productOf(w.shop.shopId, title, options)
  await archiveDefault(id)
  for (const size of sizes) await variantOf(w.shop.shopId, id, size)
  return id
}

const SOLD_OUT = { out_of_stock: 'true' }

test.group('T-INV-010 the products with a sold-out size', () => {
  test('T-INV-010 one size without a unit to sell is enough, and the answer has every size', async ({
    assert,
  }) => {
    const w = await world()
    await sizedProduct(w, 'Every size in stock', [{ onHand: 4 }, { onHand: 1 }])
    await sizedProduct(w, 'One size empty', [{ onHand: 4 }, { onHand: 0 }])
    // Units held for orders can't be sold, so a size with nothing else is sold out too.
    await sizedProduct(w, 'One size all reserved', [{ onHand: 3, reserved: 3 }, { onHand: 2 }])

    const found = await list(w, { ...SOLD_OUT, sort: 'title_asc' })
    assert.deepEqual(titlesOf(found), ['One size all reserved', 'One size empty'])
    assert.equal(found.meta.total, 2)
    const available = found.data.map((row) => row.variants.map((variant) => variant.available))
    assert.sameMembers(available[0], [0, 2])
    assert.sameMembers(available[1], [4, 0])
  })

  test('T-INV-010 an archived size, or a product with none on sale, is not sold out', async ({
    assert,
  }) => {
    const w = await world()
    await sizedProduct(w, 'Old size empty', [{ onHand: 4 }, { status: 'archived' }])
    await sizedProduct(w, 'Nothing on sale', [])
    await sizedProduct(w, 'Put away', [{ status: 'archived' }], { status: 'archived' })
    const found = await list(w, SOLD_OUT)
    assert.deepEqual(titlesOf(found), [])
    assert.equal(found.meta.total, 0)
    assert.deepEqual(titlesOf(await list(w, { ...SOLD_OUT, status: 'archived' })), [])
  })

  test('T-INV-010 a variant without a stock row has nothing to sell', async ({ assert }) => {
    const w = await world()
    const id = await productOf(w.shop.shopId, 'No stock row')
    const variant = await db.from('product_variants').where('product_id', id).firstOrFail()
    await db.from('inventory_items').where('variant_id', variant.id).delete()
    assert.deepEqual(titlesOf(await list(w, SOLD_OUT)), ['No stock row'])
  })

  test('T-INV-010 it goes with the search and the status, and only `true` asks for it', async ({
    assert,
  }) => {
    const w = await world()
    const empty = [{ onHand: 0 }]
    await sizedProduct(w, 'Dhaka shirt', empty)
    await sizedProduct(w, 'Dhaka topi', empty, { status: 'published' })
    await sizedProduct(w, 'Dhaka shawl', [{ onHand: 1 }], { status: 'published' })
    await sizedProduct(w, 'Linen shirt', empty, { status: 'published' })
    const found = await list(w, { ...SOLD_OUT, q: 'dhaka', status: 'published' })
    assert.deepEqual(titlesOf(found), ['Dhaka topi'])

    for (const value of ['false', '1', 'yes', 'TRUE', '']) {
      const refused = await ask(w, { out_of_stock: value })
      assert.equal(refused.status, 400, value)
      assert.equal(refused.body.code, 'INVALID_QUERY_PARAMETER', value)
      assert.equal(refused.body.errors[0].field, 'out_of_stock', value)
    }
  })
})

const LOW = { low_stock: 'true' }

test.group('T-INV-010 the products with a size that runs low', () => {
  test('T-INV-010 two units left are low, three are not; a reserved unit is not left, and sold out is low too', async ({
    assert,
  }) => {
    const w = await world()
    await sizedProduct(w, 'Three left', [{ onHand: 3 }, { onHand: 9 }])
    await sizedProduct(w, 'Two left', [{ onHand: 9 }, { onHand: 2 }])
    await sizedProduct(w, 'Two after the reserved', [{ onHand: 5, reserved: 3 }])
    await sizedProduct(w, 'Sold out', [{ onHand: 0 }], { status: 'published' })
    await sizedProduct(w, 'Old size', [{ onHand: 9 }, { status: 'archived' }])
    const found = await list(w, { ...LOW, sort: 'title_asc' })
    assert.deepEqual(titlesOf(found), ['Sold out', 'Two after the reserved', 'Two left'])
    assert.equal(found.meta.total, 3)
    assert.equal(countsOf(found).published, 1)
    // Both filters are the narrower one, so nothing is listed that is only low.
    assert.deepEqual(titlesOf(await list(w, { ...LOW, ...SOLD_OUT })), ['Sold out'])
  })

  test('T-INV-010 only `true` asks for the low ones, and a cursor belongs to it', async ({
    assert,
  }) => {
    const w = await world()
    for (const value of ['false', '1', '']) {
      const refused = await ask(w, { low_stock: value })
      assert.equal(refused.status, 400, value)
      assert.equal(refused.body.errors[0].field, 'low_stock', value)
    }
    await sizedProduct(w, 'One', [{ onHand: 1 }])
    await sizedProduct(w, 'Two', [{ onHand: 2 }])
    const first = await list(w, { ...LOW, limit: '1' })
    const cursor = String(first.meta.next_cursor)
    const next = await list(w, { ...LOW, limit: '1', cursor })
    assert.lengthOf(next.data, 1)
    const refused = await ask(w, { limit: '1', cursor })
    assert.equal(refused.body.errors[0].field, 'cursor')
  })
})

test.group('T-INV-010 the sorts and pages of the stock table', () => {
  const day = (date: number) => DateTime.fromISO(`2026-12-0${date}T06:00:00.000Z`)

  async function threeProducts(w: World) {
    const { shopId } = w.shop
    await productOf(shopId, 'banana leaf print', { updatedAt: day(1) })
    await productOf(shopId, 'Cotton kurta', { updatedAt: day(3) })
    await productOf(shopId, 'Allo jacket', { updatedAt: day(2) })
  }

  test('T-INV-010 {sort} pages there and back')
    .with([
      { sort: 'updated_desc', titles: ['Cotton kurta', 'Allo jacket', 'banana leaf print'] },
      { sort: 'updated_asc', titles: ['banana leaf print', 'Allo jacket', 'Cotton kurta'] },
      { sort: 'title_asc', titles: ['Allo jacket', 'banana leaf print', 'Cotton kurta'] },
      { sort: 'title_desc', titles: ['Cotton kurta', 'banana leaf print', 'Allo jacket'] },
    ])
    .run(async ({ assert }, { sort, titles }) => {
      const w = await world()
      await threeProducts(w)
      assert.deepEqual(titlesOf(await list(w, { sort })), titles)

      const first = await list(w, { sort, limit: '2' })
      assert.deepEqual(titlesOf(first), titles.slice(0, 2))
      assert.isNull(first.meta.prev_cursor)
      const second = await list(w, { sort, limit: '2', cursor: first.meta.next_cursor! })
      assert.deepEqual(titlesOf(second), titles.slice(2))
      assert.isNull(second.meta.next_cursor)
      const back = await list(w, { sort, limit: '2', cursor: second.meta.prev_cursor! })
      assert.deepEqual(titlesOf(back), titles.slice(0, 2))
    })

  test('T-INV-010 without a sort it is newest change first, and an unknown one is refused', async ({
    assert,
  }) => {
    const w = await world()
    await threeProducts(w)
    assert.deepEqual(await list(w), await list(w, { sort: 'updated_desc' }))
    for (const sort of ['available_asc', 'sku_asc', 'title', '']) {
      const refused = await ask(w, { sort })
      assert.equal(refused.status, 400, sort)
      assert.equal(refused.body.errors[0].field, 'sort', sort)
    }
  })

  test('T-INV-010 the sold-out products page there and back, equal titles and times included', async ({
    assert,
  }) => {
    const w = await world()
    const same = { updatedAt: day(1) }
    const ids: string[] = []
    for (let made = 0; made < 5; made++) {
      ids.push(await sizedProduct(w, 'Dhaka shirt', [{ onHand: 0 }], same))
      await sizedProduct(w, 'Dhaka shirt', [{ onHand: 1 }], same)
    }
    for (const sort of ['updated_desc', 'title_asc']) {
      const page = async (cursor?: string | null) =>
        list(w, { ...SOLD_OUT, sort, limit: '2', ...(cursor ? { cursor } : {}) })
      const idsOf = (answer: Awaited<ReturnType<typeof page>>) =>
        answer.data.map((row) => row.product_id)
      const first = await page()
      const second = await page(first.meta.next_cursor)
      const third = await page(second.meta.next_cursor)
      assert.isNull(third.meta.next_cursor, sort)
      const seen = [first, second, third].flatMap((answer) => idsOf(answer))
      assert.lengthOf(seen, 5, sort)
      assert.sameMembers(seen, ids, sort)
      assert.deepEqual(idsOf(await page(third.meta.prev_cursor)), idsOf(second), sort)
      assert.deepEqual(idsOf(await page(second.meta.prev_cursor)), idsOf(first), sort)
    }
  })

  test('T-INV-010 a cursor belongs to its filter', async ({ assert }) => {
    const w = await world()
    await threeProducts(w)
    const first = await list(w, { limit: '1' })
    const refused = await ask(w, { limit: '1', cursor: first.meta.next_cursor!, ...SOLD_OUT })
    assert.equal(refused.status, 400)
    assert.equal(refused.body.errors[0].field, 'cursor')
  })
})

test.group('T-INV-010 the counts of the stock table', () => {
  test('T-INV-010 the tabs count what the search and the filter find, whatever the open tab', async ({
    assert,
  }) => {
    const w = await world()
    await sizedProduct(w, 'Dhaka shirt', [{ onHand: 0 }])
    await sizedProduct(w, 'Dhaka topi', [{ onHand: 0 }], { status: 'published' })
    await sizedProduct(w, 'Dhaka shawl', [{ onHand: 5 }], { status: 'published' })
    await sizedProduct(w, 'Linen shirt', [{ onHand: 0 }], { status: 'published' })
    await sizedProduct(w, 'Dhaka vest', [{ status: 'archived' }], { status: 'archived' })
    const none = { pending_review: 0, unpublished: 0, rejected: 0, blocked: 0 }

    const every = { all: 4, draft: 1, published: 3, archived: 1, ...none }
    assert.deepEqual(countsOf(await list(w)), every)
    const drafts = await list(w, { status: 'draft' })
    assert.deepEqual(countsOf(drafts), every)
    assert.equal(drafts.meta.total, 1)
    const soldOut = await list(w, SOLD_OUT)
    assert.deepEqual(countsOf(soldOut), { all: 3, draft: 1, published: 2, archived: 0, ...none })
    assert.equal(soldOut.meta.total, 3)
    const both = await list(w, { ...SOLD_OUT, q: 'dhaka' })
    assert.deepEqual(countsOf(both), { all: 2, draft: 1, published: 1, archived: 0, ...none })
  })

  test('T-INV-010 counting stops at its limit and says so', async ({ assert }) => {
    const w = await world()
    for (const title of ['One', 'Two', 'Three']) await sizedProduct(w, title, [{ onHand: 0 }])
    const counts = await stockTableCounts({ shopId: w.shop.shopId, outOfStock: true }, { upTo: 2 })
    assert.deepEqual(counts.all, { count: 2, isCapped: true })
    const exact = await stockTableCounts({ shopId: w.shop.shopId, outOfStock: true }, { upTo: 3 })
    assert.deepEqual(exact.all, { count: 3, isCapped: false })
  })

  test('T-INV-010 T-SEC-001 another shop’s products are in no row, count or total', async ({
    assert,
  }) => {
    const mine = await world()
    const theirs = await world()
    await sizedProduct(mine, 'Dhaka shirt', [{ onHand: 0 }])
    await sizedProduct(theirs, 'Dhaka shirt of theirs', [{ onHand: 0 }])
    await sizedProduct(theirs, 'Dhaka topi of theirs', [{ onHand: 0 }], { status: 'published' })
    const queries: Record<string, string>[] = [
      {},
      SOLD_OUT,
      { q: 'dhaka' },
      { ...SOLD_OUT, q: 'dhaka' },
    ]
    for (const query of queries) {
      const found = await list(mine, query)
      assert.deepEqual(titlesOf(found), ['Dhaka shirt'])
      assert.equal(found.meta.total, 1)
      const { all, draft, published } = countsOf(found)
      assert.deepEqual({ all, draft, published }, { all: 1, draft: 1, published: 0 })
    }
  })

  test('T-INV-010 a suspended shop still reads its stock', async ({ assert }) => {
    const w = await world()
    await sizedProduct(w, 'Dhaka shirt', [{ onHand: 0 }])
    await setShopStatus(w.shop.shopId, 'suspended', 'frozen')
    const found = await list(w, { ...SOLD_OUT, sort: 'title_asc' })
    assert.equal(found.meta.total, 1)
  })
})

test.group('T-INV-010 a variant’s history, back and forth', () => {
  async function variantWithChanges(w: World, deltas: number[]) {
    const productId = await productOf(w.shop.shopId, 'Dhaka shirt')
    const variantId = await variantOf(w.shop.shopId, productId, {})
    for (const [index, delta] of deltas.entries()) {
      await db.table('inventory_movements').insert({
        variant_id: variantId,
        shop_id: w.shop.shopId,
        kind: 'adjustment',
        reason_code: 'received_stock',
        on_hand_delta: delta,
        reserved_delta: 0,
        reference_type: 'request',
        reference_id: randomUUID(),
        actor_user_id: w.shop.ownerId,
        created_at: DateTime.fromISO('2026-12-01T06:00:00.000Z').plus({ minutes: index }).toISO(),
      })
    }
    return variantId
  }

  test('T-INV-010 the history pages back to where it came from, and says how long it is', async ({
    assert,
  }) => {
    const w = await world()
    const variantId = await variantWithChanges(w, [1, 2, 3, 4, 5])
    const other = await variantWithChanges(w, [9, 9])
    const read = (seek: Parameters<typeof variantStockHistory>[0]['seek']) =>
      variantStockHistory({ shopId: w.shop.shopId, variantId, limit: 2, seek })
    const deltas = (page: Awaited<ReturnType<typeof read>>) =>
      page.movements.map((movement) => movement.onHandDelta)

    const first = await read(null)
    assert.deepEqual(deltas(first), [5, 4])
    assert.isNull(first.previous)
    assert.deepEqual(first.total, { count: 5, isCapped: false })
    const second = await read({ ...first.next!, back: false })
    assert.deepEqual(deltas(second), [3, 2])
    const last = await read({ ...second.next!, back: false })
    assert.deepEqual(deltas(last), [1])
    assert.isNull(last.next)
    const back = await read({ ...last.previous!, back: true })
    assert.deepEqual(deltas(back), [3, 2])

    const capped = await variantStockHistory({
      shopId: w.shop.shopId,
      variantId,
      limit: 2,
      seek: null,
      countUpTo: 4,
    })
    assert.deepEqual(capped.total, { count: 4, isCapped: true })
    const others = await variantStockHistory({
      shopId: w.shop.shopId,
      variantId: other,
      limit: 25,
      seek: null,
    })
    assert.equal(others.total.count, 2)

    // The page answers 404 for another shop's variant before it reads; the read is scoped too.
    const stranger = await world()
    const theirs = await variantStockHistory({
      shopId: stranger.shop.shopId,
      variantId,
      limit: 25,
      seek: null,
    })
    assert.deepEqual(theirs.movements, [])
    assert.deepEqual(theirs.total, { count: 0, isCapped: false })
    assert.equal(theirs.stock.onHand, 0)
  })
})

test.group('T-INV-010 what a row says beside its stock', () => {
  test('T-INV-010 the photo, the price of each size, and what it sold in 30 days of Nepal, today included', async ({
    assert,
  }) => {
    const w = await world()
    const { shopId, ownerId } = w.shop
    const id = await productOf(shopId, 'Sold lately')
    await archiveDefault(id)
    const small = await variantOf(shopId, id, { priceMinor: 129900, onHand: 4 })
    const large = await variantOf(shopId, id, { priceMinor: 99900, onHand: 4 })
    const never = await variantOf(shopId, id, { priceMinor: 99900, onHand: 4 })
    const photo = await readyAsset(shopId, ownerId, 320)
    await db
      .table('product_media')
      .insert({ product_id: id, media_asset_id: photo, shop_id: shopId, position: 1 })
    await productOf(shopId, 'Without a photo')

    const sell = async (variantId: string, at: Date, quantity: number, returned = 0) => {
      const order = await insertShopOrder(shopId, {
        status: 'accepted',
        created_at: at,
        accepted_at: at,
      })
      await insertOrderLine(order, {
        product_id: id,
        variant_id: variantId,
        quantity,
        line_subtotal_minor: quantity * 50000,
        line_total_minor: quantity * 50000,
        returned_quantity: returned,
      })
    }
    // Midnight in Nepal at the start of the 30th day back, today being the first.
    const first = new Date(kathmanduDayStart(kathmanduDayOf(new Date())).getTime() - 29 * 864e5)
    await sell(small, new Date(), 2)
    await sell(small, first, 5, 1)
    await sell(small, new Date(first.getTime() - 1), 40)
    await sell(large, new Date(first.getTime() - 1), 40)

    const { data } = await list(w, { sort: 'title_asc' })
    // By title: the lines' own products (`insertOrderLine`) are in the list too.
    const rows = new Map(data.map((product) => [product.title, product]))
    const row = rows.get('Sold lately')!
    assert.deepEqual(Object.keys(row.primary_image_keys ?? {}), ['320'])
    assert.isNull(rows.get('Without a photo')!.primary_image_keys)
    const said = new Map(
      row.variants.map((size) => [size.variant_id, [size.price, size.sold_last_30_days]])
    )
    assert.deepEqual(said.get(small), [{ amount_minor: 129900, currency: 'NPR' }, 6])
    assert.deepEqual(said.get(large), [{ amount_minor: 99900, currency: 'NPR' }, 0])
    assert.deepEqual(said.get(never), [{ amount_minor: 99900, currency: 'NPR' }, 0])
  })
})
