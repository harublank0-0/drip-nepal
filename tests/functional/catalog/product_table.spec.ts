import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { ProductFactory } from '#database/factories/product_factory'
import type { ProductStatus } from '#modules/catalog/domain/product_status'
import { shopProductCounts } from '#modules/catalog/queries'
import { productsPath, world, type World } from '#tests/support/catalog'
import { send } from '#tests/support/courier_http'
import { readyAsset } from '#tests/support/storefront_products'
import { createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * What the seller's products table asks of `listShopProducts` (docs/06 §6.2, §6.3, §13.5; 08
 * §7.2): the photo, the price range and the stock of each row, the sorts of its column headers,
 * the page before as well as the next one, and the counts of its tabs. The list itself (who may
 * read it, `status`, the search) is tests/functional/catalog/products.spec.ts, its order by real
 * change times tests/concurrency/catalog/product_list.spec.ts, and the paging rule over a plain
 * list tests/unit/platform/list_page.spec.ts.
 *
 * - T-CAT-018: the columns, the sorts, the counts and the total; another shop has products that
 *   would match, and none of them ever shows in a row, a count or a total (T-SEC-001).
 */
type Money = { amount_minor: number; currency: string }

type Row = {
  id: string
  title: string
  status: string
  variant_count: number
  price_min: Money | null
  price_max: Money | null
  available: number
  primary_image_keys: Record<string, string> | null
}

type ListBody = {
  data: Row[]
  meta: {
    limit: number
    next_cursor: string | null
    prev_cursor: string | null
    total: number
    total_is_capped: boolean
    status_counts: Record<string, { count: number; is_capped: boolean }>
  }
}

const npr = (amount: number): Money => ({ amount_minor: amount, currency: 'NPR' })

async function list(w: World, query: Record<string, string> = {}): Promise<ListBody> {
  const path = `${productsPath(w.shop.slug)}?${new URLSearchParams(query)}`
  const response = await send(w.owner, 'GET', path)
  if (response.status !== 200) throw new Error(`listShopProducts answered ${response.text}`)
  return response.body as ListBody
}

async function rowsOf(w: World, query: Record<string, string> = {}) {
  const { data } = await list(w, query)
  return data
}

const titlesOf = (body: ListBody) => body.data.map((row) => row.title)

// Each tab's number, as the page prints it.
const countsOf = (body: ListBody) =>
  Object.fromEntries(
    Object.entries(body.meta.status_counts).map(([status, tab]) => [status, tab.count])
  )

// A product with its default variant. Times are the row's own, since no update follows.
async function productOf(
  shopId: string,
  title: string,
  options: { status?: ProductStatus; updatedAt?: DateTime } = {}
) {
  const status = options.status ?? 'draft'
  const now = DateTime.now()
  const product = await ProductFactory.merge({
    shopId,
    title,
    status,
    // What a live product needs, so any status passes the table's own rules (04a §7.6).
    description: 'Woven in Kathmandu.',
    manufacturerName: 'Thulo Pasal Garments',
    warrantyText: 'No warranty',
    careAndPrecautions: 'Hand wash cold.',
    countryOfOrigin: 'NP',
    isImported: false,
    publishedAt: now,
    firstPublishedAt: now,
    submittedAt: now,
    rejectionReason: status === 'rejected' ? 'Photos do not show the product.' : null,
    ...(options.updatedAt ? { updatedAt: options.updatedAt } : {}),
  }).create()
  return product.id
}

// Another active variant of the product, with its stock.
let made = 0
async function variantOf(
  shopId: string,
  productId: string,
  options: {
    priceMinor: number
    onHand?: number
    reserved?: number
    status?: 'active' | 'archived'
  }
) {
  made += 1
  const [variant] = await db
    .table('product_variants')
    .insert({
      shop_id: shopId,
      product_id: productId,
      sku: `PT-${made}`,
      price_minor: options.priceMinor,
      is_default: false,
      option_signature: `apparel_size:s${made}`,
      status: options.status ?? 'active',
    })
    .returning('id')
  await db.table('inventory_items').insert({
    variant_id: variant.id,
    shop_id: shopId,
    on_hand: options.onHand ?? 0,
    reserved: options.reserved ?? 0,
  })
}

const archiveDefault = (productId: string) =>
  db
    .from('product_variants')
    .where({ product_id: productId, is_default: true })
    .update({ status: 'archived' })

async function photoOf(
  w: World,
  productId: string,
  position: number,
  options: { status?: string; width?: number } = {}
) {
  const assetId = await readyAsset(w.shop.shopId, w.shop.ownerId, options.width ?? 320)
  if (options.status) {
    await db
      .from('media_assets')
      .where('id', assetId)
      .update({ status: options.status, derived_keys: null, processed_at: null })
  }
  await db.table('product_media').insert({
    product_id: productId,
    media_asset_id: assetId,
    shop_id: w.shop.shopId,
    position,
  })
}

test.group('T-CAT-018 the columns of the products table', () => {
  test('T-CAT-018 a row has the price range and the units to sell of its active variants', async ({
    assert,
  }) => {
    const w = await world()
    const id = await productOf(w.shop.shopId, 'Linen shirt')
    await archiveDefault(id)
    await variantOf(w.shop.shopId, id, { priceMinor: 129900, onHand: 7, reserved: 2 })
    await variantOf(w.shop.shopId, id, { priceMinor: 99900, onHand: 3, reserved: 3 })
    await variantOf(w.shop.shopId, id, { priceMinor: 139900 })
    // An archived variant neither prices the product nor sells.
    await variantOf(w.shop.shopId, id, { priceMinor: 100, onHand: 50, status: 'archived' })

    const [row] = await rowsOf(w)
    assert.equal(row.variant_count, 3)
    assert.deepEqual(row.price_min, npr(99900))
    assert.deepEqual(row.price_max, npr(139900))
    assert.equal(row.available, 5)
  })

  test('T-CAT-018 a price of zero is answered as zero, which says it is not set yet', async ({
    assert,
  }) => {
    const w = await world()
    const bare = await productOf(w.shop.shopId, 'New draft')
    const half = await productOf(w.shop.shopId, 'Half priced')
    await db.from('product_variants').where('shop_id', w.shop.shopId).update({ price_minor: 0 })
    await variantOf(w.shop.shopId, half, { priceMinor: 99900 })

    const listed = await rowsOf(w)
    const rows = new Map(listed.map((row) => [row.id, row]))
    const pricesOf = (id: string) => {
      const row = rows.get(id)!
      return [row.variant_count, row.price_min, row.price_max]
    }
    assert.deepEqual(pricesOf(bare), [1, npr(0), npr(0)])
    assert.deepEqual(pricesOf(half), [2, npr(0), npr(99900)])
  })

  test('T-CAT-018 a product without an active variant has no price and nothing to sell', async ({
    assert,
  }) => {
    const w = await world()
    const id = await productOf(w.shop.shopId, 'Linen shirt', { status: 'archived' })
    await archiveDefault(id)
    await db.from('inventory_items').where('shop_id', w.shop.shopId).update({ on_hand: 4 })

    const [row] = await rowsOf(w, { status: 'archived' })
    assert.equal(row.variant_count, 0)
    assert.isNull(row.price_min)
    assert.isNull(row.price_max)
    assert.equal(row.available, 0)
  })

  test('T-CAT-018 the photo is the first one that is ready, and null without one', async ({
    assert,
  }) => {
    const w = await world()
    const bare = await productOf(w.shop.shopId, 'Bare tee')
    const shown = await productOf(w.shop.shopId, 'Shown tee')
    await photoOf(w, shown, 3, { width: 640 })
    await photoOf(w, shown, 1, { status: 'processing' })
    await photoOf(w, shown, 2, { width: 320 })

    const listed = await rowsOf(w)
    const rows = new Map(listed.map((row) => [row.id, row]))
    assert.isNull(rows.get(bare)!.primary_image_keys)
    assert.deepEqual(rows.get(shown)!.primary_image_keys, {
      320: 'p/x/abcdef0123456789-320.webp',
    })
  })

  test("T-CAT-018 each row has its own product's numbers", async ({ assert }) => {
    const w = await world()
    for (const [title, priceMinor, onHand, width] of [
      ['Alpha tee', 50000, 4, 320],
      ['Beta tee', 70000, 9, 640],
    ] as const) {
      const id = await productOf(w.shop.shopId, title)
      await archiveDefault(id)
      await variantOf(w.shop.shopId, id, { priceMinor, onHand })
      await photoOf(w, id, 1, { width })
    }
    const rows = await rowsOf(w, { sort: 'title_asc' })
    assert.deepEqual(
      rows.map((row) => [
        row.title,
        row.price_min,
        row.available,
        Object.keys(row.primary_image_keys ?? {}),
      ]),
      [
        ['Alpha tee', npr(50000), 4, ['320']],
        ['Beta tee', npr(70000), 9, ['640']],
      ]
    )
  })
})

test.group('T-CAT-018 the sorts of the products table', () => {
  const day = (date: number) => DateTime.fromISO(`2026-12-0${date}T06:00:00.000Z`)

  test('T-CAT-018 {sort} gives every row once, there and back')
    .with([
      { sort: 'updated_desc', column: 'updated' as const },
      { sort: 'updated_asc', column: 'updated' as const },
      { sort: 'title_asc', column: 'title' as const },
      { sort: 'title_desc', column: 'title' as const },
    ])
    .run(async ({ assert }, row) => {
      const w = await world()
      // Two equal titles and two equal change times, so the ID decides between them.
      const products = {
        a: await productOf(w.shop.shopId, 'Linen shirt', { updatedAt: day(4) }),
        b: await productOf(w.shop.shopId, 'Cotton tee', { updatedAt: day(1) }),
        c: await productOf(w.shop.shopId, 'Linen shirt', { updatedAt: day(2) }),
        d: await productOf(w.shop.shopId, 'Wool shawl', { updatedAt: day(2) }),
      }
      const other = await createOwnerShop()
      await productOf(other.shopId, 'Linen shirt', { updatedAt: day(2) })
      const byId = (x: 'a' | 'c' | 'd', y: 'a' | 'c' | 'd') =>
        products[x] < products[y] ? [x, y] : [y, x]
      const ascending = {
        updated: ['b', ...byId('c', 'd'), 'a'],
        title: ['b', ...byId('a', 'c'), 'd'],
      }[row.column]
      const order = (row.sort.endsWith('_desc') ? [...ascending].reverse() : ascending) as 'a'[]
      const expected = order.map((name) => products[name])
      const idsOf = (body: ListBody) => body.data.map((item) => item.id)

      const query = { sort: row.sort }
      const whole = await list(w, query)
      assert.deepEqual(idsOf(whole), expected)
      assert.isNull(whole.meta.next_cursor)
      assert.isNull(whole.meta.prev_cursor)

      // One at a time to the end, then back to the start.
      let page = await list(w, { ...query, limit: '1' })
      assert.isNull(page.meta.prev_cursor)
      const there = idsOf(page)
      while (page.meta.next_cursor !== null) {
        page = await list(w, { ...query, limit: '1', cursor: page.meta.next_cursor })
        there.push(...idsOf(page))
        assert.isAtMost(there.length, 4)
      }
      assert.deepEqual(there, expected)
      const back = idsOf(page)
      while (page.meta.prev_cursor !== null) {
        page = await list(w, { ...query, limit: '1', cursor: page.meta.prev_cursor })
        back.unshift(...idsOf(page))
        assert.isAtMost(back.length, 4)
      }
      assert.deepEqual(back, expected)
    })

  test('T-CAT-018 the list starts with the latest change when no sort is sent', async ({
    assert,
  }) => {
    const w = await world()
    await productOf(w.shop.shopId, 'Alpha tee', { updatedAt: day(1) })
    await productOf(w.shop.shopId, 'Beta tee', { updatedAt: day(2) })
    assert.deepEqual(titlesOf(await list(w)), ['Beta tee', 'Alpha tee'])
  })

  test('T-CAT-018 titles sort as a reader does, in any case and script', async ({ assert }) => {
    const w = await world()
    for (const title of ['banana tee', 'Cotton tee', 'apple tee', 'ढाका टोपी', 'Ärmel shirt']) {
      await productOf(w.shop.shopId, title)
    }
    const sorted = titlesOf(await list(w, { sort: 'title_asc' }))
    assert.deepEqual(sorted.slice(0, 4), ['apple tee', 'Ärmel shirt', 'banana tee', 'Cotton tee'])
    assert.include(sorted, 'ढाका टोपी')
  })

  test('T-CAT-018 the longest titles still page: {label}')
    .with([
      { label: 'letters outside the basic plane', letter: '👕' },
      { label: 'a quote and a backslash', letter: '"\\' },
    ])
    .run(async ({ assert }, { letter }) => {
      const w = await world()
      const long = letter.repeat(120).slice(0, letter === '👕' ? 238 : 118)
      await productOf(w.shop.shopId, `${long}a`)
      await productOf(w.shop.shopId, `${long}b`)
      const first = await list(w, { sort: 'title_asc', limit: '1' })
      const cursor = String(first.meta.next_cursor)
      const second = await list(w, { sort: 'title_asc', limit: '1', cursor })
      assert.deepEqual(
        [...titlesOf(first), ...titlesOf(second)].map((title) => title.at(-1)),
        ['a', 'b']
      )
    })

  test('T-CAT-018 a sort the table does not have is 400: {sort}')
    .with([{ sort: 'price_asc' }, { sort: 'available_desc' }, { sort: 'title' }])
    .run(async ({ assert }, { sort }) => {
      const w = await world()
      const response = await send(w.owner, 'GET', `${productsPath(w.shop.slug)}?sort=${sort}`)
      assert.equal(response.status, 400, response.text)
      assert.equal(response.body.errors[0].field, 'sort')
    })

  test('T-CAT-018 a cursor belongs to its sort', async ({ assert }) => {
    const w = await world()
    for (const title of ['Alpha tee', 'Beta tee']) await productOf(w.shop.shopId, title)
    const page = await list(w, { sort: 'title_asc', limit: '1' })
    const query = new URLSearchParams({ limit: '1', cursor: String(page.meta.next_cursor) })
    const response = await send(w.owner, 'GET', `${productsPath(w.shop.slug)}?${query}`)
    assert.equal(response.status, 400, response.text)
    assert.equal(response.body.errors[0].field, 'cursor')
  })
})

test.group('T-CAT-018 the counts of the products table', () => {
  test("T-CAT-018 every tab counts the shop's own products, whatever tab and page is open [T-SEC-001]", async ({
    assert,
  }) => {
    const w = await world()
    const other = await createOwnerShop()
    const statuses: [ProductStatus, number][] = [
      ['draft', 3],
      ['pending_review', 1],
      ['published', 2],
      ['unpublished', 1],
      ['rejected', 1],
      ['archived', 2],
      ['blocked', 1],
    ]
    for (const [status, count] of statuses) {
      for (let i = 0; i < count; i += 1) {
        await productOf(w.shop.shopId, `Tee ${i}`, { status })
        await productOf(other.shopId, `Tee ${i}`, { status })
      }
    }
    // "All" is the list's own default, which leaves the archived products out.
    const counts = { all: 9, ...Object.fromEntries(statuses) }
    const all = await list(w, { limit: '1' })
    assert.deepEqual(countsOf(all), counts)
    assert.equal(all.meta.total, 9)
    assert.isFalse(all.meta.total_is_capped)
    for (const [status, count] of statuses) {
      const tab = await list(w, { status, limit: '100' })
      assert.deepEqual(countsOf(tab), counts, status)
      assert.equal(tab.meta.total, count, status)
      assert.lengthOf(tab.data, count, status)
    }
    const later = await list(w, { limit: '1', cursor: String(all.meta.next_cursor) })
    assert.deepEqual(countsOf(later), counts)
    assert.equal(later.meta.total, 9)
  })

  test('T-CAT-018 the counts follow the search, by title and by SKU', async ({ assert }) => {
    const w = await world()
    const other = await createOwnerShop()
    await productOf(other.shopId, 'Linen shirt')
    await productOf(w.shop.shopId, 'Linen shirt')
    await productOf(w.shop.shopId, 'Linen scarf', { status: 'archived' })
    const shawl = await productOf(w.shop.shopId, 'Wool shawl', { status: 'published' })
    await db.from('product_variants').where('product_id', shawl).update({ sku: 'LIN-7' })

    const linen = await list(w, { q: 'linen' })
    assert.include(countsOf(linen), { all: 1, draft: 1, archived: 1, published: 0 })
    assert.equal(linen.meta.total, 1)
    const lin = await list(w, { q: 'lin' })
    assert.include(countsOf(lin), { all: 2, draft: 1, archived: 1, published: 1 })
    assert.sameMembers(titlesOf(lin), ['Linen shirt', 'Wool shawl'])
    const none = await list(w, { q: '100%' })
    assert.equal(none.meta.total, 0)
    assert.isEmpty(none.data)
  })

  test('T-CAT-018 a count stops at its limit and says so', async ({ assert }) => {
    const w = await world()
    for (let i = 0; i < 3; i += 1) await productOf(w.shop.shopId, `Tee ${i}`)
    for (let i = 0; i < 2; i += 1) {
      await productOf(w.shop.shopId, `Shirt ${i}`, { status: 'published' })
    }
    const read = (upTo: number) => shopProductCounts({ shopId: w.shop.shopId }, { upTo })
    const exact = await read(5)
    assert.deepEqual(exact.all, { count: 5, isCapped: false })
    // Two statuses under the limit whose sum is over it.
    const sum = await read(4)
    assert.deepEqual(sum.draft, { count: 3, isCapped: false })
    assert.deepEqual(sum.published, { count: 2, isCapped: false })
    assert.deepEqual(sum.all, { count: 4, isCapped: true })
    const capped = await read(2)
    assert.deepEqual(capped.draft, { count: 2, isCapped: true })
    assert.deepEqual(capped.published, { count: 2, isCapped: false })
    assert.deepEqual(capped.archived, { count: 0, isCapped: false })
  })

  test('T-CAT-018 a suspended shop still reads its table', async ({ assert }) => {
    const w = await world()
    await productOf(w.shop.shopId, 'Linen shirt')
    await setShopStatus(w.shop.shopId, 'suspended')
    const body = await list(w)
    assert.equal(body.meta.total, 1)
  })
})
