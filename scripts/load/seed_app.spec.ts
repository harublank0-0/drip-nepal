import { test } from '@japa/runner'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import hash from '@adonisjs/core/services/hash'
import db from '@adonisjs/lucid/services/db'
import { productPath as pagePath } from '#modules/catalog/domain/identifiers'
import { rebuildListings } from '#modules/catalog/jobs/rebuild_listings'
import { currentLegalVersions } from '#modules/platform/legal_documents'
import type { World } from '#tests/support/catalog'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { useJobBoss } from '#tests/support/jobs'
import { makeCompletedOrder, makeProduct, makeShop, SHAPES } from './seed_shops.js'

/*
 * The data of the load test (T-PERF-001; docs/11 §13.1 for the volumes), run by
 * scripts/load/seed.ts on a database it has just rebuilt:
 *
 * 1. the app makes, over its API, five shops with eight products each and one popular product of
 *    which one variant has exactly 60 units; SQL copies the products' rows (sql/clone_products.sql)
 *    up to 5,000 products with 30,000 variants, and the app writes the listings;
 * 2. the app takes one order per shop to `completed`, and SQL copies their rows
 *    (sql/clone_orders.sql) up to 20,000 past orders, with every constraint and trigger on;
 * 3. a copied product or order with another number of rows than its original fails the seed
 *    (sql/check_*.sql), and so does a broken rule of sql/invariants.sql;
 * 4. SQL adds the accounts and the chats, which are plain rows (sql/accounts.sql, sql/chats.sql).
 *
 * It writes `$LOAD_DIR/seed.json`, what the load needs to know: addresses of pages, IDs, and the
 * emails of the synthetic accounts, never a password or a token.
 */

type Plan = {
  slug: string
  name: string
  products: number
  orders: number
  chats: number
  members: number
  // The chats the load writes in: how many are of accounts and how many of guests.
  live: { accounts: number; guests: number }
}

const SMALL = {
  products: 250,
  orders: 2_000,
  chats: 5_000,
  members: 2,
  live: { accounts: 6, guests: 4 },
}

// One shop has most of everything, as the owner's own shop will.
const PLANS: readonly Plan[] = [
  {
    slug: 'load-main',
    name: 'Load Main',
    products: 4_000,
    orders: 12_000,
    chats: 20_000,
    members: 12,
    live: { accounts: 36, guests: 24 },
  },
  ...['patan', 'thamel', 'pokhara', 'dharan'].map((place) => ({
    ...SMALL,
    slug: `load-${place}`,
    name: `Load ${place.charAt(0).toUpperCase()}${place.slice(1)}`,
  })),
]

const CUSTOMERS = 280
const POPULAR_STOCK = 60
const USUAL_STOCK = 1_000
const HOT_PRODUCTS = 50

const LOAD_DIR = process.env.LOAD_DIR
const PASSWORD = process.env.LOAD_ACCOUNT_PASSWORD

const started = Date.now()
async function timed<T>(what: string, run: () => Promise<T>): Promise<T> {
  const from = Date.now()
  const result = await run()
  const seconds = (milliseconds: number) => Math.round(milliseconds / 100) / 10
  console.log(`seed: ${what}: ${seconds(Date.now() - from)} s (${seconds(Date.now() - started)} s)`)
  return result
}

// A file of sql/, as the migrator, who owns the tables. Several statements run as one transaction.
async function sql(file: string) {
  const text = await readFile(new URL(`./sql/${file}`, import.meta.url), 'utf8')
  return db.connection(MIGRATOR_CONNECTION).rawQuery(text)
}

const loadSeed = (table: string) =>
  db.connection(MIGRATOR_CONNECTION).insertQuery().withSchema('load_seed').table(table)

async function checkInvariants() {
  const { rows } = await sql('invariants.sql')
  const broken = (rows as { rule: string; broken: number }[]).filter((row) => row.broken > 0)
  if (broken.length > 0) {
    throw new Error(
      `T-PERF-001 seed: ${broken.map((row) => `${row.broken} rows break "${row.rule}"`).join('; ')}`
    )
  }
}

// The page and one variant with stock of `count` products of a shop, without the popular one.
async function hotProducts(shopId: string, popularId: string, count: number) {
  const { rows } = await db.rawQuery(
    `SELECT p.slug, p.public_id,
            (SELECT v.id FROM product_variants v
              WHERE v.product_id = p.id AND v.status = 'active' ORDER BY v.id LIMIT 1) AS variant_id
       FROM products p
      WHERE p.shop_id = ? AND p.id <> ? AND p.status = 'published'
      ORDER BY p.public_id LIMIT ?`,
    [shopId, popularId, count]
  )
  return (rows as { slug: string; public_id: string; variant_id: string }[]).map((row) => ({
    path: pagePath(row.slug, row.public_id),
    variant_id: row.variant_id,
  }))
}

// The accounts from number `first` on, each with its chat with the shop.
async function liveAccounts(shopId: string, first: number, count: number) {
  const emails = Array.from({ length: count }, (_, at) => `load-customer-${first + at}@example.com`)
  const rows = await db
    .from('conversations as c')
    .join('users as u', 'u.id', 'c.customer_user_id')
    .where('c.shop_id', shopId)
    .whereIn('u.email', emails)
    .orderBy('u.email')
    .select('u.email', 'c.id as conversation_id')
  if (rows.length !== count) throw new Error('T-PERF-001 seed: an account has no chat to write in')
  return rows as { email: string; conversation_id: string }[]
}

test('T-PERF-001 the data of the load test: catalogue, past orders, accounts and chats', async ({
  assert,
}) => {
  if (!LOAD_DIR || !PASSWORD) throw new Error('T-PERF-001 seed: set LOAD_DIR and the password')
  // The seller API sends its jobs in the same transaction (ADR-0010); nothing works them here.
  await useJobBoss()
  await sql('helpers.sql')

  const worlds: { plan: Plan; world: World; firstVariant: string }[] = []
  let popular = { id: '', variantIds: [''] }
  await timed('shops and products of the app', async () => {
    for (const [index, plan] of PLANS.entries()) {
      const world = await makeShop(plan.slug, plan.name)
      const { shopId, ownerId } = world.shop
      await loadSeed('shops').insert({
        slug: plan.slug,
        shop_id: shopId,
        owner_id: ownerId,
        products: plan.products,
        orders: plan.orders,
        chats: plan.chats,
        members: plan.members,
      })
      let firstVariant = ''
      for (const [at, shape] of SHAPES.entries()) {
        const made = await makeProduct(world, shape, at, () => USUAL_STOCK)
        firstVariant ||= made.variantIds[0]
        await loadSeed('roots').insert({
          kind: 'product',
          shop_id: shopId,
          root_id: made.id,
          place: at + 1,
        })
      }
      if (index === 0) {
        const shape = { ...SHAPES[0], title: 'Limited festival tee' }
        popular = await makeProduct(world, shape, SHAPES.length, (at) =>
          at === 0 ? POPULAR_STOCK : USUAL_STOCK
        )
        await loadSeed('roots').insert({
          kind: 'popular',
          shop_id: shopId,
          root_id: popular.id,
          place: 1,
        })
      }
      worlds.push({ plan, world, firstVariant })
    }
  })

  await timed('5,000 products', () => sql('clone_products.sql'))
  await timed('listings, written by the app', () => rebuildListings(null))
  await timed('check of the products', () => sql('check_products.sql'))
  // After the products are copied, so no copy has the cart or the stock movements of an order.
  await timed('one completed order per shop, by the app', async () => {
    for (const [index, { world, firstVariant }] of worlds.entries()) {
      const orderId = await makeCompletedOrder(world, firstVariant, `980000000${index}`)
      await loadSeed('roots').insert({
        kind: 'order',
        shop_id: world.shop.shopId,
        root_id: orderId,
        place: 1,
      })
    }
  })
  await timed('20,000 past orders', () => sql('clone_orders.sql'))
  await timed('check of the orders', () => sql('check_orders.sql'))

  await loadSeed('params').insert({
    password_hash: await hash.make(PASSWORD),
    notice_version: currentLegalVersions().privacy,
    customers: CUSTOMERS,
  })
  await timed('300 accounts', () => sql('accounts.sql'))
  await timed('40,000 chats', () => sql('chats.sql'))
  await timed('switches, and no traces of the seed', () => sql('finish.sql'))
  await timed('vacuum and analyze', () =>
    db.connection(MIGRATOR_CONNECTION).rawQuery('VACUUM (ANALYZE)')
  )
  await timed('check of the rules', () => checkInvariants())

  const count = async (table: string, where: Record<string, unknown> = {}) => {
    const row = await db.from(table).where(where).count('* as n').first()
    return Number(row.n)
  }
  assert.equal(await count('products', { status: 'published' }), 5_000)
  assert.equal(await count('product_variants', { status: 'active' }), 30_000)
  assert.equal(await count('product_listings'), 5_000)
  assert.equal(await count('orders', { status: 'completed' }), 20_000)
  assert.equal(await count('conversations'), 40_000)
  assert.equal(await count('conversation_messages'), 240_000)

  const main = worlds[0].world.shop
  const row = await db.from('products').where('id', popular.id).firstOrFail()
  const stock = await db
    .from('inventory_items')
    .where('variant_id', popular.variantIds[0])
    .firstOrFail()
  assert.deepEqual([stock.on_hand, stock.reserved], [POPULAR_STOCK, 0])

  const shops = []
  let nextAccount = 1
  for (const { plan, world } of worlds) {
    const { shopId } = world.shop
    const product = await db
      .from('products')
      .where({ shop_id: shopId, status: 'published' })
      .orderBy('id')
      .firstOrFail()
    const members = await db
      .from('shop_memberships as m')
      .join('users as u', 'u.id', 'm.user_id')
      .where('m.shop_id', shopId)
      .orderBy('u.email')
      .select('u.email')
    shops.push({
      slug: plan.slug,
      id: shopId,
      product_public_id: product.public_id as string,
      guests: plan.live.guests,
      accounts: await liveAccounts(shopId, nextAccount, plan.live.accounts),
      members: members.map((member) => member.email as string),
    })
    nextAccount += plan.live.accounts
  }
  const pages = await db.from('products').where('status', 'published').select('slug', 'public_id')
  const seed = {
    popular: {
      path: pagePath(row.slug as string, row.public_id as string),
      variant_id: popular.variantIds[0],
      stock: POPULAR_STOCK,
    },
    hot: await hotProducts(main.shopId, popular.id, HOT_PRODUCTS - 1),
    pages: pages.map((page) => pagePath(page.slug as string, page.public_id as string)),
    shops,
  }
  await writeFile(join(LOAD_DIR, 'seed.json'), JSON.stringify(seed))
}).timeout(600_000)
