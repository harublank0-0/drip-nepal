import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { accepted, refused } from '#tests/support/schema_rows'

/*
 * T-ADM-102 (docs/10 §6.8), the database half: `platform_settings_value_check`
 * (docs/04a §15.1) holds the allowed range of every setting. The keys
 * `guest_orders_per_network_hour` (R1-S part 4d-i, docs/00 A-60) and
 * `guest_chats_per_network_hour` (chat part C3) are integers from 1 to 50
 * whose seeded default is 5, and `chat_codes_per_network_hour` (chat part C6)
 * is one from 1 to 100 whose default is 10; `chat_retention_months` (chat part C6)
 * is one from 6 to 60 whose default is 12. The integers are tested at both ends
 * of the range and outside it, and a value of another JSON type is refused. The registry
 * half (the TypeScript list the check must equal) comes with the settings
 * action.
 */

const SETTINGS = [
  { key: 'guest_orders_per_network_hour', seeded: 5, min: 1, max: 50 },
  { key: 'guest_chats_per_network_hour', seeded: 5, min: 1, max: 50 },
  { key: 'chat_codes_per_network_hour', seeded: 10, min: 1, max: 100 },
  { key: 'chat_retention_months', seeded: 12, min: 6, max: 60 },
  { key: 'order_sms_per_day', seeded: 300, min: 1, max: 5000 },
]

for (const { key: KEY, seeded, min, max } of SETTINGS) {
  test.group(`T-ADM-102 ${KEY}`, () => {
    test(`T-ADM-102 the key is seeded with ${seeded}`, async ({ assert }) => {
      const row = await db.from('platform_settings').where('key', KEY).firstOrFail()
      assert.strictEqual(row.value, seeded)
    })

    test(`T-ADM-102 platform_settings_value_check accepts ${min} to ${max} for the key`, async ({
      assert,
    }) => {
      for (const value of [min, seeded, max]) {
        await accepted(
          assert,
          (trx) =>
            trx.rawQuery(`UPDATE platform_settings SET value = ?::jsonb WHERE key = ?`, [
              JSON.stringify(value),
              KEY,
            ]),
          `the value ${value}`
        )
      }
    })

    test('T-ADM-102 platform_settings_value_check refuses {label} for the key')
      .with([
        { label: '0', value: 0 },
        { label: 'one below the range', value: min - 1 },
        { label: 'one above the range', value: max + 1 },
        { label: 'a negative number', value: -1 },
        { label: 'a fraction', value: 5.5 },
        { label: 'a string', value: '5' },
        { label: 'a boolean', value: true },
        { label: 'null', value: null },
      ])
      .run(async ({ assert }, { label, value }) => {
        await refused(
          assert,
          (trx) =>
            trx.rawQuery(`UPDATE platform_settings SET value = ?::jsonb WHERE key = ?`, [
              JSON.stringify(value),
              KEY,
            ]),
          { code: '23514', constraint: 'platform_settings_value_check' },
          label
        )
      })
  })
}
