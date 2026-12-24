import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { SETTINGS } from '#modules/platform/domain/settings'
import { resetChatEnabledCache, resetCheckoutStatusCache } from '#modules/platform/settings'
import { testBrowser } from '#tests/support/browser'
import { QUOTE, setSetting } from '#tests/support/checkout'
import { minutesAgo, send, signIn, statusOf } from '#tests/support/courier_http'
import {
  codeAt,
  enrolledStaff,
  forgetKeys,
  forgetMfa,
  randomIPv4,
  wrongCode,
} from '#tests/support/identity'
import { captureLogs } from '#tests/support/logs'

/*
 * T-ADM-013: `listPlatformSettings` and `updatePlatformSetting` over HTTP
 * (docs/06 §13.6; docs/04a §15.1; 01 FR-ADM-010, AC-FR-ADM-010-1 and -3):
 * every setting listed; a change stored with who made it and one
 * `platform_setting.update` row with the old and new value and the reason; the
 * same value again writes nothing; the keys and values that are refused; the
 * message to customers cleared by an empty text, and a phone number in it kept
 * out of the audit row (T-SEC-102). With T-SEC-012's step-up rules of docs/07
 * §3.10: turning checkout off asks for nothing, turning it on for a code.
 * T-OPS-021, the switch itself: a change reaches the next quote at once, and
 * pages the team.
 *
 * The limiters write on their own connection and commit here too (docs/10
 * §3.3), so each test deletes the keys it charged. The settings' caches live in
 * the process, so they are reset around each test.
 */

const SETTINGS_PATH = '/api/v1/admin/settings'
const REASON = 'Checking the settings page'

type Body = {
  code?: string
  mfa?: string
  detail?: string
  errors?: { field: string; code: string }[]
  data?: unknown
}
const fields = (body: Body) => (body.errors ?? []).map((item) => [item.field, item.code])

async function stored(key: string) {
  const row = await db.from('platform_settings').where('key', key).firstOrFail()
  return row as { value: unknown; updated_by: string | null }
}
async function valueOf(key: string) {
  const { value } = await stored(key)
  return value
}

test.group('T-ADM-013 the platform settings', (group) => {
  let charged: { userId: string; ip: string }[]
  group.each.setup(() => {
    charged = []
    resetCheckoutStatusCache()
    resetChatEnabledCache()
    return async () => {
      resetCheckoutStatusCache()
      resetChatEnabledCache()
      for (const { userId, ip } of charged) {
        await forgetMfa(userId, ip)
        await forgetKeys('api_staff', userId)
      }
    }
  })

  async function admin(mfaVerifiedAt = minutesAgo(0)) {
    const { user, secret } = await enrolledStaff('platform_admin')
    const ip = randomIPv4()
    charged.push({ userId: user.id, ip })
    const browser = await signIn(user.id, mfaVerifiedAt)
    const put = (key: string, body: unknown) =>
      send(browser, 'PUT', `${SETTINGS_PATH}/${key}`, body, { 'X-Forwarded-For': ip })
    const audits = () =>
      db
        .from('audit_logs')
        .where({ actor_user_id: user.id, action: 'platform_setting.update' })
        .orderBy('id')
        .select('actor_role', 'subject_type', 'subject_id', 'changes', 'reason', 'request_id')
    return { user, secret, browser, put, audits }
  }

  test('T-ADM-013 every setting is listed, by key', async ({ assert }) => {
    const { browser } = await admin()
    const { status, body } = await send(browser, 'GET', SETTINGS_PATH)
    assert.equal(status, 200)
    assert.deepEqual(
      body.data.map((setting: { key: string }) => setting.key),
      Object.keys(SETTINGS).sort()
    )
    const chat = body.data.find((setting: { key: string }) => setting.key === 'chat_enabled')
    assert.sameMembers(Object.keys(chat), ['key', 'value', 'updated_by', 'updated_at'])
    assert.isFalse(chat.value)
    assert.isNull(chat.updated_by)
  })

  test('T-ADM-013 a change is stored with its author and one audit row, and the same value again writes nothing', async ({
    assert,
  }) => {
    const { user, put, audits } = await admin()
    for (let press = 0; press < 2; press++) {
      const { status, body } = await put('chat_enabled', { value: true, reason: ` ${REASON} ` })
      assert.equal(status, 200)
      assert.isTrue(body.data.value)
      assert.equal(body.data.updated_by, user.id)
    }
    const row = await stored('chat_enabled')
    assert.isTrue(row.value)
    assert.equal(row.updated_by, user.id)
    const rows = await audits()
    assert.lengthOf(rows, 1)
    assert.containsSubset(rows[0], {
      actor_role: 'platform:platform_admin',
      subject_type: 'platform_setting',
      subject_id: 'chat_enabled',
      changes: { before: false, after: true },
      reason: REASON,
    })
    assert.isString(rows[0].request_id)
  })

  test('T-ADM-013 {label} is refused, and nothing changes')
    .with([
      { label: 'an unknown key', key: 'no_such_setting', value: true, status: 404, errors: [] },
      { label: 'a name of Object', key: 'constructor', value: true, status: 404, errors: [] },
      {
        label: 'the legal details',
        key: 'platform_legal_disclosures',
        value: {},
        status: 404,
        errors: [],
      },
      {
        label: 'no value',
        key: 'chat_enabled',
        value: undefined,
        status: 422,
        errors: [['value', 'required']],
      },
      {
        label: 'a text for a switch',
        key: 'chat_enabled',
        value: 'true',
        status: 422,
        errors: [['value', 'boolean']],
      },
      {
        label: 'null for a switch',
        key: 'checkout_enabled',
        value: null,
        status: 422,
        errors: [['value', 'boolean']],
      },
      {
        label: 'a list for a switch',
        key: 'checkout_enabled',
        value: [true],
        status: 422,
        errors: [['value', 'boolean']],
      },
      {
        label: 'an object for a number',
        key: 'order_sms_per_day',
        value: { min: 1 },
        status: 422,
        errors: [['value', 'number']],
      },
      {
        label: 'a number over the range',
        key: 'order_sms_per_day',
        value: 5001,
        status: 422,
        errors: [['value', 'max']],
      },
      {
        label: 'a number under the range',
        key: 'order_sms_per_day',
        value: 0,
        status: 422,
        errors: [['value', 'min']],
      },
      {
        label: 'a message of 281 characters',
        key: 'maintenance_banner',
        value: 'क'.repeat(281),
        status: 422,
        errors: [['value', 'max_length']],
      },
      {
        label: 'a return window longer than the hold',
        key: 'return_window_days',
        value: 8,
        status: 422,
        errors: [['value', 'hold_shorter_than_window']],
      },
    ])
    .run(async ({ assert }, { key, value, status, errors }) => {
      const { put, audits } = await admin()
      const before = await db.from('platform_settings').orderBy('key')
      const answer = await put(key, { value, reason: REASON })
      assert.equal(answer.status, status)
      assert.deepEqual(fields(answer.body), errors)
      assert.deepEqual(await db.from('platform_settings').orderBy('key'), before)
      assert.lengthOf(await audits(), 0)
    })

  test('T-ADM-013 a change without a reason, or with a member the operation does not take, is 422', async ({
    assert,
  }) => {
    const { put } = await admin()
    const noReason = await put('chat_enabled', { value: true })
    assert.deepEqual(fields(noReason.body), [['reason', 'required']])
    const extra = await put('chat_enabled', { value: true, reason: REASON, updated_by: 'me' })
    assert.deepEqual(fields(extra.body), [['updated_by', 'unknown_field']])
    assert.isFalse(await valueOf('chat_enabled'))
  })

  test('T-ADM-013 the value is the body’s, whatever the address says', async ({ assert }) => {
    const { put } = await admin()
    const answer = await put('chat_enabled?value=5', { value: true, reason: REASON })
    assert.equal(answer.status, 200)
    assert.isTrue(await valueOf('chat_enabled'))
  })

  test('T-ADM-013 a lost row is put back by a change', async ({ assert }) => {
    const { user, put, audits } = await admin()
    await db.from('platform_settings').where('key', 'chat_enabled').delete()
    assert.equal(await statusOf(put('chat_enabled', { value: false, reason: REASON })), 200)
    assert.deepEqual(await stored('chat_enabled').then((row) => [row.value, row.updated_by]), [
      false,
      user.id,
    ])
    const [row] = await audits()
    assert.deepEqual(row.changes, { before: null, after: false })
  })

  test('T-ADM-013 the hold is raised first, then the return window', async ({ assert }) => {
    const { put } = await admin()
    assert.equal(await statusOf(put('ledger_hold_days', { value: 10, reason: REASON })), 200)
    assert.equal(await statusOf(put('return_window_days', { value: 10, reason: REASON })), 200)
    const answer = await put('ledger_hold_days', { value: 9, reason: REASON })
    assert.deepEqual(fields(answer.body), [['value', 'hold_shorter_than_window']])
  })

  test('T-ADM-013 the message is trimmed, an empty one clears it, and a contact in it stays out of the audit row', async ({
    assert,
  }) => {
    const { put, audits } = await admin()
    const text = 'Back at noon. Call 9841234567 or write to help@example.com.'
    assert.equal(
      await statusOf(put('maintenance_banner', { value: `  ${text} `, reason: REASON })),
      200
    )
    assert.equal(await valueOf('maintenance_banner'), text)
    const cleared = await put('maintenance_banner', { value: '', reason: REASON })
    assert.equal(cleared.status, 200)
    assert.equal(cleared.body.data.value, '')
    assert.equal(await valueOf('maintenance_banner'), '')
    const masked = 'Back at noon. Call [phone] or write to [email].'
    const rows = await audits()
    assert.deepEqual(
      rows.map((row) => row.changes),
      [
        { before: '', after: masked },
        { before: masked, after: '' },
      ]
    )
  })

  test('T-OPS-021 checkout is turned off without a code or a fresh step-up: the next quote is 503 with the message, and the team is paged', async ({
    assert,
  }) => {
    const { user, put } = await admin(minutesAgo(60))
    await setSetting('maintenance_banner', 'Back at noon.')
    const lines = await captureLogs(async () => {
      const { status, body } = await put('checkout_enabled', { value: false, reason: REASON })
      assert.equal(status, 200)
      assert.isFalse(body.data.value)
    })
    const alerts = lines.filter((line) => line.fields.alert === 'checkout_switch_changed')
    assert.lengthOf(alerts, 1)
    assert.containsSubset(alerts[0].fields, { enabled: false, user_id: user.id })
    const visitor = testBrowser()
    await visitor.open('/')
    const quote = await send(visitor, 'POST', QUOTE, {})
    assert.equal(quote.status, 503)
    assert.equal(quote.body.code, 'PROVIDER_UNAVAILABLE')
    assert.equal(quote.body.detail, 'Back at noon.')
  })

  test('T-OPS-021 this process shows the change on its pages at once', async ({ assert }) => {
    const { put } = await admin()
    const enabledOnPage = async () => {
      const browser = testBrowser()
      await browser.open('/')
      const props = await browser.props('/')
      return (props.checkout as { enabled: boolean }).enabled
    }
    assert.isTrue(await enabledOnPage())
    await put('checkout_enabled', { value: false, reason: REASON })
    assert.isFalse(await enabledOnPage())
  })

  test('T-ADM-013 turning checkout on needs a code in the body, which also covers a stale step-up', async ({
    assert,
  }) => {
    const { user, secret, put, audits } = await admin(minutesAgo(60))
    await setSetting('checkout_enabled', false)

    const stale = await put('checkout_enabled', { value: true, reason: REASON })
    assert.equal(stale.status, 401)
    assert.containsSubset(stale.body, { code: 'MFA_REQUIRED', mfa: 'verification_required' })

    const lines = await captureLogs(async () => {
      const wrong = await put('checkout_enabled', {
        value: true,
        reason: REASON,
        totp_code: wrongCode(secret),
      })
      assert.equal(wrong.status, 422)
      assert.deepEqual(fields(wrong.body), [['totp_code', 'code_incorrect']])
    })
    assert.notInclude(
      lines.map((line) => line.fields.alert),
      'checkout_switch_changed'
    )
    assert.isFalse(await valueOf('checkout_enabled'))
    assert.lengthOf(await audits(), 0)

    const right = await put('checkout_enabled', {
      value: true,
      reason: REASON,
      totp_code: codeAt(secret),
    })
    assert.equal(right.status, 200)
    assert.isTrue(await valueOf('checkout_enabled'))
    assert.lengthOf(await audits(), 1)

    // The same code opens nothing twice.
    await put('checkout_enabled', { value: false, reason: REASON })
    const replayed = await put('checkout_enabled', {
      value: true,
      reason: REASON,
      totp_code: codeAt(secret),
    })
    assert.equal(replayed.status, 422)
    assert.deepEqual(fields(replayed.body), [['totp_code', 'code_incorrect']])
    assert.isFalse(await valueOf('checkout_enabled'))

    // The code refreshed the session's step-up, so the next stale-only gate lets it through.
    const rate = await put('default_commission_rate_bp', { value: 900, reason: REASON })
    assert.equal(rate.status, 200)
    const { updated_by: updatedBy } = await stored('default_commission_rate_bp')
    assert.equal(updatedBy, user.id)
  })

  test(
    'T-ADM-013 a fresh session without a code is 422 on {key}, and the same value again spends none'
  )
    .with([
      { key: 'checkout_enabled', from: false, to: true },
      { key: 'single_operator_mode', from: false, to: true },
      { key: 'single_operator_mode', from: true, to: false },
    ])
    .run(async ({ assert }, { key, from, to }) => {
      const { put } = await admin()
      await setSetting(key, from)
      const missing = await put(key, { value: to, reason: REASON })
      assert.equal(missing.status, 422)
      assert.deepEqual(fields(missing.body), [['totp_code', 'required']])
      assert.equal(await valueOf(key), from)

      await setSetting(key, to)
      assert.equal(await statusOf(put(key, { value: to, reason: REASON })), 200)
    })

  test('T-ADM-013 the commission rate needs a step-up of the last 15 minutes', async ({
    assert,
  }) => {
    const { put } = await admin(minutesAgo(16))
    const answer = await put('default_commission_rate_bp', { value: 900, reason: REASON })
    assert.equal(answer.status, 401)
    assert.containsSubset(answer.body, { code: 'MFA_REQUIRED', mfa: 'verification_required' })
    assert.equal(await valueOf('default_commission_rate_bp'), 1000)
  })
})
