import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { appUrl } from '#config/storefront'
import { FACTORY_PASSWORD, UserFactory } from '#database/factories/user_factory'
import { DomainError } from '#exceptions/domain_error'
import { openChatLink, type ChatLinkCaller } from '#modules/messaging/actions/open_chat_link'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { openConversationTo } from '#modules/messaging/internal/customer_scope'
import { checkMessageWaiting } from '#modules/messaging/jobs/message_waiting'
import {
  CHAT_LINK_DAYS,
  chatTokenHash,
  conversationChannel,
  newChatToken,
  signChatLink,
  signStopLink,
  verifyChatLink,
} from '#modules/messaging/queries'
import { JOB_SCHEMA } from '#modules/platform/jobs'
import { clientNetwork, rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { withTx } from '#modules/platform/tx'
import { tokenOf } from '#shared/ui/chat_link'
import { ageChat, guestWrites, shopWrites, takeCheck } from '#tests/support/chat_emails'
import {
  callWith,
  chatCookies,
  chatGuest,
  codeInJob,
  cookieValue,
  forgetChatCodes,
  forgetChatGuests,
  guestChat,
  holding,
  limitKeyOf,
  liveCodeOf,
  pointsOf,
  withChatCookie,
  type ChatGuest,
} from '#tests/support/chat_guests'
import { EMAIL_GAP_WORDS, LINK_LIFE_WORDS } from '#tests/support/chat_words'
import { customer, forgetMade, visitor } from '#tests/support/checkout'
import { rowsNow } from '#tests/support/database'
import { LOG_IN_PATH, forgetKeys, forgetLogin, postJson, type Guest } from '#tests/support/identity'
import {
  cacheControl,
  headTagsOf,
  html,
  ogUrlsOf,
  ownProps,
  withoutOwnAddress,
} from '#tests/support/inertia_pages'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop } from '#tests/support/listings'
import { chatSwitchedOn, switchChatOff, withStream } from '#tests/support/live'
import { captureLogs, writtenAs } from '#tests/support/logs'
import { accountChat, insertGuestConversation, insertUser } from '#tests/support/schema_rows'
import { countReads } from '#tests/support/settings'
import { setShopStatus } from '#tests/support/shops'

/*
 * The link in an email about an answer, over HTTP (docs/07 §3.8 "Chat's emailed links", §4.6 "A link
 * in an email opens one chat"; 06 §13.8 "The link in an email"; 04a §14.8; 08 §2.2, §3.1; 02 J-21
 * and J-22; chat part C4): the page `/messages/open/{token}` and the press on it, `openChatLink`
 * (`POST /api/v1/conversations/open`). Each link is signed as the email signs it (`signChatLink`
 * with the test key `hmacKeys.chatLink`), for six days unless a case says otherwise. Browsers are
 * rows made straight in the tables with the token a test sends as its `dn_chat` cookie
 * (tests/support/chat_guests.ts). The token's own rules are tests/unit/messaging/chat_link.spec.ts;
 * the races are tests/concurrency/messaging/chat_link.spec.ts; the rule's SQL and the source checks
 * are guest_scope.spec.ts.
 *
 * - T-SEC-048, the page: opened twice and with a HEAD it changes no row of any table and sets no
 *   chat cookie, in each of its states; every bad token gives the same `not_open` with 200, also
 *   while chat is off, and reads no conversation; a stale session gets it as a guest, with no
 *   redirect that could carry the token.
 * - T-SEC-048, a guest's press: one chat opens and no other under the same address, on the list, the
 *   messages, a send, a read mark and the live channel; the browser's own chats and its verified
 *   email stay; reading takes the chat from nobody, the first message does; and every refusal is
 *   the 404 of an unknown ID with nothing written.
 * - T-SEC-048, how long it lasts: to the token's own expiry and never more than `CHAT_LINK_DAYS`
 *   from the press, until a close or a sign-in on that browser, or until the chat moves into an
 *   account; a browser that has written through the link keeps the chat past the expiry; and a link
 *   that has ended by the database's clock when it is pressed opens nothing, though the
 *   application's still takes it.
 * - T-SEC-048, a signed-in press: the account's own chat, or a guest's under its verified email,
 *   which moves in first; for anything else nothing moves.
 * - T-SEC-048, a chat that the shop has blocked (chat part C6): a guest's press is the same 404 with
 *   nothing written, whomever the block follows and also in a browser that pressed before, and the
 *   link works again once the block is lifted; a signed-in user's opens it only when the block
 *   follows them, and the page says `not_open` where the press is refused.
 * - T-SEC-048, the order of the checks, the limits and the members (T-SEC-003); that a press proves
 *   the address for that one chat (T-NOT-006); and that no log line holds a token, the cookie or an
 *   address.
 * - T-UI-076, the server's HTML of each state of both pages, `/messages/open/{token}` and
 *   `/messages/emails/{token}`: one `h1`, the words of 08 §3.1, the one button waiting for the
 *   script, `noindex`, `no-store` and `no-referrer`, and no token anywhere. What the browser does
 *   with them is tests/unit/ui/chat_link.spec.ts and a browser check.
 *
 * `now()` is the start of a functional test's transaction, so an opening that has run out is made
 * by moving its `expires_at`. The limiter store commits on its own connection, so each test deletes
 * the keys it made (docs/10 §3.3).
 */

const LIST = '/api/v1/conversations'
const OPEN = `${LIST}/open`
const CLOSE = `${LIST}/browser`
const CODE = `${LIST}/code`
const VERIFY = `${LIST}/code/verify`
const messagesPath = (conversationId: string) => `${LIST}/${conversationId}/messages`
const readPath = (conversationId: string) => `${LIST}/${conversationId}/read`
const pagePath = (token: string) => `/messages/open/${token}`

const DAY_MS = 24 * 60 * 60 * 1000
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS)
// The token holds whole seconds.
const wholeSeconds = (time: Date) => Math.floor(time.getTime() / 1000) * 1000

// A link as the email signs it.
const linkTo = (conversationId: string, expiresAt: Date = inDays(6)) =>
  signChatLink(hmacKeys.chatLink.release(), conversationId, expiresAt)

// A key that is not the test environment's `HMAC_KEY_CHAT_LINK`.
const OTHER_KEY = Buffer.alloc(32, 7)

// The addresses whose code limits, and the accounts whose call limits, `forgetAll` deletes.
const emails: string[] = []
const users: string[] = []
const signIns: { email: string; ip: string }[] = []

async function forgetAll() {
  await forgetMade()
  await forgetChatGuests()
  await forgetChatCodes(...emails.splice(0))
  for (const id of users.splice(0)) await forgetKeys('api_user', id)
  for (const { email, ip } of signIns.splice(0)) await forgetLogin(email, ip)
}

function freshEmail() {
  const email = `sita-${randomUUID()}@example.com`
  emails.push(email)
  return email
}

// The press: `client` sends `chatToken` as its chat cookie, or none when it is null.
const press = (
  client: Guest,
  chatToken: string | null,
  token: string,
  extra: Record<string, unknown> = {}
) => callWith(client, chatToken, 'POST', OPEN, { token, ...extra })

const pressAs = (guest: ChatGuest, token: string) => press(guest.client, guest.token, token)

const sendBody = (text = 'Is it still in stock?') => ({
  client_message_id: randomUUID(),
  body: text,
})

const statusOf = (answer: Promise<{ status: number }>) => answer.then((value) => value.status)

const fields = (body: { errors?: { field: string; code: string }[] }) =>
  (body.errors ?? []).map((item) => [item.field, item.code])

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

async function listIds(client: Guest, chatToken: string | null) {
  const list = await callWith(client, chatToken, 'GET', LIST)
  if (list.status !== 200) throw new Error(`listMyConversations answered ${list.status}`)
  return (list.body.data as { id: string }[]).map((item) => item.id)
}

const visitorRow = (id: string) => db.from('chat_visitors').where('id', id).first()
const chatRow = (id: string) => db.from('conversations').where('id', id).firstOrFail()
const startedBy = (id: string) => chatRow(id).then((row) => row.started_visitor_id as string | null)

const openingOf = (visitorId: string, conversationId: string) =>
  db
    .from('chat_visitor_openings')
    .where({ visitor_id: visitorId, conversation_id: conversationId })
    .first()
const expiryOf = (visitorId: string, conversationId: string) =>
  openingOf(visitorId, conversationId).then((row) => (row.expires_at as Date).getTime())

// The openings that have run out: the link's time is over in these browsers.
const runOut = (...visitorIds: string[]) =>
  db
    .from('chat_visitor_openings')
    .whereIn('visitor_id', visitorIds)
    .update({ expires_at: db.raw(`now() - interval '1 second'`) })

// The shop's block as `blockShopConversation` stores it, with whom it follows as the case says.
const shopBlocks = (conversationId: string, follows: boolean) =>
  db
    .from('conversations')
    .where('id', conversationId)
    .update({ shop_blocked_at: db.raw('clock_timestamp()'), shop_block_follows_customer: follows })

async function countOf(table: string) {
  const rows = await db.from(table).count('* as n')
  return Number(rows[0].n)
}

/*
 * Sita's two guest chats under one address, with two shops, started in one browser. The email is
 * about `chat`; `second` is the one that must never open with it.
 */
async function scene() {
  const shop = await activeShop()
  const otherShop = await activeShop()
  const email = freshEmail()
  const starter = await chatGuest()
  const chat = await guestChat(shop.id, { started_visitor_id: starter.id, guest_email: email })
  const second = await guestChat(otherShop.id, {
    started_visitor_id: starter.id,
    guest_email: email,
  })
  return { shop, otherShop, email, starter, chat, second }
}

// What a browser is answered for a chat it does not reach, on each operation that names it.
async function assertNotReached(
  assert: Assert,
  guest: { client: Guest; token: string },
  chat: { id: string; messageId: string },
  label: string
) {
  const as = (method: string, path: string, body?: unknown) =>
    callWith(guest.client, guest.token, method, path, body)
  const unknown = await as('GET', messagesPath(randomUUID()))
  assert.equal(unknown.status, 404, unknown.text)
  const answers = [
    await as('GET', messagesPath(chat.id)),
    await as('POST', messagesPath(chat.id), sendBody('Not mine')),
    await as('POST', readPath(chat.id), { last_message_id: chat.messageId }),
  ]
  for (const answer of answers) {
    assert.equal(answer.status, 404, `${label}: ${answer.text}`)
    assert.deepEqual(withoutRequestId(answer.body), withoutRequestId(unknown.body), label)
  }
  assert.notInclude(await listIds(guest.client, guest.token), chat.id, label)
}

const SEO = { canonical: `${appUrl}/messages` }

// The tokens that open nothing, each made from a conversation that exists.
const BAD_TOKENS: { name: string; token: (conversationId: string) => string }[] = [
  { name: 'an expired link', token: (id) => linkTo(id, new Date(Date.now() - 1000)) },
  { name: 'another key', token: (id) => signChatLink(OTHER_KEY, id, inDays(6)) },
  {
    name: 'a changed conversation',
    token: (id) => `${id}${linkTo(randomUUID()).slice(id.length)}`,
  },
  {
    name: 'a later expiry',
    token: (id) => {
      const [conversationId, exp, signature] = linkTo(id).split('.')
      return `${conversationId}.${Number(exp) + 86_400}.${signature}`
    },
  },
  {
    name: 'a changed signature',
    token: (id) => {
      const token = linkTo(id)
      const at = token.lastIndexOf('.') + 11
      return `${token.slice(0, at)}${token[at] === 'A' ? 'B' : 'A'}${token.slice(at + 1)}`
    },
  },
  {
    name: 'the stop link of the same chat',
    token: (id) =>
      signStopLink(hmacKeys.chatLink.release(), { side: 'customer', conversationId: id }),
  },
  { name: 'a link that a mail program cut', token: (id) => linkTo(id).slice(0, -1) },
  { name: 'the conversation’s ID alone', token: (id) => id },
]

type PageCase = {
  name: string
  state: string
  // The browser that opens the page, the token of its link and the shop the page names.
  make: () => Promise<{ client: Guest; token: string; shopName: string | null }>
}

const PAGE_CASES: PageCase[] = [
  {
    name: 'a visitor, for a guest’s chat',
    state: 'ready',
    make: async () => {
      const s = await scene()
      return { client: await visitor(), token: linkTo(s.chat.id), shopName: s.shop.name }
    },
  },
  {
    name: 'the browser that started the chat',
    state: 'ready',
    make: async () => {
      const s = await scene()
      return { client: holding(s.starter), token: linkTo(s.chat.id), shopName: s.shop.name }
    },
  },
  {
    name: 'a browser in which the link was pressed before',
    state: 'ready',
    make: async () => {
      const s = await scene()
      const reader = await chatGuest()
      await db.table('chat_visitor_openings').insert({
        visitor_id: reader.id,
        conversation_id: s.chat.id,
        expires_at: db.raw(`now() + interval '1 day'`),
      })
      return { client: holding(reader), token: linkTo(s.chat.id), shopName: s.shop.name }
    },
  },
  {
    name: 'a visitor, for an account’s chat',
    state: 'sign_in',
    make: async () => {
      const shop = await activeShop()
      const chat = await accountChat(shop.id, await insertUser())
      return { client: await visitor(), token: linkTo(chat.id), shopName: shop.name }
    },
  },
  {
    name: 'a customer, for a chat of their account',
    state: 'ready',
    make: async () => {
      const shop = await activeShop()
      const { user, client } = await customer()
      const chat = await accountChat(shop.id, user.id)
      return { client, token: linkTo(chat.id), shopName: shop.name }
    },
  },
  {
    name: 'a customer, for a guest’s chat under their verified email',
    state: 'ready',
    make: async () => {
      const shop = await activeShop()
      const { user, client } = await customer()
      const chat = await guestChat(shop.id, { guest_email: user.email })
      return { client, token: linkTo(chat.id), shopName: shop.name }
    },
  },
  {
    name: 'a customer, for another account’s chat',
    state: 'other_account',
    make: async () => {
      const shop = await activeShop()
      const { client } = await customer()
      const chat = await accountChat(shop.id, await insertUser())
      return { client, token: linkTo(chat.id), shopName: shop.name }
    },
  },
  {
    name: 'a customer, for a guest’s chat under another address',
    state: 'other_account',
    make: async () => {
      const s = await scene()
      const { client } = await customer()
      return { client, token: linkTo(s.chat.id), shopName: s.shop.name }
    },
  },
  {
    name: 'a customer whose email is not verified, for a guest’s chat under it',
    state: 'other_account',
    make: async () => {
      const shop = await activeShop()
      const { user, client } = await customer({ state: 'pending_verification' })
      const chat = await guestChat(shop.id, { guest_email: user.email })
      return { client, token: linkTo(chat.id), shopName: shop.name }
    },
  },
  {
    name: 'a visitor while chat is off',
    state: 'paused',
    make: async () => {
      const s = await scene()
      await switchChatOff()
      return { client: await visitor(), token: linkTo(s.chat.id), shopName: s.shop.name }
    },
  },
  {
    name: 'anyone, for a chat that is gone',
    state: 'not_open',
    make: async () => ({ client: await visitor(), token: linkTo(randomUUID()), shopName: null }),
  },
  // A chat that the shop has blocked (chat part C6): a link opens it for no visitor, and for a
  // signed-in user only when the block follows them (07 §4.6 "Whom a shop's block follows").
  {
    name: 'a visitor, for a guest’s chat that the shop has blocked, though the block follows the customer',
    state: 'not_open',
    make: async () => {
      const s = await scene()
      await shopBlocks(s.chat.id, true)
      return { client: await visitor(), token: linkTo(s.chat.id), shopName: null }
    },
  },
  {
    name: 'a visitor, for an account’s chat that the shop has blocked',
    state: 'not_open',
    make: async () => {
      const shop = await activeShop()
      const chat = await accountChat(shop.id, await insertUser())
      await shopBlocks(chat.id, true)
      return { client: await visitor(), token: linkTo(chat.id), shopName: null }
    },
  },
  {
    name: 'a customer, for a chat of their account whose block does not follow them',
    state: 'not_open',
    make: async () => {
      const shop = await activeShop()
      const { user, client } = await customer()
      const chat = await accountChat(shop.id, user.id)
      await shopBlocks(chat.id, false)
      return { client, token: linkTo(chat.id), shopName: null }
    },
  },
  {
    name: 'a customer, for a guest’s chat under their verified email whose block does not follow them',
    state: 'not_open',
    make: async () => {
      const shop = await activeShop()
      const { user, client } = await customer()
      const chat = await guestChat(shop.id, { guest_email: user.email })
      await shopBlocks(chat.id, false)
      return { client, token: linkTo(chat.id), shopName: null }
    },
  },
  {
    name: 'a customer, for a blocked chat of their account whose block follows them',
    state: 'ready',
    make: async () => {
      const shop = await activeShop()
      const { user, client } = await customer()
      const chat = await accountChat(shop.id, user.id)
      await shopBlocks(chat.id, true)
      return { client, token: linkTo(chat.id), shopName: shop.name }
    },
  },
  {
    name: 'a customer, for a blocked guest’s chat under their verified email whose block follows them',
    state: 'ready',
    make: async () => {
      const shop = await activeShop()
      const { user, client } = await customer()
      const chat = await guestChat(shop.id, { guest_email: user.email })
      await shopBlocks(chat.id, true)
      return { client, token: linkTo(chat.id), shopName: shop.name }
    },
  },
  {
    name: 'a visitor, for a guest’s chat whose customer has blocked the shop',
    state: 'ready',
    make: async () => {
      const s = await scene()
      await db
        .from('conversations')
        .where('id', s.chat.id)
        .update({ customer_blocked_at: db.raw('clock_timestamp()') })
      return { client: await visitor(), token: linkTo(s.chat.id), shopName: s.shop.name }
    },
  },
  {
    name: 'anyone, with a link that has expired',
    state: 'not_open',
    make: async () => {
      const s = await scene()
      return {
        client: holding(s.starter),
        token: linkTo(s.chat.id, new Date(Date.now() - 1000)),
        shopName: null,
      }
    },
  },
]

test.group('T-SEC-048 the page of an emailed link', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test(
    'T-SEC-048 the page opened twice and with a HEAD changes no row of any table and sets no chat cookie: {name}'
  )
    .with(PAGE_CASES)
    .run(async ({ assert }, { state, make }) => {
      const { client, token, shopName } = await make()
      const path = pagePath(token)
      const before = await rowsNow()
      // The control: the digest sees the tables that a press writes, and the jobs.
      assert.includeMembers(Object.keys(before), [
        'public.chat_visitors',
        'public.chat_visitor_openings',
        'public.conversations',
        `${JOB_SCHEMA}.job`,
      ])

      for (const visit of ['first', 'second']) {
        const view = await html(client, path)
        assert.equal(view.status, 200, visit)
        assert.isNull(view.headers.get('location'))
        assert.equal(view.page?.component, 'storefront/chat_link')
        assert.deepEqual(ownProps(view.page), { state, shop_name: shopName, seo: SEO }, visit)
        assert.notInclude(JSON.stringify(view.page?.props), token, 'no prop holds the token')
        assert.include(cacheControl(view), 'private')
        assert.include(cacheControl(view), 'no-store')
        assert.equal(view.headers.get('referrer-policy'), 'no-referrer')
        assert.equal(view.headers.get('x-robots-tag'), 'noindex')
        assert.lengthOf(chatCookies(view), 0, 'the page sets no chat cookie')
      }
      const head = await client.browser.request(path, {
        method: 'HEAD',
        headers: { 'Accept': 'text/html', 'X-Forwarded-For': client.ip },
      })
      assert.equal(head.status, 200)
      assert.equal(head.headers.get('referrer-policy'), 'no-referrer')
      assert.lengthOf(chatCookies(head), 0)

      assert.deepEqual(await rowsNow(), before, 'no row of any table changed')
    })

  test('T-SEC-048 every bad token gives the same not_open with 200, also while chat is off, and reads no conversation', async ({
    assert,
  }) => {
    const s = await scene()
    const client = await visitor()
    // The caches of the settings are fresh after this page, so each later one makes the same reads.
    resetCheckoutStatusCache()
    await html(client, '/messages')
    const readsOf = async (token: string) => {
      const counting = countReads()
      try {
        const view = await html(client, pagePath(token))
        return { view, reads: counting.state.reads }
      } finally {
        counting.restore()
      }
    }

    // A link that verifies, for a chat that is gone: the page asks for the conversation, once.
    const gone = await readsOf(linkTo(randomUUID()))
    assert.equal(ownProps(gone.view.page).state, 'not_open')
    for (const { name, token } of BAD_TOKENS) {
      const { view, reads } = await readsOf(token(s.chat.id))
      assert.equal(view.status, 200, name)
      assert.deepEqual(ownProps(view.page), { state: 'not_open', shop_name: null, seo: SEO }, name)
      assert.equal(view.headers.get('referrer-policy'), 'no-referrer', name)
      assert.include(cacheControl(view), 'no-store', name)
      assert.equal(reads, gone.reads - 1, `${name} reads no conversation`)
    }

    // `not_open` comes before `paused`: a bad link never says that the shop's chat is only paused.
    await switchChatOff()
    for (const { name, token } of BAD_TOKENS) {
      const view = await html(client, pagePath(token(s.chat.id)))
      assert.equal(ownProps(view.page).state, 'not_open', name)
    }
    const goneWhileOff = await html(client, pagePath(linkTo(randomUUID())))
    assert.equal(ownProps(goneWhileOff.page).state, 'not_open')
    // The control: a link that opens a chat says `paused`, whoever asks.
    const { client: signedIn } = await customer()
    for (const reader of [client, signedIn]) {
      const view = await html(reader, pagePath(linkTo(s.chat.id)))
      assert.deepEqual(ownProps(view.page), { state: 'paused', shop_name: s.shop.name, seo: SEO })
    }
  })

  test('T-SEC-048 a stale session goes on as a guest’s on the page and on the press, and no redirect carries the link [07 §3.3 row 3]', async ({
    assert,
  }) => {
    const s = await scene()
    const staleClient = async () => {
      const { user, client } = await customer()
      // The password changed elsewhere, so this browser's session is stale.
      await db
        .from('users')
        .where('id', user.id)
        .update({ security_stamp: db.raw('gen_random_uuid()') })
      return { user, client }
    }
    const sessionsOf = (userId: string) => db.from('sessions').where('user_id', userId)

    // The page: their own account's chat, which a guest must sign in for.
    const reader = await staleClient()
    const own = await accountChat(s.shop.id, reader.user.id)
    const view = await html(reader.client, pagePath(linkTo(own.id)))
    assert.equal(view.status, 200)
    assert.isNull(view.headers.get('location'), 'no redirect, so no return_to')
    assert.equal(ownProps(view.page).state, 'sign_in')
    assert.isNull(view.page?.props.user)
    assert.lengthOf(await sessionsOf(reader.user.id), 0, 'the stale session was ended')

    // The press: the guest's 401 with a fresh cookie, not the account check's 401, and then the chat.
    const presser = await staleClient()
    const first = await press(presser.client, null, linkTo(s.chat.id))
    assert.equal(first.status, 401, first.text)
    const cookies = chatCookies(first)
    assert.lengthOf(cookies, 1, 'a guest without a cookie gets one')
    assert.lengthOf(await sessionsOf(presser.user.id), 0)
    const token = cookieValue(cookies[0])
    limitKeyOf(token)
    const opened = await press(presser.client, token, linkTo(s.chat.id))
    assert.equal(opened.status, 200, opened.text)
    assert.deepEqual(await listIds(presser.client, token), [s.chat.id])
  })
})

// The ID of a conversation or a shop, which a link names.
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

// The markup escapes `&`, `<`, `>`, a quote and an apostrophe, and the words of the pages have some.
const escaped = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#x27;')

// The text of the one `h1`, and how many there are.
const headingsOf = (markup: string) =>
  [...markup.matchAll(/<h1\b[^>]*>([^<]*)<\/h1>/g)].map((match) => match[1])

// The attributes of the button that says `label`, or null when no button does.
const buttonSaying = (markup: string, label: string) =>
  new RegExp(String.raw`<button\b([^>]*)>${escaped(label)}</button>`).exec(markup)?.[1] ?? null

/*
 * What every one of the two pages sends and says before any script runs (08 §3.1, 07 §3.8): the
 * headers, the tags of the head, one `h1`, and nothing that is the link.
 */
function assertPageFrame(
  assert: Assert,
  view: Awaited<ReturnType<typeof html>>,
  token: string,
  title: string
) {
  assert.equal(view.status, 200)
  assert.isNull(view.headers.get('location'))
  assert.include(cacheControl(view), 'private')
  assert.include(cacheControl(view), 'no-store')
  assert.equal(view.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(view.headers.get('x-robots-tag'), 'noindex')
  assert.include(view.markup, 'name="robots" content="noindex"')
  assert.match(view.markup, /<meta[^>]*name="referrer"[^>]*content="no-referrer"/)
  assert.match(view.markup, new RegExp(`<title[^>]*>${escaped(title)}`))
  assert.include(view.markup, `<link rel="canonical" href="${SEO.canonical}"`)
  // A shared link is previewed from `og:url`: it names `/messages`, and no tag of the head holds the token (ruling P15).
  const tags = headTagsOf(view.markup)
  assert.isAtLeast(tags.length, 5, 'the control: the head tags are read')
  assert.deepEqual([...new Set(ogUrlsOf(view.markup))], [SEO.canonical])
  for (const tag of tags) assert.notInclude(tag, token, tag)
  assert.lengthOf(headingsOf(view.markup), 1, 'one h1')
  assert.lengthOf(view.markup.match(/<h1\b/g) ?? [], 1)
  // The markup has the scripts, and so the page object, taken out: a link in the body that holds the
  // token, as `/login?return_to=` could, is found here, and nowhere else would it be.
  assert.notInclude(view.markup, token, 'the token is not in the markup')
  for (const id of token.match(UUID) ?? []) assert.notInclude(view.markup, id, 'nor what it names')
  // The page object holds the address that was asked for, token included, and that is the one
  // place in the response: with it taken out, nothing of the token is left anywhere.
  const rest = withoutOwnAddress(view)
  assert.include(view.text, token, 'the control: the address is there before it is taken out')
  assert.notInclude(rest, token, 'the token is nowhere else')
  for (const id of token.match(UUID) ?? []) assert.notInclude(rest, id, 'nor what it names')
  assert.notInclude(JSON.stringify(view.page?.props), token, 'nor in the props')
  assert.lengthOf(chatCookies(view), 0)
}

// The attribute `disabled`, which keeps a button from taking the focus: not `aria-disabled`, and not the
// class `disabled:pointer-events-none`, which every `Button` carries.
const DISABLED_ATTRIBUTE = /\sdisabled(?![-:\w])/

const LINK_WORDS = {
  ready: (shop: string) => `${shop} answered you. Open the chat to read it on this device.`,
  only: 'This link opens only this chat.',
  signIn: 'This chat is in an account now. Sign in to read it.',
  otherAccount:
    "This chat isn't in the account you're signed in to. Sign out, then open the link in the email again.",
  paused: 'Chat is paused. Try again later.',
  notOpenHeading: "This link doesn't open a chat any more",
  notOpen: `It may be more than ${LINK_LIFE_WORDS} old. Your chats are under Messages: sign in, or continue with a code sent to your email.`,
}

test.group('T-UI-076 the page of an emailed link in the server HTML', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-UI-076 each state of the page has one h1, its words, and its one button or link: {name}')
    .with(PAGE_CASES)
    .run(async ({ assert }, { state, make }) => {
      const { client, token, shopName } = await make()
      const view = await html(client, pagePath(token))
      assertPageFrame(assert, view, token, 'Open your chat')
      assert.equal(view.page?.component, 'storefront/chat_link')
      const signedIn = view.page?.props.user !== null
      const markup = view.markup
      const heading = headingsOf(markup)[0]
      const shop = shopName === null ? '' : escaped(shopName)

      if (state === 'not_open') {
        assert.equal(heading, escaped(LINK_WORDS.notOpenHeading))
        assert.include(markup, escaped(LINK_WORDS.notOpen))
        // "Go to Messages" is a plain link to the list, whoever is looking.
        assert.match(markup, /<a\b[^>]*href="\/messages"[^>]*>Go to Messages<\/a>/)
      } else {
        assert.equal(heading, `Your chat with ${shop}`)
      }
      assert.equal(state === 'not_open', markup.includes('Go to Messages'))

      // Only `ready` has the one button, which waits for the script: `aria-disabled`, never `disabled`.
      const button = buttonSaying(markup, 'Open the chat')
      assert.equal(button !== null, state === 'ready')
      if (button !== null) {
        assert.include(button, 'aria-disabled="true"')
        assert.include(button, 'type="button"')
        assert.notMatch(button, DISABLED_ATTRIBUTE)
        assert.include(markup, escaped(LINK_WORDS.ready(shopName ?? '')))
      }
      // "This link opens only this chat." is for a visitor without an account, in `ready`.
      assert.equal(markup.includes(escaped(LINK_WORDS.only)), state === 'ready' && !signedIn)

      assert.equal(markup.includes(escaped(LINK_WORDS.signIn)), state === 'sign_in')
      // "Sign in" goes to the list after signing in, and never carries the link.
      const signIn = /<a\b[^>]*href="(\/login\?return_to=[^"]*)"[^>]*>Sign in<\/a>/.exec(
        markup
      )?.[1]
      if (state === 'sign_in') assert.equal(signIn, '/login?return_to=%2Fmessages')
      assert.equal(markup.includes(escaped(LINK_WORDS.otherAccount)), state === 'other_account')
      assert.equal(markup.includes(LINK_WORDS.paused), state === 'paused')
      assert.equal(
        markup.includes(escaped(LINK_WORDS.notOpen)),
        state === 'not_open',
        'the words of `not_open` are on that page and no other'
      )
    })

  test('T-UI-076 the page names no conversation, customer or text: the shop’s name and its words are all it shows', async ({
    assert,
  }) => {
    const s = await scene()
    const view = await html(await visitor(), pagePath(linkTo(s.chat.id)))
    assert.equal(view.status, 200)
    // The markup has the page object taken out, with the token and so the chat's ID in its address.
    const everything = JSON.stringify(view.page?.props) + view.markup
    for (const secret of [s.chat.id, s.second.id, s.email, s.otherShop.name, s.starter.token]) {
      assert.notInclude(everything, secret)
    }
  })

  test('T-UI-076 a slash at the end of the address opens the same page, and its token is read from the address that the page holds', async ({
    assert,
  }) => {
    const s = await scene()
    const token = linkTo(s.chat.id)
    for (const tail of ['', '/']) {
      const view = await html(await visitor(), `${pagePath(token)}${tail}`)
      assert.equal(view.status, 200, tail)
      assert.equal(view.page?.component, 'storefront/chat_link', tail)
      assert.equal(ownProps(view.page).state, 'ready', tail)
      // The control: the slash reached the page, whose address is what the browser's page reads.
      assert.equal(view.page?.url.endsWith('/'), tail === '/', tail)
      assert.equal(tokenOf(view.page!.url, 'open'), token, tail)
      assert.isNotNull(buttonSaying(view.markup, 'Open the chat'), tail)
    }
  })
})

type EmailsCase = {
  name: string
  make: () => Promise<{
    client: Guest
    token: string
    // The words the page must hold: null for a link that does not work.
    page: { heading: string; sentence: string; button: string } | null
  }>
}

const stopLink = (target: Parameters<typeof signStopLink>[1]) =>
  signStopLink(hmacKeys.chatLink.release(), target)

const EMAILS_WORDS = {
  onCustomer: (shop: string) => `We email you when ${shop} answers and you haven't read it.`,
  offCustomer: 'Emails about this chat are stopped. The shop can still answer you in the chat.',
  onShop: `We email the owner and the shop's contact address when messages stay unread, at most ${EMAIL_GAP_WORDS}.`,
  offShop:
    "Chat emails are stopped for the owner and the shop's contact address. New messages still show in your seller area.",
  keep: 'Keep the email that brought you here if you may want to turn them back on.',
  notOpen: "This link doesn't work any more.",
}

const EMAILS_CASES: EmailsCase[] = [
  {
    name: 'a customer’s link while the emails go',
    make: async () => {
      const s = await scene()
      return {
        client: await visitor(),
        token: stopLink({ side: 'customer', conversationId: s.chat.id }),
        page: {
          heading: `Emails about your chat with ${s.shop.name}`,
          sentence: EMAILS_WORDS.onCustomer(s.shop.name),
          button: 'Stop emails about this chat',
        },
      }
    },
  },
  {
    name: 'a customer’s link while they are stopped',
    make: async () => {
      const s = await scene()
      await db
        .from('conversations')
        .where('id', s.chat.id)
        .update({ customer_emails_stopped_at: db.raw('now()') })
      return {
        client: await visitor(),
        token: stopLink({ side: 'customer', conversationId: s.chat.id }),
        page: {
          heading: `Emails about your chat with ${s.shop.name}`,
          sentence: EMAILS_WORDS.offCustomer,
          button: 'Turn emails back on',
        },
      }
    },
  },
  {
    name: 'a customer’s link while chat is off, signed in as somebody else',
    make: async () => {
      const s = await scene()
      await switchChatOff()
      const { client } = await customer()
      return {
        client,
        token: stopLink({ side: 'customer', conversationId: s.chat.id }),
        page: {
          heading: `Emails about your chat with ${s.shop.name}`,
          sentence: EMAILS_WORDS.onCustomer(s.shop.name),
          button: 'Stop emails about this chat',
        },
      }
    },
  },
  {
    name: 'the shop’s link while the emails go',
    make: async () => {
      const s = await scene()
      return {
        client: await visitor(),
        token: stopLink({ side: 'shop', shopId: s.shop.id }),
        page: {
          heading: `Chat emails for ${s.shop.name}`,
          sentence: EMAILS_WORDS.onShop,
          button: 'Stop chat emails',
        },
      }
    },
  },
  {
    name: 'the shop’s link while they are stopped',
    make: async () => {
      const s = await scene()
      await db.table('shop_chat_emails').insert({ shop_id: s.shop.id, stopped_at: db.raw('now()') })
      return {
        client: await visitor(),
        token: stopLink({ side: 'shop', shopId: s.shop.id }),
        page: {
          heading: `Chat emails for ${s.shop.name}`,
          sentence: EMAILS_WORDS.offShop,
          button: 'Turn emails back on',
        },
      }
    },
  },
  {
    name: 'a link whose conversation is gone',
    make: async () => ({
      client: await visitor(),
      token: stopLink({ side: 'customer', conversationId: randomUUID() }),
      page: null,
    }),
  },
  {
    name: 'a link whose shop is gone',
    make: async () => ({
      client: await visitor(),
      token: stopLink({ side: 'shop', shopId: randomUUID() }),
      page: null,
    }),
  },
]

test.group('T-UI-076 the page of a stop link in the server HTML', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test(
    'T-UI-076 each state of the page has one h1, what is on now, and one button that changes it, or says that the link does not work: {name}'
  )
    .with(EMAILS_CASES)
    .run(async ({ assert }, { make }) => {
      const { client, token, page } = await make()
      const view = await html(client, `/messages/emails/${token}`)
      assertPageFrame(assert, view, token, 'Chat emails')
      assert.equal(view.page?.component, 'storefront/chat_emails')
      const markup = view.markup
      const buttons = ['Stop emails about this chat', 'Stop chat emails', 'Turn emails back on']

      if (page === null) {
        assert.equal(headingsOf(markup)[0], 'Chat emails')
        assert.include(markup, escaped(EMAILS_WORDS.notOpen))
        // No button, and none of the words about the emails that go.
        for (const label of buttons) assert.isNull(buttonSaying(markup, label), label)
        assert.notInclude(markup, escaped(EMAILS_WORDS.keep))
        return
      }
      assert.equal(headingsOf(markup)[0], escaped(page.heading))
      assert.include(markup, escaped(page.sentence))
      assert.include(markup, escaped(EMAILS_WORDS.keep))
      assert.notInclude(markup, escaped(EMAILS_WORDS.notOpen))
      // One button of the three, waiting for the script (`aria-disabled`, never `disabled`).
      for (const label of buttons) {
        const attributes = buttonSaying(markup, label)
        assert.equal(attributes !== null, label === page.button, label)
        if (attributes !== null) {
          assert.include(attributes, 'aria-disabled="true"')
          assert.include(attributes, 'type="button"')
          assert.notMatch(attributes, DISABLED_ATTRIBUTE)
        }
      }
    })

  test('T-UI-076 a slash at the end of the address opens the same page, and its token is read from the address that the page holds', async ({
    assert,
  }) => {
    const s = await scene()
    for (const side of ['customer', 'shop'] as const) {
      const token = stopLink(
        side === 'customer' ? { side, conversationId: s.chat.id } : { side, shopId: s.shop.id }
      )
      for (const tail of ['', '/']) {
        const view = await html(await visitor(), `/messages/emails/${token}${tail}`)
        const label = `${side} ${JSON.stringify(tail)}`
        assert.equal(view.status, 200, label)
        assert.equal(view.page?.component, 'storefront/chat_emails', label)
        assert.equal(ownProps(view.page).state, 'known', label)
        // The control: the slash reached the page, whose address is what the browser's page reads.
        assert.equal(view.page?.url.endsWith('/'), tail === '/', label)
        assert.equal(tokenOf(view.page!.url, 'emails'), token, label)
        const label2 = side === 'customer' ? 'Stop emails about this chat' : 'Stop chat emails'
        assert.isNotNull(buttonSaying(view.markup, label2), label)
      }
    }
  })
})

test.group('T-SEC-048 a guest presses the link', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SEC-048 in a browser without a cookie a press is 401 with a cookie and nothing written, then 200, and the list, the messages, a read mark and the live channel reach that chat and no other under the same address [T-SEC-046]', async ({
    assert,
  }) => {
    const s = await scene()
    const client = await visitor()
    const expiresAt = inDays(6)
    const link = linkTo(s.chat.id, expiresAt)
    const before = await rowsNow()

    const first = await press(client, null, link)
    assert.equal(first.status, 401, first.text)
    assert.equal(first.body.code, 'UNAUTHENTICATED')
    const cookies = chatCookies(first)
    assert.lengthOf(cookies, 1)
    const token = cookieValue(cookies[0])
    const hash = chatTokenHash(token)
    assert.isNotNull(hash)
    limitKeyOf(token)
    assert.deepEqual(await rowsNow(), before, 'the 401 wrote nothing')

    const opened = await press(client, token, link)
    assert.equal(opened.status, 200, opened.text)
    assert.deepEqual(opened.body, { data: { conversation_id: s.chat.id } })
    const renewed = chatCookies(opened)
    assert.lengthOf(renewed, 1)
    assert.equal(cookieValue(renewed[0]), token, 'the cookie keeps its token')
    assert.match(renewed[0], /;\s*Max-Age=31536000(;|$)/i)
    assert.match(renewed[0], /;\s*HttpOnly/i)

    // One browser row, which has verified nothing, and one opening, to the link's own expiry.
    const row = await db.from('chat_visitors').where('token_hash', hash!).firstOrFail()
    assert.isNull(row.verified_email)
    assert.isNull(row.verified_at)
    const openings = await db.from('chat_visitor_openings').where('visitor_id', row.id)
    assert.deepEqual(
      openings.map((opening) => opening.conversation_id),
      [s.chat.id]
    )
    assert.equal(await expiryOf(row.id, s.chat.id), wholeSeconds(expiresAt))

    // That chat, on each way to it.
    const as = (method: string, path: string, body?: unknown) =>
      callWith(client, token, method, path, body)
    assert.deepEqual(await listIds(client, token), [s.chat.id])
    const messages = await as('GET', messagesPath(s.chat.id))
    assert.equal(messages.status, 200, messages.text)
    assert.deepEqual(
      messages.body.data.map((message: { id: string }) => message.id),
      [s.chat.messageId]
    )
    const marked = await as('POST', readPath(s.chat.id), { last_message_id: s.chat.messageId })
    assert.equal(marked.status, 204, marked.text)

    // Not the other chat under the same address.
    await assertNotReached(assert, { client, token }, s.second, 'the other chat')

    await withStream(
      client,
      async (stream) => {
        const followed = await stream.subscribe(conversationChannel(s.chat.id))
        assert.equal(followed.status, 204, followed.text)
        const refused = await stream.subscribe(conversationChannel(s.second.id))
        assert.equal(refused.status, 400, refused.text)
        assert.equal(refused.text, '')
      },
      { headers: withChatCookie(client, token) }
    )
  })

  test('T-SEC-048 a browser with chats and a verified email of its own keeps them, and the one chat is added', async ({
    assert,
  }) => {
    const s = await scene()
    const ownEmail = freshEmail()
    const a = await chatGuest({ verified_email: ownEmail, verified_at: db.raw('now()') })
    const started = await guestChat(s.shop.id, { started_visitor_id: a.id })
    const proved = await guestChat(s.otherShop.id, {
      started_visitor_id: null,
      guest_email: ownEmail,
    })
    assert.sameMembers(await listIds(a.client, a.token), [started.id, proved.id])
    const before = await visitorRow(a.id)

    const opened = await pressAs(a, linkTo(s.chat.id))
    assert.equal(opened.status, 200, opened.text)
    assert.sameMembers(await listIds(a.client, a.token), [started.id, proved.id, s.chat.id])
    const after = await visitorRow(a.id)
    assert.equal(after.verified_email, ownEmail)
    assert.deepEqual(after.verified_at, before.verified_at)
    assert.equal(await countOf('chat_visitor_openings'), 1)
    await assertNotReached(assert, a, s.second, 'the other chat')
  })

  test('T-SEC-048 opening, reading, a read mark, a retry and a refused write take the chat from nobody; the first message through the link does, and the first browser gets it back with a code and a message', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    const asReader = (method: string, path: string, body?: unknown) =>
      callWith(reader.client, reader.token, method, path, body)
    const asStarter = (method: string, path: string, body?: unknown) =>
      callWith(s.starter.client, s.starter.token, method, path, body)

    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id))), 200)
    assert.equal(await statusOf(asReader('GET', messagesPath(s.chat.id))), 200)
    const mark = { last_message_id: s.chat.messageId }
    assert.equal(await statusOf(asReader('POST', readPath(s.chat.id), mark)), 204)
    // A retry of the starter's own message, sent from the second browser.
    const firstMessage = await db
      .from('conversation_messages')
      .where('id', s.chat.messageId)
      .firstOrFail()
    const retried = await asReader('POST', messagesPath(s.chat.id), {
      client_message_id: firstMessage.client_message_id,
      body: 'again',
    })
    assert.equal(retried.status, 200, retried.text)
    // A refused write: the shop is not active.
    await setShopStatus(s.shop.id, 'suspended')
    assert.equal(await statusOf(asReader('POST', messagesPath(s.chat.id), sendBody())), 403)
    await db
      .from('shops')
      .where('id', s.shop.id)
      .update({ status: 'active', suspension_mode: null })
    assert.equal(await startedBy(s.chat.id), s.starter.id, 'nothing was taken over')

    // The browser that started it reads and writes it as before.
    assert.equal(await statusOf(asStarter('GET', messagesPath(s.chat.id))), 200)
    assert.equal(await statusOf(asStarter('POST', messagesPath(s.chat.id), sendBody())), 201)
    assert.equal(await startedBy(s.chat.id), s.starter.id)

    // A message through the link makes the chat the writer's.
    const sent = await asReader('POST', messagesPath(s.chat.id), sendBody('This is Sita'))
    assert.equal(sent.status, 201, sent.text)
    assert.equal(await startedBy(s.chat.id), reader.id)
    await assertNotReached(assert, s.starter, s.chat, 'the browser that started it')
    assert.deepEqual(
      await listIds(s.starter.client, s.starter.token),
      [s.second.id],
      'it keeps its other chat'
    )
    assert.equal(await startedBy(s.second.id), s.starter.id)

    // The first browser proves the address with a code, reads, and writes.
    const asked = await asStarter('POST', CODE, { email: s.email })
    assert.equal(asked.status, 202, asked.text)
    const live = await liveCodeOf(s.starter.id)
    const code = await codeInJob(live.id)
    const verified = await asStarter('POST', VERIFY, { email: s.email, code })
    assert.equal(verified.status, 200, verified.text)
    assert.equal(await statusOf(asStarter('GET', messagesPath(s.chat.id))), 200)
    assert.equal(await startedBy(s.chat.id), reader.id, 'a code and a read take nothing')
    assert.equal(await statusOf(asStarter('POST', messagesPath(s.chat.id), sendBody())), 201)
    assert.equal(await startedBy(s.chat.id), s.starter.id)
    // The other browser's link has not run out, so it goes on reading (07 §4.6).
    assert.equal(await statusOf(asReader('GET', messagesPath(s.chat.id))), 200)
  })

  test('T-SEC-048 a question asked from the same shop goes into the chat the link opened, with no contact asked for and no start limit, and takes it over', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    const start = (shopSlug: string) =>
      callWith(reader.client, reader.token, 'POST', LIST, {
        shop_slug: shopSlug,
        entry_point: 'cart',
        item: null,
        client_message_id: randomUUID(),
        body: 'Can you deliver to Pokhara by Friday?',
      })
    // Before the press the browser has no chat with the shop, so a start needs the guest's contact.
    const without = await start(s.shop.slug)
    assert.equal(without.status, 422, without.text)
    assert.deepEqual(fields(without.body), [['guest', 'required']])

    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id))), 200)
    const started = await start(s.shop.slug)
    assert.equal(started.status, 200, started.text)
    assert.equal(started.body.data.conversation_id, s.chat.id)
    assert.equal(await startedBy(s.chat.id), reader.id)
    assert.isNull(await pointsOf('chat_start_guest', reader.hash.toString('hex')))
    // The chat with the other shop was not opened, so a start there still needs the contact.
    assert.equal(await statusOf(start(s.otherShop.slug)), 422)
  })

  test('T-SEC-048 a start sent again through an opened chat answers the first message by the plain read, before the shop’s status, and takes nothing over', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    const first = await db.from('conversation_messages').where('id', s.chat.messageId).firstOrFail()
    const messages = await countOf('conversation_messages')
    // The key of the chat's first message, which another browser sent. The shop has stopped being
    // active since, so only the read that comes before its status can answer (06 §13.8).
    const again = () =>
      callWith(reader.client, reader.token, 'POST', LIST, {
        shop_slug: s.shop.slug,
        entry_point: 'cart',
        item: null,
        client_message_id: first.client_message_id,
        body: 'again',
      })
    await setShopStatus(s.shop.id, 'suspended')
    // Before the press the browser does not reach that message.
    assert.equal(await statusOf(again()), 404)

    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id))), 200)
    const repeated = await again()
    assert.equal(repeated.status, 200, repeated.text)
    assert.equal(repeated.body.data.conversation_id, s.chat.id)
    assert.equal(repeated.body.data.message.id, s.chat.messageId)
    assert.equal(await countOf('conversation_messages'), messages)
    assert.equal(await startedBy(s.chat.id), s.starter.id)
  })

  test('T-SEC-048 a bad link, a chat that is gone and one that is in an account answer the one 404 of an unknown ID, write nothing, not even a browser’s row, and set no cookie', async ({
    assert,
  }) => {
    const s = await scene()
    const moved = await accountChat(s.shop.id, await insertUser())
    const client = await visitor()
    const known = await chatGuest()
    const unknown = await callWith(known.client, known.token, 'GET', messagesPath(randomUUID()))
    assert.equal(unknown.status, 404, unknown.text)
    const before = await rowsNow()

    const links = [
      ...BAD_TOKENS.map(({ name, token }) => ({ name, token: token(s.chat.id) })),
      { name: 'a chat that is gone', token: linkTo(randomUUID()) },
      { name: 'a chat in an account', token: linkTo(moved.id) },
    ]
    for (const { name, token } of links) {
      // A browser that no row names yet, and one that is known.
      const fresh = newChatToken()
      limitKeyOf(fresh)
      for (const answer of [await press(client, fresh, token), await pressAs(known, token)]) {
        assert.equal(answer.status, 404, `${name}: ${answer.text}`)
        assert.deepEqual(withoutRequestId(answer.body), withoutRequestId(unknown.body), name)
        assert.lengthOf(chatCookies(answer), 0, name)
      }
    }
    assert.deepEqual(await rowsNow(), before, 'nothing was written')

    // The page of the moved chat asks its reader to sign in.
    const view = await html(client, pagePath(linkTo(moved.id)))
    assert.equal(ownProps(view.page).state, 'sign_in')
  })

  test('T-SEC-048 a chat that the shop has blocked opens by no link, whomever the block follows: the one 404 with nothing written, for a new browser, a known one, the one that started it and one that pressed before; lifted, the link works again [T-SEC-050]', async ({
    assert,
  }) => {
    const s = await scene()
    const known = await chatGuest()
    const pressed = await chatGuest()
    const first = await pressAs(pressed, linkTo(s.chat.id))
    assert.equal(first.status, 200, first.text)
    const unknown = await callWith(known.client, known.token, 'GET', messagesPath(randomUUID()))

    for (const follows of [true, false]) {
      await shopBlocks(s.chat.id, follows)
      const before = await rowsNow()
      const fresh = await visitor()
      const token = newChatToken()
      limitKeyOf(token)
      for (const [label, answer] of [
        ['a new browser', await press(fresh, token, linkTo(s.chat.id))],
        ['a known browser', await pressAs(known, linkTo(s.chat.id))],
        ['the browser that started it', await pressAs(s.starter, linkTo(s.chat.id))],
        ['the browser that pressed before', await pressAs(pressed, linkTo(s.chat.id, inDays(7)))],
      ] as const) {
        assert.equal(answer.status, 404, `${label}: ${answer.text}`)
        assert.deepEqual(withoutRequestId(answer.body), withoutRequestId(unknown.body), label)
        assert.lengthOf(chatCookies(answer), 0, label)
      }
      // The access that the press before had given is over too.
      await assertNotReached(assert, pressed, s.chat, 'the browser that pressed before')
      assert.deepEqual(await rowsNow(), before, 'nothing was written')
    }

    await db
      .from('conversations')
      .where('id', s.chat.id)
      .update({ shop_blocked_at: null, shop_block_follows_customer: false })
    assert.include(await listIds(pressed.client, pressed.token), s.chat.id)
    const again = await pressAs(known, linkTo(s.chat.id))
    assert.equal(again.status, 200, again.text)
  })

  test('T-SEC-048 a press by a known browser renews the cookie and moves last_seen_at, and takes one point of chat_guest', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    await db
      .from('chat_visitors')
      .where('id', reader.id)
      .update({ last_seen_at: db.raw(`now() - interval '2 days'`) })
    const opened = await pressAs(reader, linkTo(s.chat.id))
    assert.equal(opened.status, 200, opened.text)
    const renewed = chatCookies(opened)
    assert.lengthOf(renewed, 1)
    assert.equal(cookieValue(renewed[0]), reader.token)
    const seen = await db.rawQuery(
      'SELECT last_seen_at = now() AS now_seen FROM chat_visitors WHERE id = ?',
      [reader.id]
    )
    assert.isTrue(seen.rows[0].now_seen)
    assert.equal(await pointsOf('chat_guest', reader.hash.toString('hex')), 1)
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(reader.client.ip)))
  })
})

test.group('T-SEC-048 how long a link’s access lasts', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SEC-048 it ends when the guest closes the chats in that browser, and the old cookie opens nothing any more', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id))), 200)
    assert.deepEqual(await listIds(reader.client, reader.token), [s.chat.id])

    const closed = await callWith(reader.client, reader.token, 'DELETE', CLOSE)
    assert.equal(closed.status, 204, closed.text)
    assert.equal(await countOf('chat_visitor_openings'), 0, 'the opening went with the browser')
    const after = await callWith(reader.client, reader.token, 'GET', messagesPath(s.chat.id))
    assert.equal(after.status, 401, after.text)
    // A browser made later with the same token has opened nothing.
    await db.table('chat_visitors').insert({ token_hash: reader.hash })
    await assertNotReached(assert, reader, s.chat, 'the same token, a new row')
    // The browser that started the chat keeps it.
    assert.include(await listIds(s.starter.client, s.starter.token), s.chat.id)
  })

  test('T-SEC-048 it ends when somebody signs in on that browser, whose account does not get the chat', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id))), 200)

    const user = await UserFactory.create()
    await user.refresh()
    users.push(user.id)
    signIns.push({ email: user.email, ip: reader.client.ip })
    const signedIn = await postJson(
      reader.client,
      LOG_IN_PATH,
      { email: user.email, password: FACTORY_PASSWORD },
      withChatCookie(reader.client, reader.token)
    )
    assert.equal(signedIn.status, 200, signedIn.text)
    assert.isNull(await visitorRow(reader.id))
    assert.equal(await countOf('chat_visitor_openings'), 0, 'the opening went with the browser')

    // Signed in, whatever cookie the browser still sends; the press is then "not in this account".
    assert.deepEqual(await listIds(reader.client, reader.token), [])
    const peek = await callWith(reader.client, reader.token, 'GET', messagesPath(s.chat.id))
    assert.equal(peek.status, 404, peek.text)
    assert.equal(await statusOf(press(reader.client, reader.token, linkTo(s.chat.id))), 404)
    const row = await chatRow(s.chat.id)
    assert.isNull(row.customer_user_id)
  })

  test('T-SEC-048 at the expiry a browser that only opened and read loses the chat, at the very instant too, and one that has written through the link keeps it', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    const writer = await chatGuest()
    for (const guest of [reader, writer]) {
      assert.equal(await statusOf(pressAs(guest, linkTo(s.chat.id))), 200)
      const read = await callWith(guest.client, guest.token, 'GET', messagesPath(s.chat.id))
      assert.equal(read.status, 200, read.text)
    }
    const written = await callWith(
      writer.client,
      writer.token,
      'POST',
      messagesPath(s.chat.id),
      sendBody('This is Sita')
    )
    assert.equal(written.status, 201, written.text)

    // Exactly at the expiry the opening is over, as the token is.
    await db
      .from('chat_visitor_openings')
      .where('visitor_id', reader.id)
      .update({ expires_at: db.raw('now()') })
    await assertNotReached(assert, reader, s.chat, 'at the expiry')

    await runOut(reader.id, writer.id)
    await assertNotReached(assert, reader, s.chat, 'after the expiry')
    assert.equal(await startedBy(s.chat.id), writer.id, 'a refused send took nothing over')

    // The writer holds it as a browser that started it does.
    assert.deepEqual(await listIds(writer.client, writer.token), [s.chat.id])
    const again = await callWith(
      writer.client,
      writer.token,
      'POST',
      messagesPath(s.chat.id),
      sendBody('Still here')
    )
    assert.equal(again.status, 201, again.text)
  })

  test('T-SEC-048 a late press gives only what is left of the link, an older link pressed after a newer one shortens nothing, and a newer one moves the end forward', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    // A press on the sixth day: one day is left.
    const oneDay = inDays(1)
    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id, oneDay))), 200)
    assert.equal(await expiryOf(reader.id, s.chat.id), wholeSeconds(oneDay))

    const newer = inDays(6)
    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id, newer))), 200)
    assert.equal(await expiryOf(reader.id, s.chat.id), wholeSeconds(newer), 'moved forward')

    const older = inDays(2)
    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id, older))), 200)
    assert.equal(await expiryOf(reader.id, s.chat.id), wholeSeconds(newer), 'not shortened')
    assert.equal(await countOf('chat_visitor_openings'), 1, 'one row for the pair')
  })

  // The database's clock at this moment, to the millisecond below.
  const databaseTime = async () => {
    const result = await db.rawQuery('SELECT clock_timestamp() AS time')
    return result.rows[0].time as Date
  }

  test('T-SEC-048 a link that the application’s clock still takes, and that has ended by the database’s, is the 404 of an expired one and writes nothing, not even a new browser’s row', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    // Both clocks are given, so nothing here depends on how fast the test runs: the link ended a
    // second ago by the database's, and the application's is a minute behind that end.
    const time = await databaseTime()
    const ended = new Date(time.getTime() - 1000)
    const behind = new Date(ended.getTime() - 60_000)
    const token = linkTo(s.chat.id, ended)
    const pressLate = (caller: ChatLinkCaller) =>
      openChatLink({ token, caller }, behind).then(
        () => 'opened',
        (reason: unknown) => (reason instanceof DomainError ? reason.problemCode : reason)
      )
    const known: ChatLinkCaller = { kind: 'guest', visitorId: reader.id }
    const tokenHash = chatTokenHash(newChatToken()) as Buffer

    // The control: the application's clock takes this link, so only the database's can refuse it.
    assert.isNotNull(verifyChatLink(hmacKeys.chatLink.release(), token, behind))
    const before = await rowsNow()
    assert.equal(await pressLate(known), 'NOT_FOUND')
    assert.equal(await pressLate({ kind: 'new_guest', tokenHash }), 'NOT_FOUND')
    assert.deepEqual(await rowsNow(), before, 'no opening, no proof and no browser’s row')

    // A browser in which a newer link has opened the chat keeps it, to that link's end.
    const newer = inDays(2)
    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id, newer))), 200)
    assert.equal(await pressLate(known), 'opened')
    assert.equal(await expiryOf(reader.id, s.chat.id), wholeSeconds(newer))
  })

  test('T-SEC-048 a link that ends while the press waits for the chat opens nothing: its end is compared with the time of the statement, not with the start of the transaction', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    // After the start of the transaction, which is the test's own, and before the statement below.
    const end = await databaseTime()
    const order = await db.rawQuery('SELECT ?::timestamptz > now() AS after_start', [end])
    assert.isTrue(order.rows[0].after_start, 'the control: the link was valid as it began')

    const opened = await withTx((trx) =>
      openConversationTo(trx, {
        conversationId: s.chat.id,
        visitorId: reader.id,
        expiresAt: end,
      })
    )
    assert.isFalse(opened)
    const row = await chatRow(s.chat.id)
    assert.isNull(row.guest_email_proved_at, 'nothing was proved')
  })

  test('T-SEC-048 a token with the right signature whose expiry is years ahead opens for the life of a link from the press, and no longer however often it is pressed', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    const forged = linkTo(s.chat.id, inDays(3650))
    for (const time of ['first', 'second']) {
      assert.equal(await statusOf(pressAs(reader, forged)), 200, time)
      const result = await db.rawQuery(
        `SELECT expires_at = now() + make_interval(days => ?) AS capped
           FROM chat_visitor_openings WHERE visitor_id = ? AND conversation_id = ?`,
        [CHAT_LINK_DAYS, reader.id, s.chat.id]
      )
      assert.isTrue(result.rows[0].capped, time)
    }
  })

  test('T-SEC-048 it ends when the chat moves into an account, though the opening stays', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id))), 200)
    const ownerId = await insertUser()
    await db.from('conversations').where('id', s.chat.id).update({
      customer_user_id: ownerId,
      guest_name: null,
      guest_email: null,
      started_visitor_id: null,
      guest_age_confirmed_at: null,
      guest_notice_version: null,
    })
    assert.isNotNull(await openingOf(reader.id, s.chat.id))
    await assertNotReached(assert, reader, s.chat, 'a chat in an account')
    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id))), 404)
  })

  test('T-SEC-048 a send takes what links have opened from the browser’s row under the lock, not from the caller’s read: 404 when the opening has run out, 401 when the row is gone, nothing written', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    assert.equal(await statusOf(pressAs(reader, linkTo(s.chat.id))), 200)
    const messages = await countOf('conversation_messages')
    // As the controller read it a moment before.
    const late = () =>
      sendMessage({
        customer: {
          kind: 'guest',
          visitorId: reader.id,
          verifiedEmail: null,
          openedIds: [s.chat.id],
        },
        conversationId: s.chat.id,
        clientMessageId: randomUUID(),
        body: 'Too late',
      }).then(
        () => null,
        (reason: unknown) => (reason instanceof DomainError ? reason.problemCode : reason)
      )

    await runOut(reader.id)
    assert.equal(await late(), 'NOT_FOUND')
    await db.from('chat_visitors').where('id', reader.id).delete()
    assert.equal(await late(), 'UNAUTHENTICATED')
    assert.equal(await countOf('conversation_messages'), messages)
    assert.equal(await startedBy(s.chat.id), s.starter.id)
  })
})

test.group('T-SEC-048 a signed-in customer presses the link', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SEC-048 a chat of their account answers its ID and writes nothing, whatever cookie the browser holds', async ({
    assert,
  }) => {
    const s = await scene()
    const { user, client } = await customer()
    const own = await accountChat(s.shop.id, user.id)
    const before = await rowsNow()
    for (const chatToken of [null, s.starter.token, newChatToken()]) {
      const answer = await press(client, chatToken, linkTo(own.id))
      assert.equal(answer.status, 200, answer.text)
      assert.deepEqual(answer.body, { data: { conversation_id: own.id } })
      assert.lengthOf(chatCookies(answer), 0, 'no cookie is set or renewed')
    }
    assert.deepEqual(await rowsNow(), before)
    assert.equal(await pointsOf('api_user', user.id), 3)
    assert.isNull(await pointsOf('chat_guest', s.starter.hash.toString('hex')))
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(client.ip)))
  })

  test('T-SEC-048 a guest’s chat under their verified email moves in with every chat under it, as at a sign-in, and opens; no browser’s row or opening is made', async ({
    assert,
  }) => {
    const s = await scene()
    const { user, client } = await customer()
    const phone = await chatGuest()
    const asked = await guestChat(s.shop.id, {
      started_visitor_id: phone.id,
      guest_email: user.email,
    })
    const sibling = await guestChat(s.otherShop.id, {
      started_visitor_id: null,
      guest_email: user.email,
    })
    const visitors = await countOf('chat_visitors')

    const answer = await press(client, null, linkTo(asked.id))
    assert.equal(answer.status, 200, answer.text)
    assert.deepEqual(answer.body, { data: { conversation_id: asked.id } })
    assert.lengthOf(chatCookies(answer), 0)
    for (const chat of [asked, sibling]) {
      const row = await chatRow(chat.id)
      assert.equal(row.customer_user_id, user.id)
      assert.isNull(row.guest_email)
      assert.isNull(row.started_visitor_id)
    }
    assert.sameMembers(await listIds(client, null), [asked.id, sibling.id])
    const other = await chatRow(s.chat.id)
    assert.isNull(other.customer_user_id, 'another address stays')
    assert.equal(await countOf('chat_visitors'), visitors)
    assert.equal(await countOf('chat_visitor_openings'), 0)
    // The browser that started it has lost it.
    await assertNotReached(assert, phone, asked, 'the guest browser')
  })

  test('T-SEC-048 a blocked chat opens for them when the block follows them, one under their verified email moving in with it, and is the one 404 with nothing moved when it does not [T-SEC-050]', async ({
    assert,
  }) => {
    const s = await scene()
    const { user, client } = await customer()
    const own = await accountChat(s.shop.id, user.id)
    const asked = await guestChat(s.shop.id, { guest_email: user.email })
    const unknown = await callWith(client, null, 'GET', messagesPath(randomUUID()))

    for (const chat of [own, asked]) await shopBlocks(chat.id, false)
    const before = await rowsNow()
    for (const chat of [own, asked]) {
      const answer = await press(client, null, linkTo(chat.id))
      assert.equal(answer.status, 404, answer.text)
      assert.deepEqual(withoutRequestId(answer.body), withoutRequestId(unknown.body))
    }
    assert.deepEqual(await rowsNow(), before, 'nothing moved')

    for (const chat of [own, asked]) await shopBlocks(chat.id, true)
    for (const chat of [own, asked]) {
      const answer = await press(client, null, linkTo(chat.id))
      assert.equal(answer.status, 200, answer.text)
      assert.deepEqual(answer.body, { data: { conversation_id: chat.id } })
    }
    const moved = await chatRow(asked.id)
    assert.equal(moved.customer_user_id, user.id)
    assert.isNotNull(moved.shop_blocked_at, 'the block went with it')
  })

  test('T-SEC-048 another account’s press, and one of an account whose email is not verified, answer 404 and move nothing, not even the chats that wait under their own address', async ({
    assert,
  }) => {
    const s = await scene()
    const stranger = await customer()
    // This one would move at the stranger's next sign-in, and not because of somebody else's link.
    const waiting = await guestChat(s.otherShop.id, { guest_email: stranger.user.email })
    const theirs = await accountChat(s.shop.id, await insertUser())
    const pending = await customer({ state: 'pending_verification' })
    const unconfirmed = await guestChat(s.shop.id, { guest_email: pending.user.email })
    const unknown = await callWith(stranger.client, null, 'GET', messagesPath(randomUUID()))
    const before = await rowsNow()

    for (const [label, client, chatId] of [
      ['a guest’s chat under another address', stranger.client, s.chat.id],
      ['another account’s chat', stranger.client, theirs.id],
      ['a chat that is gone', stranger.client, randomUUID()],
      ['an email that is not verified', pending.client, unconfirmed.id],
    ] as const) {
      const answer = await press(client, null, linkTo(chatId))
      assert.equal(answer.status, 404, `${label}: ${answer.text}`)
      assert.deepEqual(withoutRequestId(answer.body), withoutRequestId(unknown.body), label)
      assert.lengthOf(chatCookies(answer), 0, label)
    }
    assert.deepEqual(await rowsNow(), before, 'nothing moved')
    const row = await chatRow(waiting.id)
    assert.isNull(row.customer_user_id)
  })
})

test.group('T-SEC-048 the checks of a press', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SEC-048 the order of the checks: the call limit, the switch, the cookie, the query, the members and then the link [T-SEC-003]', async ({
    assert,
  }) => {
    const s = await scene()
    const link = linkTo(s.chat.id)
    const bad = linkTo(s.chat.id, new Date(Date.now() - 1000))
    const reader = await chatGuest()
    const { client: signedIn } = await customer()
    const before = await rowsNow()
    const raw = (body: unknown, query = '') =>
      callWith(reader.client, reader.token, 'POST', `${OPEN}${query}`, body)

    // Past the limit it is 429 whatever else is wrong, and no cookie is given.
    const limited = await visitor()
    const key = rateLimitKey('chat_guest_ip', clientNetwork(limited.ip))
    await rateLimiter('chat_guest_ip').set(key, 60, '1 minute')
    const refused = await press(limited, null, link, { extra: 1 })
    assert.equal(refused.status, 429, refused.text)
    assert.lengthOf(chatCookies(refused), 0)

    // Without a well-formed cookie it is 401 before the members are read.
    const bare = await visitor()
    const noCookie = await press(bare, 'not-a-token', bad, { extra: 1 })
    assert.equal(noCookie.status, 401, noCookie.text)
    assert.lengthOf(chatCookies(noCookie), 1)

    const query = await raw({ token: link }, '?token=x')
    assert.equal(query.status, 400, query.text)
    assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')
    for (const [label, body, expected] of [
      ['another member', { token: bad, conversation_id: s.chat.id }, 'unknown_field'],
      ['no token', {}, 'required'],
      ['an empty token', { token: '' }, 'required'],
      ['a token past the longest address', { token: 'x'.repeat(201) }, 'max_length'],
    ] as const) {
      const answer = await raw(body)
      assert.equal(answer.status, 422, `${label}: ${answer.text}`)
      assert.deepEqual(
        fields(answer.body),
        [[expected === 'unknown_field' ? 'conversation_id' : 'token', expected]],
        label
      )
      assert.lengthOf(chatCookies(answer), 0, label)
    }
    // A signed-in caller's members are read too.
    const signedInExtra = await press(signedIn, null, link, { conversation_id: s.chat.id })
    assert.equal(signedInExtra.status, 422, signedInExtra.text)
    // Only then the link.
    assert.equal(await statusOf(raw({ token: bad })), 404)
    assert.deepEqual(await rowsNow(), before, 'no refusal wrote anything')

    // Chat off: 503 before the cookie, for everyone, and none is set.
    await switchChatOff()
    const off = await rowsNow()
    for (const [label, answer] of [
      ['no cookie', await press(bare, null, link)],
      ['a known browser', await pressAs(reader, link)],
      ['a signed-in customer', await press(signedIn, null, link, { extra: 1 })],
    ] as const) {
      assert.equal(answer.status, 503, `${label}: ${answer.text}`)
      assert.equal(answer.body.code, 'PROVIDER_UNAVAILABLE')
      assert.lengthOf(chatCookies(answer), 0, label)
    }
    // The call limit comes before the switch: past it the answer is 429, also while chat is off.
    assert.equal(await statusOf(press(limited, null, link)), 429)
    assert.deepEqual(await rowsNow(), off)
  })

  test('T-SEC-048 a press proves the address for that one chat, keeps the time of one proved before, and its fourth email can go [T-NOT-006]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const authorId = await insertUser()
    const email = freshEmail()
    const starter = await chatGuest()
    const reader = await chatGuest()
    // Three emails have gone to the address, which nobody has proved.
    const chat = await insertGuestConversation(shop.id, {
      started_visitor_id: starter.id,
      guest_email: email,
      customer_unproved_emails: 3,
    })
    const sibling = await guestChat(shop.id, { started_visitor_id: null, guest_email: email })
    await guestWrites(starter.id, chat.id)
    await shopWrites(shop.id, authorId, chat.id)
    await ageChat(chat.id, 11)
    await takeCheck(chat.id, 'customer')
    assert.equal(await checkMessageWaiting(chat.id, 'customer', null), 'address_limit')

    assert.equal(await statusOf(pressAs(reader, linkTo(chat.id))), 200)
    const proved = await chatRow(chat.id)
    assert.isNotNull(proved.guest_email_proved_at)
    const other = await chatRow(sibling.id)
    assert.isNull(other.guest_email_proved_at, 'the other chat under the address is not proved')
    assert.equal(await checkMessageWaiting(chat.id, 'customer', null), 'emailed')

    // A second press leaves the time of the first proof, and does not write the row again.
    await db
      .from('conversations')
      .where('id', chat.id)
      .update({ guest_email_proved_at: db.raw(`now() - interval '2 hours'`) })
    const placeOf = async () => {
      const found = await db.rawQuery(
        'SELECT ctid::text AS place FROM conversations WHERE id = ?',
        [chat.id]
      )
      return found.rows[0].place as string
    }
    const place = await placeOf()
    assert.equal(await statusOf(pressAs(reader, linkTo(chat.id))), 200)
    assert.equal(await placeOf(), place)
    const kept = await db.rawQuery(
      `SELECT guest_email_proved_at = now() - interval '2 hours' AS kept FROM conversations WHERE id = ?`,
      [chat.id]
    )
    assert.isTrue(kept.rows[0].kept)
  })

  test('T-SEC-048 no log line of the page, a press or a refusal holds the link, the cookie’s token, the address or the name', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    const good = linkTo(s.chat.id)
    const bad = linkTo(s.chat.id, new Date(Date.now() - 1000))
    const statuses: number[] = []
    const lines = await captureLogs(async () => {
      for (const token of [good, bad]) {
        statuses.push(await statusOf(html(holding(reader), pagePath(token))))
        statuses.push(await statusOf(pressAs(reader, token)))
      }
    })
    assert.deepEqual(statuses, [200, 200, 200, 404])
    assert.isAbove(lines.length, 0)
    const output = writtenAs(lines)
    for (const secret of [good, bad, reader.token, s.email, 'Sita Shrestha']) {
      assert.notInclude(output, secret)
    }
  })
})
