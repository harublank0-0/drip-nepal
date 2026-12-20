import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { appUrl } from '#config/storefront'
import { UserFactory } from '#database/factories/user_factory'
import { adoptGuestConversations } from '#modules/messaging/actions/adopt_guest_conversations'
import { checkMessageWaiting } from '#modules/messaging/jobs/message_waiting'
import {
  newChatToken,
  signChatLink,
  signStopLink,
  verifyStopLink,
} from '#modules/messaging/queries'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { JOB_SCHEMA, type JobEnvelope, type JobPayloads } from '#modules/platform/jobs'
import { clientNetwork, rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import { resetChatEnabledCache } from '#modules/platform/settings'
import {
  ageChat,
  guestWrites,
  replyEventsOf,
  shopEventsOf,
  shopWrites,
  takeCheck,
  waitingChecks,
  type Side,
} from '#tests/support/chat_emails'
import {
  callWith,
  chatCookieNow,
  chatCookies,
  chatGuest,
  forgetChatGuests,
  guestChat,
  limitKeyOf,
  pointsOf,
  type ChatGuest,
} from '#tests/support/chat_guests'
import { customer, forgetMade, setSetting, visitor } from '#tests/support/checkout'
import { captureEmails } from '#tests/support/email'
import type { Guest } from '#tests/support/identity'
import { cacheControl, html, type Page } from '#tests/support/inertia_pages'
import { queued, useJobBoss } from '#tests/support/jobs'
import { activeShop, type Shop } from '#tests/support/listings'
import { chatSwitchedOn } from '#tests/support/live'
import { captureLogs, writtenAs } from '#tests/support/logs'
import { insertConversation, insertUser, messageValues, type Row } from '#tests/support/schema_rows'
import { setShopStatus } from '#tests/support/shops'

/*
 * Stopping chat's reply emails, and starting them again, over HTTP (docs/06 §13.8 "Stopping the
 * emails"; 07 §3.8 "Chat's emailed links" and its residuals, §3.2; 04a §14.4 "Locks", §14.9; 08
 * §2.2, §3.1; 02 J-21 and J-22; chat part C4): the page `/messages/emails/{token}` and the press
 * on it, `setChatEmails` (`POST /api/v1/conversations/emails`). Each token is signed as the emails
 * sign it (`signStopLink` with the test key `hmacKeys.chatLink`). Browsers are rows made straight
 * in the tables with the token a test sends as its `dn_chat` cookie (tests/support/chat_guests.ts).
 * The token's own rules are tests/unit/messaging/chat_link.spec.ts; the check that a stop ends is
 * tests/functional/messaging/message_waiting.spec.ts; the emails and what they hold are
 * tests/functional/notifications/chat_waiting_emails.spec.ts.
 *
 * - T-NOT-008, the page: opened twice and with a HEAD it changes no row of any table and sets no
 *   chat cookie, in each of its states; for the shop's side it holds nothing of any chat or
 *   customer; every bad token gives the same `not_open` with 200, also while chat is off; a stale
 *   session gets it as a guest, with no redirect that could carry the token.
 * - T-NOT-008, the press: a stop, the same stop again, a restart and the same restart again, for a
 *   customer's token and for a shop's, signed out, with a made-up or malformed cookie, from a known
 *   browser, signed in as somebody else, and while chat is off; it needs no chat cookie and makes
 *   none; the repeat writes nothing; one chat's press changes no other chat's, and one shop's no
 *   other shop's nor its customers' emails; neither press changes how many emails an unproved
 *   address has had, or proves it.
 * - T-NOT-008, what a stop does to the emails, with the real check and the real send: a check that
 *   waits ends as `stopped`, an email already queued fails as `superseded`, and after a restart
 *   only the next message leads to an email; a chat stopped as a guest's stays stopped in the
 *   account it moves into.
 * - T-NOT-008, the tokens: a stop token opens no chat and an open token stops nothing; a changed
 *   token, one of another side, key or use, and one whose conversation or shop is gone, is 404 and
 *   writes nothing; the order of the checks, the members (T-SEC-003), the limits and a stale session
 *   (07 §3.3 row 3); and that no log line holds a token, an address or a name.
 *
 * `now()` is the start of a functional test's transaction. The limiter store commits on its own
 * connection, so each test deletes the keys it made (docs/10 §3.3).
 */

const LIST = '/api/v1/conversations'
const EMAILS = `${LIST}/emails`
const OPEN = `${LIST}/open`
const messagesPath = (conversationId: string) => `${LIST}/${conversationId}/messages`
const readPath = (conversationId: string) => `${LIST}/${conversationId}/read`
const pagePath = (token: string) => `/messages/emails/${token}`
const openPagePath = (token: string) => `/messages/open/${token}`

const DAY_MS = 24 * 60 * 60 * 1000
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS)

const key = () => hmacKeys.chatLink.release()
// The links as the emails sign them.
const customerLink = (conversationId: string) =>
  signStopLink(key(), { side: 'customer', conversationId })
const shopLink = (shopId: string) => signStopLink(key(), { side: 'shop', shopId })
const openLink = (conversationId: string) => signChatLink(key(), conversationId, inDays(6))

// A key that is not the test environment's `HMAC_KEY_CHAT_LINK`.
const OTHER_KEY = Buffer.alloc(32, 7)

type Dispatch = JobPayloads['notifications.dispatch'] & JobEnvelope
type Send = JobPayloads['notifications.send_email'] & JobEnvelope
type ReplyEvent = Extract<Dispatch, { event: 'chat.reply_waiting' }>
type ShopEvent = Extract<Dispatch, { event: 'chat.messages_waiting' }>

const SEO = { canonical: `${appUrl}/messages` }

async function forgetAll() {
  await forgetMade()
  await forgetChatGuests()
}

// The press: `client` sends `chatToken` as its chat cookie, or none when it is null.
const press = (client: Guest, chatToken: string | null, token: string, stopped: boolean) =>
  callWith(client, chatToken, 'POST', EMAILS, { token, stopped })

// A press with any body and query, for the cases that must be refused before the token is read.
const pressRaw = (client: Guest, chatToken: string | null, body: unknown, query = '') =>
  callWith(client, chatToken, 'POST', `${EMAILS}${query}`, body)

const statusOf = (answer: Promise<{ status: number }>) => answer.then((value) => value.status)

const fields = (body: { errors?: { field: string; code: string }[] }) =>
  (body.errors ?? []).map((item) => [item.field, item.code])

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

/*
 * A digest of every row of every table of the application and of the job queue (`pgboss.job`), with
 * each row's place in its table (`ctid`, and the partition for a job), so that a row written again
 * with the same values counts as a change too, and a job that was sent does. Two tables are left
 * out: `sessions`, which each request of a browser writes, and `rate_limits`, which an operation's
 * call limit writes on a connection of its own.
 */
async function rowsNow() {
  const tables = await db.rawQuery(
    `SELECT format('%I.%I', n.nspname, c.relname) AS name
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE has_table_privilege(c.oid, 'SELECT')
        AND ((n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT IN ('sessions', 'rate_limits'))
          OR (n.nspname = ? AND c.relname = 'job'))
      ORDER BY 1`,
    [JOB_SCHEMA]
  )
  const digests: Record<string, string> = {}
  for (const { name } of tables.rows as { name: string }[]) {
    const result = await db.rawQuery(
      `SELECT md5(COALESCE(string_agg(t.tableoid::text || t.ctid::text || t::text, '|'
                ORDER BY t.tableoid, t.ctid), '')) AS digest
         FROM ${name} t`
    )
    digests[name] = result.rows[0].digest as string
  }
  return digests
}

async function countOf(table: string) {
  const rows = await db.from(table).count('* as n')
  return Number(rows[0].n)
}

const chatRow = (id: string) => db.from('conversations').where('id', id).firstOrFail()
const stoppedOf = (id: string) =>
  chatRow(id).then((row) => (row.customer_emails_stopped_at as Date | null) !== null)
const shopRow = (shopId: string) => db.from('shop_chat_emails').where('shop_id', shopId).first()
const shopStopped = async (shopId: string) => {
  const row = await shopRow(shopId)
  return row ? (row.stopped_at as Date | null) !== null : false
}

// Where a row is in its table: a write, even of the same values, moves it.
async function placeOf(table: 'conversations' | 'shop_chat_emails', column: string, id: string) {
  const found = await db.rawQuery(`SELECT ctid::text AS place FROM ${table} WHERE ${column} = ?`, [
    id,
  ])
  return found.rows[0]?.place as string | undefined
}

async function listIds(client: Guest, chatToken: string | null) {
  const list = await callWith(client, chatToken, 'GET', LIST)
  if (list.status !== 200) throw new Error(`listMyConversations answered ${list.status}`)
  return (list.body.data as { id: string }[]).map((item) => item.id)
}

async function switchChatOff() {
  await setSetting('chat_enabled', false)
  resetChatEnabledCache()
}

// A browser that holds its `dn_chat` cookie in its jar, as a visit to a page sends it.
function holding(guest: ChatGuest): Guest {
  guest.client.browser.setCookie(chatCookieNow(), guest.token)
  return guest.client
}

// The members every page carries, which the page's own props are not.
const SHARED_PROPS = new Set([
  'errors',
  'flash',
  'support',
  'appUrl',
  'theme',
  'user',
  'current_staff',
  'seller_shops',
  'current_shop',
  'checkout',
  'cart_count',
  'chat',
  'request_id',
])

const ownProps = (page: Page | null) =>
  Object.fromEntries(Object.entries(page?.props ?? {}).filter(([name]) => !SHARED_PROPS.has(name)))

// An account's conversation and its first message.
async function accountChat(shopId: string, userId: string) {
  const conversation = await insertConversation(shopId, { customer_user_id: userId })
  const [message] = await db
    .table('conversation_messages')
    .insert(messageValues(conversation))
    .returning('id')
  return { id: conversation.id, messageId: message.id as string }
}

/*
 * Sita's guest chat with a shop, started in one browser, and a second shop's chat under the same
 * address: the second is the one that a press on the first's link must never touch.
 */
async function scene() {
  const shop = await activeShop()
  const otherShop = await activeShop()
  const email = `sita-${randomUUID()}@example.com`
  const starter = await chatGuest()
  const chat = await guestChat(shop.id, { started_visitor_id: starter.id, guest_email: email })
  const second = await guestChat(otherShop.id, {
    started_visitor_id: starter.id,
    guest_email: email,
  })
  return { shop, otherShop, email, starter, chat, second }
}

// A guest asked and the shop answered, the answer 11 minutes old and unread: the customer's side waits.
async function answeredGuest(shop?: Shop, values: Row = {}) {
  const owner = shop ?? (await activeShop())
  const starter = await chatGuest()
  const chat = await guestChat(owner.id, { started_visitor_id: starter.id, ...values })
  const authorId = await insertUser()
  await guestWrites(starter.id, chat.id)
  await shopWrites(owner.id, authorId, chat.id)
  await ageChat(chat.id, 11)
  return { shop: owner, starter, chat, authorId }
}

// A guest asked and nobody answered, the question 11 minutes old: the shop's side waits.
async function askedGuest(shop?: Shop, values: Row = {}) {
  const owner = shop ?? (await activeShop())
  const starter = await chatGuest()
  const chat = await guestChat(owner.id, { started_visitor_id: starter.id, ...values })
  await guestWrites(starter.id, chat.id)
  await ageChat(chat.id, 11)
  return { shop: owner, starter, chat }
}

// The check as a worker runs it.
async function runCheck(chatId: string, side: Side = 'customer') {
  await takeCheck(chatId, side)
  return checkMessageWaiting(chatId, side, null)
}

const replyEvents = async (chatId: string) => (await replyEventsOf(chatId)) as ReplyEvent[]
const shopEvents = async (shopId: string) => (await shopEventsOf(shopId)) as ShopEvent[]

// The tokens that stop nothing, each made from a conversation that exists.
const BAD_TOKENS: { name: string; token: (conversationId: string) => string }[] = [
  {
    name: 'another key',
    token: (id) => signStopLink(OTHER_KEY, { side: 'customer', conversationId: id }),
  },
  {
    name: 'a changed conversation',
    token: (id) => customerLink(id).replace(id, randomUUID()),
  },
  {
    name: 'the signature of the customer’s side under the shop’s letter',
    token: (id) => `s${customerLink(id).slice(1)}`,
  },
  {
    name: 'the shop’s signature under the customer’s letter, for the same ID',
    token: (id) => `c${signStopLink(key(), { side: 'shop', shopId: id }).slice(1)}`,
  },
  {
    name: 'a changed signature',
    token: (id) => {
      const token = customerLink(id)
      const at = token.lastIndexOf('.') + 11
      return `${token.slice(0, at)}${token[at] === 'A' ? 'B' : 'A'}${token.slice(at + 1)}`
    },
  },
  {
    name: 'an ID in upper case',
    token: (id) => customerLink(id).replace(id, id.toUpperCase()),
  },
  { name: 'a link that a mail program cut', token: (id) => customerLink(id).slice(0, -1) },
  { name: 'the open link of the same chat', token: (id) => openLink(id) },
  { name: 'the conversation’s ID alone', token: (id) => id },
]

type View = {
  state: 'known' | 'not_open'
  side: 'customer' | 'shop' | null
  shop_name: string | null
  stopped: boolean
}

const NOT_OPEN: View = { state: 'not_open', side: null, shop_name: null, stopped: false }
const known = (side: 'customer' | 'shop', shopName: string, stopped = false): View => ({
  state: 'known',
  side,
  shop_name: shopName,
  stopped,
})

type PageCase = {
  name: string
  // The browser that opens the page, the token of its link and what the page says.
  make: () => Promise<{ client: Guest; token: string; view: View }>
}

const PAGE_CASES: PageCase[] = [
  {
    name: 'a visitor, for a customer’s link',
    make: async () => {
      const s = await scene()
      return {
        client: await visitor(),
        token: customerLink(s.chat.id),
        view: known('customer', s.shop.name),
      }
    },
  },
  {
    name: 'a visitor, for a customer’s link whose emails are stopped',
    make: async () => {
      const s = await scene()
      await db
        .from('conversations')
        .where('id', s.chat.id)
        .update({ customer_emails_stopped_at: db.raw('now()') })
      return {
        client: await visitor(),
        token: customerLink(s.chat.id),
        view: known('customer', s.shop.name, true),
      }
    },
  },
  {
    name: 'the browser that started the chat',
    make: async () => {
      const s = await scene()
      return {
        client: holding(s.starter),
        token: customerLink(s.chat.id),
        view: known('customer', s.shop.name),
      }
    },
  },
  {
    name: 'a customer signed in as somebody else',
    make: async () => {
      const s = await scene()
      const { client } = await customer()
      return { client, token: customerLink(s.chat.id), view: known('customer', s.shop.name) }
    },
  },
  {
    name: 'the owner of an account’s chat',
    make: async () => {
      const shop = await activeShop()
      const { user, client } = await customer()
      const chat = await accountChat(shop.id, user.id)
      return { client, token: customerLink(chat.id), view: known('customer', shop.name) }
    },
  },
  {
    name: 'a visitor, for a customer’s link while chat is off',
    make: async () => {
      const s = await scene()
      await switchChatOff()
      return {
        client: await visitor(),
        token: customerLink(s.chat.id),
        view: known('customer', s.shop.name),
      }
    },
  },
  {
    name: 'a visitor, for the shop’s link',
    make: async () => {
      const s = await scene()
      return {
        client: await visitor(),
        token: shopLink(s.shop.id),
        view: known('shop', s.shop.name),
      }
    },
  },
  {
    name: 'a visitor, for the shop’s link when its row says the emails go',
    make: async () => {
      const s = await scene()
      await db.table('shop_chat_emails').insert({ shop_id: s.shop.id })
      return {
        client: await visitor(),
        token: shopLink(s.shop.id),
        view: known('shop', s.shop.name),
      }
    },
  },
  {
    name: 'a visitor, for the shop’s link whose emails are stopped',
    make: async () => {
      const s = await scene()
      await db.table('shop_chat_emails').insert({ shop_id: s.shop.id, stopped_at: db.raw('now()') })
      return {
        client: await visitor(),
        token: shopLink(s.shop.id),
        view: known('shop', s.shop.name, true),
      }
    },
  },
  {
    name: 'a visitor, for the shop’s link while chat is off and the shop is suspended',
    make: async () => {
      const s = await scene()
      await switchChatOff()
      await setShopStatus(s.shop.id, 'suspended')
      return {
        client: await visitor(),
        token: shopLink(s.shop.id),
        view: known('shop', s.shop.name),
      }
    },
  },
  {
    name: 'anyone, for a conversation that is gone',
    make: async () => ({
      client: await visitor(),
      token: customerLink(randomUUID()),
      view: NOT_OPEN,
    }),
  },
  {
    name: 'anyone, for a shop that is gone',
    make: async () => ({ client: await visitor(), token: shopLink(randomUUID()), view: NOT_OPEN }),
  },
]

test.group('T-NOT-008 the page of a stop link', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test(
    'T-NOT-008 the page opened twice and with a HEAD changes no row of any table and sets no chat cookie: {name}'
  )
    .with(PAGE_CASES)
    .run(async ({ assert }, { make }) => {
      const { client, token, view } = await make()
      const path = pagePath(token)
      const before = await rowsNow()
      // The control: the digest sees the tables that a press writes, and the jobs.
      assert.includeMembers(Object.keys(before), [
        'public.conversations',
        'public.shop_chat_emails',
        `${JOB_SCHEMA}.job`,
      ])

      for (const visit of ['first', 'second']) {
        const page = await html(client, path)
        assert.equal(page.status, 200, visit)
        assert.isNull(page.headers.get('location'))
        assert.equal(page.page?.component, 'storefront/chat_emails')
        assert.deepEqual(ownProps(page.page), { ...view, seo: SEO }, visit)
        assert.notInclude(JSON.stringify(page.page?.props), token, 'no prop holds the token')
        assert.include(cacheControl(page), 'private')
        assert.include(cacheControl(page), 'no-store')
        assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
        assert.equal(page.headers.get('x-robots-tag'), 'noindex')
        assert.lengthOf(chatCookies(page), 0, 'the page sets no chat cookie')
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

  test('T-NOT-008 the shop’s page says nothing of any chat or customer', async ({ assert }) => {
    const s = await scene()
    await guestWrites(s.starter.id, s.chat.id)
    const client = await visitor()
    const page = await html(client, pagePath(shopLink(s.shop.id)))
    assert.equal(page.status, 200)
    assert.deepEqual(Object.keys(ownProps(page.page)).sort(), [
      'seo',
      'shop_name',
      'side',
      'state',
      'stopped',
    ])
    const everything = JSON.stringify(page.page?.props) + page.markup
    // The two messages of the chat are written for this test, and none of their words is on the page.
    const words = ['Is it still in stock?', 'Is this kurta still in stock?']
    for (const secret of [
      s.chat.id,
      s.chat.guestEmail,
      'Sita Shrestha',
      s.starter.token,
      ...words,
    ]) {
      assert.notInclude(everything, secret)
    }
  })

  test('T-NOT-008 every bad token gives the same not_open with 200, also while chat is off', async ({
    assert,
  }) => {
    const s = await scene()
    const client = await visitor()
    const tokens = [
      ...BAD_TOKENS.map(({ name, token }) => ({ name, token: token(s.chat.id) })),
      { name: 'a made-up segment', token: 'x'.repeat(60) },
      { name: 'one character', token: 'x' },
    ]
    for (const off of [false, true]) {
      if (off) await switchChatOff()
      for (const { name, token } of tokens) {
        const page = await html(client, pagePath(token))
        assert.equal(page.status, 200, name)
        assert.deepEqual(ownProps(page.page), { ...NOT_OPEN, seo: SEO }, name)
        assert.equal(page.headers.get('referrer-policy'), 'no-referrer', name)
        assert.include(cacheControl(page), 'no-store', name)
        assert.lengthOf(chatCookies(page), 0, name)
      }
    }
    // The control: the link that verifies gives the page for what it names, also while chat is off.
    const page = await html(client, pagePath(customerLink(s.chat.id)))
    assert.deepEqual(ownProps(page.page), { ...known('customer', s.shop.name), seo: SEO })
  })

  test('T-NOT-008 a stale session goes on as a guest’s on the page and on the press, and no redirect carries the link [07 §3.3 row 3]', async ({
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

    const reader = await staleClient()
    const view = await html(reader.client, pagePath(customerLink(s.chat.id)))
    assert.equal(view.status, 200)
    assert.isNull(view.headers.get('location'), 'no redirect, so no return_to')
    assert.deepEqual(ownProps(view.page), { ...known('customer', s.shop.name), seo: SEO })
    assert.isNull(view.page?.props.user)
    assert.lengthOf(await sessionsOf(reader.user.id), 0, 'the stale session was ended')

    // The press: no 401 and no cookie, the guest's answer.
    const presser = await staleClient()
    const stopped = await press(presser.client, null, customerLink(s.chat.id), true)
    assert.equal(stopped.status, 200, stopped.text)
    assert.deepEqual(stopped.body, { data: { stopped: true } })
    assert.lengthOf(chatCookies(stopped), 0)
    assert.isNull(stopped.headers.get('location'))
    assert.lengthOf(await sessionsOf(presser.user.id), 0)
    assert.isTrue(await stoppedOf(s.chat.id))
  })
})

// Where each target is stopped, and what a test does to read or to prepare it.
type Target = {
  name: string
  token: () => string
  stopped: () => Promise<boolean>
  // The row that a press writes, for the test that a repeat writes nothing.
  place: () => Promise<string | undefined>
}

async function targets() {
  const s = await scene()
  const list: Target[] = [
    {
      name: 'a customer’s token',
      token: () => customerLink(s.chat.id),
      stopped: () => stoppedOf(s.chat.id),
      place: () => placeOf('conversations', 'id', s.chat.id),
    },
    {
      name: 'a shop’s token',
      token: () => shopLink(s.shop.id),
      stopped: () => shopStopped(s.shop.id),
      place: () => placeOf('shop_chat_emails', 'shop_id', s.shop.id),
    },
  ]
  return { s, list }
}

type CallerCase = {
  name: string
  make: () => Promise<{ client: Guest; chatToken: string | null; accountId?: string }>
}

const CALLERS: CallerCase[] = [
  {
    name: 'a visitor with no cookie',
    make: async () => ({ client: await visitor(), chatToken: null }),
  },
  {
    name: 'a visitor with a well-formed cookie that no row holds',
    make: async () => {
      const token = newChatToken()
      limitKeyOf(token)
      return { client: await visitor(), chatToken: token }
    },
  },
  {
    name: 'a visitor with a malformed cookie',
    make: async () => ({ client: await visitor(), chatToken: 'not-a-token' }),
  },
  {
    name: 'a known guest browser',
    make: async () => {
      const guest = await chatGuest()
      return { client: guest.client, chatToken: guest.token }
    },
  },
  {
    name: 'a customer signed in as somebody else',
    make: async () => {
      const { user, client } = await customer()
      return { client, chatToken: null, accountId: user.id }
    },
  },
  {
    name: 'a customer signed in, whose browser also holds a guest cookie',
    make: async () => {
      const { user, client } = await customer()
      const guest = await chatGuest()
      return { client, chatToken: guest.token, accountId: user.id }
    },
  },
]

test.group('T-NOT-008 the press on a stop link', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test(
    'T-NOT-008 {name}: a stop, the same stop again, a restart and the same restart again, for both tokens, with chat on and while it is off, with no cookie set'
  )
    .with(CALLERS)
    .run(async ({ assert }, { make }) => {
      const { client, chatToken } = await make()
      const { list } = await targets()
      const visitors = await countOf('chat_visitors')
      const openings = await countOf('chat_visitor_openings')

      for (const off of [false, true]) {
        if (off) await switchChatOff()
        for (const target of list) {
          const label = `${target.name}${off ? ' while chat is off' : ''}`
          assert.isFalse(await target.stopped(), `${label}: it starts going`)

          const stop = await press(client, chatToken, target.token(), true)
          assert.equal(stop.status, 200, `${label}: ${stop.text}`)
          assert.deepEqual(stop.body, { data: { stopped: true } }, label)
          assert.lengthOf(chatCookies(stop), 0, label)
          assert.isTrue(await target.stopped(), `${label}: stopped`)

          // The same press again is one state, and writes nothing: the row stays where it is.
          const place = await target.place()
          const again = await press(client, chatToken, target.token(), true)
          assert.equal(again.status, 200, again.text)
          assert.deepEqual(again.body, { data: { stopped: true } }, label)
          assert.isTrue(await target.stopped())
          assert.equal(await target.place(), place, `${label}: a repeat writes nothing`)

          const start = await press(client, chatToken, target.token(), false)
          assert.equal(start.status, 200, `${label}: ${start.text}`)
          assert.deepEqual(start.body, { data: { stopped: false } }, label)
          assert.lengthOf(chatCookies(start), 0, label)
          assert.isFalse(await target.stopped(), `${label}: going again`)

          const startPlace = await target.place()
          const startAgain = await press(client, chatToken, target.token(), false)
          assert.equal(startAgain.status, 200, startAgain.text)
          assert.deepEqual(startAgain.body, { data: { stopped: false } }, label)
          assert.equal(await target.place(), startPlace, `${label}: a repeat writes nothing`)
        }
      }
      assert.equal(await countOf('chat_visitors'), visitors, 'no browser’s row was made')
      assert.equal(await countOf('chat_visitor_openings'), openings, 'nothing was opened')
    })

  test('T-NOT-008 a press for a chat of an account works for its owner, for a visitor and for another customer, and gives no access to it', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const { user, client: owner } = await customer()
    const chat = await accountChat(shop.id, user.id)
    const { client: other } = await customer()
    const reader = await chatGuest()
    for (const [who, client, chatToken] of [
      ['the owner', owner, null],
      ['a visitor', await visitor(), null],
      ['another customer', other, null],
      ['a guest browser', reader.client, reader.token],
    ] as const) {
      assert.equal(await statusOf(press(client, chatToken, customerLink(chat.id), true)), 200, who)
      assert.isTrue(await stoppedOf(chat.id), who)
      assert.equal(await statusOf(press(client, chatToken, customerLink(chat.id), false)), 200, who)
      assert.isFalse(await stoppedOf(chat.id), who)
    }
    // The press gave the guest browser nothing of the account's chat.
    assert.deepEqual(await listIds(reader.client, reader.token), [])
    assert.equal(
      await statusOf(callWith(reader.client, reader.token, 'GET', messagesPath(chat.id))),
      404
    )
  })

  test('T-NOT-008 a press by a known browser renews no cookie and moves no last_seen_at, and takes one point of chat_guest; a visitor takes one of chat_guest_ip, and a customer none of the two', async ({
    assert,
  }) => {
    const s = await scene()
    const link = customerLink(s.chat.id)
    const reader = await chatGuest()
    await db
      .from('chat_visitors')
      .where('id', reader.id)
      .update({ last_seen_at: db.raw(`now() - interval '2 days'`) })
    const seenBefore = await db.from('chat_visitors').where('id', reader.id).first()
    const viaKnown = await press(reader.client, reader.token, link, true)
    assert.equal(viaKnown.status, 200, viaKnown.text)
    assert.lengthOf(chatCookies(viaKnown), 0)
    const seenAfter = await db.from('chat_visitors').where('id', reader.id).first()
    assert.equal(
      (seenAfter.last_seen_at as Date).getTime(),
      (seenBefore.last_seen_at as Date).getTime()
    )
    assert.equal(await pointsOf('chat_guest', reader.hash.toString('hex')), 1)
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(reader.client.ip)))

    const bare = await visitor()
    assert.equal(await statusOf(press(bare, null, link, true)), 200)
    assert.equal(await pointsOf('chat_guest_ip', clientNetwork(bare.ip)), 1)

    // A customer whose browser also holds a known guest cookie: the cookie is not even read.
    const { user, client } = await customer()
    const held = await chatGuest()
    assert.equal(await statusOf(press(client, held.token, link, true)), 200)
    assert.isNull(await pointsOf('chat_guest', held.hash.toString('hex')))
    assert.isNull(await pointsOf('chat_guest_ip', clientNetwork(client.ip)))
    assert.equal(await pointsOf('api_user', user.id), 1)
  })

  test('T-NOT-008 one chat’s press changes no other chat: another chat of the same customer still emails, and so does the same chat of another shop', async ({
    assert,
  }) => {
    const shopA = await activeShop()
    const shopB = await activeShop()
    const email = `sita-${randomUUID()}@example.com`
    const first = await answeredGuest(shopA, { guest_email: email })
    const second = await answeredGuest(shopB, { guest_email: email })
    const third = await answeredGuest(shopA)
    const before = {
      second: await placeOf('conversations', 'id', second.chat.id),
      third: await placeOf('conversations', 'id', third.chat.id),
    }

    assert.equal(
      await statusOf(press(await visitor(), null, customerLink(first.chat.id), true)),
      200
    )
    assert.isTrue(await stoppedOf(first.chat.id))
    assert.isFalse(await stoppedOf(second.chat.id))
    assert.isFalse(await stoppedOf(third.chat.id))
    assert.equal(await placeOf('conversations', 'id', second.chat.id), before.second)
    assert.equal(await placeOf('conversations', 'id', third.chat.id), before.third)
    assert.notExists(await shopRow(shopA.id), 'the customer’s press makes no shop row')

    assert.equal(await runCheck(first.chat.id), 'stopped')
    assert.equal(await runCheck(second.chat.id), 'emailed')
    assert.equal(await runCheck(third.chat.id), 'emailed')
    assert.lengthOf(await replyEvents(first.chat.id), 0)
    assert.lengthOf(await replyEvents(second.chat.id), 1)
    assert.lengthOf(await replyEvents(third.chat.id), 1)
  })

  test('T-NOT-008 one shop’s press stops that shop’s chat emails and no other shop’s, and not what its customers are told', async ({
    assert,
  }) => {
    const shopA = await activeShop()
    const shopB = await activeShop()
    // Each shop has a chat that waits for it, and shop A one that waits for its customer too.
    const askedA = await askedGuest(shopA)
    const askedB = await askedGuest(shopB)
    const answeredA = await answeredGuest(shopA)
    await db.table('shop_chat_emails').insert({ shop_id: shopB.id })
    const conversationsBefore = await placeOf('conversations', 'id', answeredA.chat.id)
    const rowB = await placeOf('shop_chat_emails', 'shop_id', shopB.id)

    assert.equal(await statusOf(press(await visitor(), null, shopLink(shopA.id), true)), 200)
    assert.isTrue(await shopStopped(shopA.id))
    assert.isFalse(await shopStopped(shopB.id))
    assert.equal(
      await placeOf('shop_chat_emails', 'shop_id', shopB.id),
      rowB,
      'shop B is untouched'
    )
    assert.equal(
      await placeOf('conversations', 'id', answeredA.chat.id),
      conversationsBefore,
      'no conversation is touched'
    )

    assert.equal(await runCheck(askedA.chat.id, 'shop'), 'stopped')
    assert.equal(await runCheck(askedB.chat.id, 'shop'), 'emailed')
    assert.lengthOf(await shopEvents(shopA.id), 0)
    assert.lengthOf(await shopEvents(shopB.id), 1)
    // The customers' emails are not the shop's: they go on.
    assert.equal(await runCheck(answeredA.chat.id), 'emailed')
  })

  test('T-NOT-008 the first press of a shop makes its row, also a restart, which leaves it going, and a later stop keeps writing the one row', async ({
    assert,
  }) => {
    const s = await scene()
    const client = await visitor()
    assert.notExists(await shopRow(s.shop.id))

    assert.equal(await statusOf(press(client, null, shopLink(s.shop.id), false)), 200)
    const made = await shopRow(s.shop.id)
    assert.isNotNull(made)
    assert.isNull(made.stopped_at)
    assert.isNull(made.emailed_at)
    assert.isFalse(await shopStopped(s.shop.id))

    // The same restart again writes nothing, and a stop then changes the one row.
    const place = await placeOf('shop_chat_emails', 'shop_id', s.shop.id)
    assert.equal(await statusOf(press(client, null, shopLink(s.shop.id), false)), 200)
    assert.equal(await placeOf('shop_chat_emails', 'shop_id', s.shop.id), place)
    assert.equal(await statusOf(press(client, null, shopLink(s.shop.id), true)), 200)
    assert.isTrue(await shopStopped(s.shop.id))
    assert.equal(await countOf('shop_chat_emails'), 1)
  })

  test('T-NOT-008 neither press changes how many emails an unproved address has had, or proves the address, and a restart gives none back', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const email = `sita-${randomUUID()}@example.com`
    const used = await answeredGuest(shop, { guest_email: email, customer_unproved_emails: 3 })
    const other = await activeShop()
    const sibling = await guestChat(other.id, {
      started_visitor_id: used.starter.id,
      guest_email: email,
      customer_unproved_emails: 1,
    })
    await db.table('shop_chat_emails').insert({ shop_id: shop.id, emailed_at: db.raw('now()') })
    const total = () =>
      db
        .rawQuery(
          `SELECT sum(customer_unproved_emails)::int AS total FROM conversations WHERE guest_email = ?`,
          [email]
        )
        .then((result) => result.rows[0].total as number)
    const columns = async (id: string) => {
      const row = await chatRow(id)
      return {
        count: row.customer_unproved_emails,
        proved: row.guest_email_proved_at,
        emailed: row.customer_emailed_at,
        read: row.customer_read_at,
      }
    }
    const before = { used: await columns(used.chat.id), sibling: await columns(sibling.id) }
    const shopBefore = await shopRow(shop.id)
    assert.equal(await total(), 4)

    const client = await visitor()
    for (const token of [customerLink(used.chat.id), shopLink(shop.id)]) {
      assert.equal(await statusOf(press(client, null, token, true)), 200)
      assert.equal(await total(), 4)
      assert.equal(await statusOf(press(client, null, token, false)), 200)
      assert.equal(await total(), 4)
    }
    assert.deepEqual(await columns(used.chat.id), before.used)
    assert.deepEqual(await columns(sibling.id), before.sibling)
    const afterUsed = await columns(used.chat.id)
    assert.isNull(afterUsed.proved, 'a press proves nothing')
    const shopAfter = await shopRow(shop.id)
    assert.deepEqual(shopAfter.emailed_at, shopBefore!.emailed_at)

    // The three emails of the address were used: stopping and starting again does not bring one back.
    assert.equal(await runCheck(used.chat.id), 'address_limit')
    assert.lengthOf(await replyEvents(used.chat.id), 0)
  })
})

// What a stop does to the emails, with the real check and the real send.
test.group('T-NOT-008 a stop is kept by the check and by the send', (group) => {
  let emails: ReturnType<typeof captureEmails>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await chatSwitchedOn()
    emails = captureEmails()
    return () => {
      emails.restore()
      resetChatEnabledCache()
    }
  })
  group.each.teardown(forgetAll)

  const sendJobsOf = async (deliveryIds: string[]) => {
    const jobs = await queued<Send>('notifications.send_email')
    return deliveryIds.map((id) => {
      const found = jobs.filter((job) => job.data.delivery_id === id)
      if (found.length !== 1) throw new Error(`dispatch queued ${found.length} send jobs for a row`)
      return found[0].data
    })
  }

  // Dispatches an event; returns its rows and their send jobs.
  async function dispatched(event: Dispatch) {
    const outcome = await dispatchNotification(event)
    if (outcome.kind !== 'queued') {
      throw new Error(`dispatch gave ${outcome.kind === 'dropped' ? outcome.reason : outcome.kind}`)
    }
    return { deliveryIds: outcome.deliveryIds, sends: await sendJobsOf(outcome.deliveryIds) }
  }

  const STOP_LINK = /\/messages\/emails\/([\w.-]+)/

  test('T-NOT-008 a customer’s stop ends the check that waits as stopped, and after a restart only the next message leads to an email', async ({
    assert,
  }) => {
    const s = await answeredGuest()
    const client = await visitor()
    assert.lengthOf(await waitingChecks(s.chat.id, 'customer'), 1, 'the answer sent a check')

    assert.equal(await statusOf(press(client, null, customerLink(s.chat.id), true)), 200)
    assert.equal(await runCheck(s.chat.id), 'stopped')
    assert.lengthOf(await replyEvents(s.chat.id), 0, 'no email was claimed')
    assert.lengthOf(
      await waitingChecks(s.chat.id, 'customer'),
      0,
      'the check did not send itself again'
    )

    // Starting again sends nothing by itself: no check, no event.
    assert.equal(await statusOf(press(client, null, customerLink(s.chat.id), false)), 200)
    assert.lengthOf(await waitingChecks(s.chat.id, 'customer'), 0)
    assert.lengthOf(await replyEvents(s.chat.id), 0)
    const unclaimed = await chatRow(s.chat.id)
    assert.isNull(unclaimed.customer_emailed_at)

    // The next message does.
    await shopWrites(s.shop.id, s.authorId, s.chat.id)
    assert.lengthOf(await waitingChecks(s.chat.id, 'customer'), 1)
    await ageChat(s.chat.id, 11)
    assert.equal(await runCheck(s.chat.id), 'emailed')
    assert.lengthOf(await replyEvents(s.chat.id), 1)
  })

  test('T-NOT-008 a shop’s stop ends the check that waits as stopped, and after a restart only the next message leads to an email', async ({
    assert,
  }) => {
    const s = await askedGuest()
    const client = await visitor()
    assert.lengthOf(await waitingChecks(s.chat.id, 'shop'), 1, 'the question sent a check')

    assert.equal(await statusOf(press(client, null, shopLink(s.shop.id), true)), 200)
    assert.equal(await runCheck(s.chat.id, 'shop'), 'stopped')
    assert.lengthOf(await shopEvents(s.shop.id), 0)
    assert.lengthOf(await waitingChecks(s.chat.id, 'shop'), 0)

    assert.equal(await statusOf(press(client, null, shopLink(s.shop.id), false)), 200)
    assert.lengthOf(await waitingChecks(s.chat.id, 'shop'), 0)
    assert.lengthOf(await shopEvents(s.shop.id), 0)
    assert.isNull((await shopRow(s.shop.id))!.emailed_at)

    await guestWrites(s.starter.id, s.chat.id)
    assert.lengthOf(await waitingChecks(s.chat.id, 'shop'), 1)
    await ageChat(s.chat.id, 11)
    assert.equal(await runCheck(s.chat.id, 'shop'), 'emailed')
    assert.lengthOf(await shopEvents(s.shop.id), 1)
  })

  test('T-NOT-008 an email that was queued before a customer’s stop fails as superseded and sends nothing, and the link in an email that did go stops the next', async ({
    assert,
  }) => {
    const s = await answeredGuest()
    assert.equal(await runCheck(s.chat.id), 'emailed')
    const [event] = await replyEvents(s.chat.id)
    const { deliveryIds, sends } = await dispatched(event)
    assert.lengthOf(deliveryIds, 1)

    assert.equal(await statusOf(press(await visitor(), null, customerLink(s.chat.id), true)), 200)
    assert.deepEqual(await sendEmail(sends[0]), { kind: 'failed', reason: 'superseded' })
    const row = await db.from('notification_deliveries').where('id', deliveryIds[0]).firstOrFail()
    assert.include(row, { status: 'failed', attempts: 1, last_error: 'superseded' })
    assert.lengthOf(emails.fake.sent, 0)

    // After a restart the failed email is not sent, and the next message gives an email that is.
    assert.equal(await statusOf(press(await visitor(), null, customerLink(s.chat.id), false)), 200)
    const again = await sendEmail(sends[0])
    assert.equal(again.kind, 'not_queued')
    assert.lengthOf(emails.fake.sent, 0)
    await ageChat(s.chat.id, 61)
    await shopWrites(s.shop.id, s.authorId, s.chat.id)
    await ageChat(s.chat.id, 11)
    assert.equal(await runCheck(s.chat.id), 'emailed')
    const claimed = await replyEvents(s.chat.id)
    const next = claimed[1]
    const second = await dispatched(next)
    const sent = await sendEmail(second.sends[0])
    assert.equal(sent.kind, 'sent')
    assert.lengthOf(emails.fake.sent, 1)

    // The email's own link is the stop link of this chat, the message's List-Unsubscribe, and it works.
    const message = emails.fake.sent[0]
    const token = STOP_LINK.exec(message.text)![1]
    assert.deepEqual(verifyStopLink(key(), token), {
      side: 'customer',
      conversationId: s.chat.id,
    })
    assert.equal(message.listUnsubscribe, new URL(pagePath(token), appUrl).toString())
    const page = await html(await visitor(), pagePath(token))
    assert.deepEqual(ownProps(page.page), { ...known('customer', s.shop.name), seo: SEO })
    assert.equal(await statusOf(press(await visitor(), null, token, true)), 200)
    assert.isTrue(await stoppedOf(s.chat.id))
  })

  test('T-NOT-008 an email to the shop that was queued before its stop fails as superseded for the owner and for the contact address, and sends nothing', async ({
    assert,
  }) => {
    const s = await askedGuest()
    assert.equal(await runCheck(s.chat.id, 'shop'), 'emailed')
    const [event] = await shopEvents(s.shop.id)
    const { deliveryIds, sends } = await dispatched(event)
    assert.lengthOf(deliveryIds, 2, 'one email for the owner and one for the contact address')

    assert.equal(await statusOf(press(await visitor(), null, shopLink(s.shop.id), true)), 200)
    for (const [index, send] of sends.entries()) {
      assert.deepEqual(await sendEmail(send), { kind: 'failed', reason: 'superseded' })
      const row = await db
        .from('notification_deliveries')
        .where('id', deliveryIds[index])
        .firstOrFail()
      assert.include(row, { status: 'failed', attempts: 1, last_error: 'superseded' })
    }
    assert.lengthOf(emails.fake.sent, 0)
  })

  test('T-NOT-008 a chat stopped as a guest’s stays stopped in the account it moves into, and the same link starts it again', async ({
    assert,
  }) => {
    const user = await UserFactory.create()
    await user.refresh()
    const s = await answeredGuest(undefined, { guest_email: user.email })
    assert.equal(await statusOf(press(await visitor(), null, customerLink(s.chat.id), true)), 200)

    const moved = await adoptGuestConversations(user.id)
    assert.equal(moved.moved, 1)
    const row = await chatRow(s.chat.id)
    assert.equal(row.customer_user_id, user.id)
    assert.isNotNull(row.customer_emails_stopped_at, 'the choice moved with the chat')
    assert.equal(await runCheck(s.chat.id), 'stopped')
    assert.lengthOf(await replyEvents(s.chat.id), 0)

    // The same link still names the chat, now an account's, and starts its emails again.
    assert.equal(await statusOf(press(await visitor(), null, customerLink(s.chat.id), false)), 200)
    assert.isFalse(await stoppedOf(s.chat.id))
    await shopWrites(s.shop.id, s.authorId, s.chat.id)
    await ageChat(s.chat.id, 11)
    assert.equal(await runCheck(s.chat.id), 'emailed')
    assert.lengthOf(await replyEvents(s.chat.id), 1)
  })
})

test.group('T-NOT-008 the tokens and the checks of a press', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-NOT-008 a stop token opens no chat, and an open token stops nothing', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    const asReader = (method: string, path: string, body?: unknown) =>
      callWith(reader.client, reader.token, method, path, body)
    const unknown = await asReader('GET', messagesPath(randomUUID()))
    assert.equal(unknown.status, 404)

    // The stop tokens, pressed on the operation that opens a chat and read on its page.
    for (const token of [customerLink(s.chat.id), shopLink(s.shop.id)]) {
      const refused = await asReader('POST', OPEN, { token })
      assert.equal(refused.status, 404, refused.text)
      assert.deepEqual(withoutRequestId(refused.body), withoutRequestId(unknown.body))
      const page = await html(await visitor(), openPagePath(token))
      assert.equal(ownProps(page.page).state, 'not_open')
    }
    assert.equal(await countOf('chat_visitor_openings'), 0)
    // Pressed on its own operation it stops, and still opens nothing, whoever pressed it.
    assert.equal(
      await statusOf(press(reader.client, reader.token, customerLink(s.chat.id), true)),
      200
    )
    assert.deepEqual(await listIds(reader.client, reader.token), [])
    for (const [method, path, body] of [
      ['GET', messagesPath(s.chat.id), undefined],
      ['POST', messagesPath(s.chat.id), { client_message_id: randomUUID(), body: 'Not mine' }],
      ['POST', readPath(s.chat.id), { last_message_id: s.chat.messageId }],
    ] as const) {
      assert.equal(await statusOf(asReader(method, path, body)), 404, `${method} ${path}`)
    }
    assert.equal(await countOf('chat_visitor_openings'), 0)

    // The open tokens, pressed on the operation that stops: 404, and nothing stops.
    const other = await scene()
    const before = await rowsNow()
    for (const token of [openLink(other.chat.id), openLink(other.second.id)]) {
      const refused = await press(reader.client, reader.token, token, true)
      assert.equal(refused.status, 404, refused.text)
      assert.deepEqual(withoutRequestId(refused.body), withoutRequestId(unknown.body))
      const page = await html(await visitor(), pagePath(token))
      assert.deepEqual(ownProps(page.page), { ...NOT_OPEN, seo: SEO })
    }
    assert.isFalse(await stoppedOf(other.chat.id))
    assert.isFalse(await stoppedOf(other.second.id))
    assert.deepEqual(await rowsNow(), before, 'nothing was written')
  })

  test('T-NOT-008 a changed token, a token of another side, key or use, and one whose chat or shop is gone answer the one 404, write nothing and set no cookie, also while chat is off', async ({
    assert,
  }) => {
    const s = await scene()
    const client = await visitor()
    const guest = await chatGuest()
    const unknown = await press(client, null, 'x'.repeat(40), true)
    assert.equal(unknown.status, 404, unknown.text)
    const links = [
      ...BAD_TOKENS.map(({ name, token }) => ({ name, token: token(s.chat.id) })),
      { name: 'a chat that is gone', token: customerLink(randomUUID()) },
      { name: 'a shop that is gone', token: shopLink(randomUUID()) },
      { name: 'an empty-looking segment', token: '.' },
    ]

    // One digest for each state of the switch: turning chat off writes the settings table.
    for (const off of [false, true]) {
      if (off) await switchChatOff()
      const before = await rowsNow()
      for (const { name, token } of links) {
        for (const stopped of [true, false]) {
          for (const answer of [
            await press(client, null, token, stopped),
            await press(guest.client, guest.token, token, stopped),
          ]) {
            assert.equal(answer.status, 404, `${name}: ${answer.text}`)
            assert.deepEqual(withoutRequestId(answer.body), withoutRequestId(unknown.body), name)
            assert.lengthOf(chatCookies(answer), 0, name)
          }
        }
      }
      assert.deepEqual(
        await rowsNow(),
        before,
        `nothing was written, not even a shop’s row${off ? ', while chat is off' : ''}`
      )
    }
    assert.notExists(await shopRow(s.shop.id))
    assert.isFalse(await stoppedOf(s.chat.id))
  })

  test('T-NOT-008 the order of the checks: the call limit, the query, the members and then the token, and never a 401 or a 503', async ({
    assert,
  }) => {
    const s = await scene()
    const link = customerLink(s.chat.id)
    const bad = customerLink(randomUUID())
    const client = await visitor()
    const limited = await visitor()
    const { client: signedIn } = await customer()
    const before = await rowsNow()

    // Past the limit it is 429 whatever else is wrong, and no cookie is given.
    const limit = rateLimitKey('chat_guest_ip', clientNetwork(limited.ip))
    await rateLimiter('chat_guest_ip').set(limit, 60, '1 minute')
    const refused = await pressRaw(limited, null, { token: bad, stopped: 'yes', extra: 1 })
    assert.equal(refused.status, 429, refused.text)
    assert.lengthOf(chatCookies(refused), 0)

    // A bad query with a body that is wrong in every way: the query is refused first.
    const query = await pressRaw(client, null, { token: bad, stopped: 'yes', extra: 1 }, '?token=x')
    assert.equal(query.status, 400, query.text)
    assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')
    const cases: [string, unknown, string[][]][] = [
      [
        'another member',
        { token: bad, stopped: true, conversation_id: s.chat.id },
        [['conversation_id', 'unknown_field']],
      ],
      [
        'a shop’s ID',
        { token: bad, stopped: true, shop_id: s.shop.id },
        [['shop_id', 'unknown_field']],
      ],
      ['no token', { stopped: true }, [['token', 'required']]],
      ['an empty token', { token: '', stopped: true }, [['token', 'required']]],
      ['no state', { token: bad }, [['stopped', 'required']]],
      ['a state that is text', { token: bad, stopped: 'true' }, [['stopped', 'boolean']]],
      ['a state that is a number', { token: bad, stopped: 1 }, [['stopped', 'boolean']]],
      [
        'a token past the longest address',
        { token: 'x'.repeat(201), stopped: true },
        [['token', 'max_length']],
      ],
    ]
    for (const [label, body, expected] of cases) {
      const answer = await pressRaw(client, null, body)
      assert.equal(answer.status, 422, `${label}: ${answer.text}`)
      assert.deepEqual(fields(answer.body), expected, label)
      assert.lengthOf(chatCookies(answer), 0, label)
    }
    // A signed-in caller's members are read too.
    const extra = await pressRaw(signedIn, null, {
      token: link,
      stopped: true,
      conversation_id: 'x',
    })
    assert.equal(extra.status, 422, extra.text)
    assert.deepEqual(await rowsNow(), before, 'no refusal wrote anything')
    // Only then the token, with no cookie, no user and chat off: not 401, not 503. Turning chat off
    // writes the settings table, so the digest of this state is taken after it.
    await switchChatOff()
    const off = await rowsNow()
    assert.equal(await statusOf(press(client, null, bad, true)), 404)
    assert.deepEqual(await rowsNow(), off, 'the 404 wrote nothing either')
    assert.isFalse(await stoppedOf(s.chat.id))
  })

  test(
    'T-NOT-008 an account that may not sign in, {status}, is refused first on the page and the press, its session ends, and the same link works at the next visit [07 §3.3 row 1]'
  )
    .with([{ status: 'suspended' }, { status: 'deactivated' }])
    .run(async ({ assert }, { status }) => {
      const s = await scene()
      const token = customerLink(s.chat.id)
      const sessionsOf = (userId: string) => db.from('sessions').where('user_id', userId)
      const refuse = async () => {
        const { user, client } = await customer()
        await db
          .from('users')
          .where('id', user.id)
          .update(
            status === 'deactivated'
              ? { status, deletion_requested_at: db.raw('now()') }
              : { status }
          )
        assert.lengthOf(await sessionsOf(user.id), 1, 'the account has a session before')
        return { user, client }
      }

      // The page: the sign-in page, with no part of the link, and nothing of the chat is shown.
      const reader = await refuse()
      const redirected = await html(reader.client, pagePath(token))
      assert.equal(redirected.status, 302)
      assert.equal(redirected.headers.get('location'), '/login')
      assert.isNull(redirected.page)
      assert.lengthOf(await sessionsOf(reader.user.id), 0, 'the session ended')
      const next = await html(reader.client, pagePath(token))
      assert.equal(next.status, 200)
      assert.deepEqual(ownProps(next.page), { ...known('customer', s.shop.name), seo: SEO })
      assert.isNull(next.page?.props.user)

      // The press: 403, nothing stops, and after a visit that brings the new session's token it works.
      const presser = await refuse()
      const refused = await press(presser.client, null, token, true)
      assert.equal(refused.status, 403, refused.text)
      assert.equal(refused.body.code, 'ACCOUNT_SUSPENDED')
      assert.isFalse(await stoppedOf(s.chat.id))
      assert.lengthOf(await sessionsOf(presser.user.id), 0, 'the session ended')
      const visit = await html(presser.client, pagePath(token))
      assert.equal(visit.status, 200)
      const later = await press(presser.client, null, token, true)
      assert.equal(later.status, 200, later.text)
      assert.deepEqual(later.body, { data: { stopped: true } })
      assert.isTrue(await stoppedOf(s.chat.id))
    })

  test('T-NOT-008 no log line of the page, a press or a refusal holds a token, the cookie’s token, the address or the name', async ({
    assert,
  }) => {
    const s = await scene()
    const reader = await chatGuest()
    const good = customerLink(s.chat.id)
    const shop = shopLink(s.shop.id)
    const bad = customerLink(s.chat.id).slice(0, -1)
    const statuses: number[] = []
    const lines = await captureLogs(async () => {
      for (const token of [good, shop, bad]) {
        statuses.push(await statusOf(html(holding(reader), pagePath(token))))
        statuses.push(await statusOf(press(reader.client, reader.token, token, true)))
      }
    })
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 404])
    assert.isAbove(lines.length, 0)
    const output = writtenAs(lines)
    for (const secret of [good, shop, bad, reader.token, s.email, 'Sita Shrestha']) {
      assert.notInclude(output, secret)
    }
  })
})
