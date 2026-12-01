import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { refreshListing, refreshProductListing } from '#modules/catalog/jobs/refresh_listing'
import type { World } from '#tests/support/catalog'
import { commitWhileWaiting, purgeOwnerShop } from '#tests/support/concurrency'
import { signIn } from '#tests/support/courier_http'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { useJobBoss } from '#tests/support/jobs'
import { createOwnerShop, setShopStatus, type OwnerShop } from '#tests/support/shops'
import { publishedPlain } from '#tests/support/storefront_products'

/*
 * T-CAT-108, the per-product advisory lock of `catalog.refresh_listing`
 * (docs/03 §9, docs/05 §4.7; R1-S part 2e-i), with real commits (docs/10
 * §3.1). The lock keeps two refreshes of one product in order, so each run
 * reads the source tables after the earlier run commits and a slow run cannot
 * write a stale row over a fresher one. A transaction refreshes the listed
 * product while its shop is still active, then the shop is suspended and
 * committed on its own; a second refresh runs the job handler and waits on
 * the lock, and once the stale row commits it reads the suspended shop, so it
 * answers `not_visible` and removes that row.
 *
 * The outcome alone would hold without the lock, because the suspension is
 * committed before the handler reads; what proves the lock is that the handler
 * waits in a statement on `pg_advisory_xact_lock` (`commitWhileWaiting`), not
 * on the row. With the lock removed the handler would block on the row instead
 * and the wait would never see the lock, so the test fails.
 */

let made: OwnerShop | null = null

async function cleanUp() {
  if (!made) return
  const shop = made
  made = null
  // `publishedPlain` sets the shop's delivery zones and rates, which `purgeOwnerShop` leaves.
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('shop_delivery_coverage').where('shop_id', shop.shopId).delete()
    await trx.from('shop_shipping_rates').where('shop_id', shop.shopId).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(shop)
}

const listing = (productId: string) =>
  db.from('product_listings').where('product_id', productId).first()

test.group("T-CAT-108 the listing refresh holds its product's lock", (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(cleanUp)

  test("T-CAT-108 a refresh waits on the product's lock while another holds it, then reads what was committed", async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    made = shop
    const w: World = { shop, owner: await signIn(shop.ownerId) }
    const { productId } = await publishedPlain(w)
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
