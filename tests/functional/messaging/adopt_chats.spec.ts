import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import type { HttpContext } from '@adonisjs/core/http'
import { runtime } from '#config/runtime'
import { adoptGuestChats } from '#controllers/support/chat_session'
import { FACTORY_PASSWORD, UserFactory } from '#database/factories/user_factory'
import { DomainError } from '#exceptions/domain_error'
import { confirmEmail } from '#modules/identity/actions/confirm_email'
import { adoptGuestConversations } from '#modules/messaging/actions/adopt_guest_conversations'
import { forgetChatVisitor } from '#modules/messaging/actions/forget_chat_visitor'
import { chatTokenHash } from '#modules/messaging/queries'
import { resetChatEnabledCache } from '#modules/platform/settings'
import {
  callWith,
  chatCookieNow,
  chatCookies,
  chatVisitor,
  cookieValue,
  forgetChatGuests,
  guestChat,
  verifiedVisitor,
  withChatCookie,
} from '#tests/support/chat_guests'
import { call, forgetMade, insertAccountOrder, setSetting, visitor } from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import {
  CONFIRM_PATH,
  LOG_IN_PATH,
  RESET_CONFIRM_PATH,
  forgetKeys,
  forgetLogin,
  forgetResetToken,
  postJson,
  type Guest,
} from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop } from '#tests/support/listings'
import { chatSwitchedOn } from '#tests/support/live'
import {
  emailCodeValues,
  guestMessageValues,
  insertConversation,
  insertGuestOrder,
  messageValues,
  shopOrderValues,
} from '#tests/support/schema_rows'
import { createOwnerShop } from '#tests/support/shops'

/*
 * A guest's chats move into the account (docs/07 §3.2 "Cleared at sign-in", §4.6 "A guest's chats
 * move into the account"; docs/06 §13.3 `logIn`, `confirmEmail`, `resetPassword`, §9.1; 04a §14.4
 * "Locks", §14.6; 02 J-22; chat part C3), over HTTP where the controller is the subject and on the
 * actions where it is not. A browser is a `chat_visitors` row with the token the test sends as its
 * `dn_chat` cookie, and a guest's conversation is a row made straight in the tables, so each test
 * sends exactly the cookie it means to. The races, the failed steps and the signals of a real
 * commit are tests/concurrency/chat_adopt.spec.ts.
 *
 * - T-SHOP-020, the move at `logIn`: every guest conversation under the account's verified email
 *   moves, from any browser and whether or not one holds it, and no other column of any row of
 *   `conversations` or `conversation_messages` changes (the rows are compared whole, to the
 *   microsecond, the messages with their null authors too); no signal is sent; the shop then reads
 *   the account's display name and `is_guest` false; chats under another address, and the
 *   account's own, stay; a conversation the account already has with the shop stays beside the
 *   moved one, and a start goes to the one with the newest message; an order card of a guest
 *   order links nothing for the account, and one of its own order links its page; the move does
 *   not look at `chat_enabled`.
 * - T-SHOP-020, the cookie and the browser's row: `logIn` always clears `dn_chat`, with the
 *   attributes it was set with, for an account without any guest chat, from a request with no
 *   cookie and while chat is off, and deletes the row with its codes and the browser's link to its
 *   conversations; where cookies are `Secure` only `__Host-dn_chat` is read and cleared; a refused
 *   sign-in changes nothing; B signing in on the phone where A chatted gets none of A's chats, and
 *   the old cookie then answers 401, also when a late send's answer has set it again, while a late
 *   start with `guest` makes a row that reaches none of the old chats (accepted, 07 §3.2).
 * - T-SHOP-020, `confirmEmail` and `resetPassword`: an unverified account gets none at sign-in and
 *   all of them when the link is used, the same link again moving what came since, with the
 *   answer `{ data: { status: 'active' } }` alone and the cookie left alone; the action returns
 *   the account's ID in both branches; a `resetPassword` that verifies the address moves none,
 *   and the next `logIn` does.
 * - T-SHOP-020, the actions and a failing step: `adoptGuestConversations` says how many moved and
 *   moves nothing twice; `forgetChatVisitor` deletes one browser; a step that throws is logged
 *   with the error's class and SQLSTATE alone, at `error` for anything but a lost lock race.
 *
 * - T-SEC-050, a chat that the shop has blocked (chat part C6; 07 §4.6 "Whom a shop's block follows"):
 *   one whose block does not follow the customer stays where it is, at `logIn`, at `confirmEmail` and
 *   in the action, and moves at the first of them after the block is lifted; one whose block follows
 *   moves with its block, which then refuses the account.
 *
 * The limiter store commits on its own connection, so each test deletes the keys it made
 * (`forgetMade`, `forgetChatGuests`, the sign-ins' `login_*` keys; docs/10 §3.3).
 */

const LIST = '/api/v1/conversations'
const messagesPath = (conversationId: string) => `${LIST}/${conversationId}/messages`
const shopListPath = (slug: string) => `/api/v1/seller/shops/${slug}/conversations`

const users: string[] = []
const signIns: { email: string; ip: string }[] = []
const resetTokens: string[] = []

async function forgetAll() {
  await forgetMade()
  await forgetChatGuests()
  for (const id of users.splice(0)) await forgetKeys('api_user', id)
  for (const { email, ip } of signIns.splice(0)) await forgetLogin(email, ip)
  for (const token of resetTokens.splice(0)) await forgetResetToken(token)
}

type Signal = { channel: string; payload: unknown }

// The chat signals Transmit broadcasts from now on; call `stop` in a `finally`.
function listen() {
  const seen: Signal[] = []
  const stop = transmit.on('broadcast', (message) => {
    if (message.channel.startsWith('chat/')) seen.push(message)
  })
  return { seen, stop }
}

// An account, active with a verified email unless `pending`, which has not signed in anywhere.
async function account(options: { pending?: boolean; fullName?: string } = {}) {
  const factory = UserFactory.merge(options.fullName ? { fullName: options.fullName } : {})
  const user = await (options.pending ? factory.apply('pending_verification') : factory).create()
  await user.refresh()
  users.push(user.id)
  return user
}

// The sign-in of `user` from `client`, with `headers`, which may replace the cookies the jar would send.
function signInWith(
  client: Guest,
  user: { email: string },
  headers: Record<string, string>,
  password = FACTORY_PASSWORD
) {
  signIns.push({ email: user.email, ip: client.ip })
  return postJson(client, LOG_IN_PATH, { email: user.email, password }, headers)
}

/*
 * The sign-in of `user` from `client`, which sends `token` as its `dn_chat` cookie, or none when
 * `token` is null. The Cookie header replaces the jar's, so the test says exactly what is sent.
 */
const signInAs = (
  client: Guest,
  user: { email: string },
  token: string | null,
  password = FACTORY_PASSWORD
) => signInWith(client, user, withChatCookie(client, token), password)

// A sign-in that must answer 200.
async function signedInAs(
  assert: Assert,
  client: Guest,
  user: { email: string },
  token: string | null,
  password = FACTORY_PASSWORD
) {
  const answer = await signInAs(client, user, token, password)
  assert.equal(answer.status, 200, answer.text)
  return answer
}

/*
 * The `Set-Cookie` line that clears the chat cookie, which is the only line that names it:
 * the name in force, an empty value, an expired date, and the attributes it was set with, so a
 * browser takes it for the same cookie (`Secure` where cookies are, `Path=/`, no `Domain`).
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
  return line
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

// Their messages and cards, the same way.
async function messagesIn(conversationIds: string[]): Promise<Row[]> {
  const result = await db.rawQuery(
    `SELECT to_jsonb(m) AS doc FROM conversation_messages m
      WHERE m.conversation_id = ANY(?::uuid[]) ORDER BY m.id`,
    [conversationIds]
  )
  return result.rows.map((found: { doc: Row }) => found.doc)
}

// A row without `updated_at`, which a trigger sets whenever a row changes.
const withoutUpdatedAt = (rows: Row[]) =>
  rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([name]) => name !== 'updated_at'))
  )

// A guest's conversation as it is once it has moved into `userId`'s account, and nothing else different.
const movedInto = (row: Row, userId: string): Row => ({
  ...row,
  customer_user_id: userId,
  guest_name: null,
  guest_email: null,
  started_visitor_id: null,
  guest_age_confirmed_at: null,
  guest_notice_version: null,
})

const visitorRow = (id: string) => db.from('chat_visitors').where('id', id).first()

const idsOf = (body: { data: { id: string }[] }) => body.data.map((item) => item.id)

const startBody = (shop: { slug: string }, overrides: Record<string, unknown> = {}) => ({
  shop_slug: shop.slug,
  entry_point: 'cart',
  item: null,
  client_message_id: randomUUID(),
  body: 'Can you deliver to Pokhara by Friday?',
  ...overrides,
})

/*
 * An account whose verified email is the address of guest conversations of two shops, from two
 * browsers, A (which signs in, from `phone`) and B, and of one that no browser holds; a chat of
 * A's under another address; and the account's own conversation with the second shop.
 */
async function scene() {
  const shop = await activeShop()
  const other = await activeShop()
  const user = await account()
  const a = await chatVisitor()
  const b = await chatVisitor()
  const phone = await visitor()
  const fromA = await guestChat(shop.id, { started_visitor_id: a.id, guest_email: user.email })
  const fromB = await guestChat(other.id, { started_visitor_id: b.id, guest_email: user.email })
  const closed = await guestChat(shop.id, { started_visitor_id: null, guest_email: user.email })
  const elsewhere = await guestChat(shop.id, {
    started_visitor_id: a.id,
    guest_email: `sita-${randomUUID()}@example.com`,
  })
  const own = await insertConversation(other.id, { customer_user_id: user.id })
  await db.table('conversation_messages').insert(messageValues(own))
  return { shop, other, user, a, b, phone, fromA, fromB, closed, elsewhere, own }
}

test.group('T-SHOP-020 the move at sign-in', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SHOP-020 a sign-in moves every guest conversation under the account’s verified email, from any browser, and no other column of any conversation or message changes; chats under another address and the account’s own stay, and no signal is sent', async ({
    assert,
  }) => {
    const s = await scene()
    const ids = [s.fromA.id, s.fromB.id, s.closed.id, s.elsewhere.id, s.own.id]
    const before = await conversationsOf(ids)
    const messagesBefore = await messagesIn(ids)
    // A's code goes with its row.
    await db.table('chat_email_codes').insert(emailCodeValues(s.a.id))

    const { seen, stop } = listen()
    const answer = await signInAs(s.phone, s.user, s.a.token).finally(stop)
    assert.equal(answer.status, 200, answer.text)
    assert.equal(answer.body.data.user.id, s.user.id)
    clearingLine(assert, answer)
    assert.lengthOf(seen, 0, 'no signal was sent')

    // Rows as they were, but for what a move changes. B's chat moved from a browser that did not sign in.
    const movedIds = new Set([s.fromA.id, s.fromB.id, s.closed.id])
    const expected = before.map((row) => {
      if (movedIds.has(row.id as string)) return movedInto(row, s.user.id)
      // A's own chat under another address stays a guest's, with the browser it lost.
      if (row.id === s.elsewhere.id) return { ...row, started_visitor_id: null }
      return row
    })
    const after = await conversationsOf(ids)
    assert.deepEqual(withoutUpdatedAt(after), withoutUpdatedAt(expected))
    // The account's own conversation was not written at all, `updated_at` included.
    assert.deepEqual(
      after.find((row) => row.id === s.own.id),
      before.find((row) => row.id === s.own.id)
    )
    // Every message and card, with its null author, as it was.
    assert.deepEqual(await messagesIn(ids), messagesBefore)

    // A's row and its code are gone; B's row stays, and so do B's chats' links to it, with the account.
    assert.isNull(await visitorRow(s.a.id))
    assert.lengthOf(await db.from('chat_email_codes').where('visitor_id', s.a.id), 0)
    assert.isNotNull(await visitorRow(s.b.id))

    // The account now reads the three beside its own, and not the chat under another address.
    const list = await call(s.phone, 'GET', LIST)
    assert.equal(list.status, 200, list.text)
    assert.sameMembers(idsOf(list.body), [s.fromA.id, s.fromB.id, s.closed.id, s.own.id])
  })

  test('T-SHOP-020 the shop then reads the account’s display name and is_guest false, and neither the account’s email nor a browser', async ({
    assert,
  }) => {
    const made = await createOwnerShop()
    const owner = await signIn(made.ownerId)
    const user = await account({ fullName: 'Ram Bahadur Thapa' })
    const a = await chatVisitor()
    const phone = await visitor()
    const chat = await guestChat(made.shopId, {
      started_visitor_id: a.id,
      guest_email: user.email,
      guest_name: 'Sita Shrestha',
    })
    // `written_as_guest` of the chat's one message, as the shop reads the thread.
    const asGuest = async () => {
      const response = await send(owner, 'GET', `${shopListPath(made.slug)}/${chat.id}/messages`)
      assert.equal(response.status, 200, response.text)
      return response.body.data.map((item: { written_as_guest: boolean }) => item.written_as_guest)
    }
    try {
      const shown = async () => {
        const response = await send(owner, 'GET', shopListPath(made.slug))
        assert.equal(response.status, 200, response.text)
        return response
      }
      const first = await shown()
      assert.deepEqual(
        first.body.data.map((item: { customer: unknown }) => item.customer),
        [{ display_name: 'Sita Shrestha', is_guest: true }]
      )
      // Still a guest's chat: `is_guest` says it for all of it, so no message is marked one by one.
      assert.deepEqual(await asGuest(), [false])

      await signedInAs(assert, phone, user, a.token)
      const second = await shown()
      assert.deepEqual(
        second.body.data.map((item: { customer: unknown }) => item.customer),
        [{ display_name: 'Ram T.', is_guest: false }]
      )
      // The move leaves the authors alone, so the guest's message is marked under the account's name.
      assert.deepEqual(await asGuest(), [true])
      for (const secret of [user.email, a.id, a.token, user.id]) {
        assert.notInclude(second.text, secret)
      }
    } finally {
      await forgetKeys('api_user', made.ownerId)
    }
  })

  test('T-SHOP-020 B signing in on the phone where A chatted gets none of A’s chats, which stay guest chats, and the old cookie then opens nothing', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const b = await account()
    const a = await chatVisitor()
    const phone = await visitor()
    const mine = await guestChat(shop.id, {
      started_visitor_id: a.id,
      guest_email: `sita-${randomUUID()}@example.com`,
    })
    const ownB = await insertConversation(shop.id, { customer_user_id: b.id })
    await db.table('conversation_messages').insert(messageValues(ownB))
    const before = await conversationsOf([mine.id])

    const answer = await signInAs(phone, b, a.token)
    assert.equal(answer.status, 200, answer.text)
    clearingLine(assert, answer)

    // A's chat is not in B's account, on the page or in the list, and is a guest's still, but for its browser.
    const list = await call(phone, 'GET', LIST)
    assert.deepEqual(idsOf(list.body), [ownB.id])
    const [after] = await conversationsOf([mine.id])
    assert.deepEqual(
      withoutUpdatedAt([after]),
      withoutUpdatedAt([{ ...before[0], started_visitor_id: null }])
    )
    assert.isNull(await visitorRow(a.id))

    // After logout the browser is a new guest, and the old cookie names nobody: 401, and it is kept, not replaced.
    const next = await visitor()
    for (const path of [LIST, messagesPath(mine.id)]) {
      const read = await callWith(next, a.token, 'GET', path)
      assert.equal(read.status, 401, read.text)
      assert.lengthOf(chatCookies(read), 0)
    }
  })

  test('T-SHOP-020 B signing in on a browser that has verified an email and opens chats that other browsers started: the old cookie then answers 401 on its list, on those chats and on a send, the chats are not in B’s account, and the browsers that started them keep them', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const b = await account()
    const address = `sita-${randomUUID()}@example.com`
    // The phone's browser has proved the address; one chat is its own, one another browser's.
    const proved = await verifiedVisitor(address)
    const starter = await chatVisitor()
    const second = await verifiedVisitor(address)
    const phone = await visitor()
    const own = await guestChat(shop.id, { started_visitor_id: proved.id, guest_email: address })
    const theirs = await guestChat(shop.id, {
      started_visitor_id: starter.id,
      guest_email: address,
    })
    const before = await conversationsOf([own.id, theirs.id])
    const opened = await callWith(phone, proved.token, 'GET', LIST)
    assert.sameMembers(idsOf(opened.body), [own.id, theirs.id])

    const answer = await signInAs(phone, b, proved.token)
    assert.equal(answer.status, 200, answer.text)
    clearingLine(assert, answer)
    assert.isNull(await visitorRow(proved.id))
    assert.isNotNull(await visitorRow(starter.id))
    assert.isNotNull(await visitorRow(second.id))

    // Neither chat is in B's account: its list is empty, the chats stay guests'.
    const list = await call(phone, 'GET', LIST)
    assert.equal(list.status, 200, list.text)
    assert.deepEqual(idsOf(list.body), [])
    const after = await conversationsOf([own.id, theirs.id])
    assert.deepEqual(
      withoutUpdatedAt(after),
      withoutUpdatedAt(
        before.map((row) => (row.id === own.id ? { ...row, started_visitor_id: null } : row))
      )
    )

    // After logout the browser is a new guest and the old cookie names nobody: 401 on the list, on each chat and on a send.
    const next = await visitor()
    const refused = [
      await callWith(next, proved.token, 'GET', LIST),
      await callWith(next, proved.token, 'GET', messagesPath(own.id)),
      await callWith(next, proved.token, 'GET', messagesPath(theirs.id)),
      await callWith(next, proved.token, 'POST', messagesPath(theirs.id), {
        client_message_id: randomUUID(),
        body: 'Is M in stock?',
      }),
    ]
    for (const read of refused) {
      assert.equal(read.status, 401, read.text)
      assert.lengthOf(chatCookies(read), 0)
    }

    // The browser that started the other chat keeps it, and the one that verified the address keeps both.
    const kept = await callWith(await visitor(), starter.token, 'GET', LIST)
    assert.deepEqual(idsOf(kept.body), [theirs.id])
    const both = await callWith(await visitor(), second.token, 'GET', LIST)
    assert.sameMembers(idsOf(both.body), [own.id, theirs.id])
  })

  test('T-SHOP-020 after the sign-in the old cookie answers 401 on a read, also when a late send’s answer has set it again, and a late start with guest makes a row that reaches none of the old chats', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const b = await account()
    const a = await chatVisitor()
    const phone = await visitor()
    const address = `sita-${randomUUID()}@example.com`
    const old = await guestChat(shop.id, { started_visitor_id: a.id, guest_email: address })

    // The guest's send commits, and its answer, which renews the cookie, is still on its way.
    const sent = await callWith(phone, a.token, 'POST', messagesPath(old.id), {
      client_message_id: randomUUID(),
      body: 'Is M in stock?',
    })
    assert.equal(sent.status, 201, sent.text)
    const late = chatCookies(sent)
    assert.lengthOf(late, 1)
    await signedInAs(assert, phone, b, a.token)
    assert.isNull(await visitorRow(a.id))

    // The answer arrives after the sign-in, in a browser that has since logged out: the cookie is set again.
    const later = await visitor()
    later.browser.setCookie(chatCookieNow(), cookieValue(late[0]))
    const read = await call(later, 'GET', LIST)
    assert.equal(read.status, 401, read.text)
    assert.lengthOf(chatCookies(read), 0, 'a token that names nobody is kept, not replaced')

    // A start with `guest` that was on its way too (docs/07 §3.2 accepts it): a new row under the
    // same token, which reaches the one chat it made and none of the old.
    const start = await call(
      later,
      'POST',
      LIST,
      startBody(shop, { guest: { name: 'Sita', email: address, age_confirmed: true } })
    )
    assert.equal(start.status, 201, start.text)
    const renewed = chatCookies(start)
    assert.lengthOf(renewed, 1)
    assert.equal(cookieValue(renewed[0]), a.token)
    const made = start.body.data.conversation_id as string
    const row = await db.from('chat_visitors').where('token_hash', a.hash).first()
    assert.isNotNull(row)
    assert.notEqual(row.id, a.id, 'a new row, not the deleted one')
    const list = await call(later, 'GET', LIST)
    assert.deepEqual(idsOf(list.body), [made])
    const unreachable = await call(later, 'GET', messagesPath(old.id))
    assert.equal(unreachable.status, 404, unreachable.text)
  })

  for (const newer of ['moved', 'own'] as const) {
    test(`T-SHOP-020 a conversation the account already has with the shop stays beside the moved one, and a start goes to the one with the newest message (${newer} is newer)`, async ({
      assert,
    }) => {
      const shop = await activeShop()
      const user = await account()
      const a = await chatVisitor()
      const phone = await visitor()
      const older = new Date(Date.UTC(2026, 10, 1, 10))
      const newest = new Date(Date.UTC(2026, 10, 1, 11))
      const at = (time: Date) => ({ last_message_at: time, last_customer_message_at: time })
      const moved = await guestChat(shop.id, {
        started_visitor_id: a.id,
        guest_email: user.email,
        ...at(newer === 'moved' ? newest : older),
      })
      const own = await insertConversation(shop.id, {
        customer_user_id: user.id,
        ...at(newer === 'own' ? newest : older),
      })
      await db.table('conversation_messages').insert(messageValues(own))
      const expected = newer === 'moved' ? [moved.id, own.id] : [own.id, moved.id]

      await signedInAs(assert, phone, user, a.token)
      const list = await call(phone, 'GET', LIST)
      assert.deepEqual(idsOf(list.body), expected, 'both are kept, the newest first')
      const start = await call(phone, 'POST', LIST, startBody(shop))
      assert.equal(start.status, 200, start.text)
      assert.equal(start.body.data.conversation_id, expected[0])
      const mine = await db.from('conversations').where('customer_user_id', user.id)
      assert.lengthOf(mine, 2, 'nothing was merged or made')
    })
  }

  test('T-SHOP-020 an order card of a guest order links nothing for the account, and one of its own order links its page', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const user = await account()
    const a = await chatVisitor()
    const phone = await visitor()
    const chat = await guestChat(shop.id, { started_visitor_id: a.id, guest_email: user.email })
    const guestOrder = await insertGuestOrder()
    const guestNumber = `${guestOrder.number}-1`
    const [guestShopOrder] = await db
      .table('shop_orders')
      .insert(shopOrderValues(guestOrder.id, shop.id, guestNumber))
      .returning('id')
    await db.table('conversation_messages').insert(
      guestMessageValues(chat, {
        kind: 'item',
        body: null,
        client_message_id: null,
        shop_order_id: guestShopOrder.id,
      })
    )
    const placed = await insertAccountOrder(user.id, [shop.id], { placedAt: new Date() })
    const own = await insertConversation(shop.id, { customer_user_id: user.id })
    await db.table('conversation_messages').insert(
      messageValues(own, {
        kind: 'item',
        body: null,
        client_message_id: null,
        shop_order_id: placed.shopOrders[0].id,
      })
    )

    await signedInAs(assert, phone, user, a.token)
    const cardOf = async (conversationId: string) => {
      const read = await call(phone, 'GET', messagesPath(conversationId))
      assert.equal(read.status, 200, read.text)
      const card = read.body.data.find((item: { kind: string }) => item.kind === 'item')
      return card.item
    }
    // The control: the account's own order links its page, so the null below is the rule's answer.
    assert.deepEqual(await cardOf(own.id), {
      type: 'order',
      shop_order_number: placed.shopOrders[0].number,
      url: `/account/orders/${placed.number}`,
    })
    assert.deepEqual(await cardOf(chat.id), {
      type: 'order',
      shop_order_number: guestNumber,
      url: null,
    })
  })

  test('T-SHOP-020 the move does not look at chat_enabled: with chat off the chats move, the cookie is cleared and the row is deleted', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const user = await account()
    const a = await chatVisitor()
    const phone = await visitor()
    const chat = await guestChat(shop.id, { started_visitor_id: a.id, guest_email: user.email })
    await setSetting('chat_enabled', false)
    resetChatEnabledCache()

    const answer = await signInAs(phone, user, a.token)
    assert.equal(answer.status, 200, answer.text)
    clearingLine(assert, answer)
    const [row] = await conversationsOf([chat.id])
    assert.equal(row.customer_user_id, user.id)
    assert.isNull(await visitorRow(a.id))
  })

  test('T-SHOP-020 a sign-in always clears the cookie: for an account with no guest chat, from a request with no cookie, and while chat is off', async ({
    assert,
  }) => {
    const user = await account()
    const bare = await signInAs(await visitor(), user, null)
    assert.equal(bare.status, 200, bare.text)
    clearingLine(assert, bare)

    // A browser that holds a cookie no row names, and a malformed one: the cookie is cleared all the same.
    const made = await chatVisitor()
    await db.from('chat_visitors').where('id', made.id).delete()
    for (const token of [made.token, 'not-a-token']) {
      const answer = await signInAs(await visitor(), user, token)
      assert.equal(answer.status, 200, answer.text)
      clearingLine(assert, answer)
    }

    await setSetting('chat_enabled', false)
    resetChatEnabledCache()
    const off = await signInAs(await visitor(), user, null)
    assert.equal(off.status, 200, off.text)
    clearingLine(assert, off)
  })

  test('T-SHOP-020 where cookies are Secure only __Host-dn_chat is read and cleared, with Secure and Path=/ and no Domain, and where they are not only dn_chat is; a cookie under the other name counts as none', async ({
    assert,
  }) => {
    const first = await account()
    const second = await account()
    const named = await chatVisitor()
    const plain = await chatVisitor()
    const was = runtime.secureCookies
    runtime.secureCookies = true
    try {
      assert.equal(chatCookieNow(), '__Host-dn_chat')
      const prefixed = await signInAs(await visitor(), first, named.token)
      assert.equal(prefixed.status, 200, prefixed.text)
      const line = clearingLine(assert, prefixed)
      assert.match(line, /^__Host-dn_chat=;/)
      assert.match(line, /;\s*Secure/i)
      assert.isNull(await visitorRow(named.id), 'the cookie in force names the row that is deleted')

      // The plain name is no cookie here: its row stays, and the cookie in force is cleared all the same.
      const client = await visitor()
      const other = await signInWith(client, second, {
        Cookie: [
          `dripnepal_session=${client.browser.cookie('dripnepal_session')}`,
          `XSRF-TOKEN=${client.browser.cookie('XSRF-TOKEN')}`,
          `dn_chat=${plain.token}`,
        ].join('; '),
      })
      assert.equal(other.status, 200, other.text)
      assert.match(clearingLine(assert, other), /^__Host-dn_chat=;/)
      assert.isNotNull(await visitorRow(plain.id), 'a cookie under the other name is not read')
    } finally {
      runtime.secureCookies = was
    }

    // And the other way round: where cookies are not Secure a `__Host-dn_chat` cookie is no cookie.
    const third = await account()
    const stray = await chatVisitor()
    const client = await visitor()
    const answer = await signInWith(client, third, {
      Cookie: [
        `dripnepal_session=${client.browser.cookie('dripnepal_session')}`,
        `XSRF-TOKEN=${client.browser.cookie('XSRF-TOKEN')}`,
        `__Host-dn_chat=${stray.token}`,
      ].join('; '),
    })
    assert.equal(answer.status, 200, answer.text)
    assert.match(clearingLine(assert, answer), /^dn_chat=;/)
    assert.isNotNull(await visitorRow(stray.id), 'the prefixed name is not read here')
  })

  test('T-SHOP-020 a refused sign-in changes nothing: no cookie cleared, no row deleted, no chat moved', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const user = await account()
    const a = await chatVisitor()
    const chat = await guestChat(shop.id, { started_visitor_id: a.id, guest_email: user.email })
    const before = await conversationsOf([chat.id])

    const answer = await signInAs(await visitor(), user, a.token, 'not-the-password')
    assert.equal(answer.status, 401, answer.text)
    assert.lengthOf(chatCookies(answer), 0)
    assert.isNotNull(await visitorRow(a.id))
    assert.deepEqual(await conversationsOf([chat.id]), before)
  })

  test('T-SHOP-020 adoptGuestConversations answers how many moved and moves nothing twice; another address, an unverified account and an unknown one move none', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const user = await account()
    const pending = await account({ pending: true })
    const mine = await guestChat(shop.id, { started_visitor_id: null, guest_email: user.email })
    const also = await guestChat(shop.id, { started_visitor_id: null, guest_email: user.email })
    const theirs = await guestChat(shop.id, {
      started_visitor_id: null,
      guest_email: pending.email,
    })
    const before = await conversationsOf([theirs.id])

    assert.deepEqual(await adoptGuestConversations(pending.id), { moved: 0 })
    assert.deepEqual(await adoptGuestConversations(randomUUID()), { moved: 0 })
    assert.deepEqual(await conversationsOf([theirs.id]), before, 'not written at all')
    assert.deepEqual(await adoptGuestConversations(user.id), { moved: 2 })
    assert.deepEqual(await adoptGuestConversations(user.id), { moved: 0 })
    const rows = await conversationsOf([mine.id, also.id])
    assert.deepEqual(
      rows.map((row) => row.customer_user_id),
      [user.id, user.id]
    )
  })

  test('T-SEC-050 a chat whose block does not follow the customer stays a guest’s at a sign-in and in the action, unchanged, and moves at the next one once the block is lifted', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const user = await account()
    const stranger = await chatVisitor()
    const phone = await visitor()
    const blocked = await guestChat(shop.id, {
      started_visitor_id: stranger.id,
      guest_email: user.email,
      shop_blocked_at: db.raw('clock_timestamp()'),
    })
    const open = await guestChat(shop.id, {
      started_visitor_id: stranger.id,
      guest_email: user.email,
    })
    const before = await conversationsOf([blocked.id])

    await signedInAs(assert, phone, user, null)
    assert.deepEqual(await conversationsOf([blocked.id]), before, 'unchanged')
    const [moved] = await conversationsOf([open.id])
    assert.equal(moved.customer_user_id, user.id, 'the control: the open one beside it moved')
    assert.deepEqual(await adoptGuestConversations(user.id), { moved: 0 })
    assert.deepEqual(await conversationsOf([blocked.id]), before)
    const list = await call(phone, 'GET', LIST)
    assert.deepEqual(idsOf(list.body), [open.id])

    await db.from('conversations').where('id', blocked.id).update({ shop_blocked_at: null })
    const elsewhere = await visitor()
    await signedInAs(assert, elsewhere, user, null)
    const [later] = await conversationsOf([blocked.id])
    assert.equal(later.customer_user_id, user.id)
  })

  test('T-SEC-050 a chat whose block follows the customer moves at a sign-in with its block, and the account is refused in it and in its own chat with the shop', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const user = await account()
    const phone = await visitor()
    const blocked = await guestChat(shop.id, {
      started_visitor_id: null,
      guest_email: user.email,
      shop_blocked_at: db.raw('clock_timestamp()'),
      shop_block_follows_customer: true,
    })
    const own = await insertConversation(shop.id, { customer_user_id: user.id })
    await db.table('conversation_messages').insert(messageValues(own))
    const [before] = await conversationsOf([blocked.id])

    await signedInAs(assert, phone, user, null)
    const after = await conversationsOf([blocked.id])
    assert.deepEqual(withoutUpdatedAt(after), withoutUpdatedAt([movedInto(before, user.id)]))
    for (const chat of [blocked, own]) {
      const sent = await call(phone, 'POST', messagesPath(chat.id), {
        client_message_id: randomUUID(),
        body: 'Is it still in stock?',
      })
      assert.equal(sent.status, 403, sent.text)
      assert.include(sent.body, { code: 'CHAT_BLOCKED', blocked_by: 'shop' })
    }
  })

  test('T-SHOP-020 forgetChatVisitor deletes the one browser and its codes, nulls its conversations’ link to it and answers whether a row was there', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const a = await chatVisitor()
    const b = await chatVisitor()
    const first = await guestChat(shop.id, { started_visitor_id: a.id })
    const second = await guestChat(shop.id, { started_visitor_id: a.id })
    const theirs = await guestChat(shop.id, { started_visitor_id: b.id })
    await db.table('chat_email_codes').insert(emailCodeValues(a.id))
    await db.table('chat_email_codes').insert(emailCodeValues(b.id, { email: 'b@example.com' }))
    const theirsBefore = await conversationsOf([theirs.id])

    assert.isTrue(await forgetChatVisitor(a.hash))
    assert.isFalse(await forgetChatVisitor(a.hash), 'nothing to forget twice')
    assert.isFalse(await forgetChatVisitor(chatTokenHash(randomBytes(32).toString('base64url'))!))
    assert.isNull(await visitorRow(a.id))
    assert.isNotNull(await visitorRow(b.id))
    assert.lengthOf(await db.from('chat_email_codes').where('visitor_id', a.id), 0)
    assert.lengthOf(await db.from('chat_email_codes').where('visitor_id', b.id), 1)
    const rows = await conversationsOf([first.id, second.id])
    assert.deepEqual(
      rows.map((row) => row.started_visitor_id),
      [null, null]
    )
    assert.deepEqual(
      await conversationsOf([theirs.id]),
      theirsBefore,
      'another browser’s chat is not written'
    )
  })
})

/*
 * The link of an email: a row of `user_tokens` with a raw token the test holds, as the account's
 * email would carry it (`issueUserToken` makes the same row and sends the job).
 */
async function link(userId: string, purpose: 'email_verification' | 'password_reset') {
  const raw = randomBytes(32).toString('base64url')
  await db.table('user_tokens').insert({
    user_id: userId,
    purpose,
    token_hash: createHash('sha256').update(raw).digest(),
    expires_at: db.raw(`now() + interval '1 day'`),
  })
  if (purpose === 'password_reset') resetTokens.push(raw)
  return raw
}

test.group('T-SHOP-020 the move at confirmEmail and resetPassword', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SHOP-020 an unverified account gets no chat at sign-in and all of them when its link is used, the same link again moving what came since; the answer holds the status alone and the cookie is left alone', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const user = await account({ pending: true })
    const a = await chatVisitor()
    const phone = await visitor()
    const first = await guestChat(shop.id, { started_visitor_id: a.id, guest_email: user.email })
    const before = await conversationsOf([first.id])

    // A sign-in clears the cookie and deletes the row all the same, and moves nothing.
    const signedIn = await signInAs(phone, user, a.token)
    assert.equal(signedIn.status, 200, signedIn.text)
    clearingLine(assert, signedIn)
    assert.isNull(await visitorRow(a.id))
    assert.deepEqual(
      withoutUpdatedAt(await conversationsOf([first.id])),
      withoutUpdatedAt([{ ...before[0], started_visitor_id: null }])
    )

    // The link is opened in another browser, which holds a chat cookie of its own and keeps it.
    const opener = await chatVisitor()
    const elsewhere = await visitor()
    const raw = await link(user.id, 'email_verification')
    const confirmed = await postJson(
      elsewhere,
      CONFIRM_PATH,
      { token: raw },
      withChatCookie(elsewhere, opener.token)
    )
    assert.equal(confirmed.status, 200, confirmed.text)
    assert.deepEqual(confirmed.body, { data: { status: 'active' } })
    assert.notInclude(confirmed.text, user.id)
    assert.lengthOf(chatCookies(confirmed), 0, 'the cookie is neither set nor cleared')
    assert.isNotNull(await visitorRow(opener.id))
    const [moved] = await conversationsOf([first.id])
    assert.equal(moved.customer_user_id, user.id)

    // A chat started under the address since moves with the same link.
    const later = await guestChat(shop.id, {
      started_visitor_id: opener.id,
      guest_email: user.email,
    })
    const again = await postJson(elsewhere, CONFIRM_PATH, { token: raw })
    assert.equal(again.status, 200, again.text)
    assert.deepEqual(again.body, { data: { status: 'active' } })
    const [laterRow] = await conversationsOf([later.id])
    assert.equal(laterRow.customer_user_id, user.id)
  })

  test('T-SEC-050 the confirmation of an address leaves a chat whose block does not follow the customer where it is, moves the one whose block does, and the same link moves the first once the block is lifted', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const user = await account({ pending: true })
    const under = { started_visitor_id: null, guest_email: user.email }
    const shopBlockedAt = { shop_blocked_at: db.raw('clock_timestamp()') }
    const stays = await guestChat(shop.id, { ...under, ...shopBlockedAt })
    const goes = await guestChat(shop.id, {
      ...under,
      ...shopBlockedAt,
      shop_block_follows_customer: true,
    })
    const before = await conversationsOf([stays.id])
    const client = await visitor()
    const raw = await link(user.id, 'email_verification')

    const confirmed = await postJson(client, CONFIRM_PATH, { token: raw })
    assert.equal(confirmed.status, 200, confirmed.text)
    assert.deepEqual(await conversationsOf([stays.id]), before, 'unchanged')
    const [moved] = await conversationsOf([goes.id])
    assert.equal(moved.customer_user_id, user.id)
    assert.isTrue(moved.shop_block_follows_customer)

    await db.from('conversations').where('id', stays.id).update({ shop_blocked_at: null })
    const again = await postJson(client, CONFIRM_PATH, { token: raw })
    assert.equal(again.status, 200, again.text)
    const [later] = await conversationsOf([stays.id])
    assert.equal(later.customer_user_id, user.id)
  })

  test('T-SHOP-020 confirmEmail returns the account’s ID in both branches, the first use and the same link again', async ({
    assert,
  }) => {
    const user = await account({ pending: true })
    const raw = await link(user.id, 'email_verification')
    const context = { requestId: null, ipHash: null }

    assert.deepEqual(await confirmEmail(raw, context), { status: 'active', userId: user.id })
    assert.deepEqual(await confirmEmail(raw, context), { status: 'active', userId: user.id })
    await assert.rejects(
      () => confirmEmail(randomBytes(32).toString('base64url'), context),
      DomainError
    )
  })

  test('T-SHOP-020 a resetPassword that verifies the address moves no chat, and the next logIn does', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const user = await account({ pending: true })
    const a = await chatVisitor()
    const phone = await visitor()
    const chat = await guestChat(shop.id, { started_visitor_id: null, guest_email: user.email })
    const before = await conversationsOf([chat.id])
    const raw = await link(user.id, 'password_reset')
    const password = randomBytes(12).toString('base64url')

    const reset = await postJson(phone, RESET_CONFIRM_PATH, { token: raw, password })
    assert.equal(reset.status, 200, reset.text)
    const row = await db.from('users').where('id', user.id).firstOrFail()
    assert.equal(row.status, 'active')
    assert.instanceOf(row.email_verified_at, Date)
    assert.deepEqual(await conversationsOf([chat.id]), before, 'not moved by the reset')

    const signedIn = await signInAs(phone, user, a.token, password)
    assert.equal(signedIn.status, 200, signedIn.text)
    const [moved] = await conversationsOf([chat.id])
    assert.equal(moved.customer_user_id, user.id)
  })
})

test.group('T-SHOP-020 a step that throws', () => {
  // The one member of `ctx` that the move uses: its logger.
  function loggingCtx() {
    const logged: { level: string; fields: Record<string, unknown> }[] = []
    const ctx = {
      logger: {
        warn: (fields: Record<string, unknown>) => logged.push({ level: 'warn', fields }),
        error: (fields: Record<string, unknown>) => logged.push({ level: 'error', fields }),
      },
    } as unknown as HttpContext
    return { ctx, logged }
  }

  test('T-SHOP-020 a move that fails for any reason but a lost race is logged at error as chat.move_failed with the error’s class and SQLSTATE and no value', async ({
    assert,
  }) => {
    const { ctx, logged } = loggingCtx()
    // Not a UUID, so PostgreSQL refuses the statement (22P02), which is no lost race.
    await adoptGuestChats(ctx, 'not-a-uuid')
    assert.lengthOf(logged, 1)
    assert.equal(logged[0].level, 'error')
    assert.deepEqual(Object.keys(logged[0].fields).sort(), ['error_class', 'event', 'sql_state'])
    assert.equal(logged[0].fields.event, 'chat.move_failed')
    assert.equal(logged[0].fields.sql_state, '22P02')
    assert.notInclude(JSON.stringify(logged), 'not-a-uuid')
  })
})
