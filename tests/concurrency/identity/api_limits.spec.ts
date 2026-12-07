import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { UserFactory } from '#database/factories/user_factory'
import { rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { placeholderCiphertext } from '#database/factories/placeholder_ciphertext'
import { minutesAgo, send, signIn } from '#tests/support/courier_http'
import { forgetKeys } from '#tests/support/identity'

/*
 * T-SEC-011, the per-user limits of docs/06 §9.1 that M1 part 6a builds,
 * where real commits matter: the limiter store writes `rate_limits` on its
 * own connection (docs/10 §3.3).
 * - `profile_update` (proposed): charged by the API limits middleware on every
 *   `updateMe` call, before the validator, so the 21st call of one user in an
 *   hour gets 429 and writes nothing (consent toggles cannot grow the
 *   insert-only `audit_logs` without bound), and a call the validator
 *   refuses takes a point too (06 note 88, built 2026-12-07).
 * - `api_user`: past 300 calls a minute, an authenticated `/api/v1` call
 *   gets 429 `RATE_LIMITED` with `Retry-After` before its controller runs;
 *   `updateMe`, which has a row of its own, and `logOut` still go through,
 *   so nothing is charged twice and a session can always end.
 * - the operations whose own rows count only failures (`replacePayoutAccount`,
 *   `requestAccountDeletion`, the three shop courier-account operations,
 *   `verifyMfaChallenge`, `confirmTotpEnrollment`) are charged to `api_user`
 *   as well, so their successful calls are bounded; `changePassword` and
 *   `startTotpEnrollment`, bounded by `password_change` and `totp_start`, are
 *   not (06 §9.1, note 88).
 * - `api_staff`: an admin call is charged to `api_staff`, not `api_user`.
 * The used-up windows are set with the limiter's `set`, not by sending 300
 * requests. Each test deletes its users, their sessions and audit rows, as
 * the migrator with the retention exemption, and its limiter keys.
 */

const PREFIX = 'conc-apilimit-'

async function account(label: string) {
  const user = await UserFactory.merge({
    email: `${PREFIX}${label}-${randomUUID()}@example.com`,
  }).create()
  await user.refresh()
  return user
}

async function cleanUp(ids: string[]) {
  for (const id of ids) {
    await forgetKeys('profile_update', id)
    await forgetKeys('api_user', id)
    await forgetKeys('api_staff', id)
  }
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.rawQuery(`SET LOCAL dripnepal.retention_purge = 'on'`)
    if (ids.length > 0) {
      await trx.from('sessions').whereIn('user_id', ids).delete()
      await trx.from('audit_logs').whereIn('subject_id', ids).delete()
      await trx.from('platform_staff').whereIn('user_id', ids).delete()
      await trx.from('users').whereIn('id', ids).delete()
    }
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
}

// The window of `name` for `userId`, used up.
const useUp = (name: 'api_user' | 'api_staff', userId: string, requests: number) =>
  rateLimiter(name).set(rateLimitKey(name, userId), requests, '1 minute')

test.group('T-SEC-011 per-user API limits', (group) => {
  let ids: string[]
  group.each.setup(() => {
    ids = []
    return () => cleanUp(ids)
  })

  test('T-SEC-011 the 21st updateMe of one user in an hour gets 429 and writes nothing (profile_update)', async ({
    assert,
  }) => {
    const user = await account('profile')
    ids.push(user.id)
    const browser = await signIn(user.id)
    const consents = () =>
      db.from('audit_logs').where({ action: 'user.consent_change', subject_id: user.id })
    // 19 points used: the 20th call is the last one the hour allows.
    await rateLimiter('profile_update').set(rateLimitKey('profile_update', user.id), 19, '1 hour')
    const saved = await send(browser, 'PATCH', '/api/v1/me', { marketing_email_consent: true })
    assert.equal(saved.status, 200, saved.text)
    assert.lengthOf(await consents(), 1)

    const refused = await send(browser, 'PATCH', '/api/v1/me', {
      marketing_email_consent: false,
      full_name: 'Not Saved',
    })
    assert.equal(refused.status, 429, refused.text)
    assert.equal(refused.body.code, 'RATE_LIMITED')
    assert.isAbove(Number(refused.headers.get('retry-after')), 0)
    assert.lengthOf(await consents(), 1)
    const row = await db.from('users').where('id', user.id).firstOrFail()
    assert.isNotNull(row.marketing_email_consent_at)
    assert.notEqual(row.full_name, 'Not Saved')
  }).timeout(30_000)

  test('T-SEC-011 an updateMe the validator refuses takes a profile_update point, and past the limit gets 429 first', async ({
    assert,
  }) => {
    const user = await account('profile-refused')
    ids.push(user.id)
    const browser = await signIn(user.id)
    const key = rateLimitKey('profile_update', user.id)
    await rateLimiter('profile_update').set(key, 19, '1 hour')

    // A phone that is not a Nepali mobile: refused by the validator, yet it takes the 20th point.
    const refused = await send(browser, 'PATCH', '/api/v1/me', { phone: '12345' })
    assert.equal(refused.status, 422, refused.text)
    const state = await rateLimiter('profile_update').get(key)
    assert.equal(state?.consumed, 20)

    // The same refused body is now 429, before the validator reads it.
    const limited = await send(browser, 'PATCH', '/api/v1/me', { phone: '12345' })
    assert.equal(limited.status, 429, limited.text)
    assert.equal(limited.body.code, 'RATE_LIMITED')
  }).timeout(30_000)

  test('T-SEC-011 past api_user an authenticated call gets 429; updateMe and logOut still go through', async ({
    assert,
  }) => {
    const user = await account('api-user')
    ids.push(user.id)
    const browser = await signIn(user.id)
    await useUp('api_user', user.id, 300)

    const refused = await send(browser, 'GET', '/api/v1/me')
    assert.equal(refused.status, 429, refused.text)
    assert.equal(refused.body.code, 'RATE_LIMITED')
    assert.isAbove(Number(refused.headers.get('retry-after')), 0)

    // An operation with a row of its own is not charged to api_user a second time.
    const saved = await send(browser, 'PATCH', '/api/v1/me', { full_name: 'Still Saved' })
    assert.equal(saved.status, 200, saved.text)
    const signedOut = await send(browser, 'DELETE', '/api/v1/auth/session')
    assert.equal(signedOut.status, 204, signedOut.text)
  }).timeout(30_000)

  // The operations whose own rows count only failures, with a request that reaches them: the
  // middleware runs before the route's middleware, so any shop slug or ID will do. `replacePayoutAccount`
  // has no route yet.
  const BOUNDED_BY_API_USER = [
    ['verifyMfaChallenge', 'POST', '/api/v1/auth/mfa/challenge'],
    ['requestAccountDeletion', 'POST', '/api/v1/me/deletion-request'],
    ['confirmTotpEnrollment', 'POST', '/api/v1/me/mfa/totp/confirm'],
    ['createShopCourierAccount', 'POST', '/api/v1/seller/shops/no-such-shop/courier-accounts'],
    [
      'rekeyShopCourierAccount',
      'POST',
      `/api/v1/seller/shops/no-such-shop/courier-accounts/${randomUUID()}/credentials`,
    ],
    [
      'disableShopCourierAccount',
      'POST',
      `/api/v1/seller/shops/no-such-shop/courier-accounts/${randomUUID()}/disable`,
    ],
  ] as const
  // Bounded by their own rows on every call that passes the re-entry.
  const BOUNDED_BY_OWN_ROW = [
    ['changePassword', 'POST', '/api/v1/me/password'],
    ['startTotpEnrollment', 'POST', '/api/v1/me/mfa/totp'],
  ] as const

  test('T-SEC-011 each operation whose own rows count only failures takes an api_user point; changePassword and startTotpEnrollment take none', async ({
    assert,
  }) => {
    const user = await account('bounded')
    const other = await account('own-row')
    ids.push(user.id, other.id)
    const browser = await signIn(user.id)
    const otherBrowser = await signIn(other.id)
    const points = async (id: string) => {
      const state = await rateLimiter('api_user').get(rateLimitKey('api_user', id))
      return state?.consumed ?? 0
    }

    let expected = 0
    for (const [operation, method, path] of BOUNDED_BY_API_USER) {
      await send(browser, method, path, {})
      expected += 1
      assert.equal(await points(user.id), expected, operation)
    }
    for (const [operation, method, path] of BOUNDED_BY_OWN_ROW) {
      const answer = await send(otherBrowser, method, path, {})
      assert.notEqual(answer.status, 429, operation)
      assert.equal(await points(other.id), 0, operation)
    }
  }).timeout(60_000)

  test('T-SEC-011 past api_user each of those operations gets 429 before its controller; changePassword and startTotpEnrollment do not', async ({
    assert,
  }) => {
    const user = await account('bounded-429')
    ids.push(user.id)
    const browser = await signIn(user.id)
    await useUp('api_user', user.id, 300)

    for (const [operation, method, path] of BOUNDED_BY_API_USER) {
      const refused = await send(browser, method, path, {})
      assert.equal(refused.status, 429, `${operation}: ${refused.text}`)
      assert.equal(refused.body.code, 'RATE_LIMITED', operation)
    }
    for (const [operation, method, path] of BOUNDED_BY_OWN_ROW) {
      const answer = await send(browser, method, path, {})
      assert.notEqual(answer.status, 429, `${operation}: ${answer.text}`)
    }
  }).timeout(60_000)

  test('T-SEC-011 an admin call is charged to api_staff, not api_user', async ({ assert }) => {
    const staff = await account('api-staff')
    const staffId = staff.id
    ids.push(staffId)
    // An enrolled platform admin; a placeholder secret stands in, as in courier_http.ts.
    await db
      .from('users')
      .where('id', staffId)
      .update({ mfa_enabled_at: db.raw('now()'), mfa_totp_secret_enc: placeholderCiphertext() })
    await db.table('platform_staff').insert({ user_id: staffId, role: 'platform_admin' })
    const browser = await signIn(staffId, minutesAgo(1))
    const path = '/api/v1/admin/logistics/accounts'

    await useUp('api_user', staffId, 300)
    const allowed = await send(browser, 'GET', path)
    assert.equal(allowed.status, 200, allowed.text)

    await useUp('api_staff', staffId, 600)
    const refused = await send(browser, 'GET', path)
    assert.equal(refused.status, 429, refused.text)
    assert.equal(refused.body.code, 'RATE_LIMITED')
  }).timeout(30_000)
})
