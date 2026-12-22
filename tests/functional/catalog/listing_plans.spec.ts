import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { listingPage, newestListings } from '#modules/catalog/queries'
import type { ListingFilters } from '#modules/catalog/domain/listing_query'
import { activeShop, listed, valueId } from '#tests/support/listings'

/*
 * T-PERF-002, its newest-first part (docs/04a §7.12): the listings that no category or shop narrows
 * are read from `product_listings_newest_idx` in their order, with no sort of every listing. The
 * statements are the ones the app sends, taken from the connection. The test database is almost
 * empty, where reading the whole table is always the cheapest, so the plan is asked for without
 * that choice: an index that does not give the order would still need a `Sort`.
 */

// `Sort`, and the `Incremental Sort` of an index that gives only the start of the order.
const ANY_SORT = /"Node Type":"[^"]*Sort"/

type Sent = { sql: string; bindings: unknown[] }

async function statementsOf(run: () => Promise<unknown>): Promise<Sent[]> {
  const knex = db.manager.get(db.primaryConnectionName)!.connection!.client!
  const sent: Sent[] = []
  const listen = ({ sql, bindings }: Sent) => sent.push({ sql, bindings })
  knex.on('query', listen)
  try {
    await run()
  } finally {
    knex.removeListener('query', listen)
  }
  return sent.filter(({ sql }) => /from "product_listings".* order by /i.test(sql))
}

async function planOf({ sql, bindings }: Sent): Promise<string> {
  // The bindings come back numbered, as PostgreSQL gets them.
  const asked = sql.replaceAll(/\$\d+/g, '?')
  const { rows } = await db.rawQuery(`EXPLAIN (FORMAT JSON) ${asked}`, bindings as string[])
  return JSON.stringify(rows[0]['QUERY PLAN'])
}

const FILTERS: ListingFilters = {
  categorySlug: null,
  valueFilters: [],
  brandSlugs: [],
  shopSlug: null,
  priceMinMinor: null,
  priceMaxMinor: null,
  inStock: false,
  q: null,
  sort: 'newest',
  page: 1,
  perPage: 24,
}

test.group('T-PERF-002 the plans of the newest-first listings', (group) => {
  group.each.setup(async () => {
    await db.rawQuery('SET LOCAL enable_seqscan = off')
  })

  test('the new arrivals of the home page', async ({ assert }) => {
    const sent = await statementsOf(() => newestListings(24))
    assert.lengthOf(sent, 1)
    const plan = await planOf(sent[0])
    assert.include(plan, 'product_listings_newest_idx')
    assert.notMatch(plan, ANY_SORT)
  })

  test('the pages of an audience, with its filters and a later page', async ({ assert }) => {
    // The count of nothing would end the read before the page itself.
    const menId = await valueId('audience', 'men')
    await listed(await activeShop(), { title: 'Plan tee', audience: [menId] })
    const men = { column: 'audience_value_ids' as const, ids: [menId] }
    const black = { column: 'color_value_ids' as const, ids: [await valueId('color', 'black')] }
    for (const asked of [
      { valueFilters: [men] },
      { valueFilters: [men], page: 3 },
      { valueFilters: [men], priceMinMinor: 1, priceMaxMinor: 90_000_000, inStock: false },
    ]) {
      const sent = await statementsOf(() => listingPage({ ...FILTERS, ...asked }))
      assert.lengthOf(sent, 1, JSON.stringify(asked))
      const plan = await planOf(sent[0])
      assert.include(plan, 'product_listings_newest_idx')
      assert.notMatch(plan, ANY_SORT)
    }
    // Nothing is black, so only the count is read.
    assert.lengthOf(
      await statementsOf(() => listingPage({ ...FILTERS, valueFilters: [men, black] })),
      0
    )
  })
})
