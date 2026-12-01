import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { refreshListing, refreshProductListing } from '#modules/catalog/jobs/refresh_listing'
import type { Browser } from '#tests/support/browser'
import { create, draftBody, productPath } from '#tests/support/catalog'
import { commitWhileWaiting, purgeOwnerShop } from '#tests/support/concurrency'
import { send, signIn } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'
import { createOwnerShop, setShopStatus, type OwnerShop } from '#tests/support/shops'

/*
 * T-CAT-108, the per-product advisory lock of `catalog.refresh_listing`
 * (docs/03 §9, docs/05 §4.7; R1-S part 2e-i), with real commits (docs/10
 * §3.1). The lock keeps two refreshes of one product in order: each run reads
 * the source tables after the earlier run commits, so a slow run cannot write
 * a stale row after a fresher run. A transaction refreshes the listed product
 * while its shop is still active, then the shop is suspended and committed on
 * its own; a second refresh waits on the lock, and once the stale row commits
 * it sees the suspended shop, answers `not_visible` and removes that row. With
 * the lock removed the waiting refresh would block on the row instead, not on
 * `pg_advisory_xact_lock`, so the wait never sees it and the test fails.
 */

const KEYS = { 320: 'p/x/abcdef0123456789-320.webp', 640: 'p/x/abcdef0123456789-640.webp' }

type World = { shop: OwnerShop; owner: Browser }

let made: OwnerShop | null = null

async function cleanUp() {
  if (!made) return
  const shop = made
  made = null
  await purgeOwnerShop(shop)
}

async function valueId(attribute: string, code: string) {
  const row = await db
    .from('attribute_values as v')
    .join('attributes as a', 'a.id', 'v.attribute_id')
    .where({ 'a.code': attribute, 'v.code': code })
    .select('v.id')
    .firstOrFail()
  return row.id as string
}

async function readyAsset(shopId: string, ownerId: string, keys: object = KEYS) {
  const [row] = await db
    .table('media_assets')
    .insert({
      shop_id: shopId,
      kind: 'product_image',
      status: 'ready',
      original_key: `originals/${shopId}/${randomUUID()}/v1`,
      mime: 'image/jpeg',
      bytes: 2048,
      upload_etag: '"e"',
      upload_bytes: 2048,
      sha256: Buffer.alloc(32),
      processed_at: db.raw('now()'),
      derived_keys: JSON.stringify(keys),
      width: 800,
      height: 800,
      uploaded_by: ownerId,
    })
    .returning('id')
  return row.id as string
}

type Listed = { productId: string }

/*
 * A published product: black M (3 to sell), black L (2 on hand, both
 * reserved), white M (none on hand), one image linked to black, no alt text.
 */
async function publishedProduct(w: World): Promise<Listed> {
  // SKUs are unique within a shop, and a test may publish two products in one shop.
  const suffix = randomUUID().slice(0, 6).toUpperCase()
  const created = await create(w, await draftBody())
  const productId = created.body.data.id as string
  const variants = await send(
    w.owner,
    'PUT',
    `${productPath(w.shop.slug, productId)}/variants`,
    {
      option_axes: ['color', 'apparel_size'],
      variants: [
        {
          option_value_codes: { color: 'black', apparel_size: 'm' },
          sku: `TEE-BLK-M-${suffix}`,
          price_minor: 129900,
          compare_at_price_minor: 159900,
        },
        {
          option_value_codes: { color: 'black', apparel_size: 'l' },
          sku: `TEE-BLK-L-${suffix}`,
          price_minor: 139900,
          compare_at_price_minor: 199900,
        },
        {
          option_value_codes: { color: 'white', apparel_size: 'm' },
          sku: `TEE-WHT-M-${suffix}`,
          price_minor: 149900,
        },
      ],
    },
    { 'If-Match': '"1"' }
  )
  if (variants.status !== 200) throw new Error(`variants: ${variants.text}`)
  const bySku: Record<string, string> = {}
  for (const variant of variants.body.data.variants as { id: string; sku: string }[]) {
    bySku[variant.sku.replace(`-${suffix}`, '')] = variant.id
  }
  await db.from('inventory_items').where('variant_id', bySku['TEE-BLK-M']).update({ on_hand: 3 })
  await db
    .from('inventory_items')
    .where('variant_id', bySku['TEE-BLK-L'])
    .update({ on_hand: 2, reserved: 2 })
  const image = await readyAsset(w.shop.shopId, w.shop.ownerId)
  const media = await send(
    w.owner,
    'PUT',
    `${productPath(w.shop.slug, productId)}/media`,
    {
      items: [
        {
          media_asset_id: image,
          position: 1,
          alt_text: null,
          color_value_id: await valueId('color', 'black'),
        },
      ],
    },
    { 'If-Match': '"2"' }
  )
  if (media.status !== 200) throw new Error(`media: ${media.text}`)
  await db
    .from('products')
    .where('id', productId)
    .update({
      status: 'published',
      warranty_text: 'No warranty',
      published_at: db.raw("now() - interval '1 hour'"),
      first_published_at: db.raw("now() - interval '1 hour'"),
    })
  return { productId }
}

const listing = (productId: string) =>
  db.from('product_listings').where('product_id', productId).first()

test.group("T-CAT-108 the listing refresh holds its product's lock", (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(cleanUp)

  test('T-CAT-108 a refresh waits for another refresh of the product, then removes the row the stale one wrote', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    made = shop
    const w: World = { shop, owner: await signIn(shop.ownerId) }
    const { productId } = await publishedProduct(w)
    assert.deepEqual(await refreshListing({ product_id: productId }), { outcome: 'listed' })

    const stale = await db.transaction()
    const result = await commitWhileWaiting(stale, {
      write: async (trx) => {
        // The shop is still active: the stale refresh rewrites the row and holds it uncommitted.
        await refreshProductListing(trx, productId)
        // The suspension commits on its own, before the stale row does.
        await setShopStatus(shop.shopId, 'suspended', 'fulfill_existing')
      },
      // The job handler opens its own transaction, which must wait on the advisory lock.
      request: () => refreshListing({ product_id: productId }),
      relation: 'pg_advisory_xact_lock',
    })
    assert.deepEqual(result, { outcome: 'not_visible' })
    assert.notExists(await listing(productId))
  }).timeout(30_000)
})
