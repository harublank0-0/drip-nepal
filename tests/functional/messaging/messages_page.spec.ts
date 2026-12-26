import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { dateText, dayKey } from '#shared/ui/chat_thread'
import { previewOf } from '#shared/ui/thread_photos'
import { safeReturnPath } from '#modules/identity/domain/return_path'
import { newChatToken } from '#modules/messaging/queries'
import { resetChatEnabledCache } from '#modules/platform/settings'
import { testBrowser } from '#tests/support/browser'
import { chatPhoto } from '#tests/support/chat_photo_sends'
import {
  callWith,
  chatCookieNow,
  chatCookies,
  chatGuest,
  chatVisitor,
  forgetChatGuests,
  type ChatGuest,
} from '#tests/support/chat_guests'
import { call, customer, forgetMade, setSetting, visitor } from '#tests/support/checkout'
import { cacheControl, html, visit, type Page } from '#tests/support/inertia_pages'
import { activeShop, listed, type Shop } from '#tests/support/listings'
import { chatSwitchedOn } from '#tests/support/live'
import {
  guestMessageValues,
  insertConversation,
  insertGuestConversation,
  messageValues,
  type ConversationRef,
} from '#tests/support/schema_rows'

/*
 * The Messages page, `/messages`, and the entries that lead to it (docs/08 §2.2, §2.4, §2.7, §3.1
 * "Chat"; docs/09 §13.12 rules 1 and 12; 02 J-21 step 8, J-22 step 8; chat parts C2 and C3). One
 * route, two pages, and no `auth`: a signed-in customer's page renders in the browser in the
 * account layout, a guest's on the server in the storefront layout, so what the server decides is
 * here: who gets which page, what its props hold and what the markup and the header say. What the
 * browser does once it renders (the rows, focus, the steps, the dialog, the reload when the tab is
 * shown or the window closes) is checked in a browser, and the rules are
 * `tests/unit/ui/list_refresh.spec.ts` and `guest_chat.spec.ts`.
 *
 * - T-SHOP-016, the page: with `chat_enabled` off it is the 404 page for everyone, whoever the
 *   cookie is (the switch comes first); a visit without an account is no longer sent to `/login`
 *   but gets `storefront/messages`, and a signed-in customer `account/messages`, whatever `dn_chat`
 *   cookie the browser holds, never stored, `noindex`, with encrypted history (T-SEC-043); the
 *   account's props are exactly what `listMyConversations` answers, a later page by cursor
 *   included, and a parameter the list refuses is dropped by a redirect, for both.
 * - T-SHOP-016, the guest's page: the props are the guest's own `listMyConversations` (its cookie's
 *   chats and, with a verified email, those under it), `next_cursor`, `can_close` (a verified email
 *   or a conversation) and `seo`; no cookie, a malformed one and a made-up one give an empty list
 *   and `can_close` false, and the page sets no cookie and writes no row; its markup holds the
 *   words of the page and a date, never "Today" or a clock, in each row.
 * - T-SHOP-016, photos (chat part C5): a conversation whose last message is photos alone has a null
 *   `last_message_preview` and its `last_message_photo_count` in the account's props, and one whose
 *   last message has text has the text and a count of 0; the guest's server HTML draws the first as
 *   "Photo" or "{count} photos" after an icon hidden from a screen reader, and the second as its text.
 * - T-SEC-006, T-SEC-046: the props hold only the caller's conversations: another customer's, its
 *   shop, its text and its user never reach them, nor does that customer's cursor.
 * - T-SHOP-016, the entries: the storefront header's "Messages" link shows to a signed-in customer
 *   or a guest browser with a conversation and to nobody else, before "Your account" or "Sign in",
 *   with the red dot and "new replies" in its name, and the phone's menu button the dot and "Menu,
 *   new replies", only while a shop message is unread; none shows while chat is off. The server
 *   HTML carries them, from props, so the first browser render is the same.
 * - T-SHOP-016, the shared `user.email_verified`, which the line about guest chats that wait for a
 *   confirmed email reads.
 * - The sources are read for what no render here can show: neither page follows a live channel
 *   (R14), never links the shop's page `shop.url`, which does not exist yet, and draws a row as
 *   one `ChatLauncher` of the row variant; the phone menu's entry is in the account links both
 *   menus share; the guest's page loads its steps and its confirmation on a press, and renders
 *   the confirmation only once loaded (T-UI-012); it reads through the one refresher, forgets its
 *   chats at a close until a read that started after it has succeeded, and ends its steps and the
 *   email they kept at a close and at a right code (the rules are `list_refresh.spec.ts` and
 *   `guest_chat.spec.ts`).
 *
 * Conversations are written straight into the tables, as the reads' spec does, since the
 * operations that start them are `start_and_send.spec.ts`'s. The limiter keys the customers make
 * are deleted after each test (`forgetMade`, docs/10 §3.3).
 */

const PAGE = '/messages'
const LIST = '/api/v1/conversations'
const NEW_REPLIES = 'Messages, new replies'

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)

type Customer = Awaited<ReturnType<typeof customer>>
type Times = { customer: Date; shop?: Date; customerRead?: Date }

/*
 * A conversation of `owner` with `shop`, as the columns say: the customer's message `text` at
 * `customer`, the shop's at `shop` once it answered, and the mark the customer has read up to.
 * `last_message_at` is the later of the two, as the table's check requires.
 */
async function conversation(owner: Customer, shop: Shop, text: string, times: Times) {
  const shopAt = times.shop ?? null
  const last = shopAt && shopAt > times.customer ? shopAt : times.customer
  const row = await insertConversation(shop.id, {
    customer_user_id: owner.user.id,
    last_message_at: last,
    last_customer_message_at: times.customer,
    last_shop_message_at: shopAt,
    customer_read_at: times.customerRead ?? null,
  })
  await db
    .table('conversation_messages')
    .insert(messageValues(row, { created_at: times.customer, body: text }))
  return row
}

// The page's own props: the members that are not the shared ones every page carries.
async function ownProps(client: Customer['client'], page: Page | null) {
  const security = await html(client, '/account/security')
  const shared = Object.keys(security.page?.props ?? {})
  return Object.keys(page?.props ?? {}).filter((name) => !shared.includes(name))
}

// The page object of a first visit, with the history flag the account surface sets (T-SEC-043).
const encryptsHistory = (page: Page | null) =>
  (page as (Page & { encryptHistory?: boolean }) | null)?.encryptHistory

async function chatSwitch(on: boolean) {
  await setSetting('chat_enabled', on)
  resetChatEnabledCache()
}

async function forgetAll() {
  await forgetMade()
  await forgetChatGuests()
}

async function rowCount(table: string) {
  const rows = await db.from(table).count('* as n')
  return Number(rows[0].n)
}

// The members every page carries, which a page's own props are not.
const SHARED_PROPS = [
  'errors',
  'flash',
  'support',
  'appUrl',
  'theme',
  'user',
  'current_staff',
  'seller_shops',
  'current_shop',
  'current_store',
  'checkout',
  'cart_count',
  'chat',
  'request_id',
]

// A guest browser that holds its `dn_chat` cookie in its jar, as a visit to the page sends it.
async function guestWithCookie(values: Record<string, unknown> = {}): Promise<ChatGuest> {
  const guest = await chatGuest(values)
  guest.client.browser.setCookie(chatCookieNow(), guest.token)
  return guest
}

/*
 * A guest browser's conversation with `shop`, as the columns say: the guest's message `text` at
 * `customer`, the shop's at `shop` once it answered, and the mark the guest has read up to;
 * `values` overrides columns (the guest's email, say).
 */
async function guestConversation(
  shop: Shop,
  visitorId: string,
  text: string,
  times: Times,
  values: Record<string, unknown> = {}
) {
  const shopAt = times.shop ?? null
  const last = shopAt && shopAt > times.customer ? shopAt : times.customer
  const row = await insertGuestConversation(shop.id, {
    started_visitor_id: visitorId,
    last_message_at: last,
    last_customer_message_at: times.customer,
    last_shop_message_at: shopAt,
    customer_read_at: times.customerRead ?? null,
    ...values,
  })
  await db
    .table('conversation_messages')
    .insert(guestMessageValues(row, { body: text, created_at: times.customer }))
  return row
}

/*
 * A message of photos alone in `row`'s conversation at `at`, with `count` ready photos in order,
 * written straight into the tables as a send leaves them (docs/06 §13.8 "Photos"; the photo rows
 * are the helpers of the photo sends' specs): a null `body` and the `photo_count`. `author` is the
 * message's author columns, which differ between an account's chat and a guest's.
 */
async function photosAlone(
  row: { id: string; shopId: string },
  count: number,
  at: Date,
  author: Record<string, unknown>
) {
  const [message] = await db
    .table('conversation_messages')
    .insert({
      ...guestMessageValues(row, { body: null, photo_count: count, created_at: at }),
      ...author,
    })
    .returning('id')
  const ids: string[] = []
  for (let position = 1; position <= count; position += 1) {
    ids.push(await chatPhoto(row, 'customer', { message: { id: message.id as string, position } }))
  }
  return ids
}

// An account's conversation whose only message is `count` photos, at `at`.
async function photoConversation(owner: Customer, shop: Shop, count: number, at: Date) {
  const row: ConversationRef = await insertConversation(shop.id, {
    customer_user_id: owner.user.id,
    last_message_at: at,
    last_customer_message_at: at,
  })
  await photosAlone(row, count, at, { author_user_id: owner.user.id })
  return row
}

// A guest browser's conversation whose only message is `count` photos, at `at`.
async function guestPhotoConversation(shop: Shop, visitorId: string, count: number, at: Date) {
  const row = await insertGuestConversation(shop.id, {
    started_visitor_id: visitorId,
    last_message_at: at,
    last_customer_message_at: at,
  })
  await photosAlone(row, count, at, {})
  return row
}

test.group('T-SHOP-016 the Messages page', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetMade)

  test(
    'T-SHOP-016 a visit without an account is no longer sent to /login: it gets the guest’s page with chat on and the 404 page with chat off (chat_enabled {chat}) [T-SEC-006]'
  )
    .with([
      { chat: true, status: 200, component: 'storefront/messages' },
      { chat: false, status: 404, component: 'errors/not_found' },
    ])
    .run(async ({ assert }, { chat, status, component }) => {
      await chatSwitch(chat)
      const client = await visitor()
      const view = await html(client, PAGE)
      // No redirect to the sign-in page, whatever the switch says: the switch comes first, and `auth` is gone.
      assert.equal(view.status, status)
      assert.isNull(view.headers.get('location'))
      assert.equal(view.page?.component, component)
      // A crawler is never told the page's address is worth keeping.
      assert.equal(view.headers.get('x-robots-tag'), 'noindex')
      if (status === 200) assert.include(cacheControl(view), 'no-store')
    })

  test('T-SHOP-016 /messages opens as account/messages, never stored, with encrypted history, its props exactly the first page of listMyConversations [T-SEC-043]', async ({
    assert,
  }) => {
    const owner = await customer()
    const kurta = await activeShop()
    const other = await activeShop()
    const product = await listed(kurta, { title: 'Linen kurta' })
    // An answered, unread chat with a card, and a read one without.
    const asked = await conversation(owner, kurta, 'Is M true to size?', {
      customer: ago(60),
      shop: ago(30),
    })
    await db.table('conversation_messages').insert(
      messageValues(asked, {
        kind: 'item',
        body: null,
        client_message_id: null,
        product_id: product.productId,
        created_at: ago(61),
      })
    )
    const read = await conversation(owner, other, 'Do you deliver to Pokhara?', {
      customer: ago(120),
      shop: ago(100),
      customerRead: ago(90),
    })

    const api = await call(owner.client, 'GET', LIST)
    assert.equal(api.status, 200, api.text)
    assert.deepEqual(
      api.body.data.map((item: { id: string }) => item.id),
      [asked.id, read.id]
    )
    // The cases below must hold a card and an unread flag, or they prove nothing.
    assert.equal(api.body.data[0].latest_item.type, 'product')
    assert.isTrue(api.body.data[0].unread)
    assert.isFalse(api.body.data[1].unread)

    const view = await html(owner.client, PAGE)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'account/messages')
    assert.include(cacheControl(view), 'no-store')
    assert.equal(view.headers.get('x-robots-tag'), 'noindex')
    assert.isTrue(encryptsHistory(view.page), 'T-SEC-043')
    // Account pages render in the browser (config/inertia.ts): no server markup of the page.
    assert.notInclude(view.markup, 'Is M true to size?')
    assert.deepEqual(view.page?.props.conversations, api.body.data)
    assert.isNull(view.page?.props.next_cursor)
    assert.sameMembers(await ownProps(owner.client, view.page), ['conversations', 'next_cursor'])

    const visited = await visit(owner.client, PAGE)
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'account/messages')
    assert.include(cacheControl(visited), 'no-store')
    assert.deepEqual(visited.page.props.conversations, api.body.data)
  })

  test('T-SHOP-016 a customer with no conversation gets an empty list, and the page opens', async ({
    assert,
  }) => {
    const { client } = await customer()
    const view = await html(client, PAGE)
    assert.equal(view.status, 200)
    assert.deepEqual(view.page?.props.conversations, [])
    assert.isNull(view.page?.props.next_cursor)
  })

  test('T-SHOP-016 a later page follows the operation’s cursor, the same one it makes', async ({
    assert,
  }) => {
    const owner = await customer()
    const ids: string[] = []
    for (const minute of [30, 20, 10]) {
      const asked = await conversation(owner, await activeShop(), `Asked ${minute}`, {
        customer: ago(minute),
      })
      ids.push(asked.id)
    }

    const firstApi = await call(owner.client, 'GET', `${LIST}?limit=2`)
    const first = await visit(owner.client, `${PAGE}?limit=2`)
    assert.deepEqual(first.page.props.conversations, firstApi.body.data)
    assert.equal(first.page.props.next_cursor, firstApi.body.meta.next_cursor)
    assert.isString(first.page.props.next_cursor)

    const cursor = encodeURIComponent(String(firstApi.body.meta.next_cursor))
    const secondApi = await call(owner.client, 'GET', `${LIST}?limit=2&cursor=${cursor}`)
    const second = await visit(owner.client, `${PAGE}?limit=2&cursor=${cursor}`)
    assert.deepEqual(second.page.props.conversations, secondApi.body.data)
    assert.deepEqual(
      (second.page.props.conversations as { id: string }[]).map((item) => item.id),
      [ids[0]]
    )
    assert.isNull(second.page.props.next_cursor)
  })

  test('T-SHOP-016 a conversation whose last message is photos alone has no preview and the photo count in the account’s props, and one whose last message has text has the text and no count [T-SHOP-021]', async ({
    assert,
  }) => {
    const owner = await customer()
    const kurta = await activeShop()
    const other = await activeShop()
    const photos = await photoConversation(owner, kurta, 2, ago(5))
    const one = await photoConversation(owner, other, 1, ago(15))
    const text = await conversation(owner, await activeShop(), 'Do you deliver to Pokhara?', {
      customer: ago(30),
    })

    const api = await call(owner.client, 'GET', LIST)
    assert.equal(api.status, 200, api.text)
    assert.deepEqual(
      api.body.data.map((item: { id: string }) => item.id),
      [photos.id, one.id, text.id]
    )
    const view = await html(owner.client, PAGE)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'account/messages')
    // The props are what the operation answers, so the row has what the browser draws its line from.
    assert.deepEqual(view.page?.props.conversations, api.body.data)
    const rows = view.page?.props.conversations as {
      last_message_preview: string | null
      last_message_photo_count: number
    }[]
    assert.deepEqual(
      rows.map((row) => [row.last_message_preview, row.last_message_photo_count]),
      [
        [null, 2],
        [null, 1],
        ['Do you deliver to Pokhara?', 0],
      ]
    )
    // The rule that makes the line: "2 photos", "Photo" and the text, as the list draws them.
    assert.deepEqual(rows.map(previewOf), [
      { kind: 'photos', count: 2 },
      { kind: 'photos', count: 1 },
      { kind: 'text', text: 'Do you deliver to Pokhara?' },
    ])
  })

  test('T-SHOP-016 a parameter /messages refuses is dropped by a redirect to the page without it', async ({
    assert,
  }) => {
    const { client } = await customer()
    for (const query of ['status=unread', 'limit=0', 'shop_slug=a-shop']) {
      const response = await client.browser.request(`${PAGE}?${query}`, {
        headers: { 'Accept': 'text/html', 'X-Forwarded-For': client.ip },
      })
      await response.arrayBuffer()
      assert.equal(response.status, 302, query)
      assert.equal(response.headers.get('location'), PAGE, query)
    }
  })

  test('T-SHOP-016 with chat off /messages is the 404 page, as an unknown page is, with no conversation in its props', async ({
    assert,
  }) => {
    const owner = await customer()
    await conversation(owner, await activeShop(), 'A private question', { customer: ago(10) })

    await chatSwitch(false)
    const off = await html(owner.client, PAGE)
    const unknown = await html(owner.client, '/no-such-page')
    assert.equal(off.status, 404)
    assert.equal(unknown.status, 404)
    // The 404 of a page that is off is noindex too; an unknown path is not under /messages.
    assert.equal(off.headers.get('x-robots-tag'), 'noindex')
    assert.equal(off.page?.component, 'errors/not_found')
    assert.equal(off.page?.component, unknown.page?.component)
    assert.deepEqual(Object.keys(off.page!.props).sort(), Object.keys(unknown.page!.props).sort())
    assert.deepEqual(off.page?.props.chat, unknown.page?.props.chat)
    assert.isFalse((off.page?.props.chat as { enabled: boolean }).enabled)
    assert.notInclude(JSON.stringify(off.page?.props), 'A private question')
    const visited = await visit(owner.client, PAGE)
    assert.equal(visited.status, 404)
    assert.equal(visited.page.component, 'errors/not_found')
    assert.notProperty(visited.page.props, 'conversations')

    // The switch back on gives the page again.
    await chatSwitch(true)
    const on = await html(owner.client, PAGE)
    assert.equal(on.status, 200)
    assert.equal(on.page?.component, 'account/messages')
  })

  test('T-SEC-006 the props hold only the caller’s conversations: not another customer’s, its shop, its text, its user or its cursor', async ({
    assert,
  }) => {
    const mine = await customer()
    const theirs = await customer()
    const shop = await activeShop()
    const secretShop = await activeShop()
    const moreSecret = await activeShop()
    const own = await conversation(mine, shop, 'My own question', { customer: ago(40) })
    await conversation(mine, moreSecret, 'My second question', { customer: ago(50) })
    const stranger = await conversation(theirs, secretShop, 'A secret about my wedding order', {
      customer: ago(30),
      shop: ago(20),
    })
    await conversation(theirs, moreSecret, 'Another secret', { customer: ago(60) })

    const view = await html(mine.client, PAGE)
    assert.equal(view.status, 200)
    const shown = JSON.stringify(view.page?.props.conversations)
    assert.include(shown, own.id)
    assert.include(shown, 'My own question')
    for (const leak of [
      stranger.id,
      theirs.user.id,
      mine.user.id,
      secretShop.name,
      secretShop.slug,
      'A secret about my wedding order',
      'Another secret',
    ]) {
      assert.notInclude(shown, leak)
    }

    // A cursor that the other customer's list made moves the start inside the caller's own query.
    const theirsApi = await call(theirs.client, 'GET', `${LIST}?limit=1`)
    assert.isString(theirsApi.body.meta.next_cursor)
    const forged = encodeURIComponent(String(theirsApi.body.meta.next_cursor))
    const page = await visit(mine.client, `${PAGE}?limit=1&cursor=${forged}`)
    assert.equal(page.status, 200)
    const forgedText = JSON.stringify(page.page.props.conversations)
    assert.notInclude(forgedText, stranger.id)
    assert.notInclude(forgedText, 'secret')

    // The other customer sees theirs and none of mine.
    const theirsView = await html(theirs.client, PAGE)
    const theirsText = JSON.stringify(theirsView.page?.props.conversations)
    assert.include(theirsText, stranger.id)
    assert.notInclude(theirsText, own.id)
    assert.notInclude(theirsText, 'My own question')
  })
})

/*
 * What the server's markup of the guest's page must say, from the catalog of the page's words
 * (`resources/lang/en/chat.json`): the heading, the empty state and the lines of the page that
 * carry no apostrophe, since the markup escapes it.
 */
const GUEST_WORDS = {
  intro: 'Your chats with shops on this device. Open one to read it or to write back.',
  emptyHeading: 'No messages yet',
  emptyBody: 'When you chat with a shop on this device, the conversation shows up here.',
  earlier: 'Continue an earlier chat',
  signIn: 'Chats in your account show once you sign in.',
  close: 'Close my chats on this device',
}

test.group('T-SHOP-016 the guest’s Messages page', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SHOP-016 a visitor without an account opens /messages as storefront/messages, rendered on the server, never stored, noindex, with encrypted history and no cookie set, its props the first page of listMyConversations for its own cookie [T-SEC-043, T-SEC-046]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const other = await activeShop()
    const guest = await guestWithCookie()
    const stranger = await chatVisitor()
    const owner = await customer()
    const asked = await guestConversation(shop, guest.id, 'Is M true to size?', {
      customer: ago(60),
      shop: ago(30),
    })
    await guestConversation(other, stranger.id, 'A secret about my wedding', { customer: ago(50) })
    await conversation(owner, shop, 'An account chat', { customer: ago(40) })

    const api = await callWith(guest.client, guest.token, 'GET', LIST)
    assert.equal(api.status, 200, api.text)
    assert.deepEqual(
      api.body.data.map((item: { id: string }) => item.id),
      [asked.id]
    )
    // The case must hold an unread flag, or it proves nothing about the list being made the same way.
    assert.isTrue(api.body.data[0].unread)

    const view = await html(guest.client, PAGE)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/messages')
    assert.include(cacheControl(view), 'no-store')
    assert.equal(view.headers.get('x-robots-tag'), 'noindex')
    assert.include(view.markup, 'name="robots" content="noindex"')
    assert.isTrue(encryptsHistory(view.page), 'T-SEC-043')
    assert.sameMembers(Object.keys(view.page?.props ?? {}), [
      ...SHARED_PROPS,
      'conversations',
      'next_cursor',
      'can_close',
      'seo',
    ])
    assert.deepEqual(view.page?.props.conversations, api.body.data)
    assert.isNull(view.page?.props.next_cursor)
    assert.isTrue(view.page?.props.can_close)
    assert.match((view.page?.props.seo as { canonical: string }).canonical, /\/messages$/)
    // The shared user is null: the page is the guest's.
    assert.isNull(view.page?.props.user)
    // The page never sets the chat cookie: only the chat window's first call does.
    assert.lengthOf(chatCookies(view), 0)

    // Rendered on the server: the row's words are in the markup, and nobody else's are in the page.
    assert.include(view.markup, 'Is M true to size?')
    const shown = JSON.stringify(view.page?.props.conversations)
    for (const leak of [
      'A secret about my wedding',
      other.name,
      other.slug,
      stranger.id,
      owner.user.id,
      'An account chat',
    ]) {
      assert.notInclude(shown, leak)
    }
    assert.notInclude(view.markup, 'A secret about my wedding')
    assert.notInclude(view.markup, 'An account chat')

    const visited = await visit(guest.client, PAGE)
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'storefront/messages')
    assert.include(cacheControl(visited), 'no-store')
    assert.deepEqual(visited.page.props.conversations, api.body.data)
    assert.lengthOf(chatCookies(visited), 0)
  })

  test('T-SHOP-016 a browser with a verified email gets every guest chat under it, those that other browsers started too, and none of another address’s or of an account’s [T-SEC-046]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const other = await activeShop()
    const email = `sita-${randomUUID()}@example.com`
    const proved = await guestWithCookie({ verified_email: email, verified_at: db.raw('now()') })
    const starter = await chatVisitor()
    const theirs = await guestConversation(
      shop,
      starter.id,
      'Asked from another phone',
      { customer: ago(50) },
      { guest_email: email }
    )
    await guestConversation(
      other,
      starter.id,
      'Under another address',
      { customer: ago(40) },
      { guest_email: `sita-${randomUUID()}@example.com` }
    )
    const owner = await customer()
    await conversation(owner, shop, 'An account chat', { customer: ago(30) })

    const api = await callWith(proved.client, proved.token, 'GET', LIST)
    assert.equal(api.status, 200, api.text)
    assert.deepEqual(
      api.body.data.map((item: { id: string }) => item.id),
      [theirs.id]
    )
    const view = await html(proved.client, PAGE)
    assert.equal(view.page?.component, 'storefront/messages')
    assert.deepEqual(view.page?.props.conversations, api.body.data)
    assert.notInclude(JSON.stringify(view.page?.props.conversations), 'Under another address')
    assert.isTrue(view.page?.props.can_close)
  })

  test('T-SHOP-016 a browser that has only a chat which a link in an email opened gets that chat, can close it, and gets no other chat under the same address [T-SEC-048]', async ({
    assert,
  }) => {
    const email = `sita-${randomUUID()}@example.com`
    const starter = await chatVisitor()
    const opened = await guestConversation(
      await activeShop(),
      starter.id,
      'Asked from another phone',
      { customer: ago(50) },
      { guest_email: email }
    )
    await guestConversation(
      await activeShop(),
      starter.id,
      'The other chat',
      { customer: ago(40) },
      { guest_email: email }
    )
    const reader = await guestWithCookie()
    const before = await html(reader.client, PAGE)
    assert.deepEqual(before.page?.props.conversations, [])
    assert.isFalse(before.page?.props.can_close)

    await db.table('chat_visitor_openings').insert({
      visitor_id: reader.id,
      conversation_id: opened.id,
      expires_at: db.raw(`now() + interval '1 day'`),
    })
    const view = await html(reader.client, PAGE)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/messages')
    const rows = view.page?.props.conversations as { id: string }[]
    assert.deepEqual(
      rows.map((row) => row.id),
      [opened.id]
    )
    assert.isTrue(view.page?.props.can_close)
    assert.include(view.markup, GUEST_WORDS.close)
    assert.include(view.markup, 'Asked from another phone')
    assert.notInclude(view.markup, 'The other chat')
  })

  test('T-SHOP-016 with no cookie, a malformed one or a made-up one the page lists nothing, offers “Continue an earlier chat” and the sign-in line, closes nothing, sets no cookie and writes no row', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const known = await chatVisitor()
    await guestConversation(shop, known.id, 'Is M true to size?', { customer: ago(60) })
    const visitorsBefore = await rowCount('chat_visitors')

    for (const token of [null, 'not-a-token', newChatToken()]) {
      const client = await visitor()
      if (token !== null) client.browser.setCookie(chatCookieNow(), token)
      const view = await html(client, PAGE)
      assert.equal(view.status, 200, String(token))
      assert.equal(view.page?.component, 'storefront/messages')
      assert.deepEqual(view.page?.props.conversations, [])
      assert.isNull(view.page?.props.next_cursor)
      assert.isFalse(view.page?.props.can_close)
      assert.lengthOf(chatCookies(view), 0, String(token))
      for (const words of [
        GUEST_WORDS.emptyHeading,
        GUEST_WORDS.emptyBody,
        'Continue shopping',
        GUEST_WORDS.earlier,
        GUEST_WORDS.signIn,
      ]) {
        assert.include(view.markup, words, String(token))
      }
      assert.notInclude(view.markup, GUEST_WORDS.close)
      assert.notInclude(view.markup, GUEST_WORDS.intro)
      assert.notInclude(view.markup, 'Is M true to size?')
    }
    // Nothing made a browser: the page only reads.
    assert.equal(await rowCount('chat_visitors'), visitorsBefore)
  })

  test('T-SHOP-016 the words of the page are in the server’s markup in their order: the introduction, the list, “Continue an earlier chat”, the sign-in line with its link, and “Close my chats on this device”', async ({
    assert,
  }) => {
    const guest = await guestWithCookie()
    await guestConversation(await activeShop(), guest.id, 'Is M true to size?', {
      customer: ago(60),
    })
    const view = await html(guest.client, PAGE)
    const at = (words: string) => view.markup.indexOf(words)
    for (const words of [
      'Is M true to size?',
      GUEST_WORDS.intro,
      GUEST_WORDS.earlier,
      GUEST_WORDS.signIn,
      GUEST_WORDS.close,
    ]) {
      assert.isAbove(at(words), -1, words)
    }
    assert.isBelow(at(GUEST_WORDS.intro), at('Is M true to size?'))
    assert.isBelow(at('Is M true to size?'), at(GUEST_WORDS.earlier))
    assert.isBelow(at(GUEST_WORDS.earlier), at(GUEST_WORDS.signIn))
    assert.isBelow(at(GUEST_WORDS.signIn), at(GUEST_WORDS.close))
    // It is not the empty state, and the sign-in link comes back to the page.
    assert.notInclude(view.markup, GUEST_WORDS.emptyHeading)
    const link = /href="(\/login\?return_to=[^"]*)"[^>]*>Sign in</.exec(view.markup)?.[1]
    assert.isDefined(link)
    const returnTo = new URL(link!, 'http://localhost').searchParams.get('return_to')
    assert.equal(safeReturnPath(returnTo), PAGE)
  })

  test(
    'T-SHOP-016 can_close is true with a verified email or a conversation and false with neither, and the button is in the markup only then: {label}'
  )
    .with([
      { label: 'nothing to close', verified: false, chats: 0, canClose: false },
      { label: 'a conversation', verified: false, chats: 1, canClose: true },
      { label: 'a verified email and no chat', verified: true, chats: 0, canClose: true },
      { label: 'a verified email and a chat', verified: true, chats: 1, canClose: true },
    ])
    .run(async ({ assert }, { verified, chats, canClose }) => {
      const email = `sita-${randomUUID()}@example.com`
      const guest = await guestWithCookie(
        verified ? { verified_email: email, verified_at: db.raw('now()') } : {}
      )
      if (chats > 0) {
        await guestConversation(await activeShop(), guest.id, 'Hello', { customer: ago(10) })
      }
      const view = await html(guest.client, PAGE)
      assert.equal(view.page?.props.can_close, canClose)
      assert.equal(view.markup.includes(GUEST_WORDS.close), canClose)
    })

  test('T-SHOP-016 a later page follows the operation’s cursor for a guest too, the same one it makes', async ({
    assert,
  }) => {
    const guest = await guestWithCookie()
    for (const minute of [30, 20, 10]) {
      await guestConversation(await activeShop(), guest.id, `Asked ${minute}`, {
        customer: ago(minute),
      })
    }

    const firstApi = await callWith(guest.client, guest.token, 'GET', `${LIST}?limit=2`)
    const first = await visit(guest.client, `${PAGE}?limit=2`)
    assert.deepEqual(first.page.props.conversations, firstApi.body.data)
    assert.equal(first.page.props.next_cursor, firstApi.body.meta.next_cursor)
    assert.isString(first.page.props.next_cursor)

    const cursor = encodeURIComponent(String(firstApi.body.meta.next_cursor))
    const secondApi = await callWith(
      guest.client,
      guest.token,
      'GET',
      `${LIST}?limit=2&cursor=${cursor}`
    )
    const second = await visit(guest.client, `${PAGE}?limit=2&cursor=${cursor}`)
    assert.deepEqual(second.page.props.conversations, secondApi.body.data)
    assert.lengthOf(second.page.props.conversations as unknown[], 1)
    assert.isNull(second.page.props.next_cursor)
    // A later page has something to close too.
    assert.isTrue(second.page.props.can_close)
  })

  test('T-SHOP-016 a later page that holds no chat still has something to close: the count is asked for when neither a verified email nor the page says so', async ({
    assert,
  }) => {
    const guest = await guestWithCookie()
    await guestConversation(await activeShop(), guest.id, 'Newest', { customer: ago(5) })
    // Another browser's list makes a cursor that lies past this browser's only chat.
    const other = await chatVisitor()
    for (const minute of [300, 200, 100]) {
      await guestConversation(await activeShop(), other.id, `Older ${minute}`, {
        customer: ago(minute),
      })
    }
    const made = await callWith(await visitor(), other.token, 'GET', `${LIST}?limit=1`)
    const cursor = encodeURIComponent(String(made.body.meta.next_cursor))

    const view = await html(guest.client, `${PAGE}?limit=1&cursor=${cursor}`)
    assert.equal(view.status, 200)
    assert.deepEqual(view.page?.props.conversations, [])
    assert.isNull(view.page?.props.next_cursor)
    assert.isTrue(view.page?.props.can_close)
  })

  test('T-SHOP-016 a parameter the guest’s page refuses is dropped by a redirect to the page without it', async ({
    assert,
  }) => {
    for (const query of ['status=unread', 'limit=0', 'shop_slug=a-shop']) {
      const client = await visitor()
      const response = await client.browser.request(`${PAGE}?${query}`, {
        headers: { 'Accept': 'text/html', 'X-Forwarded-For': client.ip },
      })
      await response.arrayBuffer()
      assert.equal(response.status, 302, query)
      assert.equal(response.headers.get('location'), PAGE, query)
    }
  })

  test('T-SHOP-016 a signed-in customer whose browser also holds a guest’s cookie gets the account’s page and the account’s chats only [T-SEC-046]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const owner = await customer()
    const mine = await conversation(owner, shop, 'My own question', { customer: ago(40) })
    const guest = await chatVisitor()
    await guestConversation(shop, guest.id, 'A guest question', { customer: ago(20) })
    owner.client.browser.setCookie(chatCookieNow(), guest.token)

    const view = await html(owner.client, PAGE)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'account/messages')
    assert.sameMembers(await ownProps(owner.client, view.page), ['conversations', 'next_cursor'])
    assert.deepEqual(
      (view.page?.props.conversations as { id: string }[]).map((item) => item.id),
      [mine.id]
    )
    assert.notInclude(JSON.stringify(view.page?.props), 'A guest question')
    assert.lengthOf(chatCookies(view), 0)
  })

  test('T-SHOP-016 with chat off the guest’s page is the 404 page of an unknown URL too, whoever the cookie is, with no conversation in its props', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const guest = await guestWithCookie()
    await guestConversation(shop, guest.id, 'A private question', { customer: ago(10) })
    await chatSwitch(false)

    const off = await html(guest.client, PAGE)
    const unknown = await html(guest.client, '/no-such-page')
    assert.equal(off.status, 404)
    assert.equal(off.headers.get('x-robots-tag'), 'noindex')
    assert.equal(off.page?.component, 'errors/not_found')
    assert.equal(off.page?.component, unknown.page?.component)
    assert.deepEqual(Object.keys(off.page!.props).sort(), Object.keys(unknown.page!.props).sort())
    assert.notInclude(JSON.stringify(off.page?.props), 'A private question')
    assert.notProperty(off.page!.props, 'conversations')
    assert.lengthOf(chatCookies(off), 0)

    // The switch back on gives the page again, with the chat.
    await chatSwitch(true)
    const on = await html(guest.client, PAGE)
    assert.equal(on.status, 200)
    assert.equal(on.page?.component, 'storefront/messages')
  })

  test('T-SHOP-016 the server’s markup draws a row whose last message is photos alone as “2 photos” or “Photo” after an icon hidden from a screen reader, and one with text as its text [T-SHOP-021]', async ({
    assert,
  }) => {
    const guest = await guestWithCookie()
    const shop = await activeShop()
    const other = await activeShop()
    const third = await activeShop()
    await guestPhotoConversation(shop, guest.id, 2, ago(5))
    await guestPhotoConversation(other, guest.id, 1, ago(15))
    await guestConversation(third, guest.id, 'Is M true to size?', { customer: ago(30) })

    const api = await callWith(guest.client, guest.token, 'GET', LIST)
    assert.equal(api.status, 200, api.text)
    assert.deepEqual(
      api.body.data.map(
        (item: { last_message_preview: string | null }) => item.last_message_preview
      ),
      [null, null, 'Is M true to size?']
    )
    const view = await html(guest.client, PAGE)
    assert.equal(view.page?.component, 'storefront/messages')
    assert.deepEqual(view.page?.props.conversations, api.body.data)
    // The text of the first row is "2 photos", after an `svg` that no screen reader reads.
    assert.match(
      view.markup,
      /line-clamp-2[^>]*><svg\b[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg>\s*2 photos</
    )
    assert.match(
      view.markup,
      /line-clamp-2[^>]*><svg\b[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg>\s*Photo</
    )
    assert.include(view.markup, 'Is M true to size?')
    // No row shows a missing preview as a word, and "1 photos" is never said.
    assert.notMatch(view.markup, />\s*(null|undefined)\s*</)
    assert.notInclude(view.markup, '1 photos')
  })

  test('T-SHOP-016 the server’s markup of a row holds its date, never the clock or “Today”: they depend on the moment, which the browser knows (docs/09 §13.8 rule 2)', async ({
    assert,
  }) => {
    const guest = await guestWithCookie()
    const sent = ago(5)
    await guestConversation(await activeShop(), guest.id, 'Is M true to size?', { customer: sent })
    const view = await html(guest.client, PAGE)
    // The one `<time>` of the page is the row's.
    const shown = /<time\b[^>]*>([^<]*)<\/time>/.exec(view.markup)?.[1]
    assert.equal(shown, dateText(dayKey(sent.toISOString())))
  })
})

// The header of a first visit's markup: the element that holds the entries.
const headerOf = (markup: string) =>
  markup.slice(markup.indexOf('<header'), markup.indexOf('</header>'))
const dots = (header: string) => header.match(/data-new-replies-dot/g)?.length ?? 0
const messagesLink = (header: string) =>
  /<a\b[^>]*href="\/messages"[^>]*>/.exec(header)?.[0] ?? null

test.group('T-SHOP-016 the Messages entries of the storefront header', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetMade)

  test('T-SHOP-016 a guest and a customer who never chatted get no entry, no dot and no changed menu name', async ({
    assert,
  }) => {
    const never = await customer()
    // Another customer's unread chat does not light this one.
    const other = await customer()
    await conversation(other, await activeShop(), 'Hello', { customer: ago(60), shop: ago(5) })

    const guest = await html({ browser: testBrowser(), ip: never.client.ip }, '/')
    for (const view of [guest, await html(never.client, '/')]) {
      assert.equal(view.status, 200)
      const header = headerOf(view.markup)
      assert.notInclude(header, '/messages')
      assert.notInclude(header, 'new replies')
      assert.equal(dots(header), 0)
      assert.include(header, '>Menu</span>')
    }
  })

  test('T-SHOP-016 a customer with a conversation gets the link beside their account, and no dot while nothing is unread', async ({
    assert,
  }) => {
    const owner = await customer()
    const answered = ago(5)
    await conversation(owner, await activeShop(), 'Hello', {
      customer: ago(60),
      shop: answered,
      customerRead: answered,
    })

    const view = await html(owner.client, '/')
    const header = headerOf(view.markup)
    const link = messagesLink(header)
    assert.isNotNull(link, 'the Messages link')
    assert.notInclude(link!, 'aria-label')
    assert.include(header, '>Messages</a>')
    // Beside "Your account", before it.
    assert.isBelow(header.indexOf('href="/messages"'), header.indexOf('href="/account"'))
    assert.equal(dots(header), 0)
    assert.notInclude(header, 'new replies')
    assert.include(header, '>Menu</span>')
    const props = view.page?.props.chat as { unread: number; has_conversations: boolean }
    assert.deepEqual([props.unread, props.has_conversations], [0, true])
  })

  test('T-SHOP-016 an unread answer gives the link and the menu button a red dot and “new replies” in their names', async ({
    assert,
  }) => {
    const owner = await customer()
    await conversation(owner, await activeShop(), 'Hello', { customer: ago(60), shop: ago(5) })

    const view = await html(owner.client, '/')
    const header = headerOf(view.markup)
    const link = messagesLink(header)
    assert.isNotNull(link, 'the Messages link')
    assert.include(link!, `aria-label="${NEW_REPLIES}"`)
    // The link's visible text is still "Messages", its dot is hidden from screen readers.
    assert.match(header, /href="\/messages"[^>]*>Messages<span\b[^>]*\bdata-new-replies-dot/)
    for (const dot of header.match(/<span\b[^>]*\bdata-new-replies-dot[^>]*>/g) ?? []) {
      assert.include(dot, 'aria-hidden="true"')
    }
    assert.include(header, '>Menu, new replies</span>')
    assert.notInclude(header, '>Menu</span>')
    assert.equal(dots(header), 2, 'one on the menu button and one on the link')
    assert.equal((view.page?.props.chat as { unread: number }).unread, 1)
  })

  test('T-SHOP-016 while chat is off no entry and no dot show, whatever the customer has', async ({
    assert,
  }) => {
    const owner = await customer()
    await conversation(owner, await activeShop(), 'Hello', { customer: ago(60), shop: ago(5) })
    await chatSwitch(false)

    const view = await html(owner.client, '/')
    const header = headerOf(view.markup)
    assert.notInclude(header, '/messages')
    assert.notInclude(header, 'new replies')
    assert.equal(dots(header), 0)
    assert.include(header, '>Menu</span>')
    assert.deepEqual(view.page?.props.chat, {
      enabled: false,
      unread: null,
      has_conversations: false,
      shop_unread: null,
      shop_channel: null,
    })
  })
})

test.group(
  'T-SHOP-016 the Messages entries of the storefront header for a guest browser',
  (group) => {
    group.each.setup(chatSwitchedOn)
    group.each.teardown(forgetAll)

    test('T-SHOP-016 a guest browser with a conversation gets the link before “Sign in”, and no dot while nothing is unread', async ({
      assert,
    }) => {
      const guest = await guestWithCookie()
      const answered = ago(5)
      await guestConversation(await activeShop(), guest.id, 'Hello', {
        customer: ago(60),
        shop: answered,
        customerRead: answered,
      })

      const view = await html(guest.client, '/')
      const header = headerOf(view.markup)
      const link = messagesLink(header)
      assert.isNotNull(link, 'the Messages link')
      assert.notInclude(link!, 'aria-label')
      assert.include(header, '>Messages</a>')
      // Before "Sign in", which a guest has where a customer has "Your account".
      assert.isBelow(header.indexOf('href="/messages"'), header.indexOf('href="/login"'))
      assert.notInclude(header, 'href="/account"')
      assert.equal(dots(header), 0)
      assert.notInclude(header, 'new replies')
      assert.include(header, '>Menu</span>')
      const props = view.page?.props.chat as { unread: number; has_conversations: boolean }
      assert.deepEqual([props.unread, props.has_conversations], [0, true])
    })

    test('T-SHOP-016 an unread answer gives a guest’s link and menu button the red dot and “new replies” in their names', async ({
      assert,
    }) => {
      const guest = await guestWithCookie()
      await guestConversation(await activeShop(), guest.id, 'Hello', {
        customer: ago(60),
        shop: ago(5),
      })

      const view = await html(guest.client, '/')
      const header = headerOf(view.markup)
      const link = messagesLink(header)
      assert.isNotNull(link, 'the Messages link')
      assert.include(link!, `aria-label="${NEW_REPLIES}"`)
      assert.match(header, /href="\/messages"[^>]*>Messages<span\b[^>]*\bdata-new-replies-dot/)
      assert.include(header, '>Menu, new replies</span>')
      assert.notInclude(header, '>Menu</span>')
      assert.equal(dots(header), 2, 'one on the menu button and one on the link')
      assert.equal((view.page?.props.chat as { unread: number }).unread, 1)
    })

    test('T-SHOP-016 a guest with no conversation, with a made-up cookie or while chat is off gets no entry, no dot and no changed menu name', async ({
      assert,
    }) => {
      const shop = await activeShop()
      const empty = await guestWithCookie()
      const made = await visitor()
      made.browser.setCookie(chatCookieNow(), newChatToken())
      const chatty = await guestWithCookie()
      await guestConversation(shop, chatty.id, 'Hello', { customer: ago(60), shop: ago(5) })

      for (const client of [empty.client, made]) {
        const view = await html(client, '/')
        const header = headerOf(view.markup)
        assert.notInclude(header, '/messages')
        assert.notInclude(header, 'new replies')
        assert.equal(dots(header), 0)
        assert.include(header, '>Menu</span>')
        assert.include(header, 'href="/login"')
      }

      // With chat off nothing shows, whatever the browser has.
      await chatSwitch(false)
      const closed = await html(chatty.client, '/')
      const off = headerOf(closed.markup)
      assert.notInclude(off, '/messages')
      assert.notInclude(off, 'new replies')
      assert.equal(dots(off), 0)
      assert.include(off, '>Menu</span>')
    })
  }
)

test.group('T-SHOP-016 the shared user and its email_verified', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetAll)

  test('T-SHOP-016 the shared user holds email_verified: true for a confirmed account, false for one that has not confirmed its email, on /messages and on an account page', async ({
    assert,
  }) => {
    const confirmed = await customer()
    const pending = await customer({ state: 'pending_verification' })
    for (const [who, expected] of [
      [confirmed, true],
      [pending, false],
    ] as const) {
      for (const path of [PAGE, '/account/security']) {
        const view = await html(who.client, path)
        assert.equal(view.status, 200, path)
        // Neither page shows the account's email, so neither carries it (07 §3.11, 09 §4.2).
        assert.deepEqual(
          view.page?.props.user,
          { id: who.user.id, email: null, email_verified: expected },
          path
        )
      }
    }
    // A guest has no user at all.
    const guest = await html(await visitor(), PAGE)
    assert.isNull(guest.page?.props.user)
  })
})

const read = (path: string) => readFile(app.makePath(path), 'utf8')

// The source without its comments, so a rule about code is not tripped by the prose that explains it.
const code = (source: string) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')

// The guest's page in its two files: what it draws, and what its hook holds and does.
const guestPage = async () => {
  const drawn = code(await read('inertia/pages/storefront/messages.tsx'))
  return `${drawn}\n${code(await read('inertia/hooks/use_guest_messages.ts'))}`
}

test.group('T-SHOP-016 what the Messages page’s sources say', () => {
  test('T-SHOP-016 the page follows no live channel, and no storefront file but the chat window imports the live client (docs/09 §13.12 rule 1)', async ({
    assert,
  }) => {
    for (const path of [
      'inertia/pages/account/messages.tsx',
      'inertia/pages/storefront/messages.tsx',
      'inertia/hooks/use_guest_messages.ts',
      'inertia/components/chat/conversation_list.tsx',
      'inertia/components/chat/close_chats_dialog.tsx',
      'inertia/hooks/use_list_refresh.ts',
    ]) {
      assert.notMatch(
        code(await read(path)),
        /use_live_channel|live_client|useLiveChannel|transmit/i,
        path
      )
    }
    // It reads again when the tab is shown again, and when the window closes.
    const hook = code(await read('inertia/hooks/use_list_refresh.ts'))
    assert.include(hook, "'visibilitychange'")
    const list = code(await read('inertia/components/chat/conversation_list.tsx'))
    assert.match(list, /onOpenChange/)
  })

  test('T-SHOP-016 a row is one ChatLauncher of the row variant, and the shop’s page is never linked (shop.url does not exist yet)', async ({
    assert,
  }) => {
    const list = code(await read('inertia/components/chat/conversation_list.tsx'))
    assert.match(list, /<ChatLauncher[\s\S]*variant="row"/)
    assert.lengthOf(list.match(/<ChatLauncher\b/g) ?? [], 1)
    // The row holds no link and no button of its own: the launcher's button is the one target.
    assert.notMatch(list, /<a\b|<Link\b|<button\b|<Button\b/)
    // Its name is its content, so it holds the visible words (WCAG 2.5.3): no label is handed over, and
    // "unread" is hidden text after the shop's name, the dot decoration.
    assert.notMatch(list, /aria-label|\blabel=/)
    assert.include(list, `<span className="sr-only">{t('chat.list.unread')}</span>`)
    const launcher = code(await read('inertia/components/chat/chat_launcher.tsx'))
    const branch = launcher.slice(
      launcher.indexOf("variant === 'row'"),
      launcher.indexOf("variant === 'text'")
    )
    assert.include(branch, '{children}')
    assert.notInclude(branch, 'aria-label')
    for (const path of [
      'inertia/pages/account/messages.tsx',
      'inertia/pages/storefront/messages.tsx',
      'inertia/hooks/use_guest_messages.ts',
      'inertia/components/chat/conversation_list.tsx',
    ]) {
      assert.notMatch(code(await read(path)), /shop\.url/, path)
    }
  })

  test('T-SHOP-016 the phone menu’s Messages entry is in the account links that both menus share, and the menu button’s name is a word of the catalog', async ({
    assert,
  }) => {
    const header = code(await read('inertia/components/common/storefront_header.tsx'))
    const links = header.slice(
      header.indexOf('const accountLinks'),
      header.indexOf('return (\n    <header')
    )
    assert.lengthOf(header.match(/href="\/messages"/g) ?? [], 1)
    assert.include(links, 'href="/messages"')
    assert.include(links, 'chat.has_conversations')
    // The same links are the desktop row and the phone menu's `account`.
    assert.include(header, '<MobileMenu')
    assert.include(header, 'account={accountLinks(SHEET_ACCOUNT_LINK, {}, true)}')
    const common = JSON.parse(await read('resources/lang/en/common.json')) as Record<string, string>
    assert.equal(common['chat.messages'], 'Messages')
    assert.equal(common['chat.messages_new'], NEW_REPLIES)
    assert.equal(common['chat.menu_new'], 'Menu, new replies')
  })

  test('T-SHOP-016 /messages has no auth, its history is encrypted, and the controller sets no chat cookie', async ({
    assert,
  }) => {
    const routes = code(await read('start/routes/account.ts'))
    // The one route that names `/messages` is a plain `get`: no `auth` and no `guest` after it (T-UI-025).
    assert.match(
      routes,
      /router\.get\('\/messages', \[MessagesController, 'index'\]\)\.as\('messages'\)\n/
    )
    assert.notMatch(routes, /'\/messages'[^\n]*(auth|guest)\(\)/)
    const config = code(await read('config/inertia.ts'))
    assert.include(config, "'/messages'")
    // Only the chat window's first call sets the cookie: the page reads the browser's row and nothing else.
    const controller = code(
      await read('app/controllers/storefront/messaging/messages_controller.ts')
    )
    assert.notMatch(controller, /setChatCookie|freshCookieThen401|renewChatCookie|clearChatCookie/)
    // The chat switch is the first thing the page asks, for everyone, before the list is read.
    assert.isBelow(controller.indexOf('chatEnabled()'), controller.indexOf('listRequest('))
    assert.isBelow(controller.indexOf('chatEnabled()'), controller.indexOf('ctx.auth.user'))
  })

  test('T-UI-012 the guest’s page loads the steps and the confirmation on a press, before it renders them, and imports no dialog, no form library and none of the steps statically', async ({
    assert,
  }) => {
    const page = await guestPage()
    // Imports of the page that are not types: none of them is a step, a dialog or the form library.
    assert.notMatch(
      page,
      /^import (?!type )[^\n]*(continue_chat|close_chats_dialog|guest_details|guest_links|confirm_dialog|alert-dialog|@tanstack\/react-form|use_chat_conversation|chat_launcher)/m
    )
    assert.include(page, "const loadSteps = () => import('~/components/chat/continue_chat')")
    assert.include(page, "const loadClose = () => import('~/components/chat/close_chats_dialog')")
    assert.include(page, 'const CloseChatsDialog = lazy(loadClose)')
    // The steps are loaded by the press, before they replace the button, so a failed load leaves the page as it was.
    assert.match(
      page,
      /void loadSteps\(\)\.then\(\s*\(\) => \{\s*setLoading\(false\)\s*go\(\{ type: 'to_email' \}\)/
    )
    // A chunk of the steps that is gone is shown as a line and announced, not announced alone.
    assert.match(
      page,
      /\(\) => \{\s*setLoading\(false\)\s*sayAlone\('steps_failed'\)\s*announce\(SAID_TEXT\.steps_failed\(\), 'assertive'\)/
    )
    // Back from the email step closes the steps and forgets the address: the page may be handed on.
    assert.match(
      page,
      /function back\(\) \{\s*if \(steps\.step !== 'email'\) \{\s*go\(\{ type: 'back' \}\)\s*return\s*\}\s*focusButton\.current = true\s*go\(\{ type: 'reset' \}\)\s*\}/
    )
    // So is the confirmation: it is rendered (`closeWanted`) only by the callback of the load, and a
    // chunk that is gone is announced and shown, with the page as it was, where a lazy component
    // that failed to load would throw while rendering and take the page away.
    assert.equal(page.match(/setCloseWanted\(true\)/g)?.length, 1)
    assert.match(
      page,
      /void loadClose\(\)\.then\(\s*\(\) => \{\s*setCloseLoading\(false\)\s*setCloseWanted\(true\)\s*setCloseOpen\(true\)\s*\},\s*\(\) => \{\s*setCloseLoading\(false\)\s*sayAlone\('close_failed'\)\s*announce\(SAID_TEXT\.close_failed\(\), 'assertive'\)/
    )
    assert.include(page, 'aria-busy={closeLoading || undefined}')
    assert.include(page, 'aria-busy={loading || undefined}')
    // The dialog is the one place of the guest's chat code that names the confirmation.
    assert.match(
      code(await read('inertia/components/chat/close_chats_dialog.tsx')),
      /^import \{ ConfirmDialog \} from '~\/components\/common\/confirm_dialog'$/m
    )
    // And the same for the catalog and the launcher: the page's own chunk holds what `/messages` always held.
    assert.include(page, "import { t } from '~/lib/chat_text'")
  })

  test('T-SHOP-016 the guest’s page reads through the refresher after a code and after a close, and compares a try that got no answer with the chats it listed when the steps opened', async ({
    assert,
  }) => {
    const page = await guestPage()
    // The steps are the window's rules over one reducer; `question` is closed here.
    assert.include(page, 'useReducer(stepsAfter, FIRST_STEPS)')
    assert.include(page, "place={{ where: 'messages' }}")
    assert.include(page, 'checkOpened={opened}')
    assert.match(page, /before\.current = idsOf\(listed\)/)
    assert.match(
      page,
      /async function opened\(\) \{\s*const now = await refresh\.read\(\)\s*return now !== null && newChatThere\(\{ before: before\.current, now: idsOf\(now\) \}\)/
    )
    // A right code: the heading has the focus, the steps close and forget the email, and the page reads.
    assert.match(
      page,
      /function verified\(\) \{\s*heading\.current\?\.focus\(\)\s*go\(\{ type: 'reset' \}\)\s*unsay\(\)\s*void settle\(\)\s*\}/
    )
    // It asks as `listAfterCode` says (the refresher's read, once more, then a visit to `/messages`,
    // or one visit on a later page), and the loop belongs to the page as it was: it stops, and says
    // nothing, once the page is left, the address is not the list's or a close or a new code has come.
    assert.match(
      page,
      /async function settle\(\) \{\s*generation\.current \+= 1\s*const mine = generation\.current\s*const answer = await listAfterCode\(\{\s*laterPage: onLaterPage,\s*read: \(\) => refresh\.read\(\),\s*visit: \(\) => \{\s*ownVisit\.current = true\s*try \{\s*return visitList\(\)\s*\} finally \{\s*ownVisit\.current = false\s*\}\s*\},\s*stopped: \(\) => generation\.current !== mine \|\| window\.location\.pathname !== '\/messages',\s*\}\)\s*if \(answer\.kind === 'stopped'\) return/
    )
    assert.match(
      page,
      /useEffect\(\s*\(\) => \(\) => \{\s*generation\.current \+= 1\s*\},\s*\[\]\s*\)/
    )
    // A visit that the guest starts meanwhile stops the loop; the loop's own visit, which starts inside
    // the call `settle` hands it, and a background read do not.
    assert.match(
      page,
      /router\.on\('start', \(event\) => \{\s*if \(!event\.detail\.visit\.async && !ownVisit\.current\) generation\.current \+= 1\s*\}\)/
    )
    // Only a visit ends the forgetting by itself; a read does it through the listener and its mark.
    assert.match(page, /if \(answer\.by === 'visit'\) setForgotten\(null\)/)
    assert.equal(page.match(/setForgotten\(null\)/g)?.length, 1)
    // Every ask failed and the page is still there: say so, show and announce it, with a way to try again.
    assert.match(
      page,
      /if \(answer\.kind === 'failed'\) \{[^}]*say\('list_failed', null\)\s*announce\(SAID_TEXT\.list_failed\(\)\)\s*return\s*\}/
    )
    assert.include(page, "list_failed: () => commonText('common.location.load_failed')")
    assert.match(
      page,
      /said === 'list_failed' \? \(\s*<Link href="\/messages" className=\{TEXT_LINK\}>\s*\{commonText\('common\.location\.retry'\)\}\s*<\/Link>/
    )
    // Back from the email step closes them onto the button that opened them.
    assert.match(
      page,
      /if \(steps\.step !== 'email'\) \{[\s\S]{0,80}\}\s*focusButton\.current = true/
    )
    assert.include(page, 'openButton.current?.focus()')
    // A close: the steps and the email go, the page forgets its chats and reads, and once the dialog is
    // gone it moves the focus and announces.
    assert.match(
      page,
      /function closed\(\) \{\s*generation\.current \+= 1\s*router\.cancelAll\(\{ prefetch: false \}\)\s*router\.clearHistory\(\)\s*go\(\{ type: 'reset' \}\)\s*setForgotten\(refresh\.reads\(\)\)\s*say\('closed', \[\]\)\s*void refresh\.read\(\)\s*\}/
    )
    assert.include(page, 'onClosed={closed}')
    assert.match(
      page,
      /afterClosed=\{\(\) => \{\s*heading\.current\?\.focus\(\)\s*announce\(SAID_TEXT\.closed\(\)\)/
    )
    // Neither a read of its own nor a second `router.reload` or visit: the page asks the refresher.
    // Its `router` calls are the history's, which the close changes (the key stays good otherwise), the
    // close's cancelling of what started before it, and the listener for a visit of the guest's.
    assert.notMatch(page, /router\.(reload|visit)|readList/)
    assert.equal(page.match(/router\./g)?.length, 3)
    // The list refresh names the props once, `can_close` among them, and the page's visit is the other use.
    const hook = code(await read('inertia/hooks/use_list_refresh.ts'))
    assert.include(hook, "const READ = ['conversations', 'next_cursor', 'can_close', 'chat']")
    assert.equal(hook.match(/router\.reload\(/g)?.length, 1)
    assert.notInclude(hook, 'readList')
    assert.include(hook, 'export function visitList()')
    // A visit makes no visit to a page that is not the list's: it answers null, as the read does.
    assert.match(
      hook,
      /export function visitList\(\)[^{]*\{\s*return new Promise\(\(resolve\) => \{\s*if \(window\.location\.pathname !== LIST_PATH\) \{\s*resolve\(null\)\s*return\s*\}/
    )
  })

  test('T-SHOP-016 a page that closed the chats shows none until a read that started after the close has succeeded, and the line above the list goes with a list it does not describe', async ({
    assert,
  }) => {
    const page = await guestPage()
    // Nothing of the chats is drawn while forgotten: no rows, no intro, no close button, no next page.
    assert.include(page, 'const forgot = forgotten !== null')
    assert.include(page, 'const listed = forgot ? [] : conversations')
    assert.include(page, 'const closable = canClose && !forgot')
    assert.match(page, /<ConversationList\s+conversations=\{listed\}/)
    assert.include(page, '<ListPages next={forgot ? null : next} onLaterPage={onLaterPage} />')
    assert.match(page, /\{closable \? \(/)
    // It forgets at the 204, with the number of reads that had started, and trusts only a read after it.
    assert.match(
      page,
      /refresh\.onRead\(\(read\) => \{\s*if \(read\.result === null\) return\s*setForgotten\(\(mark\) => \(mark !== null && freshAfter\(mark, read\) \? null : mark\)\)/
    )
    // The line about a list stands only against a read that came after it.
    assert.match(
      page,
      /if \(line !== null && read\.number > line\.mark\) \{\s*if \(line\.ids === null \|\| !lineStands\(line\.ids, idsOf\(read\.result\)\)\) \{/
    )
    // The refresher's reads and the page's visit drop an error answer before it can take the page's place.
    const hook = code(await read('inertia/hooks/use_list_refresh.ts'))
    assert.equal(hook.match(/onHttpException: \(\) => false/g)?.length, 2)
    assert.equal(hook.match(/onNetworkError: \(\) => false/g)?.length, 2)
    assert.include(hook, 'createListRefresh<CustomerConversation[]>')
    assert.include(hook, 'onFinish: () => done(found)')
  })

  test('T-SHOP-016 the steps’ headings are h2 under the guest’s h1 and h3 in the window, and both pages draw the links between their pages with one component', async ({
    assert,
  }) => {
    const page = code(await read('inertia/pages/storefront/messages.tsx'))
    assert.include(page, 'headingLevel="h2"')
    const steps = code(await read('inertia/components/chat/continue_chat.tsx'))
    assert.include(steps, "headingLevel = 'h3'")
    assert.include(steps, "export type HeadingLevel = 'h2' | 'h3'")
    assert.equal(steps.match(/<Heading ref=\{heading\} tabIndex=\{-1\}/g)?.length, 2)
    assert.notMatch(steps, /<h3\b/)
    // The window passes no level, so it keeps its `h3` under the dialog's title.
    assert.notInclude(code(await read('inertia/components/chat/chat_window.tsx')), 'headingLevel')
    for (const path of [
      'inertia/pages/account/messages.tsx',
      'inertia/pages/storefront/messages.tsx',
    ]) {
      const source = code(await read(path))
      assert.include(source, '<ListPages next=', path)
      assert.notInclude(source, 'chat.list.older', path)
    }
    const pages = code(await read('inertia/components/chat/list_pages.tsx'))
    assert.include(pages, "t('chat.list.older')")
    assert.include(pages, "t('chat.list.newest')")
  })

  test('T-SHOP-016 a row shows its date until the page has hydrated: "Today", "Yesterday" and the clock are asked only after `useHydrated` says so', async ({
    assert,
  }) => {
    const list = code(await read('inertia/components/chat/conversation_list.tsx'))
    assert.include(list, "import { useHydrated } from '~/hooks/use_hydrated'")
    assert.match(
      list,
      /function timeLabel\(iso: string, hydrated: boolean\) \{\s*const key = dayKey\(iso\)\s*if \(!hydrated\) return dateText\(key\)\s*const day = describeDay\(key, todayKey\(\)\)/
    )
    assert.include(list, 'const hydrated = useHydrated()')
    assert.include(list, 'hydrated={hydrated}')
    // The moment is read nowhere else in the list.
    assert.lengthOf(list.match(/todayKey\(\)/g) ?? [], 1)
  })

  test('T-SHOP-016 the line about chats that wait for a confirmed email is in the account’s page, under the introduction or in the empty state, and in the window of a customer with no conversation, while user.email_verified is false', async ({
    assert,
  }) => {
    const account = code(await read('inertia/pages/account/messages.tsx'))
    assert.include(account, 'const unconfirmed = user !== null && !user.email_verified')
    assert.match(
      account,
      /conversations\.length > 0 && unconfirmed \? <UnconfirmedEmail \/> : null/
    )
    assert.match(
      account,
      /\{unconfirmed \? <UnconfirmedEmail className="justify-center" \/> : null\}/
    )
    const chatWindow = code(await read('inertia/components/chat/chat_window.tsx'))
    assert.include(chatWindow, 'const unconfirmed = user !== null && !user.email_verified')
    assert.include(chatWindow, 'unconfirmed={unconfirmed}')
    // In the empty chat, which is the chat of a customer who has no conversation with this shop.
    const empty = chatWindow.slice(chatWindow.indexOf('chat.messages.length === 0 ? ('))
    assert.isBelow(empty.indexOf('<UnconfirmedEmail'), empty.indexOf('</MessageList>'))
    const line = code(await read('inertia/components/chat/unconfirmed_email.tsx'))
    assert.include(line, "t('chat.guest.unconfirmed')")
    assert.include(line, "t('chat.guest.unconfirmed_link')")
    assert.equal(line.match(/href="\/verify-email"/g)?.length, 2)
    // No lookup: the line asks nothing of the server.
    assert.notMatch(line, /client\.request|router\.|fetch\(/)
  })

  test('T-SHOP-016 the dot never shows where the link does not: one condition, the shared has_conversations, decides the link, the dot and the menu button’s name', async ({
    assert,
  }) => {
    const header = code(await read('inertia/components/common/storefront_header.tsx'))
    assert.include(
      header,
      'const newReplies = chat.has_conversations && chat.unread !== null && chat.unread > 0'
    )
    // The link is made once, for a signed-in customer and for a guest.
    assert.lengthOf(header.match(/href="\/messages"/g) ?? [], 1)
    const links = header.slice(
      header.indexOf('const accountLinks'),
      header.indexOf('return (\n    <header')
    )
    assert.match(links, /const messages = chat\.has_conversations \? \(/)
    assert.equal(links.match(/\{messages\}/g)?.length, 2)
    assert.isBelow(links.lastIndexOf('{messages}'), links.indexOf("t('storefront.header.sign_in')"))
    assert.include(header, 'newReplies={newReplies}')
  })

  test('T-SHOP-016 the words of the guest’s page and of its close are the approved ones', async ({
    assert,
  }) => {
    const chat = JSON.parse(await read('resources/lang/en/chat.json')) as Record<string, string>
    const words: Record<string, string> = {
      'mine.intro': 'Your chats with shops on this device. Open one to read it or to write back.',
      'mine.empty_body':
        'When you chat with a shop on this device, the conversation shows up here.',
      'mine.sign_in': 'Chats in your account show once you sign in.',
      'code.opened': 'Your chats are open on this device.',
      'code.none': 'There are no chats under this email.',
      'close.button': 'Close my chats on this device',
      'close.title': 'Close your chats on this device?',
      'close.body':
        "This browser won't open them again without a code or a link from one of our emails; nothing is deleted.",
      'close.confirm': 'Close my chats',
      'close.pending': 'Closing…',
      'close.done': 'Your chats are closed on this device.',
      'close.failed': 'Your chats are still open on this device. Try again.',
      'close.unknown': "We couldn't confirm that your chats are closed. Try again.",
      'guest.unconfirmed':
        'Chatted as a guest with this email before? Those chats come back once you confirm your email.',
      'guest.unconfirmed_link': 'Confirm your email',
    }
    for (const [key, text] of Object.entries(words)) assert.equal(chat[key], text, key)
    // The button that opens the steps is the first step's own heading.
    assert.equal(chat['code.email_heading'], 'Continue an earlier chat')
  })
})

type TabCase = {
  label: string
  chat: boolean
  conversation: 'none' | 'read' | 'unread'
  expected: { enabled: boolean; unread: number | null; has_conversations: boolean }
}

// What decides the account tabs' Messages entry: the shared `chat` prop of an account page.
const TAB_CASES: TabCase[] = [
  {
    label: 'a customer who never chatted has no tab',
    chat: true,
    conversation: 'none',
    expected: { enabled: true, unread: 0, has_conversations: false },
  },
  {
    label: 'a customer with a read conversation has the tab, with no dot',
    chat: true,
    conversation: 'read',
    expected: { enabled: true, unread: 0, has_conversations: true },
  },
  {
    label: 'a customer with an unread answer has the tab, with the dot',
    chat: true,
    conversation: 'unread',
    expected: { enabled: true, unread: 1, has_conversations: true },
  },
  {
    label: 'with chat off there is no tab, whatever the customer has',
    chat: false,
    conversation: 'unread',
    expected: { enabled: false, unread: null, has_conversations: false },
  },
]

test.group('T-SHOP-016 the Messages tab of the account pages (R19)', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetMade)

  test('T-SHOP-016 {label}')
    .with(TAB_CASES)
    .run(async ({ assert }, { chat, conversation: kind, expected }) => {
      const owner = await customer()
      const answered = ago(5)
      if (kind === 'read') {
        await conversation(owner, await activeShop(), 'Hello', {
          customer: ago(60),
          shop: answered,
          customerRead: answered,
        })
      }
      if (kind === 'unread') {
        await conversation(owner, await activeShop(), 'Hello', {
          customer: ago(60),
          shop: answered,
        })
      }
      await chatSwitch(chat)

      // The tab shows while `has_conversations` and its dot while `unread` is above 0: the
      // account pages carry both, whichever of them the customer opens.
      for (const path of ['/account', '/account/orders', '/account/security']) {
        const view = await html(owner.client, path)
        assert.equal(view.status, 200, path)
        const prop = view.page?.props.chat as Record<string, unknown>
        assert.equal(prop.enabled, expected.enabled, path)
        assert.equal(prop.unread, expected.unread, path)
        assert.equal(prop.has_conversations, expected.has_conversations, path)
      }
    })

  test('T-SHOP-016 the tab follows Orders, is current on /messages, shows there with no conversation, and has the header link’s dot and name', async ({
    assert,
  }) => {
    const nav = code(await read('inertia/components/account/account_nav.tsx'))
    const orders = nav.indexOf('route="account.orders"')
    const messages = nav.indexOf('href="/messages"')
    const addresses = nav.indexOf('route="account.addresses"')
    assert.isTrue(orders > -1 && orders < messages && messages < addresses, 'after Orders')
    assert.include(nav, "component === 'account/messages'")
    // On the page itself the tab is always there; elsewhere it follows the shared prop.
    assert.match(nav, /onMessages \|\| chat\.has_conversations/)
    assert.match(nav, /aria-current=\{onMessages \? 'page' : undefined\}/)
    assert.match(nav, /chat\.unread !== null && chat\.unread > 0/)
    assert.include(nav, '<NewRepliesDot')
    assert.include(nav, "t('common.chat.messages_new')")
    assert.include(nav, "t('common.chat.messages')")
    // The row wraps, so five tabs do not scroll the page sideways at 320 px.
    assert.include(nav, 'flex flex-wrap')
  })

  test('T-SHOP-016 the list reads only while it is the list’s URL, the refresher stops with the page and the launcher always tells it a window closed', async ({
    assert,
  }) => {
    const hook = code(await read('inertia/hooks/use_list_refresh.ts'))
    assert.include(hook, "const LIST_PATH = '/messages'")
    // Another address ends the run at once, before any read is made.
    assert.match(
      hook,
      /if \(window\.location\.pathname !== LIST_PATH\) \{\s*done\(null\)\s*return\s*\}\s*let found: CustomerConversation\[\] \| null = null\s*router\.reload/
    )
    assert.include(hook, 'refresh.start()')
    assert.include(hook, 'refresh.stop()')
    const launcher = code(await read('inertia/components/chat/chat_launcher.tsx'))
    // The page is told whether or not a link is being followed: only the launcher's own read of
    // `chat` depends on that (chat part C3), and it comes after the page has been told.
    assert.match(
      launcher,
      /if \(!mounted\.current\) return\s*notify\.current\?\.\(false\)\s*reads\.closed\(\{ leaving: following\.current \}\)/
    )
    assert.notMatch(launcher, /if \([^)]*(following|leaving)[^)]*\)[^\n]*notify\.current/)
  })
})
