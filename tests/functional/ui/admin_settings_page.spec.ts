import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { minutesAgo, signIn, staffUser } from '#tests/support/courier_http'
import { setSetting } from '#tests/support/checkout'

/*
 * T-UI-099, the server half: `/admin/settings` (docs/08 §2.6, §3.1 "Settings";
 * 01 FR-ADM-010). Its access is the matrix of T-SEC-030
 * (tests/functional/identity/admin_route_matrix.spec.ts). Here: its props are
 * the switches and nothing else (T-SEC-036), read as the code that obeys them
 * reads them, and when each was last changed.
 */

const PAGE = '/admin/settings'

async function settingsProps() {
  const browser = await signIn(await staffUser('platform_admin'), minutesAgo(1))
  await browser.open(PAGE)
  const props = await browser.props(PAGE)
  return { settings: props.settings, staff: props.current_staff }
}

test.group('T-UI-099 /admin/settings', () => {
  test('T-UI-099 the page has the seeded switches, never changed, and the menu’s permission', async ({
    assert,
  }) => {
    const { settings, staff } = await settingsProps()
    assert.deepEqual(settings, {
      checkout: { enabled: true, changed_at: null, banner: '' },
      chat: { enabled: false, changed_at: null },
      order_sms: { enabled: false, changed_at: null },
    })
    assert.include((staff as { permissions: string[] }).permissions, 'platform.settings.manage')
  })

  test('T-UI-099 a change from anywhere shows with its time', async ({ assert }) => {
    // As the runbook's statement does it (docs/11 §10.9); a trigger sets `updated_at`.
    await setSetting('checkout_enabled', false)
    await setSetting('maintenance_banner', 'Back at noon.')
    const row = await db.from('platform_settings').where('key', 'checkout_enabled').firstOrFail()
    const { settings } = await settingsProps()
    assert.deepEqual(settings, {
      checkout: {
        enabled: false,
        changed_at: new Date(row.updated_at).toISOString(),
        banner: 'Back at noon.',
      },
      chat: { enabled: false, changed_at: null },
      order_sms: { enabled: false, changed_at: null },
    })
  })

  test('T-UI-099 without its rows the page shows what the code does: checkout on, the rest off', async ({
    assert,
  }) => {
    await db.from('platform_settings').delete()
    const { settings } = await settingsProps()
    assert.deepEqual(settings, {
      checkout: { enabled: true, changed_at: null, banner: '' },
      chat: { enabled: false, changed_at: null },
      order_sms: { enabled: false, changed_at: null },
    })
  })
})
