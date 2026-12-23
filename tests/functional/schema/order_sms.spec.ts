import { randomBytes, randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { MIGRATOR_CONNECTION } from '#tests/support/database'

/*
 * T-NOT-012, the migrations of the order texts (docs/04a §14.3 and §15.1; docs/09
 * §8.5): the channel `sms` and the status `sending` of `notification_deliveries`,
 * and the two settings. The index has a file of its own with the transaction off,
 * so it cannot run inside this test's.
 */

const SETTINGS = ['order_sms_enabled', 'order_sms_per_day']
const MIGRATIONS = [
  '1798008135031_alter_notification_deliveries_checks_sms',
  '1798008135531_validate_notification_deliveries_checks_sms',
  '1798008136531_alter_platform_settings_value_check_order_sms',
  '1798008137031_validate_platform_settings_value_check_order_sms',
]
const CHECKS = [
  'notification_deliveries_channel_check',
  'notification_deliveries_status_check',
  'platform_settings_value_check',
]

// Runs one file's `up()` or `down()` on `client`, as the migration runner does (a schema class is
// built with the client of its transaction and runs once).
async function run(client: TransactionClientContract, file: string, direction: 'up' | 'down') {
  const { default: Schema } = await import(`#database/migrations/${file}`)
  const migration = new Schema(client, file, false)
  await (direction === 'up' ? migration.execUp() : migration.execDown())
}

// Each CHECK, whether it is validated, and whether it knows the texts' values.
async function shape(client: TransactionClientContract) {
  const { rows } = await client.rawQuery(
    `SELECT conname, convalidated, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conname = ANY(?) ORDER BY conname`,
    [CHECKS]
  )
  return rows.map((row: { conname: string; convalidated: boolean; definition: string }) => ({
    name: row.conname,
    validated: row.convalidated,
    texts: /'sms'|'sending'|'order_sms_enabled'/.test(row.definition),
  }))
}

const shapeOf = (texts: boolean) => CHECKS.map((name) => ({ name, validated: true, texts }))

function insertDelivery(client: TransactionClientContract, channel: string, status: string) {
  return client.table('notification_deliveries').insert({
    dedupe_key: `${randomUUID()}:test:guest`,
    channel,
    template: channel === 'sms' ? 'order.placed.sms' : 'order.placed.customer',
    status,
    sent_at: status === 'sent' ? new Date() : null,
    to_address_hash: randomBytes(32),
  })
}

test.group('T-NOT-012 migrations of the order texts run down and up', () => {
  test('T-NOT-012 the four files run down with texts in the table, and up again', async ({
    assert,
  }) => {
    // As the migrator, in a transaction that is rolled back whatever happens: the tests run as
    // `dripnepal_app`, which may not alter tables, and nothing here may outlive the test.
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      const settings = () => migrator.from('platform_settings').whereIn('key', SETTINGS)
      const channels = async () => {
        const rows = await migrator.from('notification_deliveries').distinct('channel')
        return rows.map((row: { channel: string }) => row.channel).sort()
      }
      assert.deepEqual(await shape(migrator), shapeOf(true))
      assert.lengthOf(await settings(), 2, 'the seeded rows are there for down() to delete')
      // `down()` re-adds the CHECK list it replaced, which names no key that a later file adds.
      await migrator.from('platform_settings').whereNotIn('key', SETTINGS).delete()
      await insertDelivery(migrator, 'email', 'sent')
      await insertDelivery(migrator, 'sms', 'sending')
      assert.deepEqual(await channels(), ['email', 'sms'])

      for (const file of [...MIGRATIONS].reverse()) await run(migrator, file, 'down')
      assert.deepEqual(await shape(migrator), shapeOf(false))
      assert.lengthOf(await settings(), 0, 'down deletes the two settings')
      assert.deepEqual(await channels(), ['email'], 'down deletes the texts and keeps the emails')

      for (const file of MIGRATIONS) {
        await run(migrator, file, 'up')
        if (!file.includes('_alter_')) continue
        const table = file.includes('platform_settings') ? 'platform_settings' : 'notification'
        const checks = await shape(migrator)
        const added = checks.filter((check: { name: string }) => check.name.startsWith(table))
        assert.isNotEmpty(added)
        for (const check of added) {
          assert.isFalse(check.validated, `${file} adds ${check.name} NOT VALID`)
        }
      }
      assert.deepEqual(await shape(migrator), shapeOf(true))
    } finally {
      await migrator.rollback()
    }
  })
})
