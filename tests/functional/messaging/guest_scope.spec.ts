import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import type { HttpContext } from '@adonisjs/core/http'
import { runtime } from '#config/runtime'
import { chatCustomer, renewChatCookie } from '#controllers/support/chat_customer'
import { whereCustomer } from '#modules/messaging/internal/customer_scope'
import {
  chatTokenHash,
  conversationFollowable,
  conversationInScope,
  customerChatSummary,
  newChatToken,
  type ChatCustomer,
} from '#modules/messaging/queries'
import { clientNetwork, rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import { resetChatEnabledCache } from '#modules/platform/settings'
import {
  callWith,
  chatCookies,
  chatVisitor,
  forgetChatGuests,
  guestChat,
  limitKeyOf,
  pointsOf,
  cookieValue,
  verifiedVisitor,
} from '#tests/support/chat_guests'
import { call, customer, forgetMade, setSetting, visitor } from '#tests/support/checkout'
import { useJobBoss } from '#tests/support/jobs'
import { chatSwitchedOn } from '#tests/support/live'
import { activeShop } from '#tests/support/listings'
import { insertConversation, messageValues } from '#tests/support/schema_rows'
import { countReads, failReads } from '#tests/support/settings'

/*
 * Whose chat it is (docs/07 §3.2 "The chat cookie", §4.6 "Guests in chat"; docs/06 §9.1, §13.8
 * "Guests"; 04a §14.4, §14.6; chat part C3): one rule, `whereCustomer`
 * (app/modules/messaging/internal/customer_scope.ts), for the seven of the customer's chat
 * operations that read or write a conversation and are asked here (those of the photos are in
 * chat_photos.spec.ts and chat_photo_views.spec.ts); the two of the email code and `closeGuestChats`
 * name only the browser (tests/functional/messaging/chat_code.spec.ts and close_guest_chats.spec.ts),
 * and the press on an emailed link gives a browser one conversation more (chat_link.spec.ts).
 *
 * - T-SEC-046, the rule: with conversations of an account and of guest browsers A and B, each of
 *   `listMyConversations`, `listConversationMessages`, `sendMessage` and `markConversationRead`
 *   reaches the caller's own and answers the others 404 with the body of an unknown ID, writing
 *   nothing and sending no signal (T-SEC-006); a browser with a verified email reaches every guest
 *   conversation under it and no account's; a signed-in user whose browser holds A's cookie reaches
 *   the account's only, and the cookie is neither read, renewed nor charged; a conversation moved
 *   into an account is no guest's any more; a conversation that the shop has blocked is reached by
 *   the browser that holds it, by an account and a verified email only when the block follows them,
 *   and by no link (chat part C6; whom a block follows, over HTTP, is chat_block_scope.spec.ts);
 *   the SQL of the rule with its three terms, and a source check that no other file of `messaging`
 *   names the customer columns of a conversation.
 * - T-SEC-046, the caller: a made-up or a malformed cookie answers 401 on all seven, the made-up one
 *   is kept, and only a first `listMyConversations` sets a cookie, with no row; `chat_guest` and
 *   `chat_guest_ip` answer 429, before the 401, and a signed-in caller takes no point of either;
 *   `chatCustomer` reads nothing for a user and nothing for a malformed cookie.
 * - T-SHOP-019, what a guest's later writes do (the start itself is `guest_start.spec.ts`): a send
 *   and a read mark that succeed renew the cookie with the same token, and move `last_seen_at` once
 *   a day; a refused write and a read renew nothing; a failure to move `last_seen_at` never fails
 *   the write; once a browser's row is deleted its cookie is 401 and a browser made later with
 *   that token does not reach its conversations.
 *
 * Rows are made straight in the tables (tests/support/chat_guests.ts), so each test sends exactly
 * the cookie it means to. The limiter store commits on its own connection, so each test deletes the
 * keys it made (`forgetMade`, `forgetChatGuests`; docs/10 §3.3).
 */

const LIST = '/api/v1/conversations'
const messagesPath = (conversationId: string) => `${LIST}/${conversationId}/messages`
const readPath = (conversationId: string) => `${LIST}/${conversationId}/read`
const blockPath = (conversationId: string) => `${LIST}/${conversationId}/block`

async function forgetAll() {
  await forgetMade()
  await forgetChatGuests()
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

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

const idsOf = (body: { data: { id: string }[] }) => body.data.map((item) => item.id)

const sendBody = (text = 'Is it still in stock?') => ({
  client_message_id: randomUUID(),
  body: text,
})

async function rowCount(table: string) {
  const rows = await db.from(table).count('* as n')
  return Number(rows[0].n)
}

// The times a read mark and a send move, as text so that the microseconds count.
async function timesOf(...conversationIds: string[]) {
  const rows: { id: string; read: string | null; last: string }[] = await db
    .from('conversations')
    .whereIn('id', conversationIds)
    .orderBy('id')
    .select('id', db.raw('customer_read_at::text AS read'), db.raw('last_message_at::text AS last'))
  return rows
}

async function lastSeenOf(visitorId: string) {
  const rows = await db
    .from('chat_visitors')
    .where('id', visitorId)
    .select(db.raw('last_seen_at::text AS seen'))
  return rows[0].seen as string
}

// Makes the browser's `last_seen_at` that long ago, as of the test's transaction.
const seenAgo = (visitorId: string, interval: string) =>
  db
    .from('chat_visitors')
    .where('id', visitorId)
    .update({ last_seen_at: db.raw(`now() - interval '${interval}'`) })

/*
 * An account with a conversation, and guest browsers A and B with one each, in a shop that takes
 * chats. `guest` is a browser of the test: it sends whichever cookie a call names.
 */
async function scene() {
  const shop = await activeShop()
  const { user, client: account } = await customer()
  const mine = await insertConversation(shop.id, { customer_user_id: user.id })
  const [mineMessage] = await db
    .table('conversation_messages')
    .insert(messageValues(mine))
    .returning('id')
  const a = await chatVisitor()
  const b = await chatVisitor()
  const ca = await guestChat(shop.id, { started_visitor_id: a.id })
  const cb = await guestChat(shop.id, { started_visitor_id: b.id })
  const guest = await visitor()
  return { shop, user, account, mine, mineMessageId: mineMessage.id as string, a, b, ca, cb, guest }
}

test.group('T-SEC-046 whose chat it is', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetAll)

  test('T-SEC-046 a guest browser reaches its own conversation on all four operations; the others answer 404 with the body of an unknown ID, write nothing and send no signal [T-SEC-006]', async ({
    assert,
  }) => {
    const s = await scene()
    const asA = (method: string, path: string, body?: unknown) =>
      callWith(s.guest, s.a.token, method, path, body)

    const list = await asA('GET', LIST)
    assert.equal(list.status, 200, list.text)
    assert.deepEqual(idsOf(list.body), [s.ca.id])
    const messages = await asA('GET', messagesPath(s.ca.id))
    assert.equal(messages.status, 200, messages.text)
    assert.deepEqual(idsOf(messages.body), [s.ca.messageId])
    const sent = await asA('POST', messagesPath(s.ca.id), sendBody())
    assert.equal(sent.status, 201, sent.text)
    // A guest has no user: the message is the customer side's, with no author.
    const written = await db.from('conversation_messages').where('id', sent.body.data.id).first()
    assert.equal(written.author_side, 'customer')
    assert.isNull(written.author_user_id)
    const marked = await asA('POST', readPath(s.ca.id), { last_message_id: sent.body.data.id })
    assert.equal(marked.status, 204, marked.text)

    const unknown = randomUUID()
    const unknownMessages = await asA('GET', messagesPath(unknown))
    const unknownSend = await asA('POST', messagesPath(unknown), sendBody())
    const unknownMark = await asA('POST', readPath(unknown), { last_message_id: s.cb.messageId })
    for (const answer of [unknownMessages, unknownSend, unknownMark]) {
      assert.equal(answer.status, 404, answer.text)
      assert.equal(answer.body.code, 'NOT_FOUND')
    }

    const before = {
      messages: await rowCount('conversation_messages'),
      times: await timesOf(s.mine.id, s.cb.id),
    }
    const { seen, stop } = listen()
    try {
      for (const [target, messageId] of [
        [s.mine.id, s.mineMessageId],
        [s.cb.id, s.cb.messageId],
      ] as const) {
        const refused = {
          messages: await asA('GET', messagesPath(target)),
          send: await asA('POST', messagesPath(target), sendBody('A private answer')),
          mark: await asA('POST', readPath(target), { last_message_id: messageId }),
        }
        assert.equal(refused.messages.status, 404, refused.messages.text)
        assert.deepEqual(
          withoutRequestId(refused.messages.body),
          withoutRequestId(unknownMessages.body)
        )
        assert.equal(refused.send.status, 404, refused.send.text)
        assert.deepEqual(withoutRequestId(refused.send.body), withoutRequestId(unknownSend.body))
        assert.equal(refused.mark.status, 404, refused.mark.text)
        assert.deepEqual(withoutRequestId(refused.mark.body), withoutRequestId(unknownMark.body))
      }
      assert.equal(await rowCount('conversation_messages'), before.messages)
      assert.deepEqual(await timesOf(s.mine.id, s.cb.id), before.times)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }

    // B sees only its own, and A's conversation is not in its list.
    const listB = await callWith(s.guest, s.b.token, 'GET', LIST)
    assert.deepEqual(idsOf(listB.body), [s.cb.id])
    const peekB = await callWith(s.guest, s.b.token, 'GET', messagesPath(s.ca.id))
    assert.equal(peekB.status, 404, peekB.text)
    assert.notInclude(peekB.text, s.ca.id)
  })

  test('T-SEC-046 an ID in upper case is no way round the rule', async ({ assert }) => {
    const s = await scene()
    const asA = (method: string, path: string, body?: unknown) =>
      callWith(s.guest, s.a.token, method, path, body)
    const unknown = await asA('GET', messagesPath(randomUUID()))
    const shouted = s.cb.id.toUpperCase()
    assert.notEqual(shouted, s.cb.id)
    const before = await rowCount('conversation_messages')

    const messages = await asA('GET', messagesPath(shouted))
    assert.equal(messages.status, 404, messages.text)
    assert.deepEqual(withoutRequestId(messages.body), withoutRequestId(unknown.body))
    const sent = await asA('POST', messagesPath(shouted), sendBody())
    assert.equal(sent.status, 404, sent.text)
    const marked = await asA('POST', readPath(shouted), { last_message_id: s.cb.messageId })
    assert.equal(marked.status, 404, marked.text)
    assert.equal(await rowCount('conversation_messages'), before)
  })

  test('T-SEC-046 a signed-in user whose browser holds a guest cookie reaches the account’s conversation only, and the cookie is neither read, renewed nor charged', async ({
    assert,
  }) => {
    const s = await scene()
    await seenAgo(s.a.id, '2 days')
    const seenBefore = await lastSeenOf(s.a.id)
    const withA = (method: string, path: string, body?: unknown) =>
      callWith(s.account, s.a.token, method, path, body)

    const list = await withA('GET', LIST)
    assert.equal(list.status, 200, list.text)
    assert.deepEqual(idsOf(list.body), [s.mine.id])
    const unknown = await withA('GET', messagesPath(randomUUID()))
    const peek = await withA('GET', messagesPath(s.ca.id))
    assert.equal(peek.status, 404, peek.text)
    assert.deepEqual(withoutRequestId(peek.body), withoutRequestId(unknown.body))
    const intrude = await withA('POST', messagesPath(s.ca.id), sendBody())
    assert.equal(intrude.status, 404, intrude.text)
    const mark = await withA('POST', readPath(s.ca.id), { last_message_id: s.ca.messageId })
    assert.equal(mark.status, 404, mark.text)

    const own = await withA('POST', messagesPath(s.mine.id), sendBody())
    assert.equal(own.status, 201, own.text)
    const written = await db.from('conversation_messages').where('id', own.body.data.id).first()
    assert.equal(written.author_user_id, s.user.id)
    // A made-up token changes nothing for a user either.
    const other = await callWith(s.account, newChatToken(), 'GET', LIST)
    assert.deepEqual(idsOf(other.body), [s.mine.id])

    const answers = [list, unknown, peek, intrude, mark, own, other]
    for (const answer of answers) assert.lengthOf(chatCookies(answer), 0)
    assert.equal(await lastSeenOf(s.a.id), seenBefore, 'the browser was not seen')
    assert.isNull(await pointsOf('chat_guest', s.a.hash.toString('hex')))
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(s.account.ip)))
    assert.equal(await pointsOf('api_user', s.user.id), answers.length)
  })

  test('T-SEC-046 a browser with a verified email reaches every guest conversation under it, and no account’s, though an account has the same address', async ({
    assert,
  }) => {
    const s = await scene()
    const email = `verified-${randomUUID()}@example.com`
    const proved = await verifiedVisitor(email)
    // An account that has the same address, with a conversation of its own.
    await db.from('users').where('id', s.user.id).update({ email })
    const other = await chatVisitor()
    const g1 = await guestChat(s.shop.id, { started_visitor_id: other.id, guest_email: email })
    const g2 = await guestChat(s.shop.id, { started_visitor_id: null, guest_email: email })
    const g3 = await guestChat(s.shop.id, {
      started_visitor_id: proved.id,
      guest_email: `typed-${randomUUID()}@example.com`,
    })
    const asProved = (method: string, path: string, body?: unknown) =>
      callWith(s.guest, proved.token, method, path, body)

    const list = await asProved('GET', LIST)
    assert.equal(list.status, 200, list.text)
    assert.sameMembers(idsOf(list.body), [g1.id, g2.id, g3.id])
    for (const reached of [g1, g2, g3]) {
      const messages = await asProved('GET', messagesPath(reached.id))
      assert.equal(messages.status, 200, messages.text)
      assert.deepEqual(idsOf(messages.body), [reached.messageId])
    }
    const sent = await asProved('POST', messagesPath(g2.id), sendBody())
    assert.equal(sent.status, 201, sent.text)
    const marked = await asProved('POST', readPath(g1.id), { last_message_id: g1.messageId })
    assert.equal(marked.status, 204, marked.text)

    // Not the account's, not another guest's, whatever the address.
    for (const [target, messageId] of [
      [s.mine.id, s.mineMessageId],
      [s.ca.id, s.ca.messageId],
      [s.cb.id, s.cb.messageId],
    ] as const) {
      const messages = await asProved('GET', messagesPath(target))
      assert.equal(messages.status, 404, messages.text)
      const send = await asProved('POST', messagesPath(target), sendBody())
      assert.equal(send.status, 404, send.text)
      const mark = await asProved('POST', readPath(target), { last_message_id: messageId })
      assert.equal(mark.status, 404, mark.text)
    }

    // The browser that started g1 has verified nothing: it reaches its own, not g2.
    const listOther = await callWith(s.guest, other.token, 'GET', LIST)
    assert.deepEqual(idsOf(listOther.body), [g1.id])
    const peek = await callWith(s.guest, other.token, 'GET', messagesPath(g2.id))
    assert.equal(peek.status, 404, peek.text)
  })

  test('T-SEC-046 a conversation moved into an account is no guest’s any more, though the guest’s browser and its verified email are still there', async ({
    assert,
  }) => {
    const s = await scene()
    const email = `moved-${randomUUID()}@example.com`
    const proved = await verifiedVisitor(email)
    const moved = await guestChat(s.shop.id, { started_visitor_id: proved.id, guest_email: email })
    // As chat part C3 moves it: the account in, every guest column and the browser out.
    await db.from('conversations').where('id', moved.id).update({
      customer_user_id: s.user.id,
      guest_name: null,
      guest_email: null,
      started_visitor_id: null,
      guest_age_confirmed_at: null,
      guest_notice_version: null,
    })

    const asProved = (method: string, path: string, body?: unknown) =>
      callWith(s.guest, proved.token, method, path, body)
    const list = await asProved('GET', LIST)
    assert.deepEqual(idsOf(list.body), [])
    const messages = await asProved('GET', messagesPath(moved.id))
    assert.equal(messages.status, 404, messages.text)
    const sent = await asProved('POST', messagesPath(moved.id), sendBody())
    assert.equal(sent.status, 404, sent.text)
    const marked = await asProved('POST', readPath(moved.id), { last_message_id: moved.messageId })
    assert.equal(marked.status, 404, marked.text)

    // The account reaches it, and the message keeps its null author.
    const owned = await callWith(s.account, null, 'GET', messagesPath(moved.id))
    assert.equal(owned.status, 200, owned.text)
    assert.deepEqual(idsOf(owned.body), [moved.messageId])
    const author = await db.from('conversation_messages').where('id', moved.messageId).first()
    assert.isNull(author.author_user_id)
  })

  test('T-SHOP-019 once a browser’s row is deleted its cookie answers 401, and its conversations are reached by nobody without a verified email [T-SEC-046]', async ({
    assert,
  }) => {
    const s = await scene()
    const email = `deleted-${randomUUID()}@example.com`
    const gone = await chatVisitor()
    const chat = await guestChat(s.shop.id, { started_visitor_id: gone.id, guest_email: email })
    const asGone = (method: string, path: string, body?: unknown) =>
      callWith(s.guest, gone.token, method, path, body)
    const before = await asGone('GET', messagesPath(chat.id))
    assert.equal(before.status, 200, before.text)

    await db.from('chat_visitors').where('id', gone.id).delete()
    const orphan = await db.from('conversations').where('id', chat.id).first()
    assert.isNull(orphan.started_visitor_id, 'the conversation stays, without its browser')

    // The cookie names nobody now: 401 on all four, and it is kept (no Set-Cookie at all).
    const answers = [
      await asGone('GET', LIST),
      await asGone('GET', messagesPath(chat.id)),
      await asGone('POST', messagesPath(chat.id), sendBody()),
      await asGone('POST', readPath(chat.id), { last_message_id: chat.messageId }),
    ]
    for (const answer of answers) {
      assert.equal(answer.status, 401, answer.text)
      assert.equal(answer.body.code, 'UNAUTHENTICATED')
      assert.lengthOf(chatCookies(answer), 0, 'a well-formed token that no row holds is kept')
    }

    // A browser made later, even with the same token, has not started it and has proved nothing.
    await db.table('chat_visitors').insert({ token_hash: gone.hash })
    const remade = await asGone('GET', LIST)
    assert.equal(remade.status, 200, remade.text)
    assert.deepEqual(idsOf(remade.body), [])
    const peek = await asGone('GET', messagesPath(chat.id))
    assert.equal(peek.status, 404, peek.text)
    // Another browser, with another address verified, does not reach it either.
    const stranger = await verifiedVisitor(`other-${randomUUID()}@example.com`)
    const strange = await callWith(s.guest, stranger.token, 'GET', messagesPath(chat.id))
    assert.equal(strange.status, 404, strange.text)
    // Whoever has proved the address reaches it.
    const proved = await verifiedVisitor(email)
    const reached = await callWith(s.guest, proved.token, 'GET', messagesPath(chat.id))
    assert.equal(reached.status, 200, reached.text)
  })

  test('T-SEC-046 a conversation that the shop has blocked is reached by the browser that holds it, by a verified email and an account only when the block follows them, and by no link [07 §4.6]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const email = `sita-${randomUUID()}@example.com`
    const { user } = await customer()
    const holder = await chatVisitor()
    const chat = await guestChat(shop.id, { started_visitor_id: holder.id, guest_email: email })
    const mine = await insertConversation(shop.id, { customer_user_id: user.id })
    await db.table('conversation_messages').insert(messageValues(mine))
    const browser = (visitorId: string, values: Partial<ChatCustomer> = {}) =>
      ({ kind: 'guest', visitorId, verifiedEmail: null, openedIds: [], ...values }) as ChatCustomer
    const callers = [
      { name: 'the browser that holds it', who: browser(holder.id), id: chat.id },
      {
        name: 'a verified email',
        who: browser(randomUUID(), { verifiedEmail: email }),
        id: chat.id,
      },
      { name: 'a link', who: browser(randomUUID(), { openedIds: [chat.id] }), id: chat.id },
      { name: 'the account', who: { kind: 'user', userId: user.id } as const, id: mine.id },
    ]
    for (const { state, columns, reached } of [
      {
        state: 'open',
        columns: { shop_blocked_at: null, shop_block_follows_customer: false },
        reached: [true, true, true, true],
      },
      {
        state: 'blocked, and followed',
        columns: { shop_blocked_at: db.raw('now()'), shop_block_follows_customer: true },
        reached: [true, true, false, true],
      },
      {
        state: 'blocked, and not followed',
        columns: { shop_blocked_at: db.raw('now()'), shop_block_follows_customer: false },
        reached: [true, false, false, false],
      },
    ]) {
      await db.from('conversations').whereIn('id', [chat.id, mine.id]).update(columns)
      for (const [index, { name, who, id }] of callers.entries()) {
        const label = `${name}, ${state}`
        const found = await conversationInScope({ customer: who }, id)
        assert.equal(found?.id, reached[index] ? id : undefined, label)
        assert.equal(await conversationFollowable(who, id), reached[index], `${label}: the channel`)
        const summary = await customerChatSummary(who)
        assert.equal(summary.total, reached[index] ? 1 : 0, `${label}: the count`)
      }
    }
  })

  test('T-SEC-046 whereCustomer writes the one rule with bindings, leaves the email term out without a verified email, and the third, by the conversation’s ID, without one that a link has opened', ({
    assert,
  }) => {
    const userId = randomUUID()
    const visitorId = randomUUID()
    const sqlOf = (who: ChatCustomer, alias?: string) => {
      const query = db.from(alias ? `conversations as ${alias}` : 'conversations')
      whereCustomer(query, who, alias)
      return query.toSQL()
    }

    // The condition on a shop's block, for an account and an address (chat part C6).
    const open = (prefix = '') =>
      `(${prefix}shop_blocked_at IS NULL OR ${prefix}shop_block_follows_customer)`
    const rule = (text: string) => new RegExp(`${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)

    const user = sqlOf({ kind: 'user', userId })
    assert.match(user.sql, rule(`where "customer_user_id" = ? and ${open()}`))
    assert.deepEqual(user.bindings, [userId])

    const plain = sqlOf({ kind: 'guest', visitorId, verifiedEmail: null, openedIds: [] })
    // The browser that holds the conversation reaches it whatever the block: no condition on it.
    assert.match(plain.sql, rule('where "customer_user_id" is null and ("started_visitor_id" = ?)'))
    assert.deepEqual(plain.bindings, [visitorId])
    assert.notInclude(plain.sql, 'guest_email')

    const verified = sqlOf({
      kind: 'guest',
      visitorId,
      verifiedEmail: 'sita@example.com',
      openedIds: [],
    })
    assert.match(
      verified.sql,
      rule(
        `where "customer_user_id" is null and ("started_visitor_id" = ? or ("guest_email" = ? and ${open()}))`
      )
    )
    assert.deepEqual(verified.bindings, [visitorId, 'sita@example.com'])
    assert.notInclude(verified.sql, '::', 'the email is compared as it is, never cast')

    const aliased = sqlOf(
      { kind: 'guest', visitorId, verifiedEmail: 'sita@example.com', openedIds: [] },
      'c'
    )
    assert.match(
      aliased.sql,
      rule(
        `"c"."customer_user_id" is null and ("c"."started_visitor_id" = ? or ("c"."guest_email" = ? and ${open('c.')}))`
      )
    )
    const aliasedUser = sqlOf({ kind: 'user', userId }, 'c')
    assert.match(aliasedUser.sql, rule(`where "c"."customer_user_id" = ? and ${open('c.')}`))

    // What links in emails have opened: the third term, each ID a binding, always inside the
    // condition that the conversation has no account, and never one that the shop has blocked.
    const opened = [randomUUID(), randomUUID()]
    const linked = sqlOf({ kind: 'guest', visitorId, verifiedEmail: null, openedIds: opened })
    assert.match(
      linked.sql,
      rule(
        'where "customer_user_id" is null and ("started_visitor_id" = ? or ("id" in (?, ?) and "shop_blocked_at" is null))'
      )
    )
    assert.deepEqual(linked.bindings, [visitorId, ...opened])
    assert.notInclude(linked.sql, 'guest_email', 'a link proves no address to the rule')
    const all = sqlOf(
      {
        kind: 'guest',
        visitorId,
        verifiedEmail: 'sita@example.com',
        openedIds: opened.slice(0, 1),
      },
      'c'
    )
    assert.match(
      all.sql,
      rule(
        `"c"."customer_user_id" is null and ("c"."started_visitor_id" = ? or ("c"."guest_email" = ? and ${open('c.')}) or ("c"."id" in (?) and "c"."shop_blocked_at" is null))`
      )
    )
    assert.deepEqual(all.bindings, [visitorId, 'sita@example.com', opened[0]])
    // An empty list is none: the rule of a browser in which no link was pressed has no third term.
    const none = sqlOf({ kind: 'guest', visitorId, verifiedEmail: null, openedIds: [] })
    assert.equal(none.sql, plain.sql)
    assert.deepEqual(none.bindings, plain.bindings)
  })
})

/*
 * T-SEC-046's source check: the customer columns of a conversation, `customer_user_id`,
 * `guest_email` and `started_visitor_id` (or their camelCase), are named in no query of
 * `app/modules/messaging/` outside `internal/customer_scope.ts` (the rule and its two writes, the
 * take-over, `takeOverConversation`, and the press on a link in an email, `openConversationTo`,
 * chat part C4) and the shop's reads, and in no customer-facing controller, middleware or channel
 * rule. The lines that remain are pinned below, and none of them is a condition on a caller's
 * reach: the shop's list joins the account's name (a left join, since a guest's conversation has no
 * account), a new conversation is inserted with its customer's columns, the job that emails a chat
 * code asks whether any conversation without an account has an address, a fact about the address
 * that reaches no conversation, the shop's `written_as_guest` reads whether the conversation has an
 * account, a fact about a message that reaches nothing, and the two steps of a sign-in act on the
 * conversations of one browser and of one verified address: the move into the account
 * (`adoptGuestConversations`) and the ordered lock before the browser's row is deleted
 * (`forgetChatVisitor`). Chat part C4 adds the proof by a right code (`verifyChatCode`: the ordered
 * lock of the chats under the address and their mark), the new guest chat that starts proved, and
 * the reply email's reads, which are facts about one conversation or one address and reach none for
 * a caller (`chatRecipient`, `countUnprovedEmails`), the shop's list of waiting chats, which reads
 * an account's name by the same left join (`messagesWaitingEmail`), and what the page of an emailed
 * link says of its conversation to a reader (`chatLinkTarget`), which is a fact too. Chat part C6
 * adds whom a shop's block follows, worked out once when the shop sets it (`setConversationBlock`),
 * and the nightly deletion's two questions whether a conversation names a guest's browser
 * (`messaging.purge_expired`), which has no caller either. A new line that names a column fails
 * here, to be reviewed.
 *
 * A second pin lists every line of `messaging` that opens the `conversations` table, since a
 * query on it that skips `whereCustomer` or the shop's `shop_id` is the leak this test is for. A
 * new line there fails too, and whoever adds it says which scope it carries, here. The press on a
 * stop link (`setChatEmails`) and the page of it (`chatEmailsState`) carry the scope of a signed
 * token and no caller's, and name no customer column. The switch inside chat uses the press's
 * statement on a conversation that it has locked in the caller's scope. The nightly deletion of old
 * chats has no caller: the age of the last message and the hold decide, for every shop alike.
 */
test.group('T-SEC-046 the customer columns are named in one place', () => {
  const ROOT = process.cwd()
  const withoutComments = (source: string) =>
    source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

  async function tsFiles(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true })
    const nested = await Promise.all(
      entries.map((entry) =>
        entry.isDirectory()
          ? tsFiles(join(directory, entry.name))
          : Promise.resolve(entry.name.endsWith('.ts') ? [join(directory, entry.name)] : [])
      )
    )
    return nested.flat()
  }

  // The lines of `files`, comments left out, that `pattern` matches, as `file: line`, sorted.
  async function linesMatching(files: string[], pattern: RegExp) {
    const found: string[] = []
    for (const file of files) {
      const source = withoutComments(await readFile(file, 'utf8'))
      for (const line of source.split('\n')) {
        if (pattern.test(line)) found.push(`${relative(ROOT, file)}: ${line.trim()}`)
      }
    }
    return found.sort()
  }

  const CUSTOMER_COLUMNS = /customer_?user_?id|guest_?email|started_?visitor_?id/i
  // The table named as a table or an alias, not as a part of `conversation_messages`, a channel or a path.
  const OPENS_CONVERSATIONS = /(?<![\w/])conversations\b(?![\w/:])/

  const module = join(ROOT, 'app/modules/messaging')
  const messagingFiles = () => tsFiles(module)
  const withoutRule = (files: string[]) =>
    files.filter((file) => relative(module, file) !== join('internal', 'customer_scope.ts'))

  test('T-SEC-046 only the rule, the shop’s join, the insert of a new conversation, the two steps of a sign-in, a right code, a shop’s block, the reply emails’ reads, the page of their link and the nightly deletion name the customer columns', async ({
    assert,
  }) => {
    assert.deepEqual(await linesMatching(withoutRule(await messagingFiles()), CUSTOMER_COLUMNS), [
      // The move into an account (`adoptGuestConversations`): the conversations without an account under
      // the address of the account's verified email, locked in `id` order and then changed in one statement.
      'app/modules/messaging/actions/adopt_guest_conversations.ts: AND c.customer_user_id IS NULL AND c.guest_email = u.email',
      'app/modules/messaging/actions/adopt_guest_conversations.ts: AND c.customer_user_id IS NULL AND c.guest_email = u.email',
      'app/modules/messaging/actions/adopt_guest_conversations.ts: SET customer_user_id = u.id, guest_name = NULL, guest_email = NULL, started_visitor_id = NULL,',
      // The ordered lock of one browser's conversations before its row is deleted (`forgetChatVisitor`).
      'app/modules/messaging/actions/forget_chat_visitor.ts: const LOCK_CONVERSATIONS = `SELECT id FROM conversations WHERE started_visitor_id = ? ORDER BY id FOR UPDATE`',
      // A shop's block settles whom it follows (`setConversationBlock`, chat part C6): whether the account of its one conversation has written there, or the browser that holds it has verified the chat's email or opened its link. The scope is the shop's, whose conversation the action has locked by its ID and `shop_id`; the answer is a fact stored with the block, and reaches nothing.
      'app/modules/messaging/actions/set_conversation_block.ts: AND m.author_user_id = c.customer_user_id)',
      "app/modules/messaging/actions/set_conversation_block.ts: ELSE ${shownAddressSql('c.started_visitor_id')}",
      'app/modules/messaging/actions/set_conversation_block.ts: shop_block_follows_customer = CASE WHEN c.customer_user_id IS NOT NULL',
      // The insert of a new conversation, an account's or a guest's: values, never a condition.
      'app/modules/messaging/actions/start_conversation.ts: columns = { customer_user_id: customer.userId }',
      'app/modules/messaging/actions/start_conversation.ts: guest_email: contact.email,',
      // A new guest chat is proved when its browser has already verified the typed address: a value of the insert too.
      'app/modules/messaging/actions/start_conversation.ts: guest_email_proved_at:',
      'app/modules/messaging/actions/start_conversation.ts: started_visitor_id: customer.visitorId,',
      // A right code proves the address for the guest chats under it (`verifyChatCode`): the ordered lock of those not proved yet, then their mark. The caller is the browser that holds the code.
      'app/modules/messaging/actions/verify_chat_code.ts: WHERE customer_user_id IS NULL AND guest_email = ? AND guest_email_proved_at IS NULL',
      'app/modules/messaging/actions/verify_chat_code.ts: const PROVE_CHATS = `UPDATE conversations SET guest_email_proved_at = now() WHERE id = ANY(?::uuid[])`',
      // The reply email's reads, for the check and the two notification jobs (`chatRecipient`, `countUnprovedEmails`): facts about one conversation or one address, with no caller. Nothing of a message is read.
      // The shop's email reads the account's name of each waiting chat by a left join, as the shop's list does (`messagesWaitingEmail`): the shop's scope, its `shop_id`, is in the same statement.
      // The page of an emailed link asks whose its one conversation is (`chatLinkTarget`), for a signed-in reader, whose own ID and verified email are in the statement, and for a visitor. It answers a word and gives no access.
      'app/modules/messaging/internal/chat_emails.ts: CASE WHEN c.customer_user_id = u.id',
      "app/modules/messaging/internal/chat_emails.ts: CASE WHEN c.customer_user_id IS NULL THEN 'ready' ELSE 'sign_in' END AS state",
      'app/modules/messaging/internal/chat_emails.ts: LEFT JOIN users u ON u.id = c.customer_user_id',
      'app/modules/messaging/internal/chat_emails.ts: OR (c.customer_user_id IS NULL AND c.guest_email = u.email AND u.email_verified_at IS NOT NULL)',
      'app/modules/messaging/internal/chat_emails.ts: OR customer_user_id = ?::uuid`',
      'app/modules/messaging/internal/chat_emails.ts: WHERE (customer_user_id IS NULL AND guest_email = ? AND guest_email_proved_at IS NULL)',
      'app/modules/messaging/internal/chat_emails.ts: const READ_RECIPIENT = `SELECT customer_user_id AS account_id, guest_email AS address, guest_email_proved_at IS NOT NULL AS proved',
      // The nightly deletion (`messaging.purge_expired`, chat part C6) asks whether a conversation names a guest's browser: such a browser stays (`internal/idle_visitors.ts`), and so does the ended opening of the browser that holds the opened chat. A job has no caller, and nothing of a conversation is read.
      'app/modules/messaging/internal/idle_visitors.ts: const IDLE = `NOT EXISTS (SELECT 1 FROM conversations c WHERE c.started_visitor_id = v.id)',
      'app/modules/messaging/jobs/purge_expired.ts: WHERE c.id = o.conversation_id AND c.started_visitor_id = o.visitor_id)',
      // The shop's list shows the account's name, by a left join: a guest's conversation has none.
      "app/modules/messaging/queries.ts: .leftJoin('users as u', 'u.id', 'c.customer_user_id')",
      // The job of an email code asks whether a conversation without an account has its address (`chatCodeEmail`).
      'app/modules/messaging/queries.ts: WHERE g.customer_user_id IS NULL AND g.guest_email = c.email',
      // The shop's `written_as_guest`: a customer's message with no author in a conversation that has an account.
      "app/modules/messaging/queries.ts: `(m.author_side = 'customer' AND m.author_user_id IS NULL AND c.customer_user_id IS NOT NULL) AS written_as_guest`",
    ])
  })

  test('T-SEC-046 the places of messaging that open conversations are these, each with its scope', async ({
    assert,
  }) => {
    assert.deepEqual(await linesMatching(await messagingFiles(), OPENS_CONVERSATIONS), [
      // The move into an account: the locking read and the update of the same conversations, found by the address of the verified email.
      'app/modules/messaging/actions/adopt_guest_conversations.ts: const LOCK_GUEST_CHATS = `SELECT c.id FROM conversations c JOIN users u ON u.id = ?',
      'app/modules/messaging/actions/adopt_guest_conversations.ts: const MOVE_GUEST_CHATS = `UPDATE conversations c',
      // An upload's transaction (`createChatPhoto`, both sides) holds the one conversation that `conversationInScope` has found for the caller, by its ID and shop, so that the nightly deletion cannot take it before the photo's row is in.
      'app/modules/messaging/actions/create_chat_photo.ts: const HOLD_CONVERSATION = `SELECT id FROM conversations WHERE id = ? AND shop_id = ? FOR KEY SHARE`',
      // The removal of one sent photo by an operator (`removeChatPhoto`, `chat:delete-photo`): the one conversation that the photo's own row names, by its ID, locked before the photo's row and the media row, as a send locks them. It is a host command's: there is no caller, and the scope is the photo the operator named and confirmed.
      'app/modules/messaging/actions/delete_chat_photo.ts: const LOCK_CONVERSATION = `SELECT id FROM conversations WHERE id = ? FOR UPDATE`',
      // The ordered lock of one browser's conversations (`started_visitor_id` of the row about to be deleted).
      'app/modules/messaging/actions/forget_chat_visitor.ts: const LOCK_CONVERSATIONS = `SELECT id FROM conversations WHERE started_visitor_id = ? ORDER BY id FOR UPDATE`',
      // The two read marks (`MOVE_READ`): `markConversationRead` finds the row under its lock first. The shop's also clears its mark as unread (`CLEAR_SHOP_MARK`, chat part C6), on that same locked row, by its ID.
      'app/modules/messaging/actions/mark_read.ts: const CLEAR_SHOP_MARK = `UPDATE conversations SET shop_marked_unread_at = NULL',
      'app/modules/messaging/actions/mark_read.ts: customer: `UPDATE conversations c',
      'app/modules/messaging/actions/mark_read.ts: shop: `UPDATE conversations c',
      // A mark as unread (`markShopConversationUnread`, chat part C6): the shop's conversation that `conversationInScope` has locked by its ID and `shop_id`.
      'app/modules/messaging/actions/mark_shop_unread.ts: const MARK_UNREAD = `UPDATE conversations SET shop_marked_unread_at = clock_timestamp()',
      // A block (`setConversationBlock`, chat part C6). The customer's: every conversation with one shop through `whereCustomer`, locked in `id` order, and then those rows by their IDs. The shop's: the one conversation that `conversationInScope` has locked by its ID and `shop_id`.
      'app/modules/messaging/actions/set_conversation_block.ts: const LIFT_CUSTOMER_BLOCK = `UPDATE conversations SET customer_blocked_at = NULL',
      'app/modules/messaging/actions/set_conversation_block.ts: const LIFT_SHOP_BLOCK = `UPDATE conversations',
      'app/modules/messaging/actions/set_conversation_block.ts: const SET_CUSTOMER_BLOCK = `UPDATE conversations SET customer_blocked_at = clock_timestamp()',
      'app/modules/messaging/actions/set_conversation_block.ts: const SET_SHOP_BLOCK = `UPDATE conversations c',
      "app/modules/messaging/actions/set_conversation_block.ts: const theirs = trx.from('conversations').where('shop_id', named.shopId)",
      // Whether a guest's browser may start the emails about its chat again (`setConversationEmails`, chat part C6): a yes or no about the conversation that `conversationInScope` has locked in the caller's scope, by its ID.
      'app/modules/messaging/actions/set_conversation_emails.ts: FROM conversations c WHERE c.id = ?`',
      // `startConversation`: the insert of a new conversation, and the newest one through `whereCustomer`.
      "app/modules/messaging/actions/start_conversation.ts: .table('conversations')",
      "app/modules/messaging/actions/start_conversation.ts: const own = trx.from('conversations').where('shop_id', shopId)",
      // A right code (`verifyChatCode`): the guest conversations under the address, locked in `id` order, and their mark as proved.
      'app/modules/messaging/actions/verify_chat_code.ts: const LOCK_CHATS_UNDER_ADDRESS = `SELECT id FROM conversations',
      'app/modules/messaging/actions/verify_chat_code.ts: const PROVE_CHATS = `UPDATE conversations SET guest_email_proved_at = now() WHERE id = ANY(?::uuid[])`',
      // The view of a sent chat photo (`viewChatPhoto`, `viewShopChatPhoto`, chat part C5): the photo, its message and its conversation in one statement, with `whereCustomer` or the shop's `shop_id`, on every request.
      "app/modules/messaging/actions/view_chat_photo.ts: .join('conversations as c', 'c.id', 'p.conversation_id')",
      // Whether the shop has blocked any conversation of the caller's with it (`blockedByShop`, chat part C6): `whereCustomer` for one shop.
      "app/modules/messaging/internal/blocks.ts: .from('conversations')",
      // The recipient of a reply email and the emails already claimed for an address: reads of one conversation by its ID and of one address's sum, for a job that has no caller.
      'app/modules/messaging/internal/chat_emails.ts: FROM conversations',
      'app/modules/messaging/internal/chat_emails.ts: FROM conversations WHERE id = ?`',
      // The two reads of the notification jobs, which ask whether an email still waits (`replyWaitingEmail`: one conversation by its ID; `messagesWaitingEmail`: the unread chats of one shop by its `shop_id`). A job has no caller, and neither reads a message's text.
      'app/modules/messaging/internal/chat_emails.ts: FROM conversations c',
      'app/modules/messaging/internal/chat_emails.ts: FROM conversations c',
      // The page of an emailed link (`chatLinkTarget`), for a visitor and for a signed-in user: the one conversation that a verified token names, by its ID. It answers the shop's name and a word, and gives no access.
      'app/modules/messaging/internal/chat_emails.ts: FROM conversations c',
      'app/modules/messaging/internal/chat_emails.ts: FROM conversations c',
      // The page of a stop link (`chatEmailsState`): the one conversation that a verified stop token names, by its ID. It answers the shop's name and whether the emails are stopped, and gives no access.
      'app/modules/messaging/internal/chat_emails.ts: FROM conversations c',
      // The press on an emailed link (`openConversationTo`): the one conversation that a verified token names, locked by its ID while it has no account, and its proof of the address under that lock.
      "app/modules/messaging/internal/customer_scope.ts: .from('conversations')",
      'app/modules/messaging/internal/customer_scope.ts: const PROVE_CONVERSATION = `UPDATE conversations',
      // The take-over (`takeOverConversation`): one `UPDATE` of the row the caller has locked, in the same `whereCustomer` scope.
      "app/modules/messaging/internal/customer_scope.ts: const query = trx.from('conversations').where('id', conversationId)",
      // The deletion of conversations that the caller of the step has locked (`deleteLockedConversations`, chat part C6), by their IDs: today those of the nightly job below.
      'app/modules/messaging/internal/delete_conversations.ts: const DELETE_CHATS = `DELETE FROM conversations WHERE id = ANY(?::uuid[])`',
      // The stop of one conversation's emails (`setCustomerEmailsStopped`), locked and changed by its ID, for the one column of the stop. The press on a stop link (`setChatEmails`) takes the ID from a signed token, which is its whole scope; the switch inside chat (`setConversationEmails`) has locked the conversation through `whereCustomer`.
      'app/modules/messaging/internal/email_stops.ts: FROM conversations',
      'app/modules/messaging/internal/email_stops.ts: UPDATE conversations c',
      // Whether any conversation names a guest's browser, before the nightly job deletes that browser's row: a yes or no, for a job that has no caller.
      'app/modules/messaging/internal/idle_visitors.ts: const IDLE = `NOT EXISTS (SELECT 1 FROM conversations c WHERE c.started_visitor_id = v.id)',
      // `appendMessage` locks the row the caller found in its own scope, and moves its times.
      "app/modules/messaging/internal/messages.ts: .from('conversations')",
      'app/modules/messaging/internal/messages.ts: customer: `UPDATE conversations c',
      'app/modules/messaging/internal/messages.ts: shop: `UPDATE conversations c',
      // The check of a reply email (`messaging.message_waiting`): one conversation by its ID under its lock, the statements that say whether its email is due, and its claim. A job has no caller, and none of them reads a message's text.
      "app/modules/messaging/jobs/message_waiting.ts: .from('conversations')",
      'app/modules/messaging/jobs/message_waiting.ts: FROM conversations c',
      'app/modules/messaging/jobs/message_waiting.ts: FROM conversations c',
      'app/modules/messaging/jobs/message_waiting.ts: const CLAIM_CUSTOMER = `UPDATE conversations',
      // The nightly deletion (`messaging.purge_expired`, chat part C6): whether the browser of an ended opening holds the opened chat, and the lock of the chats that go, by the age of their last message and the hold alone. The job has no caller, so it carries no scope of a customer or a shop, and it reads no more than their IDs and shops.
      'app/modules/messaging/jobs/purge_expired.ts: AND NOT EXISTS (SELECT 1 FROM conversations c',
      'app/modules/messaging/jobs/purge_expired.ts: const LOCK_OLD_CHATS = `SELECT id, shop_id FROM conversations',
      // The reads: each takes `whereCustomer` or the shop's `shop_id`, a start's retry lookup and its limits' read among them, and `conversationInScope`, which finds and locks the conversation of a send, a mark and a block of either side.
      "app/modules/messaging/queries.ts: .from('conversations as c')",
      "app/modules/messaging/queries.ts: .from('conversations as c')",
      "app/modules/messaging/queries.ts: .from('conversations as c')",
      "app/modules/messaging/queries.ts: .join('conversations as c', 'c.id', 'm.conversation_id')",
      "app/modules/messaging/queries.ts: .join('conversations as c', 'c.id', 'm.conversation_id')",
      "app/modules/messaging/queries.ts: .join('conversations as c', 'c.id', 'm.conversation_id')",
      // A chat photo of the upload operations (`chatPhotoInScope`, chat part C5): the photo and its conversation in one statement, with `whereCustomer` or the shop's `shop_id`, and the side.
      "app/modules/messaging/queries.ts: .join('conversations as c', 'c.id', 'p.conversation_id')",
      // The email code's job: whether an address has a guest conversation, a fact that reaches none.
      'app/modules/messaging/queries.ts: EXISTS (SELECT 1 FROM conversations g',
      "app/modules/messaging/queries.ts: const query = client.from('conversations').where('id', conversationId)",
      "app/modules/messaging/queries.ts: const query = db.from('conversations as c')",
      "app/modules/messaging/queries.ts: const query = db.from('conversations as c').where('c.shop_id', shopId)",
      "app/modules/messaging/queries.ts: const query = db.from('conversations').where('id', conversationId)",
    ])
  })

  test('T-SEC-046 the customer controllers, those of an emailed link among them, the shared prop and the channel rule name none', async ({
    assert,
  }) => {
    const files = [
      'app/controllers/api/v1/customer/messaging/chat_links_controller.ts',
      'app/controllers/api/v1/customer/messaging/chat_photos_controller.ts',
      'app/controllers/api/v1/customer/messaging/conversations_controller.ts',
      'app/controllers/storefront/messaging/chat_links_controller.ts',
      'app/controllers/storefront/messaging/messages_controller.ts',
      'app/controllers/support/chat_customer.ts',
      'app/controllers/support/chat_session.ts',
      'app/middleware/inertia_middleware.ts',
      'start/live.ts',
    ].map((file) => join(ROOT, file))
    assert.deepEqual(await linesMatching(files, CUSTOMER_COLUMNS), [])
  })
})

test.group('T-SEC-046 who the caller is', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  // Chat is on for the pages' cache too, which the first list reads before it sets a cookie.
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  // The seven operations of the customer's side that name no photo. A conversation, a message or a shop none of them knows.
  const OPERATIONS = [
    { name: 'listMyConversations', method: 'GET', path: () => LIST, body: undefined },
    {
      name: 'listConversationMessages',
      method: 'GET',
      path: () => messagesPath(randomUUID()),
      body: undefined,
    },
    {
      name: 'sendMessage',
      method: 'POST',
      path: () => messagesPath(randomUUID()),
      body: sendBody(),
    },
    {
      name: 'markConversationRead',
      method: 'POST',
      path: () => readPath(randomUUID()),
      body: { last_message_id: randomUUID() },
    },
    {
      name: 'blockConversation',
      method: 'POST',
      path: () => blockPath(randomUUID()),
      body: undefined,
    },
    {
      name: 'unblockConversation',
      method: 'DELETE',
      path: () => blockPath(randomUUID()),
      body: undefined,
    },
    {
      name: 'startConversation',
      method: 'POST',
      path: () => LIST,
      body: {
        shop_slug: 'some-shop',
        entry_point: 'cart',
        item: null,
        client_message_id: randomUUID(),
        body: 'Hello',
      },
    },
  ] as const

  test('T-SEC-046 a made-up token answers 401 on all seven, is kept, and takes a point of chat_guest_ip each', async ({
    assert,
  }) => {
    const guest = await visitor()
    const token = newChatToken()
    const hex = limitKeyOf(token)
    for (const operation of OPERATIONS) {
      const answer = await callWith(
        guest,
        token,
        operation.method,
        operation.path(),
        operation.body
      )
      assert.equal(answer.status, 401, `${operation.name}: ${answer.text}`)
      assert.equal(answer.body.code, 'UNAUTHENTICATED')
      assert.lengthOf(chatCookies(answer), 0, `${operation.name} sets or clears no cookie`)
    }
    assert.equal(await pointsOf('chat_guest_ip', clientNetwork(guest.ip)), 7)
    assert.isNull(await pointsOf('chat_guest', hex))
  })

  test('T-SEC-046 a malformed cookie counts as none: the first list gives a fresh one with its 401, the others set none', async ({
    assert,
  }) => {
    const guest = await visitor()
    const real = newChatToken()
    // The last character of 43 carries two bits that mean nothing: its twin decodes to the same bytes.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const twin = real.slice(0, 42) + alphabet[alphabet.indexOf(real[42]) ^ 1]
    assert.isNull(chatTokenHash(twin))
    const malformed = ['', 'abc', 'x'.repeat(42), 'x'.repeat(44), 'x'.repeat(4000), twin]

    for (const value of malformed) {
      const label = value.slice(0, 8)
      const first = await callWith(guest, value, 'GET', LIST)
      assert.equal(first.status, 401, `${label}: ${first.text}`)
      const fresh = chatCookies(first)
      assert.lengthOf(fresh, 1, `the first list answers a fresh cookie for '${label}'`)
      assert.notEqual(cookieValue(fresh[0]), value)
      assert.isNotNull(chatTokenHash(cookieValue(fresh[0])))

      const messages = await callWith(guest, value, 'GET', messagesPath(randomUUID()))
      const send = await callWith(guest, value, 'POST', messagesPath(randomUUID()), sendBody())
      for (const answer of [messages, send]) {
        assert.equal(answer.status, 401, answer.text)
        assert.lengthOf(chatCookies(answer), 0)
      }
    }
  })

  test('T-SEC-046 a first listMyConversations without a cookie answers 401, sets dn_chat and writes no row; the next call keeps it', async ({
    assert,
  }) => {
    const guest = await visitor()
    const visitors = await rowCount('chat_visitors')
    const conversations = await rowCount('conversations')

    const first = await callWith(guest, null, 'GET', LIST)
    assert.equal(first.status, 401, first.text)
    assert.equal(first.body.code, 'UNAUTHENTICATED')
    const cookies = chatCookies(first)
    assert.lengthOf(cookies, 1)
    const token = cookieValue(cookies[0])
    assert.match(token, /^[A-Za-z0-9_-]{43}$/)
    assert.isNotNull(chatTokenHash(token))
    assert.match(cookies[0], /;\s*HttpOnly/i)
    assert.match(cookies[0], /;\s*SameSite=Lax/i)
    assert.match(cookies[0], /;\s*Path=\//i)
    assert.match(cookies[0], /;\s*Max-Age=31536000(;|$)/i)
    assert.notMatch(cookies[0], /;\s*Domain=/i)
    // The test environment is not served over HTTPS, as the session cookie is not.
    assert.equal(/;\s*Secure/i.test(cookies[0]), runtime.secureCookies)
    assert.equal(await rowCount('chat_visitors'), visitors)
    assert.equal(await rowCount('conversations'), conversations)

    // The test browser keeps it, as a browser does, and sends it with the next call.
    assert.equal(guest.browser.cookie('dn_chat'), token)
    const second = await call(guest, 'GET', LIST)
    assert.equal(second.status, 401, second.text)
    assert.lengthOf(chatCookies(second), 0, 'a token that no row holds is not replaced')
    assert.equal(await rowCount('chat_visitors'), visitors, 'still no row')
    assert.equal(await pointsOf('chat_guest_ip', clientNetwork(guest.ip)), 2)
  })

  test('T-SEC-046 no other call sets the cookie: the other six answer 401 and set none', async ({
    assert,
  }) => {
    const guest = await visitor()
    for (const operation of OPERATIONS.slice(1)) {
      const answer = await callWith(guest, null, operation.method, operation.path(), operation.body)
      assert.equal(answer.status, 401, `${operation.name}: ${answer.text}`)
      assert.lengthOf(chatCookies(answer), 0, operation.name)
    }
  })

  test('T-SEC-046 while chat is off no answer sets or renews the cookie: a first list is 401 without one, the writes are 503', async ({
    assert,
  }) => {
    const s = await scene()
    await setSetting('chat_enabled', false)
    resetChatEnabledCache()

    const visitors = await rowCount('chat_visitors')
    const first = await callWith(s.guest, null, 'GET', LIST)
    assert.equal(first.status, 401, first.text)
    assert.lengthOf(chatCookies(first), 0)
    assert.equal(await rowCount('chat_visitors'), visitors)

    // A known browser's reads answer as before, and set nothing; its writes are paused, and set nothing.
    const read = await callWith(s.guest, s.a.token, 'GET', LIST)
    assert.equal(read.status, 200, read.text)
    assert.lengthOf(chatCookies(read), 0)
    for (const write of [
      callWith(s.guest, s.a.token, 'POST', messagesPath(s.ca.id), sendBody()),
      callWith(s.guest, s.a.token, 'POST', readPath(s.ca.id), {
        last_message_id: s.ca.messageId,
      }),
      callWith(s.guest, null, 'POST', LIST, {
        shop_slug: s.shop.slug,
        entry_point: 'cart',
        item: null,
        client_message_id: randomUUID(),
        body: 'Hello',
        guest: { name: 'Sita Shrestha', email: 'sita@example.com', age_confirmed: true },
      }),
    ]) {
      const answer = await write
      assert.equal(answer.status, 503, answer.text)
      assert.lengthOf(chatCookies(answer), 0)
    }

    // Switched on again, the same first list gets its cookie.
    await setSetting('chat_enabled', true)
    resetChatEnabledCache()
    const again = await callWith(s.guest, null, 'GET', LIST)
    assert.equal(again.status, 401, again.text)
    assert.lengthOf(chatCookies(again), 1)
  })

  test('T-SEC-046 where cookies are Secure the cookie is __Host-dn_chat alone, and only that name is read', async ({
    assert,
  }) => {
    const s = await scene()
    const was = runtime.secureCookies
    runtime.secureCookies = true
    try {
      // The first list sets the cookie under the prefixed name: Secure, Path=/, no Domain, no other name.
      const first = await callWith(s.guest, null, 'GET', LIST)
      assert.equal(first.status, 401, first.text)
      const set = first.headers.getSetCookie().filter((line) => /^(__Host-)?dn_chat=/.test(line))
      assert.lengthOf(set, 1)
      assert.match(set[0], /^__Host-dn_chat=[A-Za-z0-9_-]{43};/)
      assert.match(set[0], /;\s*Secure/i)
      assert.match(set[0], /;\s*Path=\//i)
      assert.notMatch(set[0], /;\s*Domain=/i)

      // The known browser's token under the prefixed name is read; under the plain name it counts as none.
      const prefixed = await callWith(s.guest, s.a.token, 'GET', LIST)
      assert.equal(prefixed.status, 200, prefixed.text)
      assert.deepEqual(idsOf(prefixed.body), [s.ca.id])
      const plain = await call(s.guest, 'GET', LIST, undefined, {
        Cookie: [
          `dripnepal_session=${s.guest.browser.cookie('dripnepal_session')}`,
          `XSRF-TOKEN=${s.guest.browser.cookie('XSRF-TOKEN')}`,
          `dn_chat=${s.a.token}`,
        ].join('; '),
      })
      assert.equal(plain.status, 401, plain.text)
      const fresh = plain.headers.getSetCookie().filter((line) => /^(__Host-)?dn_chat=/.test(line))
      assert.lengthOf(fresh, 1)
      assert.match(fresh[0], /^__Host-dn_chat=/)
    } finally {
      runtime.secureCookies = was
    }
  })

  test('T-SEC-046 chat_guest answers 429 on all seven at its limit, and only for that browser', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const a = await chatVisitor()
    const b = await chatVisitor()
    const chat = await guestChat(shop.id, { started_visitor_id: b.id })
    const guest = await visitor()
    const key = rateLimitKey('chat_guest', a.hash.toString('hex'))

    // 299 points taken: the 300th call passes, the 301st is refused.
    await rateLimiter('chat_guest').set(key, 299, '1 minute')
    const last = await callWith(guest, a.token, 'GET', LIST)
    assert.equal(last.status, 200, last.text)
    for (const operation of OPERATIONS) {
      const answer = await callWith(
        guest,
        a.token,
        operation.method,
        operation.path(),
        operation.body
      )
      assert.equal(answer.status, 429, `${operation.name}: ${answer.text}`)
      assert.equal(answer.body.code, 'RATE_LIMITED')
      assert.isNotNull(answer.headers.get('retry-after'))
    }
    // Another browser on the same network is not refused, and takes a point of its own.
    const other = await callWith(guest, b.token, 'GET', messagesPath(chat.id))
    assert.equal(other.status, 200, other.text)
    assert.equal(await pointsOf('chat_guest', b.hash.toString('hex')), 1)
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(guest.ip)))
  })

  test('T-SEC-046 each of the seven takes one point of chat_guest from a known browser, however it is answered', async ({
    assert,
  }) => {
    const a = await chatVisitor()
    const guest = await visitor()
    for (const operation of OPERATIONS) {
      await callWith(guest, a.token, operation.method, operation.path(), operation.body)
    }
    assert.equal(await pointsOf('chat_guest', a.hash.toString('hex')), 7)
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(guest.ip)))
  })

  test('T-SEC-046 chat_guest_ip answers 429 before the 401, and a first list refused for it sets no cookie', async ({
    assert,
  }) => {
    const guest = await visitor()
    const key = rateLimitKey('chat_guest_ip', clientNetwork(guest.ip))
    await rateLimiter('chat_guest_ip').set(key, 59, '1 minute')

    const last = await callWith(guest, null, 'GET', LIST)
    assert.equal(last.status, 401, last.text)
    assert.lengthOf(chatCookies(last), 1)
    for (const token of [null, newChatToken()]) {
      const refused = await callWith(guest, token, 'GET', LIST)
      assert.equal(refused.status, 429, refused.text)
      assert.equal(refused.body.code, 'RATE_LIMITED')
      assert.lengthOf(chatCookies(refused), 0)
    }
    const refusedWrite = await callWith(guest, null, 'POST', messagesPath(randomUUID()), sendBody())
    assert.equal(refusedWrite.status, 429, refusedWrite.text)
  })

  test('T-SEC-046 a signed-in caller takes no point of chat_guest or chat_guest_ip, and is never refused by them', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const { user, client } = await customer()
    const a = await chatVisitor()
    const mine = await insertConversation(shop.id, { customer_user_id: user.id })
    await db.table('conversation_messages').insert(messageValues(mine))
    // Both guest limits are spent, for the browser and for the user's network.
    const guestKey = rateLimitKey('chat_guest', a.hash.toString('hex'))
    await rateLimiter('chat_guest').set(guestKey, 300, '1 minute')
    const ipKey = rateLimitKey('chat_guest_ip', clientNetwork(client.ip))
    await rateLimiter('chat_guest_ip').set(ipKey, 60, '1 minute')

    for (const token of [a.token, newChatToken(), null]) {
      const answer = await callWith(client, token, 'GET', LIST)
      assert.equal(answer.status, 200, answer.text)
      assert.deepEqual(idsOf(answer.body), [mine.id])
    }
    assert.equal(await pointsOf('chat_guest', a.hash.toString('hex')), 300)
    assert.equal(await pointsOf('chat_guest_ip', clientNetwork(client.ip)), 60)
    assert.equal(await pointsOf('api_user', user.id), 3)
  })

  test('T-SEC-046 chatCustomer is the user without reading the cookie, a guest with one read, what links have opened in the browser included, and nobody with none for a malformed cookie', async ({
    assert,
  }) => {
    const plain = await chatVisitor()
    // A browser in which two links were pressed, one of them longer ago than its link lived.
    const linked = await chatVisitor()
    const shop = await activeShop()
    const open = await guestChat(shop.id)
    const over = await guestChat(shop.id)
    await db.table('chat_visitor_openings').multiInsert([
      {
        visitor_id: linked.id,
        conversation_id: open.id,
        expires_at: db.raw(`now() + interval '1 day'`),
      },
      { visitor_id: linked.id, conversation_id: over.id, expires_at: db.raw('now()') },
    ])
    const email = `verified-${randomUUID()}@example.com`
    const proved = await verifiedVisitor(email)
    const userId = randomUUID()
    const ctxOf = (user: { id: string } | null, cookie: () => unknown) =>
      ({ auth: { user }, request: { plainCookie: cookie } }) as unknown as HttpContext

    const reads = countReads()
    try {
      // A signed-in user: the cookie is not even read.
      const asUser = await chatCustomer(
        ctxOf({ id: userId }, () => {
          throw new Error('the cookie of a signed-in user is not read')
        })
      )
      assert.deepEqual(asUser, { kind: 'user', userId })
      assert.equal(reads.state.reads, 0)

      // No user and no well-formed cookie: nobody, and no query.
      for (const value of [undefined, null, '', 'abc', 'x'.repeat(44), 42]) {
        assert.isNull(await chatCustomer(ctxOf(null, () => value)))
      }
      assert.equal(reads.state.reads, 0)

      // A token that names no row: nobody, after one query.
      assert.isNull(await chatCustomer(ctxOf(null, () => newChatToken())))
      assert.equal(reads.state.reads, 1)

      // A known browser: one query, whatever it has verified.
      assert.deepEqual(await chatCustomer(ctxOf(null, () => plain.token)), {
        kind: 'guest',
        visitorId: plain.id,
        verifiedEmail: null,
        openedIds: [],
      })
      assert.equal(reads.state.reads, 2)
      assert.deepEqual(await chatCustomer(ctxOf(null, () => proved.token)), {
        kind: 'guest',
        visitorId: proved.id,
        verifiedEmail: email,
        openedIds: [],
      })
      assert.equal(reads.state.reads, 3)
      // What links have opened comes with the browser's row, in the same query; an opening at its end is over.
      assert.deepEqual(await chatCustomer(ctxOf(null, () => linked.token)), {
        kind: 'guest',
        visitorId: linked.id,
        verifiedEmail: null,
        openedIds: [open.id],
      })
      assert.equal(reads.state.reads, 4)
    } finally {
      reads.restore()
    }
  })
})

test.group('T-SHOP-019 a guest write renews the cookie', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetAll)

  test('T-SHOP-019 a send and a read mark that succeed renew the cookie with the same token; a refused write and a read renew nothing', async ({
    assert,
  }) => {
    const s = await scene()
    const asA = (method: string, path: string, body?: unknown) =>
      callWith(s.guest, s.a.token, method, path, body)
    const renewed = (answer: { headers: Headers }) => {
      const cookies = chatCookies(answer)
      assert.lengthOf(cookies, 1)
      assert.equal(cookieValue(cookies[0]), s.a.token)
      assert.match(cookies[0], /;\s*Max-Age=31536000(;|$)/i)
      assert.match(cookies[0], /;\s*HttpOnly/i)
      assert.match(cookies[0], /;\s*SameSite=Lax/i)
    }

    const sendId = randomUUID()
    const sent = await asA('POST', messagesPath(s.ca.id), {
      client_message_id: sendId,
      body: 'Is M in stock?',
    })
    assert.equal(sent.status, 201, sent.text)
    renewed(sent)
    // A repeat answers the first message with 200: it succeeded, so it renews too.
    const repeated = await asA('POST', messagesPath(s.ca.id), {
      client_message_id: sendId,
      body: 'Is M in stock?',
    })
    assert.equal(repeated.status, 200, repeated.text)
    renewed(repeated)
    const marked = await asA('POST', readPath(s.ca.id), { last_message_id: sent.body.data.id })
    assert.equal(marked.status, 204, marked.text)
    renewed(marked)

    const refused = [
      // Another guest's conversation, an unknown one, an invalid body, then two read marks that
      // fail: another guest's conversation, and a message that is not the conversation's.
      await asA('POST', messagesPath(s.cb.id), sendBody()),
      await asA('POST', messagesPath(randomUUID()), sendBody()),
      await asA('POST', messagesPath(s.ca.id), { client_message_id: 'x', body: 'Hello' }),
      await asA('POST', readPath(s.cb.id), { last_message_id: s.cb.messageId }),
      await asA('POST', readPath(s.ca.id), { last_message_id: s.cb.messageId }),
      // The reads.
      await asA('GET', LIST),
      await asA('GET', messagesPath(s.ca.id)),
    ]
    assert.deepEqual(
      refused.map((answer) => answer.status),
      [404, 404, 422, 404, 422, 200, 200]
    )
    for (const answer of refused) assert.lengthOf(chatCookies(answer), 0)

    // While chat is paused a write is refused with 503 and renews nothing.
    await setSetting('chat_enabled', false)
    const paused = await asA('POST', messagesPath(s.ca.id), sendBody())
    assert.equal(paused.status, 503, paused.text)
    assert.lengthOf(chatCookies(paused), 0)
  })

  test('T-SHOP-019 last_seen_at moves once in a day: a send after two days moves it, the next send does not, and one within the day never does', async ({
    assert,
  }) => {
    const s = await scene()
    const sendA = (text: string) =>
      callWith(s.guest, s.a.token, 'POST', messagesPath(s.ca.id), sendBody(text))

    await seenAgo(s.a.id, '2 days')
    const stale = await lastSeenOf(s.a.id)
    const first = await sendA('First')
    assert.equal(first.status, 201, first.text)
    const moved = await lastSeenOf(s.a.id)
    assert.notEqual(moved, stale)
    const fresh = await db.rawQuery(
      `SELECT last_seen_at >= now() - interval '1 minute' AS fresh FROM chat_visitors WHERE id = ?`,
      [s.a.id]
    )
    assert.isTrue(fresh.rows[0].fresh as boolean)
    // The second send of the day leaves the row as it is.
    const second = await sendA('Second')
    assert.equal(second.status, 201, second.text)
    assert.equal(await lastSeenOf(s.a.id), moved)

    // Seen an hour ago: not moved either.
    await seenAgo(s.b.id, '1 hour')
    const hourAgo = await lastSeenOf(s.b.id)
    const sentB = await callWith(s.guest, s.b.token, 'POST', messagesPath(s.cb.id), sendBody())
    assert.equal(sentB.status, 201, sentB.text)
    assert.equal(await lastSeenOf(s.b.id), hourAgo)

    // A refused write and a read never move it.
    await seenAgo(s.a.id, '2 days')
    const old = await lastSeenOf(s.a.id)
    await callWith(s.guest, s.a.token, 'POST', messagesPath(s.cb.id), sendBody())
    await callWith(s.guest, s.a.token, 'GET', LIST)
    await callWith(s.guest, s.a.token, 'GET', messagesPath(s.ca.id))
    assert.equal(await lastSeenOf(s.a.id), old)
  })

  test('T-SHOP-019 a failure to move last_seen_at never fails the write, and logs no value', async ({
    assert,
  }) => {
    const token = newChatToken()
    const logged: { fields: Record<string, unknown>; message: string }[] = []
    const cookies: unknown[][] = []
    const ctx = {
      response: { plainCookie: (...args: unknown[]) => cookies.push(args) },
      logger: {
        warn: (fields: Record<string, unknown>, message: string) =>
          logged.push({ fields, message }),
      },
    } as unknown as HttpContext
    const guest = {
      kind: 'guest',
      visitorId: randomUUID(),
      verifiedEmail: null,
      openedIds: [],
    } as const

    const failing = failReads()
    try {
      await renewChatCookie(ctx, { customer: guest, token })
    } finally {
      failing.restore()
    }
    assert.lengthOf(cookies, 1, 'the cookie is renewed')
    assert.lengthOf(logged, 1)
    assert.deepEqual(Object.keys(logged[0].fields).sort(), ['error_class', 'event', 'sql_state'])
    assert.equal(logged[0].fields.event, 'chat.visitor_touch_failed')
    assert.equal(logged[0].fields.sql_state, '57P01')
    const text = JSON.stringify(logged)
    assert.notInclude(text, '10.0.0.7', 'the error’s message is not logged')
    assert.notInclude(text, token)

    // Nothing is renewed for a signed-in user, for no customer, or for a guest without a token.
    cookies.length = 0
    await renewChatCookie(ctx, { customer: { kind: 'user', userId: randomUUID() }, token: null })
    await renewChatCookie(ctx, { customer: null, token })
    await renewChatCookie(ctx, { customer: guest, token: null })
    assert.lengthOf(cookies, 0)
  })
})
