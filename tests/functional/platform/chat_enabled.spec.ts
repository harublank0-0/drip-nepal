import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import {
  CHAT_STATUS_RETRY_MS,
  CHAT_STATUS_TTL_MS,
  chatEnabled,
  readChatEnabled,
  resetCheckoutStatusCache,
  resetChatEnabledCache,
} from '#modules/platform/settings'
import { captureLogs } from '#tests/support/logs'
import { refused } from '#tests/support/schema_rows'
import { failReads, fakeClock } from '#tests/support/settings'

/*
 * T-OPS-026 (docs/10 §6; docs/04a §15.1 `chat_enabled` (proposed); 01 FR-SHOP-015,
 * AC-FR-SHOP-015-10; chat part C1). The switch that keeps chat off until its parts ship:
 *
 * - The reference seeders store `false`.
 * - `readChatEnabled` (uncached) is true only when the stored value is exactly `true`; a missing
 *   row reads as off, and `platform_settings_value_check` refuses a value of another kind. The
 *   CHECK hides the `=== true` half of that rule from a database test, so a stub client that
 *   returns a stored `'true'`, `1` or `'yes'` pins it: each reads as off.
 * - `chatEnabled`, the page reader, keeps its value for 30 seconds or until its cache is reset,
 *   and then sees a change; it does not share a cache with the kill switch.
 * - A failed read never turns chat on: it serves the last value read, or `false` when none was,
 *   holds that answer for 5 seconds, and is logged once per window by error class and SQLSTATE
 *   only.
 *
 * The cache is per process and outlives a test's rolled-back transaction, so each test resets it
 * before and after.
 */

const FAILURE = 'platform.chat_status_failed'

const setSetting = (key: string, value: unknown) =>
  db.rawQuery(
    `INSERT INTO platform_settings (key, value) VALUES (?, ?::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, JSON.stringify(value)]
  )

const deleteSetting = (key: string) =>
  db.rawQuery(`DELETE FROM platform_settings WHERE key = ?`, [key])

test.group('T-OPS-026 the chat_enabled switch', (group) => {
  group.each.setup(() => {
    resetChatEnabledCache()
    resetCheckoutStatusCache()
    return () => {
      resetChatEnabledCache()
      resetCheckoutStatusCache()
    }
  })

  test('T-OPS-026 the seeded value is off', async ({ assert }) => {
    const row = await db.from('platform_settings').where('key', 'chat_enabled').firstOrFail()
    assert.strictEqual(row.value, false)
    assert.isFalse(await readChatEnabled())
  })

  test('T-OPS-026 only a stored true turns chat on, and the CHECK refuses another kind', async ({
    assert,
  }) => {
    await setSetting('chat_enabled', true)
    assert.isTrue(await readChatEnabled())
    await setSetting('chat_enabled', false)
    assert.isFalse(await readChatEnabled())

    for (const [label, value] of [
      ['a string', 'yes'],
      ['the string true', 'true'],
      ['a number', 1],
      ['null', null],
    ] as const) {
      await refused(
        assert,
        (trx) =>
          trx.rawQuery(`UPDATE platform_settings SET value = ?::jsonb WHERE key = 'chat_enabled'`, [
            JSON.stringify(value),
          ]),
        { code: '23514', constraint: 'platform_settings_value_check' },
        label
      )
    }
    // Nothing the CHECK refused was stored.
    assert.isFalse(await readChatEnabled())

    // A key that is not stored reads as off.
    await setSetting('chat_enabled', true)
    await deleteSetting('chat_enabled')
    assert.isFalse(await readChatEnabled())
  })

  test('T-OPS-026 a value that is not exactly true reads as off, whatever the CHECK keeps out', async ({
    assert,
  }) => {
    // The shape `settingIn` reads: `from().where().select().first()`.
    const clientReturning = (row: { value: unknown } | null) => {
      const query = { where: () => query, select: () => query, first: async () => row }
      return { from: () => query } as unknown as QueryClientContract
    }
    assert.isTrue(await readChatEnabled(clientReturning({ value: true })))
    for (const value of ['true', 1, 'yes']) {
      assert.isFalse(await readChatEnabled(clientReturning({ value })), JSON.stringify(value))
    }
    assert.isFalse(await readChatEnabled(clientReturning(null)), 'no row')
  })

  test('T-OPS-026 the page reader keeps its value until the cache is reset', async ({ assert }) => {
    assert.isFalse(await chatEnabled())
    await setSetting('chat_enabled', true)
    assert.isFalse(await chatEnabled())
    resetChatEnabledCache()
    assert.isTrue(await chatEnabled())
  })

  test('T-OPS-026 the page reader sees a change once 30 seconds have passed', async ({
    assert,
  }) => {
    assert.isFalse(await chatEnabled())
    await setSetting('chat_enabled', true)
    const clock = fakeClock()
    try {
      clock.advance(CHAT_STATUS_TTL_MS - 1000)
      assert.isFalse(await chatEnabled(), 'still cached just inside the 30 seconds')
      clock.advance(2000)
      assert.isTrue(await chatEnabled())
    } finally {
      clock.restore()
    }
  })

  test('T-OPS-026 the chat cache and the kill-switch cache are separate', async ({ assert }) => {
    assert.isFalse(await chatEnabled())
    await setSetting('chat_enabled', true)
    // Resetting the checkout cache does not reset the chat cache.
    resetCheckoutStatusCache()
    assert.isFalse(await chatEnabled())
    resetChatEnabledCache()
    assert.isTrue(await chatEnabled())
  })

  test('T-OPS-026 a failed read never turns chat on, and serves the last value read', async ({
    assert,
  }) => {
    const nothingRead = failReads()
    try {
      assert.isFalse(await chatEnabled()) // nothing read yet: off
    } finally {
      nothingRead.restore()
    }

    await setSetting('chat_enabled', true)
    resetChatEnabledCache()
    assert.isTrue(await chatEnabled())

    const clock = fakeClock()
    const failing = failReads()
    try {
      clock.advance(CHAT_STATUS_TTL_MS + 1000)
      assert.isTrue(await chatEnabled()) // expired, the read fails: the last value read
      assert.equal(failing.state.reads, 1)
    } finally {
      failing.restore()
      clock.restore()
    }
  })

  test('T-OPS-026 after a failed read there is no new read for 5 seconds; the failure is logged once per window, by class and SQLSTATE only', async ({
    assert,
  }) => {
    const clock = fakeClock()
    const failing = failReads()
    try {
      const lines = await captureLogs(async () => {
        assert.isFalse(await chatEnabled())
        assert.equal(failing.state.reads, 1)
        // Inside the window: no query, the same answer.
        assert.isFalse(await chatEnabled())
        clock.advance(CHAT_STATUS_RETRY_MS - 1000)
        assert.isFalse(await chatEnabled())
        assert.equal(failing.state.reads, 1, 'no read inside the window')
        // Past it, the read is tried again, fails again and opens a new window.
        clock.advance(1001)
        assert.isFalse(await chatEnabled())
        assert.equal(failing.state.reads, 2)
      })
      const failures = lines.filter((line) => line.fields.event === FAILURE)
      assert.lengthOf(failures, 2, 'one line per window, not per page')
      assert.equal(failures[0].level, 'error')
      assert.deepEqual(failures[0].fields, {
        event: FAILURE,
        error_class: 'Error',
        sql_state: '57P01',
      })
      assert.notInclude(JSON.stringify(failures), '10.0.0.7')

      // The database is back: the next window's read sees the setting.
      failing.restore()
      await setSetting('chat_enabled', true)
      clock.advance(CHAT_STATUS_RETRY_MS + 1)
      assert.isTrue(await chatEnabled())
    } finally {
      failing.restore()
      clock.restore()
    }
  })
})
