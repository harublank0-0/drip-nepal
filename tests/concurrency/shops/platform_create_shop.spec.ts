import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { UserFactory } from '#database/factories/user_factory'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import BootstrapOwnerShop, { OwnerAtShopLimit } from '#modules/shops/actions/bootstrap_owner_shop'
import { ownerShopInput } from '#tests/support/shops'
import PlatformCreateShop, {
  GRIEVANCE_NAME_PROMPT,
  GRIEVANCE_PHONE_PROMPT,
} from '../../../commands/platform_create_shop.js'

/*
 * T-SHOP-007, the concurrent case (docs/09 §9.8 "Concurrency"): two runs
 * for an owner one shop below `max_shops_per_owner` (3 [A-21]), started at
 * the same moment with different slugs, leave exactly the limit; one run
 * commits and the other exits 1 having written nothing. The advisory lock
 * and the owner's row lock serialise them, so the second counts the first's
 * shop. Two command runs may not overlap inside the action (the second can
 * be refused by the early check), so a second case starts the action itself
 * twice at once, for several owners.
 *
 * The runs commit for real, so the test deletes what they wrote, as the
 * migrator, with the retention exemption for the append-only agreement and
 * audit rows (docs/10 §3.3).
 */

let owners: string[] = []

async function cleanUp() {
  if (owners.length === 0) return
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.rawQuery(`SET LOCAL dripnepal.retention_purge = 'on'`)
    const shops = await trx.from('shops').whereIn('owner_user_id', owners).select('id')
    const ids = shops.map((shop) => shop.id as string)
    if (ids.length > 0) {
      await trx.from('audit_logs').whereIn('shop_id', ids).delete()
      await trx.from('shop_agreements').whereIn('shop_id', ids).delete()
      await trx.from('shops').whereIn('id', ids).delete()
    }
    await trx.from('users').whereIn('id', owners).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  owners = []
}

// A new owner one shop below the limit.
async function ownerWithTwoShops() {
  const user = await UserFactory.create()
  owners.push(user.id)
  for (let n = 0; n < 2; n++) {
    await new BootstrapOwnerShop().execute(ownerShopInput(user.email))
  }
  return user
}

test.group('T-SHOP-007 platform:create-shop under concurrency', (group) => {
  group.each.teardown(cleanUp)

  test('T-SHOP-007 two runs at one below the limit leave exactly the limit', async ({ assert }) => {
    const user = await ownerWithTwoShops()
    const stamp = Date.now().toString(36)

    const ace = await app.container.make('ace')
    ace.ui.switchMode('raw')
    const runs = await Promise.all(
      ['one', 'two'].map((suffix) =>
        ace.create(PlatformCreateShop, [
          `--owner=${user.email}`,
          `--slug=race-${suffix}-${stamp}`,
          '--name=Race Shop',
          `--contact-email=race-${suffix}-${stamp}@example.com`,
          '--contact-phone=9800000001',
          '--business-type=individual',
          '--return-policy=Returns within 7 days.',
        ])
      )
    )
    for (const run of runs) {
      run.interactiveTerminal = false
      run.prompt.trap(GRIEVANCE_NAME_PROMPT).replyWith('Synthetic Grievance Officer')
      run.prompt.trap(GRIEVANCE_PHONE_PROMPT).replyWith('9800000042')
    }
    await Promise.all(runs.map((run) => run.exec()))

    assert.sameMembers(
      runs.map((run) => run.exitCode ?? 0),
      [0, 1]
    )
    const shops = await db.from('shops').where('owner_user_id', user.id).select('id')
    assert.lengthOf(shops, 3)
    // The run that lost wrote nothing: one agreement row and one audit row per shop.
    const ids = shops.map((shop) => shop.id as string)
    const agreements = await db.from('shop_agreements').whereIn('shop_id', ids).select('id')
    assert.lengthOf(agreements, 3)
    const audits = await db
      .from('audit_logs')
      .where('action', 'shop.bootstrap')
      .whereIn('shop_id', ids)
      .select('id')
    assert.lengthOf(audits, 3)
  }).timeout(30_000)

  test('T-SHOP-007 the action run twice at once holds the limit on its own', async ({ assert }) => {
    for (let round = 0; round < 5; round++) {
      const user = await ownerWithTwoShops()
      const action = new BootstrapOwnerShop()
      const results = await Promise.allSettled(
        [1, 2].map(() => action.execute(ownerShopInput(user.email)))
      )
      const refusals = results.filter((result) => result.status === 'rejected')
      assert.lengthOf(refusals, 1)
      assert.instanceOf(refusals[0].reason, OwnerAtShopLimit)
      assert.lengthOf(await db.from('shops').where('owner_user_id', user.id).select('id'), 3)
    }
  }).timeout(30_000)
})
