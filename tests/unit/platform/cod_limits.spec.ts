import { test } from '@japa/runner'
import { COD_SETTING_DEFAULTS, wholeNumberSetting } from '#modules/platform/settings'
import { captureLogs } from '#tests/support/logs'

/*
 * T-CHK-013: the COD limits `quoteCheckout` reads (R1-S part 4e; docs/04a
 * §15.1 `cod_max_order_value_minor`, `cod_max_open_orders_per_customer`), on
 * plain values. The defaults are the seeded ones and live in one place that
 * `placeOrder` (part 4f) reads too. A stored value that is not a whole number
 * (which `platform_settings_value_check` should make impossible) falls back to
 * the default and is logged at `warn` with its key and the kind of problem,
 * never the value.
 */

test.group('T-CHK-013 the COD limits of the platform settings', () => {
  test('T-CHK-013 the defaults are the seeded values', ({ assert }) => {
    assert.deepEqual(COD_SETTING_DEFAULTS, {
      cod_max_order_value_minor: 2_000_000,
      cod_max_open_orders_per_customer: 3,
    })
  })

  test('T-CHK-013 a whole number is the setting, and nothing is logged', async ({ assert }) => {
    let value = 0
    const lines = await captureLogs(async () => {
      value = wholeNumberSetting('cod_max_order_value_minor', 139900, 2_000_000)
    })
    assert.equal(value, 139900)
    assert.lengthOf(lines, 0)
  })

  test('T-CHK-013 a value that is not a whole number falls back to the default and warns with the key and the kind of problem only', async ({
    assert,
  }) => {
    const cases: [unknown, string][] = [
      ['2000000', 'not_a_number'],
      [null, 'not_a_number'],
      [{ amount: 1 }, 'not_a_number'],
      [true, 'not_a_number'],
      [2000000.5, 'not_a_whole_number'],
      [Number.POSITIVE_INFINITY, 'not_a_whole_number'],
    ]
    for (const [stored, problem] of cases) {
      let value = 0
      const lines = await captureLogs(async () => {
        value = wholeNumberSetting('cod_max_open_orders_per_customer', stored, 3)
      })
      assert.equal(value, 3)
      const warned = lines.filter((line) => line.level === 'warn')
      assert.lengthOf(warned, 1)
      assert.equal(warned[0].fields.event, 'platform.setting_malformed')
      assert.equal(warned[0].fields.key, 'cod_max_open_orders_per_customer')
      assert.equal(warned[0].fields.problem, problem)
      // The stored value is never in the line.
      assert.notInclude(JSON.stringify(warned[0].fields), '2000000')
    }
  })
})
