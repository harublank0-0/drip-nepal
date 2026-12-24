import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { insertUser, refused, shopValues } from '#tests/support/schema_rows'

/*
 * The storefront columns of `shops` (docs/04a §6.1; 01 FR-SHOP-016).
 *
 * T-SHOP-126: a new row is a draft outside the marketplace; a storefront cannot be
 * published for a shop nobody approved; the migration publishes and lists every shop
 * that was approved, whatever its status now, and leaves an application a draft; the
 * files run down and up again.
 */
const ALTER = '1798099700000_alter_shops_storefront'
const VALIDATE = '1798099700500_validate_shops_storefront_published_check'

// Runs one file's `up()` or `down()` on `client`, as the migration runner does.
async function run(client: TransactionClientContract, file: string, direction: 'up' | 'down') {
  const { default: Schema } = await import(`#database/migrations/${file}`)
  const migration = new Schema(client, file, false)
  await (direction === 'up' ? migration.execUp() : migration.execDown())
}

async function userOn(client: TransactionClientContract, name: string) {
  const [row] = await client
    .table('users')
    .insert({
      email: `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`,
      full_name: 'Sita Shrestha',
      password_hash: 'x',
    })
    .returning('id')
  return row.id as string
}

test.group('T-SHOP-126 the storefront columns of shops', () => {
  test('T-SHOP-126 a new row is a draft outside the marketplace, and only an approved shop is published', async ({
    assert,
  }) => {
    const values = shopValues(await insertUser())
    const [row] = await db
      .table('shops')
      .insert(values)
      .returning(['id', 'storefront_published_at', 'marketplace_listed'])
    assert.isNull(row.storefront_published_at)
    assert.isFalse(row.marketplace_listed)
    await refused(
      assert,
      (trx) =>
        trx.from('shops').where('id', row.id).update({ storefront_published_at: new Date() }),
      { code: '23514', constraint: 'shops_storefront_published_check' },
      'a published storefront of an application'
    )
    // The switch is only a choice, so it needs no approval.
    await db.from('shops').where('id', row.id).update({ marketplace_listed: true })
  })

  test('T-SHOP-126 the migration publishes and lists the approved shops only, and runs down and up [AC-FR-SHOP-016-6]', async ({
    assert,
  }) => {
    // As the migrator, in a transaction that is rolled back whatever happens.
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      await run(migrator, VALIDATE, 'down')
      await run(migrator, ALTER, 'down')
      const columns = async () => {
        const found = await migrator.rawQuery(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'shops'
              AND column_name IN ('storefront_published_at', 'marketplace_listed')`
        )
        return found.rows.length as number
      }
      assert.equal(await columns(), 0)

      const approver = await userOn(migrator, 'approver')
      const approvedAt = '2026-11-20T04:15:00.000Z'
      const insert = async (values: Record<string, unknown>) => {
        const owner = await userOn(migrator, 'owner')
        const [shop] = await migrator
          .table('shops')
          .insert({ ...shopValues(owner), ...values })
          .returning('id')
        return shop.id as string
      }
      const application = await insert({})
      const closed = await insert({
        status: 'closed',
        closed_at: '2026-12-01T00:00:00Z',
        approved_at: approvedAt,
        approved_by: approver,
      })

      await run(migrator, ALTER, 'up')
      await run(migrator, VALIDATE, 'up')
      assert.equal(await columns(), 2)
      const state = (id: string) =>
        migrator
          .from('shops')
          .where('id', id)
          .select('storefront_published_at', 'marketplace_listed', 'version')
          .firstOrFail()
      assert.deepEqual(await state(application), {
        storefront_published_at: null,
        marketplace_listed: false,
        version: 1,
      })
      assert.deepEqual(await state(closed), {
        storefront_published_at: new Date(approvedAt),
        marketplace_listed: true,
        version: 1,
      })
      const check = await migrator.rawQuery(
        `SELECT convalidated FROM pg_constraint WHERE conname = 'shops_storefront_published_check'`
      )
      assert.deepEqual(check.rows, [{ convalidated: true }])
    } finally {
      await migrator.rollback()
    }
  })
})
