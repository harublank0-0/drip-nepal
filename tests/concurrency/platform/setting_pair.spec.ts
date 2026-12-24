import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { DomainError } from '#exceptions/domain_error'
import { lockSetting, writeSetting } from '#modules/platform/setting_changes'
import { withTx } from '#modules/platform/tx'
import { commitWhileWaiting } from '#tests/support/concurrency'

/*
 * T-ADM-102, the cross-key rule under a race (docs/04a §15.1): vendor money is
 * held at least as long as customers may return an item. One admin lowers the
 * hold while another raises the return window; each change alone is allowed.
 * Both lock the two rows, so the second waits, is judged by what the first
 * committed, and is refused. The rows are put back after the test.
 */
const PAIR = { ledger_hold_days: 14, return_window_days: 7 }

async function store(values: Record<string, number>) {
  for (const [key, value] of Object.entries(values)) {
    await db
      .from('platform_settings')
      .where('key', key)
      .update({ value: JSON.stringify(value) })
  }
}

const change = (key: 'ledger_hold_days' | 'return_window_days', value: number) =>
  withTx(async (trx) => {
    await lockSetting(trx, key, value)
    await writeSetting(trx, { key, value, updatedBy: null })
    return 'changed'
  }).catch((error: unknown) => (error instanceof DomainError ? error.problemCode : String(error)))

test.group('T-ADM-102 the hold and the return window', (group) => {
  group.each.setup(async () => {
    const before = await db.from('platform_settings').whereIn('key', Object.keys(PAIR))
    await store(PAIR)
    return () => store(Object.fromEntries(before.map((row) => [row.key, row.value])))
  })

  test('T-ADM-102 of two changes at once that together break the rule, the second is refused', async ({
    assert,
  }) => {
    const second = await commitWhileWaiting(await db.transaction(), {
      write: async (trx) => {
        await lockSetting(trx, 'ledger_hold_days', 10)
        await writeSetting(trx, { key: 'ledger_hold_days', value: 10, updatedBy: null })
      },
      request: () => change('return_window_days', 14),
      relation: 'platform_settings',
    })
    assert.equal(second, 'VALIDATION_FAILED')
    const rows = await db.from('platform_settings').whereIn('key', Object.keys(PAIR)).orderBy('key')
    assert.deepEqual(
      rows.map((row) => row.value),
      [10, 7]
    )
  })
})
