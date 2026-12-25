import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { SETTINGS, type SettingRule } from '#modules/platform/domain/settings'
import { PLATFORM_SETTING_DEFAULTS } from '#database/seeders/reference/08_platform_settings_seeder'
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
 * half, below: `SETTINGS` (app/modules/platform/domain/settings.ts), which
 * `updatePlatformSetting` checks a value with, has the keys, kinds and ranges of
 * the check, read from the database, and the seeder has a value for each.
 */

const RANGES = [
  { key: 'guest_orders_per_network_hour', seeded: 30, min: 1, max: 50 },
  { key: 'guest_chats_per_network_hour', seeded: 5, min: 1, max: 50 },
  { key: 'chat_codes_per_network_hour', seeded: 10, min: 1, max: 100 },
  { key: 'chat_retention_months', seeded: 12, min: 6, max: 60 },
  { key: 'order_sms_per_day', seeded: 300, min: 1, max: 5000 },
]

for (const { key: KEY, seeded, min, max } of RANGES) {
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

// The check's rule for each key, as PostgreSQL prints the constraint.
async function checkedRules() {
  const { rows } = await db.rawQuery(
    `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conname = 'platform_settings_value_check'`
  )
  const rules: Record<string, SettingRule> = {}
  const branches = /WHEN '(\w+)'::text THEN ([\s\S]*?)(?=\s+WHEN |\s+ELSE )/g
  for (const [, key, rule] of (rows[0].definition as string).matchAll(branches)) {
    const range =
      /jsonb_int_between\(value, \(?(\d+)\)?(?:::bigint)?, \(?(\d+)\)?(?:::bigint)?\)/.exec(rule)
    const length = /char_length\([\s\S]*\) <= (\d+)/.exec(rule)
    if (range) rules[key] = { kind: 'number', min: Number(range[1]), max: Number(range[2]) }
    else if (length) rules[key] = { kind: 'text', max: Number(length[1]) }
    else if (rule.includes("'boolean'")) rules[key] = { kind: 'switch' }
    else if (rule.includes("'object'")) rules[key] = { kind: 'disclosures' }
    else throw new Error(`${key}: a rule this test cannot read: ${rule}`)
  }
  return rules
}

test.group('T-ADM-102 the registry', () => {
  test('T-ADM-102 the TypeScript registry equals platform_settings_value_check, key by key', async ({
    assert,
  }) => {
    assert.deepEqual(await checkedRules(), { ...SETTINGS })
  })

  test('T-ADM-102 the seeder has a value for every key of the registry, and no other', ({
    assert,
  }) => {
    assert.sameMembers(Object.keys(PLATFORM_SETTING_DEFAULTS), Object.keys(SETTINGS))
  })
})
