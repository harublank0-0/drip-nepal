import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import { runtime } from '#config/runtime'
import { conversationChannel, newChatToken } from '#modules/messaging/queries'
import { liveStreamOpener } from '#modules/platform/live_streams'
import { clientNetwork, rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import { resetChatEnabledCache } from '#modules/platform/settings'
import {
  callWith,
  chatCookieNow,
  chatCookies,
  chatGuest,
  chatVisitor,
  codeInJob,
  cookieValue,
  forgetChatCodes,
  forgetChatGuests,
  guestChat,
  liveCodeOf,
  pointsOf,
  type ChatGuest,
} from '#tests/support/chat_guests'
import { customer, forgetMade, setSetting, visitor } from '#tests/support/checkout'
import { forgetKeys } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop } from '#tests/support/listings'
import { chatSwitchedOn, withStream } from '#tests/support/live'
import { emailCodeValues, insertConversation, messageValues } from '#tests/support/schema_rows'

/*
 * A guest closes their chats on this device (`closeGuestChats`, `DELETE /api/v1/conversations/browser`;
 * docs/06 §13.8 "Closing chats on a device", §9.1; 07 §3.2 "Cleared by the guest"; 04a §14.4 "Locks",
 * §14.6; 02 J-22 step 8; chat part C3). Browsers are `chatGuest()`s, rows made straight in the tables
 * with the token a test sends as its `dn_chat` cookie. A delete that fails, its answer and the cookie
 * that it keeps are tests/concurrency/messaging/close_guest_chats.spec.ts.
 *
 * - T-SEC-046, the close: 204, the cookie cleared under the name in force with the attributes it was
 *   set with, the browser's row deleted with its email codes and no other browser's; its
 *   conversations stay, with `started_visitor_id` null and every other column as it was; another
 *   browser that started chats under the same address or verified it keeps its own; the old cookie
 *   then answers 401 on every operation that names a browser, and opens no new stream; and a new
 *   code opens the chats here again.
 * - T-SEC-046, whoever calls: a caller without a cookie, with a malformed one and with a made-up one
 *   get the same 204 and the same clearing line and change nothing; a signed-in user gets it too,
 *   loses only the guest row that the cookie names and keeps every chat of the account; so does a
 *   caller while `chat_enabled` is off; a second call finds nothing and answers the same 204.
 * - T-SEC-046, what it costs: one point of `chat_guest` from a known browser, of `chat_guest_ip` from
 *   one that is not, and `api_user` alone from a signed-in user; past the limit 429 with the row and
 *   the cookie as they were.
 * - A source check: the controller method asks for the caller's limit, deletes, clears the cookie
 *   after the delete, and asks for no chat switch, no customer and no body.
 *
 * The limiter store commits on its own connection, so each test deletes the keys it made
 * (`forgetMade`, `forgetChatGuests`, `forgetChatCodes`; docs/10 §3.3).
 */

const CLOSE = '/api/v1/conversations/browser'
const LIST = '/api/v1/conversations'
const CODE = `${LIST}/code`
const VERIFY = `${LIST}/code/verify`
const messagesPath = (conversationId: string) => `${LIST}/${conversationId}/messages`
const readPath = (conversationId: string) => `${LIST}/${conversationId}/read`

const emails: string[] = []

async function forgetAll() {
  await forgetMade()
  await forgetChatGuests()
  await forgetChatCodes(...emails.splice(0))
}

// An address of its own for each test: the code limits are per address and committed.
function freshEmail() {
  const email = `sita-${randomUUID()}@example.com`
  emails.push(email)
  return email
}

// A browser that has proved `email`, with a client of its own.
const verifiedGuest = (email: string) =>
  chatGuest({ verified_email: email, verified_at: db.raw('now()') })

const closeAs = (guest: { client: ChatGuest['client'] }, token: string | null) =>
  callWith(guest.client, token, 'DELETE', CLOSE)

const idsOf = (body: { data: { id: string }[] }) => body.data.map((item) => item.id)

// The status of an answer, taken from the promise so that no member is read off an `await`.
const statusOf = (answer: Promise<{ status: number }>) => answer.then((value) => value.status)

async function listIds(guest: ChatGuest) {
  const answer = await callWith(guest.client, guest.token, 'GET', LIST)
  if (answer.status !== 200) throw new Error(`listMyConversations answered ${answer.status}`)
  return idsOf(answer.body)
}

/*
 * The `Set-Cookie` line that clears the chat cookie, which is the only line that names it: the name
 * in force, an empty value, an expired date, and the attributes it was set with, so a browser takes
 * it for the same cookie (`Secure` where cookies are, `Path=/`, no `Domain`).
 */
function clearingLine(assert: Assert, response: { headers: Headers }) {
  const lines = chatCookies(response)
  assert.lengthOf(lines, 1, 'the answer clears the chat cookie once')
  const [line] = lines
  assert.isTrue(line.startsWith(`${chatCookieNow()}=;`), line)
  assert.match(line, /;\s*Expires=Thu, 01 Jan 1970/i)
  assert.match(line, /;\s*HttpOnly/i)
  assert.match(line, /;\s*SameSite=Lax/i)
  assert.match(line, /;\s*Path=\//i)
  assert.notMatch(line, /;\s*Domain=/i)
  assert.equal(/;\s*Secure/i.test(line), runtime.secureCookies)
}

async function count(table: string) {
  const rows = await db.from(table).count('* as n')
  return Number(rows[0].n)
}

type Row = Record<string, unknown>

// The conversations as the database holds them, every column to the microsecond, by ID.
async function conversationsOf(ids: string[]): Promise<Row[]> {
  const result = await db.rawQuery(
    'SELECT to_jsonb(c) AS doc FROM conversations c WHERE c.id = ANY(?::uuid[]) ORDER BY c.id',
    [ids]
  )
  return result.rows.map((found: { doc: Row }) => found.doc)
}

// A row without `updated_at`, which a trigger sets whenever a row changes.
const withoutUpdatedAt = (rows: Row[]) =>
  rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([name]) => name !== 'updated_at'))
  )

const visitorRow = (id: string) => db.from('chat_visitors').where('id', id).first()

test.group('T-SEC-046 closeGuestChats', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SEC-046 a close answers 204 with the cookie cleared, deletes that browser’s row and its codes and no other’s, and leaves its conversations with no browser and no other change', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const email = freshEmail()
    const a = await verifiedGuest(email)
    const b = await verifiedGuest(email)
    const own = await guestChat(shop.id, { started_visitor_id: a.id, guest_email: email })
    const theirs = await guestChat(shop.id, { started_visitor_id: b.id, guest_email: email })
    await db.table('chat_email_codes').insert(emailCodeValues(a.id))
    await db.table('chat_email_codes').insert(emailCodeValues(b.id))
    const before = await conversationsOf([own.id, theirs.id])
    const messagesBefore = await count('conversation_messages')
    assert.sameMembers(await listIds(a), [own.id, theirs.id])

    const answer = await closeAs(a, a.token)
    assert.equal(answer.status, 204, answer.text)
    assert.equal(answer.text, '')
    clearingLine(assert, answer)
    assert.include(answer.headers.get('cache-control') ?? '', 'no-store')

    // The browser's row and its codes are gone; the other browser's stay.
    assert.isNull(await visitorRow(a.id))
    assert.lengthOf(await db.from('chat_email_codes').where('visitor_id', a.id), 0)
    assert.isNotNull(await visitorRow(b.id))
    assert.lengthOf(await db.from('chat_email_codes').where('visitor_id', b.id), 1)

    // Both conversations stay, whole, but for the browser that started the first.
    const after = await conversationsOf([own.id, theirs.id])
    const expected = before.map((row) =>
      row.id === own.id ? { ...row, started_visitor_id: null } : row
    )
    assert.deepEqual(withoutUpdatedAt(after), withoutUpdatedAt(expected))
    assert.equal(await count('conversation_messages'), messagesBefore, 'no message was deleted')

    // The other browser keeps both.
    assert.sameMembers(await listIds(b), [own.id, theirs.id])
  })

  test('T-SEC-046 after a close the old cookie answers 401 on every operation that names a browser, sets no cookie, and opens no new stream', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const a = await chatGuest()
    const chat = await guestChat(shop.id, { started_visitor_id: a.id })
    const channel = conversationChannel(chat.id)
    const messagesBefore = await count('conversation_messages')

    await withStream(
      a.client,
      async (stream) => {
        // The browser is known: it follows its own chat.
        const followed = await stream.subscribe(channel)
        assert.equal(followed.status, 204, followed.text)
        assert.equal(await statusOf(closeAs(a, a.token)), 204)

        // The stream it opened while it was known may follow nothing new. What it followed already it
        // hears until it ends, at its maximum age at the latest, and that is IDs only (07 §4.8).
        const refused = await stream.subscribe(channel)
        assert.equal(refused.status, 400, refused.text)
        assert.equal(refused.text, '')
        assert.include(transmit.getSubscribersFor(channel), stream.uid)
      },
      { headers: a.headers }
    )

    // A new stream with the old cookie is refused: the cookie names nobody, so no opener is known and the
    // event stream answers the empty 400, as it does for a visitor with no cookie.
    const uid = randomUUID()
    try {
      const opened = await a.client.browser.request(`/__transmit/events?uid=${uid}`, {
        headers: { 'X-Forwarded-For': a.client.ip, 'Accept': 'text/event-stream', ...a.headers },
      })
      assert.equal(opened.status, 400)
      assert.equal(await opened.text(), '')
      assert.isNull(liveStreamOpener(uid))
    } finally {
      await forgetKeys('live_ip', clientNetwork(a.client.ip))
    }

    const startBody = {
      shop_slug: shop.slug,
      entry_point: 'cart',
      item: null,
      client_message_id: randomUUID(),
      body: 'Can you deliver to Pokhara by Friday?',
    }
    const refused = [
      await callWith(a.client, a.token, 'GET', LIST),
      await callWith(a.client, a.token, 'GET', messagesPath(chat.id)),
      await callWith(a.client, a.token, 'POST', messagesPath(chat.id), {
        client_message_id: randomUUID(),
        body: 'Is M in stock?',
      }),
      await callWith(a.client, a.token, 'POST', readPath(chat.id), {
        last_message_id: chat.messageId,
      }),
      await callWith(a.client, a.token, 'POST', LIST, startBody),
      await callWith(a.client, a.token, 'POST', VERIFY, { email: freshEmail(), code: '123456' }),
    ]
    for (const answer of refused) {
      assert.equal(answer.status, 401, answer.text)
      assert.equal(answer.body.code, 'UNAUTHENTICATED')
      // A token that no row holds is kept, not replaced.
      assert.lengthOf(chatCookies(answer), 0)
    }
    // Nothing the refused calls could have written was written.
    assert.equal(await count('conversation_messages'), messagesBefore)
  })

  test('T-SEC-046 the same 204 and the same clearing line for a caller with no cookie, a malformed one and a made-up one, and nothing changes', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const known = await chatVisitor()
    await guestChat(shop.id, { started_visitor_id: known.id })
    const client = await visitor()
    const before = {
      visitors: await count('chat_visitors'),
      conversations: await count('conversations'),
      messages: await count('conversation_messages'),
    }

    for (const token of [null, 'not-a-token', newChatToken()]) {
      const answer = await closeAs({ client }, token)
      assert.equal(answer.status, 204, `${token}: ${answer.text}`)
      assert.equal(answer.text, '')
      clearingLine(assert, answer)
    }
    assert.deepEqual(
      {
        visitors: await count('chat_visitors'),
        conversations: await count('conversations'),
        messages: await count('conversation_messages'),
      },
      before
    )
    // All three took a point of `chat_guest_ip`, since none of them names a browser.
    assert.equal(await pointsOf('chat_guest_ip', clientNetwork(client.ip)), 3)
  })

  test('T-SEC-046 a signed-in user gets the same 204 and loses only the guest row the cookie names, and every chat of the account stays', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const { user, client } = await customer()
    const mine = await insertConversation(shop.id, { customer_user_id: user.id })
    await db.table('conversation_messages').insert(messageValues(mine))
    const a = await chatVisitor()
    const theirs = await guestChat(shop.id, { started_visitor_id: a.id })
    const other = await chatVisitor()

    const answer = await callWith(client, a.token, 'DELETE', CLOSE)
    assert.equal(answer.status, 204, answer.text)
    clearingLine(assert, answer)
    assert.isNull(await visitorRow(a.id), 'the row that the cookie names is gone')
    assert.isNotNull(await visitorRow(other.id))
    // The account's chat is as it was, and the guest chat has lost its browser and nothing else.
    const list = await callWith(client, null, 'GET', LIST)
    assert.equal(list.status, 200, list.text)
    assert.deepEqual(idsOf(list.body), [mine.id])
    const [guestRow] = await conversationsOf([theirs.id])
    assert.isNull(guestRow.started_visitor_id)
    assert.isNull(guestRow.customer_user_id)
    // The signed-in user took a point of `api_user` and none of the guest limits.
    assert.equal(await pointsOf('api_user', user.id), 2)
    assert.isNull(await pointsOf('chat_guest', a.hash.toString('hex')))
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(client.ip)))
  })

  test('T-SEC-046 while chat is off a close still answers 204 and deletes the row, and a second one finds nothing and answers the same 204', async ({
    assert,
  }) => {
    const a = await chatGuest()
    await setSetting('chat_enabled', false)
    resetChatEnabledCache()

    const first = await closeAs(a, a.token)
    assert.equal(first.status, 204, first.text)
    clearingLine(assert, first)
    assert.isNull(await visitorRow(a.id))

    // The cookie is the same, and now names nobody: nothing to delete, and the same answer.
    const second = await closeAs(a, a.token)
    assert.equal(second.status, 204, second.text)
    assert.equal(second.text, '')
    clearingLine(assert, second)
  })

  test('T-SEC-046 it takes one point of chat_guest from a known browser and of chat_guest_ip from one that is not, and is refused with 429 past either, the row and the cookie as they were', async ({
    assert,
  }) => {
    const a = await chatGuest()
    const hex = a.hash.toString('hex')
    const key = rateLimitKey('chat_guest', hex)

    // 300 points are taken: the 301st call is refused, and neither the row nor the cookie moves.
    await rateLimiter('chat_guest').set(key, 300, '1 minute')
    const refused = await closeAs(a, a.token)
    assert.equal(refused.status, 429, refused.text)
    assert.equal(refused.body.code, 'RATE_LIMITED')
    assert.isNotNull(refused.headers.get('retry-after'))
    assert.lengthOf(chatCookies(refused), 0)
    assert.isNotNull(await visitorRow(a.id))

    // One point fewer: the call passes, and takes the last one.
    await rateLimiter('chat_guest').set(key, 299, '1 minute')
    const passed = await closeAs(a, a.token)
    assert.equal(passed.status, 204, passed.text)
    assert.equal(await pointsOf('chat_guest', hex), 300)
    assert.isNull(await visitorRow(a.id))

    // No known browser: the network's point, and past 60 a minute the same refusal.
    const client = await visitor()
    const ipKey = rateLimitKey('chat_guest_ip', clientNetwork(client.ip))
    await rateLimiter('chat_guest_ip').set(ipKey, 60, '1 minute')
    for (const token of [null, newChatToken()]) {
      const answer = await closeAs({ client }, token)
      assert.equal(answer.status, 429, answer.text)
      assert.lengthOf(chatCookies(answer), 0)
    }
    // A signed-in user is not refused by the guest limits.
    const signedIn = await customer()
    await rateLimiter('chat_guest_ip').set(
      rateLimitKey('chat_guest_ip', clientNetwork(signedIn.client.ip)),
      60,
      '1 minute'
    )
    const user = await callWith(signedIn.client, null, 'DELETE', CLOSE)
    assert.equal(user.status, 204, user.text)
  })
})

test.group('T-SEC-046 a close, then a code', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SEC-046 the chats a closed browser held under its verified email open here again with a new code, and the conversations were never deleted', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const email = freshEmail()
    const a = await verifiedGuest(email)
    const chat = await guestChat(shop.id, { started_visitor_id: a.id, guest_email: email })
    assert.deepEqual(await listIds(a), [chat.id])

    assert.equal(await statusOf(closeAs(a, a.token)), 204)
    // Closed: the same cookie opens nothing, and the chat is still there for the shop.
    assert.equal(await statusOf(callWith(a.client, a.token, 'GET', LIST)), 401)
    assert.isNotNull(await db.from('conversations').where('id', chat.id).first())

    // The browser asks for a code with the cookie it held (a well-formed one makes its row again) and enters it.
    const asked = await callWith(a.client, a.token, 'POST', CODE, { email })
    assert.equal(asked.status, 202, asked.text)
    const row = await db.from('chat_visitors').where('token_hash', a.hash).first()
    assert.isNotNull(row)
    assert.notEqual(row.id, a.id, 'a new row, not the deleted one')
    const live = await liveCodeOf(row.id)
    const code = await codeInJob(live.id)
    const entered = await callWith(a.client, a.token, 'POST', VERIFY, { email, code })
    assert.equal(entered.status, 200, entered.text)
    const renewed = chatCookies(entered)
    assert.lengthOf(renewed, 1)
    assert.equal(cookieValue(renewed[0]), a.token)
    const opened = await callWith(a.client, a.token, 'GET', LIST)
    assert.equal(opened.status, 200, opened.text)
    assert.deepEqual(idsOf(opened.body), [chat.id])
  })
})

test.group('T-SEC-046 what the close method asks for', () => {
  test('T-SEC-046 the controller asks for the caller’s limit, deletes, and only then clears the cookie; it asks for no chat switch, no customer and no body', async ({
    assert,
  }) => {
    const text = await readFile(
      app.makePath('app/controllers/api/v1/customer/messaging/conversations_controller.ts'),
      'utf8'
    )
    const source = text.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')
    const method = source.slice(source.indexOf('async closeGuestChats'))
    // In this order: a failed delete must not carry the clearing `Set-Cookie`.
    assert.match(
      method,
      /admitChatCaller\(ctx\)[\s\S]*forgetChatVisitor\(tokenHash\)[\s\S]*clearChatCookie\(ctx\)[\s\S]*noContent\(\)/
    )
    assert.notMatch(
      method,
      /assertChatOpen|chatCustomerOf|chatEnabled|closedQuery|assertKnownMembers|validateUsing/
    )
    // The browser is the one that the request's own cookie names, never an ID the caller sends.
    assert.include(method, 'heldChatTokenHash(ctx)')
    assert.notMatch(method, /ctx\.params|ctx\.request\.(input|body|qs)/)
  })
})
