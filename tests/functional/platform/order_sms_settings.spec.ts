import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { orderSmsEnabled, orderSmsPerDay } from '#modules/platform/settings'
import { setSetting } from '#tests/support/checkout'
import { refused } from '#tests/support/schema_rows'

/*
 * T-NOT-012, the settings of the order texts (docs/04a §15.1): the switch is
 * seeded off and is on only when the stored value is exactly `true`; the daily
 * limit is read as stored. Both are uncached.
 */
test.group('T-NOT-012 the settings of the order texts', () => {
  test('T-NOT-012 the switch is seeded off and the limit 300', async ({ assert }) => {
    assert.isFalse(await orderSmsEnabled())
    assert.strictEqual(await orderSmsPerDay(), 300)
  })

  test('T-NOT-012 a change is read at once, and a missing switch is off', async ({ assert }) => {
    await setSetting('order_sms_enabled', true)
    await setSetting('order_sms_per_day', 7)
    assert.isTrue(await orderSmsEnabled())
    assert.strictEqual(await orderSmsPerDay(), 7)

    await db.rawQuery(`DELETE FROM platform_settings WHERE key LIKE 'order_sms_%'`)
    assert.isFalse(await orderSmsEnabled())
    assert.strictEqual(await orderSmsPerDay(), 300)
  })

  test('T-NOT-012 platform_settings_value_check refuses {label} for the switch')
    .with([
      { label: 'a string', value: 'true' },
      { label: 'a number', value: 1 },
      { label: 'null', value: null },
    ])
    .run(async ({ assert }, { label, value }) => {
      await refused(
        assert,
        (trx) =>
          trx.rawQuery(
            `UPDATE platform_settings SET value = ?::jsonb WHERE key = 'order_sms_enabled'`,
            [JSON.stringify(value)]
          ),
        { code: '23514', constraint: 'platform_settings_value_check' },
        label
      )
    })
})
