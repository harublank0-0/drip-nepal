import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { DomainError } from '#exceptions/domain_error'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { chatCodeHash } from '#modules/messaging/domain/chat_code'
import { chatTokenHash, conversationFollowable, newChatToken } from '#modules/messaging/queries'
import { clientNetwork, rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import {
  callWith,
  chatCookieNow,
  chatCookies,
  chatGuest,
  codeInJob,
  codeJobsOf,
  codeRow,
  cookieValue,
  forgetChatCodes,
  forgetChatGuests,
  guestChat,
  limitKeyOf,
  liveCodeOf,
  pointsOf,
  type ChatGuest,
} from '#tests/support/chat_guests'
import { customer, forgetMade, setSetting, visitor } from '#tests/support/checkout'
import { useJobBoss, queued } from '#tests/support/jobs'
import { activeShop } from '#tests/support/listings'
import { chatSwitchedOn } from '#tests/support/live'
import { captureLogs, writtenAs } from '#tests/support/logs'
import { insertConversation } from '#tests/support/schema_rows'
import { setShopStatus } from '#tests/support/shops'

/*
 * Chat's email code over HTTP (docs/06 §13.8 "Email codes", §9.1; 07 §3.2, §3.8, §4.6; 04a §14.7;
 * 02 J-22; chat part C3): `requestChatCode` (`POST /api/v1/conversations/code`) and
 * `verifyChatCode` (`POST /api/v1/conversations/code/verify`). Browsers are `chatGuest()`s, rows
 * made straight in the tables with the token a test sends, and a code is read the way the email
 * would print it, from the `chat_code.issued` job (`codeInJob`). What the job does with it is
 * tests/functional/notifications/chat_code_email.spec.ts; the races are
 * tests/concurrency/chat_code.spec.ts.
 *
 * - T-SEC-047, a request: the same 202, body and headers (but the cookie's value) and the same one
 *   job with and without guest chats under the address; the cookie renewed both times; without a
 *   well-formed cookie 401 with a fresh one and nothing written, then 202; a cookie that no row
 *   holds gets its row; the code is an HMAC in the database and encrypted in the job, and neither
 *   the job nor a log line holds it or the address in clear; a new request ends the earlier code of
 *   the same browser and no other browser's.
 * - T-SEC-047, the refusals: a signed-in user's 422 `not_allowed` on `email` from both, with no
 *   cookie and no point; both are 503 and set no cookie while chat is off; the order of the checks;
 *   the members; the fourth request for an address in an hour, the eleventh in 24 hours and the
 *   eleventh of a network in an hour, 429 with and without chats.
 * - T-SEC-047, a try: the right code renews the cookie and opens every guest conversation under
 *   the address in that browser, and no account's, and marks each as proved (chat part C4, a wrong
 *   code marks none; the limit that this ends is tests/functional/messaging/message_waiting.spec.ts);
 *   another address verified later replaces the
 *   first; one same 422 for a wrong, an expired, a used, a replaced and an exhausted code, another
 *   browser's and another email's, and in a browser that asked for none; the fifth wrong try ends
 *   the code; a malformed code is no try; no known browser is 401 and sets no cookie.
 * - T-SEC-047 and T-SEC-046, a stranger's chat under somebody's address (07 §4.6): reading, a read
 *   mark, a retry and a refused write take nothing over; the owner's send or start does, and then
 *   the stranger gets 404 on every operation that names the conversation and the live channel's
 *   refusal, and the conversation leaves the stranger's list, while the owner's other browser that
 *   verified the address keeps it; a start by the stranger makes a conversation of its own, or is
 *   422 without `guest`; a send takes the browser's verified email from its row under the lock.
 *
 * The limiter store commits on its own connection, so each test deletes the keys it made
 * (`forgetMade`, `forgetChatGuests`, `forgetChatCodes`; docs/10 §3.3).
 */

const START = '/api/v1/conversations'
const CODE = `${START}/code`
const VERIFY = `${START}/code/verify`
const messagesPath = (conversationId: string) => `${START}/${conversationId}/messages`
const readPath = (conversationId: string) => `${START}/${conversationId}/read`

// The addresses a test used, whose limiter keys `forgetAll` deletes.
const emails: string[] = []

async function forgetAll() {
  await forgetMade()
  await forgetChatGuests()
  await forgetChatCodes(...emails.splice(0))
}

// An address of its own for each test: the limits are per address and committed.
function freshEmail() {
  const email = `sita-${randomUUID()}@example.com`
  emails.push(email)
  return email
}

const ask = (guest: ChatGuest, email: string, extra: Record<string, unknown> = {}) =>
  callWith(guest.client, guest.token, 'POST', CODE, { email, ...extra })

const verify = (guest: ChatGuest, email: string, code: string) =>
  callWith(guest.client, guest.token, 'POST', VERIFY, { email, code })

// Six digits that are not `code`.
const wrongOf = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')

// What the browser is sent, without what differs per request: the cookie, the request's ID, the
// date and the value of the Content-Security-Policy nonce.
function headersOf(response: { headers: Headers }) {
  const kept: [string, string][] = []
  response.headers.forEach((value, name) => {
    if (!['set-cookie', 'x-request-id', 'date'].includes(name)) {
      kept.push([name, value.replace(/'nonce-[^']+'/g, "'nonce-<nonce>'")])
    }
  })
  return Object.fromEntries(kept.sort(([a], [b]) => a.localeCompare(b)))
}

// The names of every cookie a response sets, sorted: what is set must not tell the two answers apart.
const cookieNames = (response: { headers: Headers }) =>
  response.headers
    .getSetCookie()
    .map((line) => line.slice(0, line.indexOf('=')))
    .sort()

// A `Set-Cookie` line without its date, and without the token that is the one thing that differs.
const cookieShape = (line: string, token: string) =>
  line.replace(token, '<token>').replace(/;\s*Expires=[^;]*/i, '')

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

const fields = (body: { errors?: { field: string; code: string }[] }) =>
  (body.errors ?? []).map((item) => [item.field, item.code])

async function rowCount(table: string) {
  const rows = await db.from(table).count('* as n')
  return Number(rows[0].n)
}

// What an answer, a read or a list holds, taken from the promise so that no member is read off an `await`.
const statusOf = (answer: Promise<{ status: number }>) => answer.then((value) => value.status)
const bodyOf = <T>(answer: Promise<{ body: T }>) => answer.then((value) => value.body)
const lengthOf = (rows: Promise<unknown[]>) => rows.then((value) => value.length)

const dispatchJobs = () => lengthOf(queued('notifications.dispatch'))

const attemptsOf = (codeId: string) => codeRow(codeId).then((row) => row.attempts as number)
const consumedAtOf = (codeId: string) =>
  codeRow(codeId).then((row) => row.consumed_at as Date | null)
const verifiedEmailOf = (visitorId: string) =>
  db
    .from('chat_visitors')
    .where('id', visitorId)
    .first()
    .then((row) => row.verified_email as string | null)

// What the code side of the database and the queue hold now, for "nothing was written".
async function written() {
  return {
    visitors: await rowCount('chat_visitors'),
    codes: await rowCount('chat_email_codes'),
    jobs: await dispatchJobs(),
  }
}

// Asks for a code and enters it: the browser holds `email` afterwards.
async function proves(guest: ChatGuest, email: string) {
  const asked = await ask(guest, email)
  if (asked.status !== 202)
    throw new Error(`requestChatCode answered ${asked.status}: ${asked.text}`)
  const live = await liveCodeOf(guest.id)
  const code = await codeInJob(live.id)
  const entered = await verify(guest, email, code)
  if (entered.status !== 200)
    throw new Error(`verifyChatCode answered ${entered.status}: ${entered.text}`)
  return code
}

const listIds = async (guest: ChatGuest) => {
  const list = await callWith(guest.client, guest.token, 'GET', START)
  if (list.status !== 200) throw new Error(`listMyConversations answered ${list.status}`)
  return (list.body.data as { id: string }[]).map((item) => item.id)
}

const sendBody = (text = 'Is it still in stock?') => ({
  client_message_id: randomUUID(),
  body: text,
})

test.group('T-SEC-047 requestChatCode', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SEC-047 a request answers the same 202, body and headers but the cookie’s value, and one dispatch job, with and without guest chats under the address; the cookie is renewed both times', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const withChats = freshEmail()
    const without = freshEmail()
    const a = await chatGuest()
    const b = await chatGuest()
    await guestChat(shop.id, { started_visitor_id: a.id, guest_email: withChats })

    const first = await ask(a, withChats)
    const second = await ask(b, without)
    assert.equal(first.status, 202, first.text)
    assert.equal(second.status, 202, second.text)
    assert.deepEqual(first.body, { data: { status: 'sent_if_known' } })
    assert.deepEqual(second.body, first.body)
    assert.deepEqual(headersOf(second), headersOf(first))
    // The cookies are compared by name too, every one a response sets and not only the chat's.
    assert.include(cookieNames(first), chatCookieNow())
    assert.deepEqual(cookieNames(second), cookieNames(first))

    // The cookie, renewed with each browser's own token and the same attributes.
    const renewedA = chatCookies(first)
    const renewedB = chatCookies(second)
    assert.lengthOf(renewedA, 1)
    assert.lengthOf(renewedB, 1)
    assert.equal(cookieValue(renewedA[0]), a.token)
    assert.equal(cookieValue(renewedB[0]), b.token)
    assert.equal(cookieShape(renewedA[0], a.token), cookieShape(renewedB[0], b.token))
    assert.match(renewedA[0], /;\s*Max-Age=31536000(;|$)/i)
    assert.match(renewedA[0], /;\s*HttpOnly/i)

    // The same one job each, of the same shape, and a code row each.
    const jobs = await codeJobsOf([a.id, b.id])
    assert.lengthOf(jobs, 2)
    for (const job of jobs) {
      assert.deepEqual(Object.keys(job.data).sort(), [
        'causation_id',
        'chat_email_code_id',
        'event',
        'request_id',
        'token_enc',
      ])
      assert.equal(job.data.event, 'chat_code.issued')
    }
    for (const guest of [a, b]) assert.isNotNull(await liveCodeOf(guest.id))
    // Each took one point of the three limits and of the call, and none says which address has chats.
    for (const address of [withChats, without]) {
      assert.equal(await pointsOf('chat_code_email', address), 1)
      assert.equal(await pointsOf('chat_code_email_day', address), 1)
    }
    assert.equal(await pointsOf('chat_code_ip', clientNetwork(a.client.ip)), 1)
    assert.equal(await pointsOf('chat_guest', a.hash.toString('hex')), 1)
  })

  test('T-SEC-047 without a well-formed cookie a request is 401 with a fresh one and nothing written, the same request again is 202, and a cookie that no row holds gets its row and keeps its token', async ({
    assert,
  }) => {
    const email = freshEmail()
    const client = await visitor()
    const before = await written()

    for (const token of [null, '', 'not-a-token']) {
      const answer = await callWith(client, token, 'POST', CODE, { email })
      assert.equal(answer.status, 401, answer.text)
      assert.equal(answer.body.code, 'UNAUTHENTICATED')
      const cookies = chatCookies(answer)
      assert.lengthOf(cookies, 1)
      assert.isNotNull(chatTokenHash(cookieValue(cookies[0])))
      assert.deepEqual(await written(), before)
    }
    // The 401 took no point of the code's limits.
    assert.isNull(await pointsOf('chat_code_email', email))
    assert.isNull(await pointsOf('chat_code_ip', clientNetwork(client.ip)))

    // The cookie it gave, sent again with the request: the row is made and the token is kept.
    const fresh = chatCookies(await callWith(client, null, 'POST', CODE, { email }))
    const token = cookieValue(fresh[0])
    limitKeyOf(token)
    assert.isNull(await db.from('chat_visitors').where('token_hash', chatTokenHash(token)!).first())
    const accepted = await callWith(client, token, 'POST', CODE, { email })
    assert.equal(accepted.status, 202, accepted.text)
    const row = await db.from('chat_visitors').where('token_hash', chatTokenHash(token)!).first()
    assert.isNotNull(row)
    const renewed = chatCookies(accepted)
    assert.lengthOf(renewed, 1)
    assert.equal(cookieValue(renewed[0]), token)
    assert.isNotNull(await liveCodeOf(row.id))
    assert.deepEqual(await written(), {
      visitors: before.visitors + 1,
      codes: before.codes + 1,
      jobs: before.jobs + 1,
    })
  })

  test('T-SEC-047 the code is an HMAC in the database and encrypted in the job, and neither the job nor a log line holds it or the address in clear', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const email = freshEmail()
    const guest = await chatGuest()
    await guestChat(shop.id, { started_visitor_id: guest.id, guest_email: email })

    let answer: Awaited<ReturnType<typeof ask>> | undefined
    const lines = await captureLogs(async () => {
      answer = await ask(guest, email)
    })
    assert.equal(answer?.status, 202)

    const row = await liveCodeOf(guest.id)
    const code = await codeInJob(row.id)
    assert.match(code, /^[0-9]{6}$/)
    // The database holds the keyed hash of the code and not the code.
    assert.isTrue((row.code_hash as Buffer).equals(chatCodeHash(hmacKeys.chatCode.release(), code)))
    assert.equal(row.email, email)
    assert.equal(row.attempts, 0)
    const lives = await db.rawQuery(
      `SELECT extract(epoch FROM expires_at - created_at)::int AS seconds FROM chat_email_codes WHERE id = ?`,
      [row.id]
    )
    assert.equal(lives.rows[0].seconds, 600)

    // The job names the row and carries the code only encrypted for this purpose and no other.
    const [job] = await codeJobsOf([guest.id])
    const payload = JSON.stringify(job.data)
    assert.notInclude(payload, code)
    assert.notInclude(payload, email)
    assert.notInclude(payload, guest.token)
    assert.equal(job.data.chat_email_code_id, row.id)
    // A log line holds neither, and none holds the token.
    const output = writtenAs(lines)
    for (const secret of [code, email, guest.token]) assert.notInclude(output, secret)
    assert.notInclude(answer!.text, code)
  })

  test('T-SEC-047 a new request ends the earlier code of the same browser and no other browser’s', async ({
    assert,
  }) => {
    const email = freshEmail()
    const a = await chatGuest()
    const b = await chatGuest()
    assert.equal(await statusOf(ask(a, email)), 202)
    assert.equal(await statusOf(ask(b, email)), 202)
    const firstOfA = await liveCodeOf(a.id)
    const ofB = await liveCodeOf(b.id)

    assert.equal(await statusOf(ask(a, email)), 202)
    const secondOfA = await liveCodeOf(a.id)
    assert.notEqual(secondOfA.id, firstOfA.id)
    assert.isNotNull(await consumedAtOf(firstOfA.id), 'the earlier code of this browser is ended')
    assert.isNull(await consumedAtOf(ofB.id), 'another browser’s is not')
    assert.lengthOf(
      await db.from('chat_email_codes').where('visitor_id', a.id).whereNull('consumed_at'),
      1
    )

    // The ended code does not work, B's still does, and the new one of A does.
    const ended = await verify(a, email, await codeInJob(firstOfA.id))
    assert.equal(ended.status, 422, ended.text)
    const theirs = await verify(b, email, await codeInJob(ofB.id))
    assert.equal(theirs.status, 200, theirs.text)
    const mine = await verify(a, email, await codeInJob(secondOfA.id))
    assert.equal(mine.status, 200, mine.text)
  })
})

test.group('T-SEC-047 the refusals of the two operations', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SEC-047 from a signed-in user both are 422 not_allowed on email, whatever the rest holds, with no cookie asked for or set, no point of the code’s limits, and nothing sent', async ({
    assert,
  }) => {
    const { user, client } = await customer()
    const holder = await chatGuest()
    const email = freshEmail()
    const before = await written()

    // With no cookie, with a guest's cookie, and with a body that is wrong in other ways.
    for (const token of [null, holder.token]) {
      for (const [path, body] of [
        [CODE, { email }],
        [CODE, { email: 'not-an-email', unknown: true }],
        [CODE, {}],
        [VERIFY, { email, code: '123456' }],
        [VERIFY, { code: 'abc', unknown: true }],
      ] as const) {
        const answer = await callWith(client, token, 'POST', path, body)
        assert.equal(answer.status, 422, answer.text)
        assert.equal(answer.body.code, 'VALIDATION_FAILED')
        assert.deepEqual(fields(answer.body), [['email', 'not_allowed']])
        assert.lengthOf(chatCookies(answer), 0, 'no cookie is set for a signed-in user')
      }
    }
    assert.deepEqual(await written(), before)
    assert.isNull(await pointsOf('chat_code_email', email))
    assert.isNull(await pointsOf('chat_code_email_day', email))
    assert.isNull(await pointsOf('chat_code_ip', clientNetwork(client.ip)))
    // The call took its point of `api_user`, and none of the guest limits.
    assert.equal(await pointsOf('api_user', user.id), 10)
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(client.ip)))
    assert.isNull(await pointsOf('chat_guest', holder.hash.toString('hex')))
  })

  test('T-SEC-047 from a browser no row names verifyChatCode is 401 and sets no cookie', async ({
    assert,
  }) => {
    const guest = await visitor()
    const email = freshEmail()
    const before = await written()
    for (const token of [null, '', 'abc', newChatToken()]) {
      const answer = await callWith(guest, token, 'POST', VERIFY, { email, code: '123456' })
      assert.equal(answer.status, 401, answer.text)
      assert.equal(answer.body.code, 'UNAUTHENTICATED')
      assert.lengthOf(chatCookies(answer), 0)
    }
    assert.deepEqual(await written(), before)
    assert.equal(await pointsOf('chat_guest_ip', clientNetwork(guest.ip)), 4)
  })

  test('T-SEC-047 while chat is off both are 503 and set no cookie, from a known browser and from one with none', async ({
    assert,
  }) => {
    const known = await chatGuest()
    const none = await visitor()
    const email = freshEmail()
    await setSetting('chat_enabled', false)
    const before = await written()
    const answers = [
      await ask(known, email),
      await callWith(none, null, 'POST', CODE, { email }),
      await verify(known, email, '123456'),
    ]
    for (const answer of answers) {
      assert.equal(answer.status, 503, answer.text)
      assert.equal(answer.body.code, 'PROVIDER_UNAVAILABLE')
      assert.equal(answer.body.detail, 'Chat is paused.')
      assert.lengthOf(chatCookies(answer), 0)
    }
    assert.deepEqual(await written(), before)
    assert.isNull(await pointsOf('chat_code_email', email))
  })

  test('T-SEC-047 the order of the checks of a request: the call limit, the switch, the cookie, then the body, then the three limits', async ({
    assert,
  }) => {
    const known = await chatGuest()
    const email = freshEmail()

    // The call limit comes first, even while chat is paused.
    await setSetting('chat_enabled', false)
    await rateLimiter('chat_guest').set(
      rateLimitKey('chat_guest', known.hash.toString('hex')),
      300,
      '1 minute'
    )
    const limited = await ask(known, email)
    assert.equal(limited.status, 429, limited.text)
    assert.isNotNull(limited.headers.get('retry-after'))
    await rateLimiter('chat_guest').delete(rateLimitKey('chat_guest', known.hash.toString('hex')))

    // The switch comes before the cookie and the body.
    const none = await visitor()
    const paused = await callWith(none, null, 'POST', CODE, { nonsense: 1 })
    assert.equal(paused.status, 503, paused.text)
    await setSetting('chat_enabled', true)
    // The 401 for no cookie comes before the body, and the body before the limits.
    const noCookie = await callWith(none, null, 'POST', CODE, { nonsense: 1 })
    assert.equal(noCookie.status, 401, noCookie.text)
    const body = await ask(known, email, { nonsense: 1 })
    assert.equal(body.status, 422, body.text)
    assert.deepEqual(fields(body.body), [['nonsense', 'unknown_field']])
    assert.isNull(await pointsOf('chat_code_ip', clientNetwork(known.client.ip)))
    assert.isNull(await pointsOf('chat_code_email', email))
  })

  test('T-SEC-047 the members: another member, a bad email and a code of another shape are 422 on the member, nothing is written, and a malformed code counts no try', async ({
    assert,
  }) => {
    const guest = await chatGuest()
    const email = freshEmail()
    const before = await written()

    assert.deepEqual(fields(await bodyOf(ask(guest, email, { code: '123456' }))), [
      ['code', 'unknown_field'],
    ])
    assert.deepEqual(fields(await bodyOf(callWith(guest.client, guest.token, 'POST', CODE, {}))), [
      ['email', 'required'],
    ])
    for (const bad of ['nobody', 'nobody@example.invalid', `${'a'.repeat(250)}@x.co`]) {
      const answer = await callWith(guest.client, guest.token, 'POST', CODE, { email: bad })
      assert.equal(answer.status, 422, bad)
      assert.equal(fields(answer.body)[0][0], 'email')
    }
    assert.deepEqual(await written(), before)
    assert.lengthOf(chatCookies(await ask(guest, email, { code: '123456' })), 0)

    // A request, then a try with a code of another shape: 422 on `code`, and the code's tries stay at none.
    assert.equal(await statusOf(ask(guest, email)), 202)
    const live = await liveCodeOf(guest.id)
    const shapes: [unknown, string][] = [
      ['12345', 'regex'],
      ['1234567', 'regex'],
      ['abcdef', 'regex'],
      ['', 'required'],
      [123456, 'string'],
    ]
    for (const [shape, code] of shapes) {
      const answer = await callWith(guest.client, guest.token, 'POST', VERIFY, {
        email,
        code: shape,
      })
      assert.equal(answer.status, 422, answer.text)
      assert.deepEqual(fields(answer.body), [['code', code]])
      assert.lengthOf(chatCookies(answer), 0)
    }
    const extra = await callWith(guest.client, guest.token, 'POST', VERIFY, {
      email,
      code: '123456',
      extra: 1,
    })
    assert.deepEqual(fields(extra.body), [['extra', 'unknown_field']])
    assert.equal(await attemptsOf(live.id), 0)
    // The code is trimmed, as an email and a name are.
    const typed = await verify(guest, email, ` ${await codeInJob(live.id)} `)
    assert.equal(typed.status, 200, typed.text)
  })

  test('T-SEC-047 the fourth request for one address in an hour answers 429, with and without chats, and renews nothing', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const withChats = freshEmail()
    const without = freshEmail()
    const guest = await chatGuest()
    await guestChat(shop.id, { started_visitor_id: guest.id, guest_email: withChats })

    for (const email of [withChats, without]) {
      for (let request = 1; request <= 3; request++) {
        assert.equal(await statusOf(ask(guest, email)), 202)
      }
      const jobs = await lengthOf(codeJobsOf([guest.id]))
      const refused = await ask(guest, email)
      assert.equal(refused.status, 429, refused.text)
      assert.equal(refused.body.code, 'RATE_LIMITED')
      assert.isNotNull(refused.headers.get('retry-after'))
      assert.lengthOf(chatCookies(refused), 0)
      assert.lengthOf(await codeJobsOf([guest.id]), jobs, 'no code was made')
      // The address's day limit counted the three that passed, and the network's the four, whichever.
      assert.equal(await pointsOf('chat_code_email_day', email), 3)
    }
    assert.equal(await pointsOf('chat_code_ip', clientNetwork(guest.client.ip)), 8)
  })

  test('T-SEC-047 the eleventh request for one address in 24 hours and the eleventh of one network in an hour answer 429, with and without chats, each taking no later point', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const withChats = freshEmail()
    const without = freshEmail()
    const guest = await chatGuest()
    await guestChat(shop.id, { started_visitor_id: guest.id, guest_email: withChats })
    const network = clientNetwork(guest.client.ip)

    // Ten in 24 hours are spent: the next is refused by the day's limit, which comes last.
    for (const email of [withChats, without]) {
      await rateLimiter('chat_code_email_day').set(
        rateLimitKey('chat_code_email_day', email),
        10,
        '24 hours'
      )
      const refused = await ask(guest, email)
      assert.equal(refused.status, 429, refused.text)
      assert.equal(refused.body.code, 'RATE_LIMITED')
      assert.lengthOf(chatCookies(refused), 0)
    }
    assert.equal(await pointsOf('chat_code_email', withChats), 1, 'it took its earlier points')
    assert.lengthOf(await codeJobsOf([guest.id]), 0)

    // Ten of the network in an hour are spent: the next is refused first, and takes none of the others.
    const fresh = freshEmail()
    await rateLimiter('chat_code_ip').set(rateLimitKey('chat_code_ip', network), 10, '1 hour')
    for (const email of [withChats, fresh]) {
      const refused = await ask(guest, email)
      assert.equal(refused.status, 429, refused.text)
      assert.isNotNull(refused.headers.get('retry-after'))
    }
    assert.isNull(await pointsOf('chat_code_email', fresh))
    assert.lengthOf(await codeJobsOf([guest.id]), 0)
  })
})

test.group('T-SEC-047 verifyChatCode', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SEC-047 the right code renews the cookie and opens every guest conversation under the address in that browser, and no account’s, no other address’s and nobody else’s', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const other = await activeShop()
    const email = freshEmail()
    const elsewhere = freshEmail()
    const sita = await chatGuest()
    const first = await chatGuest()
    const second = await chatGuest()
    const unrelated = await chatGuest()
    const { user } = await customer()
    const here = await guestChat(shop.id, { started_visitor_id: first.id, guest_email: email })
    const there = await guestChat(other.id, { started_visitor_id: second.id, guest_email: email })
    const closed = await guestChat(shop.id, { started_visitor_id: null, guest_email: email })
    const unrelatedChat = await guestChat(shop.id, {
      started_visitor_id: unrelated.id,
      guest_email: elsewhere,
    })
    const mine = await guestChat(other.id, {
      started_visitor_id: sita.id,
      guest_email: freshEmail(),
    })
    // An account's conversation holds no guest column, so no address can match it.
    const account = await insertConversation(shop.id, { customer_user_id: user.id })

    assert.deepEqual(await listIds(sita), [mine.id])
    assert.equal(
      await statusOf(callWith(sita.client, sita.token, 'GET', messagesPath(here.id))),
      404
    )

    // The browser asks, and enters the code.
    assert.equal(await statusOf(ask(sita, email)), 202)
    const live = await liveCodeOf(sita.id)
    const code = await codeInJob(live.id)
    const entered = await verify(sita, email, code)
    assert.equal(entered.status, 200, entered.text)
    assert.deepEqual(entered.body, { data: { verified: true } })
    const renewed = chatCookies(entered)
    assert.lengthOf(renewed, 1)
    assert.equal(cookieValue(renewed[0]), sita.token)

    // The browser holds the address, the code is spent, and the chats under it open here.
    const browser = await db.from('chat_visitors').where('id', sita.id).first()
    assert.equal(browser.verified_email, email)
    assert.isNotNull(browser.verified_at)
    const spent = await codeRow(live.id)
    assert.isNotNull(spent.consumed_at)
    assert.equal(spent.attempts, 1, 'the right try counts too')
    assert.sameMembers(await listIds(sita), [mine.id, here.id, there.id, closed.id])
    assert.notInclude(await listIds(sita), unrelatedChat.id)
    assert.notInclude(await listIds(sita), account.id)
    for (const opened of [here, there, closed]) {
      const read = await callWith(sita.client, sita.token, 'GET', messagesPath(opened.id))
      assert.equal(read.status, 200, read.text)
    }
    for (const closedOff of [unrelatedChat.id, account.id]) {
      const refused = await callWith(sita.client, sita.token, 'GET', messagesPath(closedOff))
      assert.equal(refused.status, 404, refused.text)
    }
    // The other browsers did not gain anything: the first still reads only its own.
    assert.deepEqual(await listIds(first), [here.id])
  })

  test('T-SEC-047 the right code marks every guest conversation under the address as proved and keeps the time of one that was proved already, and a wrong one marks none, nor a chat of another address or an account’s (chat part C4)', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const email = freshEmail()
    const sita = await chatGuest()
    const starter = await chatGuest()
    const here = await guestChat(shop.id, { started_visitor_id: starter.id, guest_email: email })
    const closed = await guestChat(shop.id, { started_visitor_id: null, guest_email: email })
    const earlier = new Date('2026-12-01T10:00:00.000Z')
    const already = await guestChat(shop.id, {
      started_visitor_id: starter.id,
      guest_email: email,
      guest_email_proved_at: earlier,
    })
    const elsewhere = await guestChat(shop.id, {
      started_visitor_id: sita.id,
      guest_email: freshEmail(),
    })
    const { user } = await customer()
    const account = await insertConversation(shop.id, { customer_user_id: user.id })
    const provedAt = (conversationId: string) =>
      db
        .from('conversations')
        .where('id', conversationId)
        .firstOrFail()
        .then((row) => row.guest_email_proved_at as Date | null)

    assert.equal(await statusOf(ask(sita, email)), 202)
    const live = await liveCodeOf(sita.id)
    const code = await codeInJob(live.id)

    // A wrong code proves nothing.
    assert.equal(await statusOf(verify(sita, email, wrongOf(code))), 422)
    for (const chat of [here, closed, elsewhere, account]) {
      assert.isNull(await provedAt(chat.id))
    }

    const entered = await verify(sita, email, code)
    assert.equal(entered.status, 200, entered.text)
    assert.isNotNull(await provedAt(here.id))
    assert.isNotNull(await provedAt(closed.id))
    // A chat that was proved already keeps the time it was proved at.
    const keptAt = await provedAt(already.id)
    assert.equal(keptAt?.getTime(), earlier.getTime())
    // Another address's chat and an account's are not under this address.
    assert.isNull(await provedAt(elsewhere.id))
    assert.isNull(await provedAt(account.id))
  })

  test('T-SEC-047 the right code opens every chat under the address but one that the shop has blocked and whose block does not follow the customer: that one is 404, though it is marked as proved like the others (chat part C6) [T-SEC-050]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const email = freshEmail()
    const sita = await chatGuest()
    const starter = await chatGuest()
    const under = { started_visitor_id: starter.id, guest_email: email }
    const blocked = { ...under, shop_blocked_at: db.raw('clock_timestamp()') }
    const open = await guestChat(shop.id, under)
    const follows = await guestChat(shop.id, { ...blocked, shop_block_follows_customer: true })
    const kept = await guestChat(shop.id, blocked)

    await proves(sita, email)
    assert.sameMembers(await listIds(sita), [open.id, follows.id])
    const gone = await callWith(sita.client, sita.token, 'GET', messagesPath(kept.id))
    assert.equal(gone.status, 404, gone.text)
    const rows = await db
      .from('conversations')
      .whereIn('id', [open.id, follows.id, kept.id])
      .select('id', 'guest_email_proved_at', 'shop_block_follows_customer')
    assert.lengthOf(rows, 3)
    for (const row of rows) {
      assert.isNotNull(row.guest_email_proved_at)
      assert.equal(row.shop_block_follows_customer, row.id === follows.id, 'as the block set it')
    }
  })

  test('T-SEC-047 an address verified later replaces the first, and the chats under the first that other browsers started then answer 404', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const x = freshEmail()
    const y = freshEmail()
    const sita = await chatGuest()
    const starter = await chatGuest()
    const underX = await guestChat(shop.id, { started_visitor_id: starter.id, guest_email: x })
    const underY = await guestChat(shop.id, { started_visitor_id: starter.id, guest_email: y })
    const ownUnderX = await guestChat(shop.id, { started_visitor_id: sita.id, guest_email: x })

    await proves(sita, x)
    assert.sameMembers(await listIds(sita), [underX.id, ownUnderX.id])
    await proves(sita, y)
    const browser = await db.from('chat_visitors').where('id', sita.id).first()
    assert.equal(browser.verified_email, y)
    // Those the browser started stay; the first address's chats that another started do not.
    assert.sameMembers(await listIds(sita), [underY.id, ownUnderX.id])
    const gone = await callWith(sita.client, sita.token, 'GET', messagesPath(underX.id))
    assert.equal(gone.status, 404, gone.text)
    const sent = await callWith(
      sita.client,
      sita.token,
      'POST',
      messagesPath(underX.id),
      sendBody()
    )
    assert.equal(sent.status, 404, sent.text)
  })

  test('T-SEC-047 a wrong, an expired, a used, a replaced and an exhausted code, another browser’s, another email’s and any code in a browser that asked for none answer one same 422, body included', async ({
    assert,
  }) => {
    const answers: { label: string; status: number; body: Record<string, unknown> }[] = []
    const record = (label: string, answer: { status: number; body: Record<string, unknown> }) =>
      answers.push({ label, status: answer.status, body: withoutRequestId(answer.body) })
    // Each case has an address of its own: three requests an hour are all one address may make.
    const asked = async (guest: ChatGuest, email: string) => {
      await ask(guest, email)
      const live = await liveCodeOf(guest.id)
      return { id: live.id as string, code: await codeInJob(live.id) }
    }

    // Wrong.
    const wrongEmail = freshEmail()
    const wrongGuest = await chatGuest()
    const wrong = await asked(wrongGuest, wrongEmail)
    record('wrong', await verify(wrongGuest, wrongEmail, wrongOf(wrong.code)))

    // Expired.
    const expiredEmail = freshEmail()
    const expiredGuest = await chatGuest()
    const expired = await asked(expiredGuest, expiredEmail)
    await db
      .from('chat_email_codes')
      .where('id', expired.id)
      .update({ expires_at: db.raw(`now() - interval '1 second'`) })
    record('expired', await verify(expiredGuest, expiredEmail, expired.code))

    // Used: the same code twice; the first is 200, and the browser stays verified.
    const usedEmail = freshEmail()
    const usedGuest = await chatGuest()
    const used = await asked(usedGuest, usedEmail)
    assert.equal(await statusOf(verify(usedGuest, usedEmail, used.code)), 200)
    record('used', await verify(usedGuest, usedEmail, used.code))
    assert.equal(
      await verifiedEmailOf(usedGuest.id),
      usedEmail,
      'a repeat after a lost answer leaves it verified'
    )

    // Replaced: the earlier code of a browser that asked again.
    const replacedEmail = freshEmail()
    const replacedGuest = await chatGuest()
    const replaced = await asked(replacedGuest, replacedEmail)
    await ask(replacedGuest, replacedEmail)
    record('replaced', await verify(replacedGuest, replacedEmail, replaced.code))

    // Exhausted: five wrong tries, then the right one.
    const exhaustedEmail = freshEmail()
    const exhaustedGuest = await chatGuest()
    const exhausted = await asked(exhaustedGuest, exhaustedEmail)
    for (let attempt = 0; attempt < 5; attempt++) {
      await verify(exhaustedGuest, exhaustedEmail, wrongOf(exhausted.code))
    }
    record('exhausted', await verify(exhaustedGuest, exhaustedEmail, exhausted.code))

    // Another browser's code, tried in a browser that has none of its own, and then any code there.
    const askerEmail = freshEmail()
    const askerGuest = await chatGuest()
    const triedGuest = await chatGuest()
    const askers = await asked(askerGuest, askerEmail)
    record('another browser’s', await verify(triedGuest, askerEmail, askers.code))
    assert.equal(await attemptsOf(askers.id), 0, 'it was no try of the asker’s code')
    record('none asked for', await verify(triedGuest, askerEmail, '123456'))

    // Another email: the right code of this browser, with another address.
    const otherGuest = await chatGuest()
    const other = await asked(otherGuest, freshEmail())
    record('another email', await verify(otherGuest, freshEmail(), other.code))
    assert.equal(await attemptsOf(other.id), 0, 'no try was counted for another address')

    const [first, ...rest] = answers
    assert.equal(first.status, 422)
    assert.equal(first.body.code, 'VALIDATION_FAILED')
    assert.deepEqual(first.body.errors, [
      { field: 'code', code: 'code_incorrect', message: first.body.detail },
    ])
    for (const answer of rest) {
      assert.equal(answer.status, first.status, answer.label)
      assert.deepEqual(answer.body, first.body, answer.label)
    }
    assert.lengthOf(answers, 8)
  })

  test('T-SEC-047 the fifth wrong try ends the code: the right code after it is 422, and a new request makes a code that works', async ({
    assert,
  }) => {
    const email = freshEmail()
    const guest = await chatGuest()
    await ask(guest, email)
    const live = await liveCodeOf(guest.id)
    const code = await codeInJob(live.id)

    for (let attempt = 1; attempt <= 4; attempt++) {
      const wrong = await verify(guest, email, wrongOf(code))
      assert.equal(wrong.status, 422, wrong.text)
      assert.equal(await attemptsOf(live.id), attempt, 'a wrong try stays counted')
      assert.lengthOf(chatCookies(wrong), 0, 'a refusal renews nothing')
    }
    // The fifth wrong try ends it, and so the right code is not even compared.
    assert.equal(await statusOf(verify(guest, email, wrongOf(code))), 422)
    assert.equal(await statusOf(verify(guest, email, code)), 422)
    assert.equal(await attemptsOf(live.id), 5)
    assert.isNull(await verifiedEmailOf(guest.id))

    // The guest asks for a new code, which works.
    assert.equal(await statusOf(ask(guest, email)), 202)
    const next = await liveCodeOf(guest.id)
    assert.notEqual(next.id, live.id)
    assert.equal(await statusOf(verify(guest, email, await codeInJob(next.id))), 200)
    // The fourth right try would have counted as the fifth: the last try may still be the right one.
    const email2 = freshEmail()
    assert.equal(await statusOf(ask(guest, email2)), 202)
    const last = await liveCodeOf(guest.id)
    const lastCode = await codeInJob(last.id)
    for (let attempt = 0; attempt < 4; attempt++) await verify(guest, email2, wrongOf(lastCode))
    assert.equal(await statusOf(verify(guest, email2, lastCode)), 200)
  })

  test('T-SEC-047 neither the code, the wrong one, the address nor the token is in a log line of a wrong try and a right one', async ({
    assert,
  }) => {
    const email = freshEmail()
    const guest = await chatGuest()
    assert.equal(await statusOf(ask(guest, email)), 202)
    const live = await liveCodeOf(guest.id)
    const code = await codeInJob(live.id)
    const wrong = wrongOf(code)

    const statuses: number[] = []
    const lines = await captureLogs(async () => {
      statuses.push(await statusOf(verify(guest, email, wrong)))
      statuses.push(await statusOf(verify(guest, email, code)))
    })
    assert.deepEqual(statuses, [422, 200])
    const output = writtenAs(lines)
    for (const secret of [code, wrong, email, guest.token]) assert.notInclude(output, secret)
  })
})

test.group('T-SEC-047 a stranger’s chat under somebody’s address', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  // The stranger starts a chat under Sita's typed address, and Sita proves the address in a browser.
  async function strangers() {
    const shop = await activeShop()
    const email = freshEmail()
    const stranger = await chatGuest()
    const sita = await chatGuest()
    const other = await chatGuest()
    const started = await callWith(stranger.client, stranger.token, 'POST', START, {
      shop_slug: shop.slug,
      entry_point: 'cart',
      item: null,
      client_message_id: randomUUID(),
      body: 'I pretend to be Sita',
      guest: { name: 'Not Sita', email, age_confirmed: true },
    })
    if (started.status !== 201) throw new Error(`startConversation answered ${started.status}`)
    const chat = {
      id: started.body.data.conversation_id as string,
      messageId: started.body.data.message.id as string,
    }
    await proves(sita, email)
    return { shop, email, stranger, sita, other, chat }
  }
  const startedBy = (conversationId: string) =>
    db
      .from('conversations')
      .where('id', conversationId)
      .first()
      .then((row) => row.started_visitor_id as string | null)

  test('T-SEC-047 reading, a read mark, a retry and a refused write take nothing over; the owner’s send does, and then the stranger gets 404 on every operation that names the chat and the conversation leaves their list', async ({
    assert,
  }) => {
    const { shop, email, stranger, sita, other, chat } = await strangers()
    const asSita = (method: string, path: string, body?: unknown) =>
      callWith(sita.client, sita.token, method, path, body)
    const asStranger = (method: string, path: string, body?: unknown) =>
      callWith(stranger.client, stranger.token, method, path, body)
    const pinned = () => startedBy(chat.id)
    assert.equal(await pinned(), stranger.id)

    // The owner reads it, marks it read, and sends the stranger's own message key again: nothing changes hands.
    assert.sameMembers(await listIds(sita), [chat.id])
    assert.equal(await statusOf(asSita('GET', messagesPath(chat.id))), 200)
    const marked = await asSita('POST', readPath(chat.id), { last_message_id: chat.messageId })
    assert.equal(marked.status, 204, marked.text)
    const stolen = await db
      .from('conversation_messages')
      .where('id', chat.messageId)
      .select('client_message_id')
      .first()
    const retried = await asSita('POST', messagesPath(chat.id), {
      client_message_id: stolen.client_message_id,
      body: 'again',
    })
    assert.equal(retried.status, 200, retried.text)
    assert.equal(retried.body.data.id, chat.messageId)
    const startRetry = await asSita('POST', START, {
      shop_slug: shop.slug,
      entry_point: 'cart',
      item: null,
      client_message_id: stolen.client_message_id,
      body: 'again',
    })
    assert.equal(startRetry.status, 200, startRetry.text)
    assert.equal(startRetry.body.data.message.id, chat.messageId)
    assert.equal(await pinned(), stranger.id, 'a read, a mark and two retries took nothing over')

    // A refused write takes nothing over either: the shop is not active.
    await setShopStatus(shop.id, 'suspended')
    const refused = await asSita('POST', messagesPath(chat.id), sendBody('Hello?'))
    assert.equal(refused.status, 403, refused.text)
    await db.from('shops').where('id', shop.id).update({ status: 'active', suspension_mode: null })
    const invalid = await asSita('POST', messagesPath(chat.id), {
      client_message_id: 'x',
      body: 'Hi',
    })
    assert.equal(invalid.status, 422, invalid.text)
    assert.equal(await pinned(), stranger.id, 'a refused write took nothing over')
    // Until now the stranger still has it.
    assert.equal(await statusOf(asStranger('GET', messagesPath(chat.id))), 200)
    assert.sameMembers(await listIds(stranger), [chat.id])

    // The owner's send takes it over, before the message and in the same step.
    const sent = await asSita('POST', messagesPath(chat.id), sendBody('Yes, this is Sita'))
    assert.equal(sent.status, 201, sent.text)
    assert.equal(await pinned(), sita.id)

    // The stranger: 404 with the body of an unknown ID on every operation that names the chat.
    const unknown = await asStranger('GET', messagesPath(randomUUID()))
    const answers = [
      await asStranger('GET', messagesPath(chat.id)),
      await asStranger('POST', messagesPath(chat.id), sendBody('Still here?')),
      await asStranger('POST', readPath(chat.id), { last_message_id: sent.body.data.id }),
    ]
    for (const answer of answers) {
      assert.equal(answer.status, 404, answer.text)
      assert.deepEqual(withoutRequestId(answer.body), withoutRequestId(unknown.body))
    }
    assert.isFalse(
      await conversationFollowable(
        { kind: 'guest', visitorId: stranger.id, verifiedEmail: null, openedIds: [] },
        chat.id
      ),
      'the live channel refuses the stranger'
    )
    assert.isTrue(
      await conversationFollowable(
        { kind: 'guest', visitorId: sita.id, verifiedEmail: email, openedIds: [] },
        chat.id
      )
    )
    // It leaves the stranger's list, and the stranger wrote nothing after the take-over.
    assert.notInclude(await listIds(stranger), chat.id)
    const texts = await db
      .from('conversation_messages')
      .where('conversation_id', chat.id)
      .select('body', 'author_user_id')
    assert.notInclude(
      texts.map((row) => row.body),
      'Still here?'
    )

    // Sita's other browser that has proved the address keeps the chat, and so does Sita's first.
    await proves(other, email)
    assert.equal(
      await statusOf(callWith(other.client, other.token, 'GET', messagesPath(chat.id))),
      200
    )
    assert.equal(await statusOf(asSita('GET', messagesPath(chat.id))), 200)
  })

  test('T-SEC-047 the owner’s start takes the chat over too, and the stranger’s start makes a conversation of its own, or is 422 without guest, and writes nothing in the first', async ({
    assert,
  }) => {
    const { shop, email, stranger, sita, chat } = await strangers()
    const before = await db.from('conversation_messages').where('conversation_id', chat.id)

    // Sita starts a chat with the shop: it is the newest chat under her address, which a start reuses.
    const start = await callWith(sita.client, sita.token, 'POST', START, {
      shop_slug: shop.slug,
      entry_point: 'cart',
      item: null,
      client_message_id: randomUUID(),
      body: 'Is the kurta in stock?',
    })
    assert.equal(start.status, 200, start.text)
    assert.equal(start.body.data.conversation_id, chat.id)
    assert.equal(await startedBy(chat.id), sita.id)

    // The stranger no longer has a chat with the shop: without `guest` it is 422, with it a chat of its own.
    const withoutGuest = await callWith(stranger.client, stranger.token, 'POST', START, {
      shop_slug: shop.slug,
      entry_point: 'cart',
      item: null,
      client_message_id: randomUUID(),
      body: 'Hello?',
    })
    assert.equal(withoutGuest.status, 422, withoutGuest.text)
    assert.deepEqual(fields(withoutGuest.body), [['guest', 'required']])
    const own = await callWith(stranger.client, stranger.token, 'POST', START, {
      shop_slug: shop.slug,
      entry_point: 'cart',
      item: null,
      client_message_id: randomUUID(),
      body: 'A chat of my own',
      guest: { name: 'Not Sita', email, age_confirmed: true },
    })
    assert.equal(own.status, 201, own.text)
    assert.notEqual(own.body.data.conversation_id, chat.id)
    assert.deepEqual(await listIds(stranger), [own.body.data.conversation_id])
    const after = await db.from('conversation_messages').where('conversation_id', chat.id)
    assert.lengthOf(after, before.length + 1, 'only Sita’s own message was added to the first chat')
    assert.notInclude(
      after.map((row) => row.body),
      'A chat of my own'
    )
  })

  test('T-SEC-047 a send takes the browser’s verified email from its row under the lock, not from the caller’s read, and answers 401 when the row is gone', async ({
    assert,
  }) => {
    const { email, stranger, sita, chat } = await strangers()
    // The caller's read is stale: the browser's row now holds another address.
    await db.from('chat_visitors').where('id', sita.id).update({ verified_email: freshEmail() })
    const stale = await sendMessage({
      customer: { kind: 'guest', visitorId: sita.id, verifiedEmail: email, openedIds: [] },
      conversationId: chat.id,
      clientMessageId: randomUUID(),
      body: 'Too late',
    }).catch((reason: unknown) => reason)
    assert.instanceOf(stale, DomainError)
    assert.equal((stale as DomainError).problemCode, 'NOT_FOUND')
    assert.equal(await startedBy(chat.id), stranger.id, 'nothing was taken over')

    // The row gone: 401 and nothing written.
    await db.from('chat_visitors').where('id', sita.id).delete()
    const messages = await db.from('conversation_messages').where('conversation_id', chat.id)
    const gone = await sendMessage({
      customer: { kind: 'guest', visitorId: sita.id, verifiedEmail: email, openedIds: [] },
      conversationId: chat.id,
      clientMessageId: randomUUID(),
      body: 'Nobody home',
    }).catch((reason: unknown) => reason)
    assert.instanceOf(gone, DomainError)
    assert.equal((gone as DomainError).problemCode, 'UNAUTHENTICATED')
    assert.lengthOf(
      await db.from('conversation_messages').where('conversation_id', chat.id),
      messages.length
    )
    assert.equal(await startedBy(chat.id), stranger.id)
  })
})
