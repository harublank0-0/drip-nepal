import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { MessageBuilder } from '@adonisjs/core/helpers'
import router from '@adonisjs/core/services/router'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import User from '#models/user'
import { startSession, SESSION_KEYS } from '#controllers/support/session'
import { signStopLink } from '#modules/messaging/queries'
import { resetChatEnabledCache } from '#modules/platform/settings'
import { INBOX_COMPONENT, INBOX_PROPS, reloadProps } from '#shared/ui/inbox'
import { testBrowser } from '#tests/support/browser'
import { chatPhoto, PHOTO_SIZE } from '#tests/support/chat_photo_sends'
import { insertAccountOrder, setSetting } from '#tests/support/checkout'
import { verifiedVisitor } from '#tests/support/chat_guests'
import { send, signIn } from '#tests/support/courier_http'
import { randomIPv4, type Guest } from '#tests/support/identity'
import { cacheControl, html, visit, type Page } from '#tests/support/inertia_pages'
import { chatSwitchedOn } from '#tests/support/live'
import {
  CIPHERTEXT,
  guestMessageValues,
  insertConversation,
  insertGuestConversation,
  insertShop,
  messageValues,
  next,
  type ConversationRef,
} from '#tests/support/schema_rows'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * The seller's Messages page, `/seller/{shopSlug}/messages` and `/seller/{shopSlug}/messages/
 * {conversationId}` (docs/08 §2.5 `seller/messages`, §3.1 "Chat", §4.3 `InboxList`, `InboxThread`;
 * docs/07 §3.4, §4.5 "Page routes", §5.2; 02 J-21; chat part C2's screens): what the server decides.
 * The page renders in the browser in the seller layout; what the browser does with its props (the
 * list, the thread, the reload on a signal, focus) is checked in a browser, and its rules are
 * tests/unit/ui/inbox.spec.ts, reload_queue.spec.ts and page_title.spec.ts. Conversations are
 * written straight into the tables, as the operations' own specs do.
 *
 * - T-SHOP-017, the page: it opens for the owner as `seller/messages`, as a first visit and as an
 *   Inertia visit, never stored (`private, no-store`) and with encrypted history (T-SEC-043); its
 *   props are exactly the first page of `listShopConversations` (`conversations`, `next_cursor`,
 *   `filter`, read from the URL with the operation's names, a cursor of one working on the other);
 *   with a conversation ID, its own `ShopConversation` row (`conversation`) and its newest messages
 *   (`messages`), what `listShopConversationMessages` answers, so a conversation past the list's
 *   first page or out of the Unread filter opens whole; a parameter the list refuses is dropped by
 *   a redirect; a guest is sent to `/login` with the page as `return_to`.
 * - T-SHOP-017, photos (chat part C5): the `messages` prop of an open conversation holds each message's
 *   photos in order, each with the shop's own view addresses (`/api/v1/seller/shops/{slug}/conversations/
 *   {id}/photos/{photoId}/thumb` and `/full`) and its size and nothing of storage, and a message's
 *   `photo_count`; the list props, `conversations` and the open `conversation`, carry
 *   `last_message_photo_count` beside a null `last_message_preview` for a message of photos alone.
 * - T-SHOP-017, `emails_stopped` (chat part C6): whether this shop's chat emails are stopped, by the
 *   switch inside chat or the link in an email, false for a shop that never stopped them and while chat
 *   is off, never another shop's, the same with and without a conversation ID, brought again by the
 *   page's reload, and a prop of no other page; and the list's rows and the open conversation's say
 *   which side has blocked the chat.
 * - T-SHOP-017, who: the owner, a manager and an order fulfiller open it, a catalog
 *   editor and a viewer get the 403 page of the order pages, and the page follows the `messages_view`
 *   gate (`suspended` and the owner's `pending_review` and `rejected` open, `closed` is 403). While
 *   `chat_enabled` is off the page still opens by its URL and reads, and its shared `chat` prop says
 *   chat is off, with no channel.
 * - T-SEC-001: another shop's conversation, an unknown ID and a segment that is not a UUID are the 404
 *   page with no data in its props.
 * - T-SHOP-017, privacy (07 §5.2 rules 3 and 5): the page's own props, as JSON text, hold neither
 *   the customer's email, user ID, phone, address, full name nor another order, and no member's user
 *   ID; an order card links the shop's own order page and no link to `/shops/{slug}` exists. A
 *   guest's conversation shows the name they typed with `is_guest` true, as the operations answer,
 *   and the page, as a whole, holds neither their email, nor their browser's ID or token, nor the
 *   email the browser has verified (chat part C3).
 * - T-SHOP-017 and 07 §3.4, `seller_seen_at`: a read mark sent with `X-Poll: 1` and a partial
 *   reload of the page's props with `X-Poll: 1`, which is what the page sends by itself after a
 *   signal, leave it as it was, as do the JSON reads; the same mark without the header, a visit and
 *   a partial reload without the header refresh it.
 * - The sources are read for what no render here can show: the page and its thread follow no live
 *   channel (one connection, the layout's), and the browser builds no channel name.
 */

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

const pageOf = (slug: string) => `/seller/${slug}/messages`
const openPage = (slug: string, id: string) => `${pageOf(slug)}/${id}`
const listApi = (slug: string) => `/api/v1/seller/shops/${slug}/conversations`
const messagesApi = (slug: string, id: string) => `${listApi(slug)}/${id}/messages`
const readApi = (slug: string, id: string) => `${listApi(slug)}/${id}/read`

const minutesBack = (minutes: number) => new Date(Date.now() - minutes * 60_000)

// The page object of a first visit, with the history flag the seller surface sets (T-SEC-043).
const encryptsHistory = (page: Page | null) =>
  (page as (Page & { encryptHistory?: boolean }) | null)?.encryptHistory

// A signed-in member of a shop, as the page helpers take a client.
async function member(userId: string): Promise<Guest> {
  return { browser: await signIn(userId), ip: randomIPv4() }
}

// A redirect's target, path and query, without the origin.
async function redirectOf(client: Guest, path: string) {
  const response = await client.browser.request(path, { headers: { Accept: 'text/html' } })
  await response.arrayBuffer()
  const location = new URL(response.headers.get('location') ?? '', 'http://localhost')
  return { status: response.status, target: `${location.pathname}${location.search}` }
}

async function chatSwitch(on: boolean) {
  await setSetting('chat_enabled', on)
  resetChatEnabledCache()
}

type Customer = { id: string; email: string }

// A customer account with an email, a name and a phone (sealed, as the table keeps it).
async function customerAccount(fullName = 'Ram Bahadur Thapa'): Promise<Customer> {
  const n = next()
  const email = `ram-${n}@customer.example`
  const [row] = await db
    .table('users')
    .insert({
      email,
      full_name: fullName,
      password_hash: 'x',
      phone_enc: CIPHERTEXT,
      phone_hash: Buffer.alloc(32, 7),
      phone_last4: '5903',
    })
    .returning('id')
  return { id: row.id as string, email }
}

// The ID of a new customer account.
async function newCustomerId(fullName?: string) {
  const account = await customerAccount(fullName)
  return account.id
}

type Started = ConversationRef & { messageId: string }

/*
 * A conversation of `customerId` with `shopId`, as a start leaves it: the customer's first message
 * `minutes` ago, the conversation's times moved to it, and the shop's mark at `shopReadAt`.
 */
async function started(
  shopId: string,
  customerId: string,
  options: {
    minutes?: number
    text?: string
    from?: 'product' | 'order' | 'cart' | 'checkout'
    read?: boolean
  } = {}
): Promise<Started> {
  const sentAt = minutesBack(options.minutes ?? 10)
  const conversation = await insertConversation(shopId, {
    customer_user_id: customerId,
    started_from: options.from ?? 'cart',
    last_message_at: sentAt,
    last_customer_message_at: sentAt,
    customer_read_at: sentAt,
    shop_read_at: options.read ? sentAt : null,
  })
  const [row] = await db
    .table('conversation_messages')
    .insert(
      messageValues(conversation, {
        body: options.text ?? 'Is M true to size?',
        created_at: sentAt,
      })
    )
    .returning('id')
  return { ...conversation, messageId: row.id as string }
}

// Customer messages after the start, one a minute, the newest `lastMinutes` ago; the times move to the last.
async function moreMessages(conversation: ConversationRef, count: number, lastMinutes = 1) {
  const times: Date[] = []
  for (let index = 0; index < count; index += 1) {
    const at = minutesBack(lastMinutes + (count - 1 - index))
    times.push(at)
    await db
      .table('conversation_messages')
      .insert(messageValues(conversation, { body: `Message ${index + 1}`, created_at: at }))
  }
  const newest = times[times.length - 1]
  await db
    .from('conversations')
    .where('id', conversation.id)
    .update({ last_message_at: newest, last_customer_message_at: newest })
}

// The seller's own sign-in, which can set `seller_seen_at` in the past (docs/07 §3.4).
router.get('/__test__/seller-messages/sign-in/:id', async (ctx) => {
  const user = await User.findOrFail(ctx.params.id)
  await user.refresh()
  await startSession(ctx, user, user.securityStamp)
  const seen = ctx.request.qs().seller_seen_at
  if (typeof seen === 'string') ctx.session.put(SESSION_KEYS.sellerSeenAt, seen)
  return { session_id: ctx.session.sessionId }
})

async function signInSeen(userId: string, seenAt: Date) {
  const browser = testBrowser()
  const response = await browser.request(
    `/__test__/seller-messages/sign-in/${userId}?seller_seen_at=${seenAt.toISOString()}`
  )
  if (response.status !== 200) throw new Error(`sign-in answered ${response.status}`)
  const { session_id: sessionId } = (await response.json()) as { session_id: string }
  return { browser, sessionId }
}

// `seller_seen_at` as the session row holds it.
async function sellerSeenAt(sessionId: string) {
  const row = await db.from('sessions').where('id', sessionId).first()
  const data = new MessageBuilder().verify<Record<string, unknown>>(row.data, row.id)
  return String(data?.seller_seen_at)
}

// The Inertia version of the build, which a partial reload must send.
async function buildVersion() {
  const response = await testBrowser().request('/login', { headers: { Accept: 'text/html' } })
  return /"version":"([^"]*)"/.exec(await response.text())?.[1] ?? ''
}

/*
 * What the page sends by itself after a signal or a reconnect: a partial reload of its own props and
 * the shared `chat`, with `X-Poll: 1` (`poll`) or without it.
 */
async function partialReload(
  browser: Guest['browser'],
  path: string,
  options: { poll: boolean; only?: string[] }
) {
  const only = options.only ?? reloadProps(INBOX_COMPONENT)
  const response = await browser.request(path, {
    headers: {
      'X-Inertia': 'true',
      'X-Inertia-Version': await buildVersion(),
      'X-Inertia-Partial-Component': 'seller/messages',
      'X-Inertia-Partial-Data': only.join(','),
      ...(options.poll ? { 'X-Poll': '1' } : {}),
    },
  })
  const text = await response.text()
  return { status: response.status, page: JSON.parse(text) as Page }
}

// Every key of a JSON value, at any depth.
function keysOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysOf)
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, inner]) => [key, ...keysOf(inner)])
}

// The members of the page's props that are not the shared ones every page carries.
function ownProps(page: Page | null) {
  return Object.fromEntries(
    Object.entries(page?.props ?? {}).filter(([name]) => !SHARED_PROPS.includes(name))
  )
}

test.group('T-SHOP-017 the seller Messages page', (group) => {
  group.each.setup(chatSwitchedOn)

  test('T-SHOP-017 /messages opens for the owner, never stored, its props exactly the first page of listShopConversations [T-SEC-043]', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const first = await customerAccount()
    const second = await customerAccount('Sita Shrestha')
    await started(shop.shopId, first.id, { minutes: 20, text: 'Is M true to size?' })
    await started(shop.shopId, second.id, { minutes: 5, text: 'Can it come on Saturday?' })

    const api = await send(owner.browser, 'GET', listApi(shop.slug))
    assert.equal(api.status, 200, api.text)
    assert.lengthOf(api.body.data, 2)
    const view = await html(owner, pageOf(shop.slug))
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'seller/messages')
    assert.equal(cacheControl(view), 'private, no-store')
    assert.isTrue(encryptsHistory(view.page), 'T-SEC-043')
    assert.sameMembers(Object.keys(view.page!.props), [...SHARED_PROPS, ...INBOX_PROPS])
    assert.deepEqual(ownProps(view.page), {
      filter: 'all',
      conversations: api.body.data,
      next_cursor: api.body.meta.next_cursor,
      conversation: null,
      messages: null,
      emails_stopped: false,
    })
    // The shared prop gives the sidebar its count, and the layout the channel to follow.
    assert.deepEqual(view.page?.props.chat, {
      enabled: true,
      unread: null,
      has_conversations: false,
      shop_unread: 2,
      shop_channel: `chat/shops/${shop.shopId}`,
    })

    const visited = await visit(owner, pageOf(shop.slug))
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'seller/messages')
    assert.include(cacheControl(visited), 'no-store')
    assert.deepEqual(visited.page.props.conversations, api.body.data)
  })

  test("T-SHOP-017 /messages/{id} adds the conversation's own row and its newest messages, as the operations answer", async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const customer = await customerAccount()
    const chat = await started(shop.shopId, customer.id, { minutes: 90, from: 'cart' })
    await moreMessages(chat, 3)

    const list = await send(owner.browser, 'GET', listApi(shop.slug))
    const thread = await send(owner.browser, 'GET', messagesApi(shop.slug, chat.id))
    assert.equal(thread.status, 200, thread.text)
    const view = await html(owner, openPage(shop.slug, chat.id))
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'seller/messages')
    assert.equal(cacheControl(view), 'private, no-store')
    assert.deepEqual(view.page?.props.conversation, list.body.data[0])
    assert.deepEqual(view.page?.props.messages, {
      items: thread.body.data,
      next_cursor: thread.body.meta.next_cursor,
    })
    assert.lengthOf(thread.body.data, 4)
    assert.deepEqual(view.page?.props.conversations, list.body.data)

    // The first page of the conversation is also what an Inertia visit gets.
    const visited = await visit(owner, openPage(shop.slug, chat.id))
    assert.deepEqual(visited.page.props.conversation, list.body.data[0])
  })

  test('T-SHOP-017 the messages prop holds each photo with the shop’s own view addresses and no storage address, and the list props the photo count of the newest message [T-SHOP-021]', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const customer = await customerAccount()
    const chat = await started(shop.shopId, customer.id, {
      minutes: 60,
      text: 'Is M true to size?',
    })
    const second = await customerAccount('Sita Shrestha')
    const plain = await started(shop.shopId, second.id, {
      minutes: 90,
      text: 'Can it come on Saturday?',
    })

    // The customer sends two photos with a text, then the shop answers with one photo alone.
    const sent = minutesBack(30)
    const [asked] = await db
      .table('conversation_messages')
      .insert(messageValues(chat, { body: 'These two.', photo_count: 2, created_at: sent }))
      .returning('id')
    const customerPhotos = [
      await chatPhoto(chat, 'customer', { message: { id: asked.id as string, position: 1 } }),
      await chatPhoto(chat, 'customer', { message: { id: asked.id as string, position: 2 } }),
    ]
    const answered = minutesBack(10)
    const [answer] = await db
      .table('conversation_messages')
      .insert(
        messageValues(chat, {
          author_side: 'shop',
          author_user_id: shop.ownerId,
          body: null,
          photo_count: 1,
          created_at: answered,
        })
      )
      .returning('id')
    const shopPhoto = await chatPhoto(chat, 'shop', {
      message: { id: answer.id as string, position: 1 },
    })
    await db.from('conversations').where('id', chat.id).update({
      last_message_at: answered,
      last_customer_message_at: sent,
      last_shop_message_at: answered,
    })

    const thread = await send(owner.browser, 'GET', messagesApi(shop.slug, chat.id))
    assert.equal(thread.status, 200, thread.text)
    const list = await send(owner.browser, 'GET', listApi(shop.slug))
    assert.equal(list.status, 200, list.text)
    const view = await html(owner, openPage(shop.slug, chat.id))
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'seller/messages')
    // The props are what the operations answer.
    assert.deepEqual(view.page?.props.messages, {
      items: thread.body.data,
      next_cursor: thread.body.meta.next_cursor,
    })

    type Photo = { id: string; width: number; height: number; thumb_url: string; full_url: string }
    type Item = {
      id: string
      kind: string
      body: string | null
      photo_count: number
      photos: Photo[]
    }
    const items = (view.page?.props.messages as { items: Item[] }).items
    const withText = items.find((item) => item.id === asked.id)
    const alone = items.find((item) => item.id === answer.id)
    const base = `${listApi(shop.slug)}/${chat.id}/photos`
    // The customer's message: its text, both photos in the order they were attached, the shop's own addresses.
    assert.equal(withText?.body, 'These two.')
    assert.equal(withText?.photo_count, 2)
    assert.deepEqual(
      withText?.photos.map((photo) => photo.id),
      customerPhotos
    )
    // The shop's own message of photos alone: no text, one photo.
    assert.isNull(alone?.body)
    assert.equal(alone?.photo_count, 1)
    assert.deepEqual(alone?.photos, [
      {
        id: shopPhoto,
        width: PHOTO_SIZE.width,
        height: PHOTO_SIZE.height,
        thumb_url: `${base}/${shopPhoto}/thumb`,
        full_url: `${base}/${shopPhoto}/full`,
      },
    ])
    for (const photo of withText?.photos ?? []) {
      assert.deepEqual(Object.keys(photo).sort(), [
        'full_url',
        'height',
        'id',
        'thumb_url',
        'width',
      ])
      assert.equal(photo.thumb_url, `${base}/${photo.id}/thumb`)
      assert.equal(photo.full_url, `${base}/${photo.id}/full`)
    }
    // The text-only messages of the thread hold no photo and an empty list, as an item card does.
    for (const item of items.filter((one) => ![asked.id, answer.id].includes(one.id))) {
      assert.equal(item.photo_count, 0, item.id)
      assert.deepEqual(item.photos, [], item.id)
    }
    // Nothing of storage reaches the page: no key, no upload address, no origin, only the view paths.
    const shown = JSON.stringify(view.page?.props.messages)
    assert.notMatch(shown, /https?:|amazonaws|X-Amz|upload_url|original_key|presigned|private\//i)
    for (const photo of items.flatMap((item) => item.photos)) {
      assert.match(photo.thumb_url, /^\/api\/v1\/seller\/shops\/[^/]+\/conversations\//)
      assert.match(photo.full_url, /^\/api\/v1\/seller\/shops\/[^/]+\/conversations\//)
    }

    // The list rows: the photos alone have no preview and their count, the text has its words and none.
    assert.deepEqual(view.page?.props.conversations, list.body.data)
    const rows = view.page?.props.conversations as {
      id: string
      last_message_preview: string | null
      last_message_photo_count: number
    }[]
    const row = rows.find((one) => one.id === chat.id)
    const textRow = rows.find((one) => one.id === plain.id)
    assert.isNull(row?.last_message_preview)
    assert.equal(row?.last_message_photo_count, 1)
    assert.equal(textRow?.last_message_preview, 'Can it come on Saturday?')
    assert.equal(textRow?.last_message_photo_count, 0)
    assert.deepEqual(view.page?.props.conversation, row)
  })

  test('T-SHOP-017 a conversation of more than 30 messages gives a cursor that listShopConversationMessages takes', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const customer = await customerAccount()
    const chat = await started(shop.shopId, customer.id, { minutes: 200 })
    await moreMessages(chat, 30)

    const view = await html(owner, openPage(shop.slug, chat.id))
    const messages = view.page?.props.messages as {
      items: { id: string }[]
      next_cursor: string | null
    }
    assert.lengthOf(messages.items, 30)
    assert.isString(messages.next_cursor)
    const api = await send(owner.browser, 'GET', messagesApi(shop.slug, chat.id))
    assert.deepEqual(
      messages.items.map((item) => item.id),
      api.body.data.map((item: { id: string }) => item.id)
    )
    assert.equal(messages.next_cursor, api.body.meta.next_cursor)
    // The page's cursor opens the API's next page, which holds the first message of the start.
    const older = await send(
      owner.browser,
      'GET',
      `${messagesApi(shop.slug, chat.id)}?cursor=${encodeURIComponent(String(messages.next_cursor))}`
    )
    assert.equal(older.status, 200, older.text)
    assert.deepEqual(
      older.body.data.map((item: { id: string }) => item.id),
      [chat.messageId]
    )
  })

  test('T-SHOP-017 a conversation past the first page, or out of the Unread filter, opens from its own row', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const newest = await started(shop.shopId, await newCustomerId(), { minutes: 5 })
    const oldest = await started(shop.shopId, await newCustomerId(), {
      minutes: 60,
      read: true,
      text: 'Thanks, got it',
    })

    // The page's first page holds one conversation, and the open one is not it.
    const past = await html(owner, `${openPage(shop.slug, oldest.id)}?limit=1`)
    assert.equal(past.status, 200)
    const listed = past.page?.props.conversations as { id: string }[]
    assert.deepEqual(
      listed.map((row) => row.id),
      [newest.id]
    )
    assert.equal((past.page?.props.conversation as { id: string }).id, oldest.id)
    assert.equal(
      (past.page?.props.messages as { items: { body: string }[] }).items[0].body,
      'Thanks, got it'
    )

    // The conversation the shop has read is not under Unread, and still opens whole.
    const filtered = await html(owner, `${openPage(shop.slug, oldest.id)}?filter=unread`)
    assert.equal(filtered.status, 200)
    const unread = filtered.page?.props.conversations as { id: string }[]
    assert.deepEqual(
      unread.map((row) => row.id),
      [newest.id]
    )
    assert.equal((filtered.page?.props.conversation as { unread: boolean }).unread, false)
    assert.equal(filtered.page?.props.filter, 'unread')
  })

  test('T-SHOP-017 /messages reads filter and cursor from the URL with the operation’s names, and pages by its cursor', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    for (const [minutes, read] of [
      [30, false],
      [20, false],
      [10, true],
    ] as const) {
      await started(shop.shopId, await newCustomerId(), { minutes, read })
    }

    const unread = await send(owner.browser, 'GET', `${listApi(shop.slug)}?filter=unread`)
    const filtered = await visit(owner, `${pageOf(shop.slug)}?filter=unread`)
    assert.equal(filtered.status, 200)
    assert.equal(filtered.page.props.filter, 'unread')
    assert.deepEqual(filtered.page.props.conversations, unread.body.data)
    assert.lengthOf(unread.body.data, 2)

    // The API's cursor opens the page's next page, and the other way round.
    const query = 'limit=2'
    const api = await send(owner.browser, 'GET', `${listApi(shop.slug)}?${query}`)
    assert.isString(api.body.meta.next_cursor)
    const first = await visit(owner, `${pageOf(shop.slug)}?${query}`)
    assert.deepEqual(first.page.props.conversations, api.body.data)
    assert.equal(first.page.props.next_cursor, api.body.meta.next_cursor)
    const cursor = encodeURIComponent(String(api.body.meta.next_cursor))
    const nextApi = await send(
      owner.browser,
      'GET',
      `${listApi(shop.slug)}?${query}&cursor=${cursor}`
    )
    const nextPage = await visit(owner, `${pageOf(shop.slug)}?${query}&cursor=${cursor}`)
    assert.equal(nextPage.status, 200)
    assert.deepEqual(nextPage.page.props.conversations, nextApi.body.data)
    assert.lengthOf(nextApi.body.data, 1)
    assert.isNull(nextPage.page.props.next_cursor)
  })

  test(
    'T-SHOP-017 a parameter the page refuses is dropped by a redirect to the page without it: {label}'
  )
    .with([
      { label: 'an unknown parameter', query: '?utm_source=mail', expected: '' },
      { label: 'an unknown filter', query: '?filter=archived&limit=2', expected: '?limit=2' },
      { label: 'a limit of 0', query: '?limit=0', expected: '' },
      {
        label: 'a foreign cursor',
        query: '?filter=unread&cursor=bm9wZQ',
        expected: '?filter=unread',
      },
      { label: 'a conversation page', query: '?utm_source=mail', expected: '', conversation: true },
    ])
    .run(async ({ assert }, { query, expected, conversation }) => {
      const shop = await createOwnerShop()
      const owner = await member(shop.ownerId)
      const chat = await started(shop.shopId, await newCustomerId())
      const path = conversation ? openPage(shop.slug, chat.id) : pageOf(shop.slug)
      const answer = await redirectOf(owner, `${path}${query}`)
      assert.equal(answer.status, 302)
      assert.equal(answer.target, `${path}${expected}`)
    })

  test('T-SHOP-017 a signed-out visit goes to /login with the page as return_to')
    .with([{ label: 'the list' }, { label: 'a conversation' }])
    .run(async ({ assert }, { label }) => {
      const shop = await createOwnerShop()
      const path = label === 'the list' ? pageOf(shop.slug) : openPage(shop.slug, randomUUID())
      const response = await testBrowser().request(path, { headers: { Accept: 'text/html' } })
      await response.arrayBuffer()
      assert.equal(response.status, 302)
      const location = new URL(response.headers.get('location') ?? '', 'http://localhost')
      assert.equal(location.pathname, '/login')
      assert.equal(location.searchParams.get('return_to'), path)
    })
})

test.group('T-SHOP-017 who may open the seller Messages page', (group) => {
  group.each.setup(chatSwitchedOn)

  test(
    'T-SHOP-017 the {role} gets {expected}, on the list and on a conversation, as the order pages answer'
  )
    .with([
      { role: 'owner', expected: 200 },
      { role: 'manager', expected: 200 },
      { role: 'order_fulfiller', expected: 200 },
      { role: 'catalog_editor', expected: 403 },
      { role: 'viewer', expected: 403 },
    ])
    .run(async ({ assert }, { role, expected }) => {
      const shop = await createOwnerShop()
      const userId = role === 'owner' ? shop.ownerId : await addMember(shop.shopId, role)
      const client = await member(userId)
      const chat = await started(shop.shopId, await newCustomerId())
      // The 403 page of the order pages, which a catalog editor gets.
      const editor = await member(await addMember(shop.shopId, 'catalog_editor'))
      const baseline = await html(editor, `/seller/${shop.slug}/orders`)
      assert.equal(baseline.status, 403)

      for (const path of [pageOf(shop.slug), openPage(shop.slug, chat.id)]) {
        const view = await html(client, path)
        assert.equal(view.status, expected, path)
        if (expected === 403) {
          assert.equal(view.page?.component, baseline.page?.component, path)
          assert.notProperty(view.page!.props, 'conversations', path)
          assert.notProperty(view.page!.props, 'messages', path)
          assert.notProperty(view.page!.props, 'emails_stopped', path)
        }
      }
      // The shared prop shows the Messages entry exactly where the page opens.
      const overview = await html(client, `/seller/${shop.slug}`)
      const props = overview.page?.props.chat as {
        shop_unread: number | null
        shop_channel: string | null
      }
      assert.equal(props.shop_unread !== null, expected === 200)
      assert.equal(props.shop_channel !== null, expected === 200)
    })

  test('T-SHOP-017 the page follows the messages view gate: {status} {mode}')
    .with([
      { status: 'suspended' as const, mode: 'fulfill_existing' as const, expected: 200 },
      { status: 'suspended' as const, mode: 'frozen' as const, expected: 200 },
      { status: 'pending_review' as const, mode: null, expected: 200 },
      { status: 'rejected' as const, mode: null, expected: 200 },
      { status: 'closed' as const, mode: null, expected: 403 },
    ])
    .run(async ({ assert }, { status, mode, expected }) => {
      const shop = await createOwnerShop()
      const owner = await member(shop.ownerId)
      const chat = await started(shop.shopId, await newCustomerId())
      await setShopStatus(shop.shopId, status, mode)
      for (const path of [pageOf(shop.slug), openPage(shop.slug, chat.id)]) {
        const view = await html(owner, path)
        assert.equal(view.status, expected, path)
        // The page draws its note for a shop that cannot answer from the status it carries.
        if (expected === 200) {
          assert.equal((view.page?.props.current_shop as { status: string }).status, status)
        }
      }
    })

  test('T-SHOP-017 a manager of a pending_review shop gets the 403 page, as for every member page', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const manager = await member(await addMember(shop.shopId, 'manager'))
    await setShopStatus(shop.shopId, 'pending_review')
    const view = await html(manager, pageOf(shop.slug))
    assert.equal(view.status, 403)
  })

  test('T-SHOP-017 with chat_enabled off the page still opens by its URL and reads, and says chat is off', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const chat = await started(shop.shopId, await newCustomerId(), { text: 'Hello' })
    await chatSwitch(false)

    for (const path of [pageOf(shop.slug), openPage(shop.slug, chat.id)]) {
      const view = await html(owner, path)
      assert.equal(view.status, 200, path)
      assert.equal(view.page?.component, 'seller/messages', path)
      assert.deepEqual(view.page?.props.chat, {
        enabled: false,
        unread: null,
        has_conversations: false,
        shop_unread: null,
        shop_channel: null,
      })
    }
    const open = await html(owner, openPage(shop.slug, chat.id))
    assert.lengthOf(open.page?.props.conversations as unknown[], 1)
    assert.equal(
      (open.page?.props.messages as { items: { body: string }[] }).items[0].body,
      'Hello'
    )
  })
})

test.group(
  'T-SHOP-017 whether the shop’s chat emails are stopped, and who has blocked',
  (group) => {
    group.each.setup(chatSwitchedOn)

    const emailsApi = (slug: string) => `${listApi(slug)}/emails`
    const stoppedOn = async (client: Guest, path: string) => {
      const view = await html(client, path)
      if (view.status !== 200) throw new Error(`${path} answered ${view.status}`)
      return view.page?.props.emails_stopped
    }

    test('T-SHOP-017 emails_stopped follows the switch, with and without a conversation, and is false before anybody has touched it', async ({
      assert,
    }) => {
      const shop = await createOwnerShop()
      const owner = await member(shop.ownerId)
      const chat = await started(shop.shopId, await newCustomerId())
      const paths = [pageOf(shop.slug), openPage(shop.slug, chat.id)]

      // No row at all, then a row that a check of the emails has made: neither is a stop.
      assert.isNull(await db.from('shop_chat_emails').where('shop_id', shop.shopId).first())
      for (const path of paths) assert.strictEqual(await stoppedOn(owner, path), false, path)
      await db.table('shop_chat_emails').insert({ shop_id: shop.shopId })
      for (const path of paths) assert.strictEqual(await stoppedOn(owner, path), false, path)

      const stop = await send(owner.browser, 'POST', emailsApi(shop.slug), { stopped: true })
      assert.equal(stop.status, 200, stop.text)
      for (const path of paths) assert.strictEqual(await stoppedOn(owner, path), true, path)
      // Every member who may open the page is told, whoever stopped them.
      const fulfiller = await member(await addMember(shop.shopId, 'order_fulfiller'))
      assert.strictEqual(await stoppedOn(fulfiller, pageOf(shop.slug)), true)

      const start = await send(owner.browser, 'POST', emailsApi(shop.slug), { stopped: false })
      assert.equal(start.status, 200, start.text)
      for (const path of paths) assert.strictEqual(await stoppedOn(owner, path), false, path)
    })

    test('T-SHOP-017 the link in the shop’s email sets the same state', async ({ assert }) => {
      const shop = await createOwnerShop()
      const owner = await member(shop.ownerId)
      const token = signStopLink(hmacKeys.chatLink.release(), { side: 'shop', shopId: shop.shopId })
      const pressed = await send(owner.browser, 'POST', '/api/v1/conversations/emails', {
        token,
        stopped: true,
      })
      assert.equal(pressed.status, 200, pressed.text)
      assert.strictEqual(await stoppedOn(owner, pageOf(shop.slug)), true)
    })

    test('T-SEC-001 another shop’s stop is never this shop’s, in either direction', async ({
      assert,
    }) => {
      const shop = await createOwnerShop()
      const elsewhere = await createOwnerShop()
      const owner = await member(shop.ownerId)
      const other = await member(elsewhere.ownerId)
      await db
        .table('shop_chat_emails')
        .insert({ shop_id: elsewhere.shopId, stopped_at: minutesBack(5) })

      // No row of its own, then a row that says that its emails go.
      assert.strictEqual(await stoppedOn(owner, pageOf(shop.slug)), false)
      await db.table('shop_chat_emails').insert({ shop_id: shop.shopId })
      assert.strictEqual(await stoppedOn(owner, pageOf(shop.slug)), false)
      assert.strictEqual(await stoppedOn(other, pageOf(elsewhere.slug)), true)
    })

    test('T-SHOP-017 while chat is off the page does not say that the emails are stopped', async ({
      assert,
    }) => {
      const shop = await createOwnerShop()
      const owner = await member(shop.ownerId)
      const chat = await started(shop.shopId, await newCustomerId())
      await db
        .table('shop_chat_emails')
        .insert({ shop_id: shop.shopId, stopped_at: minutesBack(5) })
      await chatSwitch(false)
      for (const path of [pageOf(shop.slug), openPage(shop.slug, chat.id)]) {
        assert.strictEqual(await stoppedOn(owner, path), false, path)
      }
    })

    test('T-SHOP-017 the reload of the page’s props brings emails_stopped again, and no other page has it', async ({
      assert,
    }) => {
      const shop = await createOwnerShop()
      const owner = await member(shop.ownerId)
      const chat = await started(shop.shopId, await newCustomerId())
      const path = openPage(shop.slug, chat.id)
      assert.strictEqual(await stoppedOn(owner, path), false)
      await db
        .table('shop_chat_emails')
        .insert({ shop_id: shop.shopId, stopped_at: minutesBack(1) })
      const reload = await partialReload(owner.browser, path, { poll: true })
      assert.equal(reload.status, 200)
      assert.strictEqual(reload.page.props.emails_stopped, true)

      for (const elsewhere of [
        `/seller/${shop.slug}`,
        `/seller/${shop.slug}/orders`,
        '/messages',
      ]) {
        const view = await html(owner, elsewhere)
        assert.equal(view.status, 200, elsewhere)
        assert.notProperty(view.page!.props, 'emails_stopped', elsewhere)
      }
    })

    test('T-SHOP-017 the list’s row and the open conversation’s say which side has blocked the chat', async ({
      assert,
    }) => {
      const shop = await createOwnerShop()
      const owner = await member(shop.ownerId)
      const chat = await started(shop.shopId, await newCustomerId())
      const blocks = async () => {
        const view = await html(owner, openPage(shop.slug, chat.id))
        type Row = { blocked_by_customer: boolean; blocked_by_shop: boolean }
        const open = view.page?.props.conversation as Row
        const [listed] = view.page?.props.conversations as Row[]
        assert.deepEqual(open, listed)
        return { own: open.blocked_by_shop, other: open.blocked_by_customer }
      }
      assert.deepEqual(await blocks(), { own: false, other: false })

      const blockApi = `${listApi(shop.slug)}/${chat.id}/block`
      const block = await send(owner.browser, 'POST', blockApi)
      assert.equal(block.status, 204, block.text)
      assert.deepEqual(await blocks(), { own: true, other: false })
      await db
        .from('conversations')
        .where('id', chat.id)
        .update({ customer_blocked_at: new Date() })
      assert.deepEqual(await blocks(), { own: true, other: true })
      const lifted = await send(owner.browser, 'DELETE', blockApi)
      assert.equal(lifted.status, 204, lifted.text)
      assert.deepEqual(await blocks(), { own: false, other: true })
    })
  }
)

test.group('T-SEC-001 the seller Messages page is scoped to its shop', (group) => {
  group.each.setup(chatSwitchedOn)

  test("T-SEC-001 another shop's conversation, an unknown ID and a segment that is not a UUID are the 404 page with no data", async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    await started(shop.shopId, await newCustomerId())
    const elsewhere = await started(await insertShop(), await newCustomerId('Other Person'), {
      text: 'A secret question of another shop',
    })
    const misses: [string, string][] = [
      ["another shop's conversation", openPage(shop.slug, elsewhere.id)],
      ['an unknown conversation', openPage(shop.slug, randomUUID())],
      ['a number', openPage(shop.slug, '12345')],
      ['a word', openPage(shop.slug, 'not-a-uuid')],
    ]
    const pages = []
    for (const [label, path] of misses) {
      const view = await html(owner, path)
      assert.equal(view.status, 404, label)
      assert.equal(view.page?.component, 'errors/not_found', label)
      for (const name of INBOX_PROPS) assert.notProperty(view.page!.props, name, label)
      assert.notInclude(JSON.stringify(view.page), 'A secret question', label)
      assert.notInclude(JSON.stringify(view.page), 'Other Person', label)
      pages.push(view.page)
    }
    // Another shop's ID answers as an unknown one does.
    assert.deepEqual(Object.keys(pages[0]!.props), Object.keys(pages[1]!.props))
  })

  test('T-SEC-001 the list holds only the shop’s own conversations, and the unread count only theirs', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const own = await started(shop.shopId, await newCustomerId())
    await started(await insertShop(), await newCustomerId())
    await started(await insertShop(), await newCustomerId())

    const view = await html(owner, pageOf(shop.slug))
    const listed = view.page?.props.conversations as { id: string }[]
    assert.deepEqual(
      listed.map((row) => row.id),
      [own.id]
    )
    assert.equal((view.page?.props.chat as { shop_unread: number }).shop_unread, 1)
  })

  test('T-SEC-001 a stranger gets the 404 page of an unknown shop on the page, as the order pages do', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const elsewhere = await createOwnerShop()
    const stranger = await member(elsewhere.ownerId)
    const view = await html(stranger, pageOf(shop.slug))
    assert.equal(view.status, 404)
    assert.equal(view.page?.component, 'errors/not_found')
  })
})

test.group('T-SHOP-017 what the seller Messages page tells and never tells', (group) => {
  group.each.setup(chatSwitchedOn)

  test("T-SHOP-017 the page's own props hold no email, user ID, phone, address, full name, other order or member [T-SEC-001]", async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const managerId = await addMember(shop.shopId, 'manager')
    const customer = await customerAccount('Ram Bahadur Thapa')
    // Two orders of the customer with the shop: the conversation's card names one of them.
    const asked = await insertAccountOrder(customer.id, [shop.shopId], {
      placedAt: minutesBack(300),
    })
    const other = await insertAccountOrder(customer.id, [shop.shopId], {
      placedAt: minutesBack(200),
    })
    const chat = await started(shop.shopId, customer.id, { minutes: 100, from: 'order' })
    await db.table('conversation_messages').insert(
      messageValues(chat, {
        kind: 'item',
        body: null,
        client_message_id: null,
        shop_order_id: asked.shopOrders[0].id,
        created_at: minutesBack(101),
      })
    )
    // A member's own answer: its author is never a prop.
    const answeredAt = minutesBack(50)
    await db.table('conversation_messages').insert(
      messageValues(chat, {
        author_side: 'shop',
        author_user_id: managerId,
        body: 'Yes, it fits.',
        created_at: answeredAt,
      })
    )
    await db
      .from('conversations')
      .where('id', chat.id)
      .update({ last_message_at: answeredAt, last_shop_message_at: answeredAt })

    for (const path of [pageOf(shop.slug), openPage(shop.slug, chat.id)]) {
      const view = await html(owner, path)
      assert.equal(view.status, 200, path)
      const own = ownProps(view.page)
      const text = JSON.stringify(own)
      for (const secret of [
        customer.email,
        customer.id,
        CIPHERTEXT,
        'Bahadur',
        'Gita Tamang',
        'Baneshwor',
        'Opposite the temple',
        other.number,
        other.shopOrders[0].number,
        // The order's own number, which only its shop order's number (`DN-…-1`) carries here.
        `${asked.number}"`,
        managerId,
        shop.ownerId,
      ]) {
        assert.notInclude(text, secret, `${path}: ${secret}`)
      }
      // The name is the first word and the last word's initial.
      assert.include(text, '"Ram T."')
      for (const key of keysOf(own).filter((name) => name !== 'emails_stopped')) {
        assert.notMatch(key, /email|phone|user_id|address|password|author/i, `${path}: ${key}`)
      }
      // The one name that speaks of emails holds a yes or a no.
      assert.isBoolean(own.emails_stopped, path)
    }

    // The card names its shop order and links the shop's own order page, never a link to a shop page.
    const view = await html(owner, openPage(shop.slug, chat.id))
    const items = (view.page?.props.messages as { items: { kind: string; item: unknown }[] }).items
    assert.deepInclude(
      items.map((item) => item.item).filter((item) => item !== null),
      {
        type: 'order',
        shop_order_number: asked.shopOrders[0].number,
        url: `/seller/${shop.slug}/orders/${asked.shopOrders[0].number}`,
      }
    )
    assert.notInclude(JSON.stringify(ownProps(view.page)), '/shops/')
  })
})

test.group('T-SHOP-017 what the seller Messages page tells of a guest', (group) => {
  group.each.setup(chatSwitchedOn)

  test('T-SHOP-017 a guest’s conversation shows the name they typed and is_guest true, as the operations answer, and the page holds neither their email, their browser nor its verified email', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const proved = `proved-${randomUUID()}@example.com`
    const typedEmail = `typed-${randomUUID()}@example.com`
    const browser = await verifiedVisitor(proved)
    const chat = await insertGuestConversation(shop.shopId, {
      guest_name: 'Sita Kumari Shrestha',
      guest_email: typedEmail,
      started_visitor_id: browser.id,
    })
    await db.table('conversation_messages').insert(guestMessageValues(chat))

    const list = await send(owner.browser, 'GET', listApi(shop.slug))
    const thread = await send(owner.browser, 'GET', messagesApi(shop.slug, chat.id))
    assert.equal(list.status, 200, list.text)
    assert.equal(thread.status, 200, thread.text)
    // As typed, not the "Sita K." an account would be.
    assert.deepEqual(list.body.data[0].customer, {
      display_name: 'Sita Kumari Shrestha',
      is_guest: true,
    })

    for (const path of [pageOf(shop.slug), openPage(shop.slug, chat.id)]) {
      const view = await html(owner, path)
      assert.equal(view.status, 200, path)
      assert.deepEqual(view.page?.props.conversations, list.body.data, path)
      // The whole page, shared props included.
      const text = JSON.stringify(view.page)
      for (const secret of [typedEmail, proved, browser.id, browser.token]) {
        assert.notInclude(text, secret, `${path}: ${secret}`)
      }
      assert.notInclude(text, browser.hash.toString('hex'), path)
      for (const key of keysOf(ownProps(view.page)).filter((name) => name !== 'emails_stopped')) {
        assert.notMatch(
          key,
          /email|phone|user_id|address|author|visitor|verified/i,
          `${path}: ${key}`
        )
      }
    }
    const open = await html(owner, openPage(shop.slug, chat.id))
    assert.deepEqual(open.page?.props.conversation, list.body.data[0])
    assert.deepEqual(open.page?.props.messages, {
      items: thread.body.data,
      next_cursor: thread.body.meta.next_cursor,
    })
    // Still a guest's chat: `is_guest` says it for all, so no message carries the mark.
    assert.deepEqual(
      thread.body.data.map((item: { written_as_guest: boolean }) => item.written_as_guest),
      [false]
    )
  })

  test('T-SHOP-017 the page’s messages say written_as_guest as the operation does: true on what a guest wrote before the chat moved into an account, false on the account’s own', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const customer = await customerAccount()
    // The account's own message, then one with no author, as a move leaves a guest's.
    const chat = await started(shop.shopId, customer.id, { minutes: 20, text: 'From the account' })
    await db
      .table('conversation_messages')
      .insert(guestMessageValues(chat, { body: 'From a guest', created_at: minutesBack(10) }))

    const thread = await send(owner.browser, 'GET', messagesApi(shop.slug, chat.id))
    assert.equal(thread.status, 200, thread.text)
    assert.deepEqual(
      thread.body.data.map((item: { body: string; written_as_guest: boolean }) => [
        item.body,
        item.written_as_guest,
      ]),
      [
        ['From a guest', true],
        ['From the account', false],
      ]
    )
    const view = await html(owner, openPage(shop.slug, chat.id))
    assert.equal(view.status, 200)
    assert.deepEqual(view.page?.props.messages, {
      items: thread.body.data,
      next_cursor: thread.body.meta.next_cursor,
    })
  })
})

test.group(
  'T-SHOP-017 the page never refreshes seller_seen_at by itself (docs/07 §3.4)',
  (group) => {
    group.each.setup(chatSwitchedOn)

    async function seller() {
      const shop = await createOwnerShop()
      const customer = await customerAccount()
      const chat = await started(shop.shopId, customer.id, { minutes: 15 })
      const seenAt = minutesBack(120)
      const { browser, sessionId } = await signInSeen(shop.ownerId, seenAt)
      return { shop, chat, browser, sessionId, seenAt }
    }

    test('T-SHOP-017 a read mark sent with X-Poll: 1 leaves seller_seen_at as it was; one without it refreshes it', async ({
      assert,
    }) => {
      const { shop, chat, browser, sessionId, seenAt } = await seller()
      const start = await sellerSeenAt(sessionId)
      assert.equal(Date.parse(start), seenAt.getTime())

      // The mark the open page sends by itself for a message that arrives while the tab is visible.
      const polled = await send(
        browser,
        'POST',
        readApi(shop.slug, chat.id),
        { last_message_id: chat.messageId },
        { 'X-Poll': '1' }
      )
      assert.equal(polled.status, 204, polled.text)
      assert.equal(await sellerSeenAt(sessionId), start, 'a mark with X-Poll')
      const marked = await db.from('conversations').where('id', chat.id).first()
      assert.isNotNull(marked.shop_read_at, 'the mark was written all the same')

      // The mark that opening a conversation owes is the member's own act.
      const own = await send(browser, 'POST', readApi(shop.slug, chat.id), {
        last_message_id: chat.messageId,
      })
      assert.equal(own.status, 204, own.text)
      assert.isAbove(
        Date.parse(await sellerSeenAt(sessionId)),
        Date.parse(start),
        'a mark without it'
      )
    })

    test('T-SHOP-017 the reload after a signal, with X-Poll: 1, and the JSON reads leave it; a visit and a reload without the header refresh it', async ({
      assert,
    }) => {
      const { shop, chat, browser, sessionId } = await seller()
      const start = await sellerSeenAt(sessionId)
      const path = openPage(shop.slug, chat.id)

      // What the layout sends after a signal: the shared prop alone on any seller page, and on the
      // Messages page the page's own props with it.
      const own = await partialReload(browser, path, { poll: true })
      assert.equal(own.status, 200)
      assert.equal(own.page.component, 'seller/messages')
      assert.equal(
        (own.page.props.conversation as { id: string }).id,
        chat.id,
        'the reload brings the open conversation'
      )
      // The shop's status is in it, so an open page sees a suspension or a reactivation (refusalEnds).
      const current = own.page.props.current_shop as { slug: string; status: string }
      assert.equal(current.slug, shop.slug)
      assert.isString(current.status)
      assert.equal(await sellerSeenAt(sessionId), start, 'the page’s own reload')
      const shared = await partialReload(browser, pageOf(shop.slug), { poll: true, only: ['chat'] })
      assert.equal(shared.status, 200)
      assert.equal(
        (shared.page.props.chat as { shop_channel: string }).shop_channel,
        `chat/shops/${shop.shopId}`
      )
      assert.equal(await sellerSeenAt(sessionId), start, 'the shared prop alone')

      // The JSON reads are never user-initiated.
      await send(browser, 'GET', listApi(shop.slug))
      await send(browser, 'GET', messagesApi(shop.slug, chat.id))
      assert.equal(await sellerSeenAt(sessionId), start, 'JSON reads')

      // The header is what makes it a poll: the same reload without it is the member's activity.
      const without = await partialReload(browser, path, { poll: false })
      assert.equal(without.status, 200)
      const afterReload = await sellerSeenAt(sessionId)
      assert.isAbove(Date.parse(afterReload), Date.parse(start), 'a reload without X-Poll')

      // So is a visit: a page the member opens.
      const second = await seller()
      const visitStart = await sellerSeenAt(second.sessionId)
      const visited = await html(
        { browser: second.browser, ip: randomIPv4() },
        pageOf(second.shop.slug)
      )
      assert.equal(visited.status, 200)
      assert.isAbove(
        Date.parse(await sellerSeenAt(second.sessionId)),
        Date.parse(visitStart),
        'a visit'
      )
    })
  }
)

const read = (path: string) => readFile(app.makePath(path), 'utf8')

// A source with its comments taken out, so a rule's words in a comment do not count as code.
const code = (source: string) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')

test.group('T-SHOP-017 the sources of the seller Messages page', () => {
  const PAGE_FILES = [
    'inertia/pages/seller/messages.tsx',
    'inertia/components/seller/inbox_list.tsx',
    'inertia/components/seller/inbox_thread.tsx',
    'inertia/components/seller/stopped_emails.tsx',
    'inertia/hooks/use_inbox_thread.ts',
    'inertia/hooks/use_inbox_menu.ts',
    'inertia/hooks/use_inbox_answer.ts',
  ]

  test('T-SHOP-017 the page and its thread follow no live channel: the layout holds the one connection', async ({
    assert,
  }) => {
    for (const path of PAGE_FILES) {
      const source = code(await read(path))
      assert.notMatch(source, /use_live_channel|useLiveChannel|live_client|followChannel/, path)
    }
    const hook = code(await read('inertia/hooks/use_shop_inbox.ts'))
    assert.include(hook, 'useLiveChannel(channel')
  })

  test('T-SHOP-017 the browser never builds a channel name: the layout follows the string the server gives', async ({
    assert,
  }) => {
    for (const path of [
      ...PAGE_FILES,
      'inertia/hooks/use_shop_inbox.ts',
      'inertia/layouts/seller_layout.tsx',
      'inertia/components/seller/seller_sidebar.tsx',
      'inertia/components/seller/seller_bar.tsx',
      'inertia/components/seller/seller_nav.ts',
    ]) {
      assert.notInclude(code(await read(path)), 'chat/shops', path)
    }
  })

  test('T-SHOP-017 the reload is a background partial reload that carries X-Poll: 1, held while the member’s own visit runs', async ({
    assert,
  }) => {
    const hook = code(await read('inertia/hooks/use_shop_inbox.ts'))
    assert.include(hook, 'router.reload({')
    assert.include(hook, 'only: reloadProps(current.current)')
    assert.include(hook, "headers: { 'X-Poll': '1' }")
    assert.include(hook, 'async: true')
    assert.match(hook, /onFinish: \(\) => \{[^}]*done\(\)\s*\}/)
    // A visit of the member's own holds the queue, and its end releases it; the layout going stops it.
    assert.match(
      hook,
      /router\.on\('start'[\s\S]*?!event\.detail\.visit\.async[\s\S]*?made\.hold\(\)/
    )
    assert.match(
      hook,
      /router\.on\('finish'[\s\S]*?!event\.detail\.visit\.async[\s\S]*?made\.release\(\)/
    )
    assert.include(hook, 'made.stop()')
    assert.include(hook, 'onSignal: () => queue.current?.ask()')
    assert.include(hook, 'onReconnect: () => queue.current?.ask()')
  })

  test('T-SHOP-017 a mark the page sends by itself carries X-Poll: 1, the opening mark does not, and nothing is marked while chat is off', async ({
    assert,
  }) => {
    const hook = code(await read('inertia/hooks/use_inbox_thread.ts'))
    assert.include(hook, "headers: { 'X-Poll': '1' }")
    // Which marks go, and which of them is a poll, is `createReadMarks` (T-UI-082).
    assert.include(hook, 'useState(createReadMarks)')
    assert.include(hook, 'markRead(shopSlug, conversationId, messageId, poll)')
    assert.match(hook, /if \(!chatEnabled \|\| closed === 'paused'\) return\s*readMarks\.look\(/)
    // A refused mark is never asked for again: only a network failure is `offline`, which is.
    assert.include(hook, "if ('offline' in outcome) return 'offline'")
  })

  test('T-SHOP-017 the layout reads once when its channel first goes live, not again on every visit', async ({
    assert,
  }) => {
    const hook = code(await read('inertia/hooks/use_shop_inbox.ts'))
    // The state of the channel, the channel it caught up for, and one read, in an effect that depends on nothing else.
    assert.include(hook, 'const live = useLiveChannel(channel')
    assert.include(
      hook,
      "if (live !== 'live' || channel === null || caughtUp.current === channel) return"
    )
    assert.include(hook, 'caughtUp.current = channel')
    assert.match(
      hook,
      /caughtUp\.current = channel\s*queue\.current\?\.ask\(\)\s*\}, \[live, channel\]\)/
    )
    // The queue is made before that effect runs, in an effect declared above it.
    assert.isBelow(hook.indexOf('queue.current = made'), hook.indexOf('caughtUp.current = channel'))
  })

  test('T-SHOP-017 a refusal ends from the props Inertia applied, never from its global success event', async ({
    assert,
  }) => {
    const hook = code(await read('inertia/hooks/use_inbox_thread.ts'))
    // `success` also fires for an answer Inertia did not apply; the props object is new only for one it did.
    assert.notInclude(hook, "router.on('success'")
    assert.include(hook, 'fresh: props !== refusal.under')
    assert.include(hook, 'refusalEnds({')
  })

  test('T-SHOP-017 the list takes the open conversation’s own row, and a row’s name is its content, with its hidden words', async ({
    assert,
  }) => {
    const list = code(await read('inertia/components/seller/inbox_list.tsx'))
    assert.include(list, 'withOpenRow(')
    assert.include(list, 'source.openRow !== openRow')
    // No aria-label on a row (it would replace the visible words, WCAG 2.5.3): "unread" is hidden text
    // after the name, the tag and the thumbnail's words are content, the dot is decoration.
    const row = list.slice(list.indexOf('function Row('), list.indexOf('const PILL'))
    assert.notInclude(row, 'aria-label')
    assert.include(row, `<span className="sr-only">{t('chat.inbox.unread')}</span>`)
    assert.include(row, 'rowTag(row)')
    assert.match(row, /<span\s+aria-hidden="true"\s+className="bg-brand/)
    const page = code(await read('inertia/pages/seller/messages.tsx'))
    assert.include(page, 'openRow={openRow}')
    // The page's own row, unread from the answer to "Mark as unread" until the props bring another.
    assert.match(
      page,
      /conversation !== null && conversation === markedUnread\s*\? \{ \.\.\.conversation, unread: true \}\s*: conversation/
    )
  })

  test('T-UI-082 "Mark as unread" waits for the marks on their way before its call, and visits the list with the filter only after the answer', async ({
    assert,
  }) => {
    const menu = code(await read('inertia/hooks/use_inbox_menu.ts'))
    assert.match(
      menu,
      /await marks\.hold\(\)\s*return client\.request\('markShopConversationUnread', request\)/
    )
    // A call that failed lets the marks go on; one that worked does not, whatever the visit does.
    assert.match(menu, /if \(end === 'failed'\) marks\.release\(\)\s*if \(end !== 'done'\) return/)
    assert.lengthOf(menu.match(/marks\.release\(\)/g) ?? [], 1)
    assert.isBelow(menu.indexOf("if (end !== 'done') return"), menu.indexOf('router.get('))
    assert.lengthOf(menu.match(/router\.(get|visit|reload)\(/g) ?? [], 1)
    assert.include(menu, "urlFor('seller.messages', { shopSlug })")
    assert.include(menu, "latest.current.filter === 'unread' ? { filter: 'unread' } : {}")
  })

  test('T-UI-082 the three calls of the menu share one mutation, apart from the send’s, and an answer for a thread that is gone changes nothing', async ({
    assert,
  }) => {
    const menu = code(await read('inertia/hooks/use_inbox_menu.ts'))
    assert.lengthOf(menu.match(/useApiMutation\(\)/g) ?? [], 1)
    for (const operation of [
      'blockShopConversation',
      'unblockShopConversation',
      'markShopConversationUnread',
    ]) {
      assert.lengthOf(menu.match(new RegExp(`'${operation}'`, 'g')) ?? [], 1, operation)
    }
    assert.include(menu, "if (outcome === null || !mounted.current) return 'skipped'")
    const page = code(await read('inertia/pages/seller/messages.tsx'))
    assert.include(page, 'key={thread.conversation.id}')
  })

  test('T-UI-082 a 403 CHAT_BLOCKED to a send or an upload shows whose block it is, and only "Block" asks first', async ({
    assert,
  }) => {
    const hook = code(await read('inertia/hooks/use_inbox_thread.ts'))
    assert.match(hook, /failure === 'blocked'\) refusedBy\(blockedBy\(outcome\.problem\)/)
    assert.include(hook, 'onBlocked: (_id, by) => refusedBy(by)')
    assert.include(hook, 'answered ?? blocksOf(conversation)')
    const thread = code(await read('inertia/components/seller/inbox_thread.tsx'))
    assert.include(thread, 'block: () => ask(true)')
    assert.include(thread, 'unblock: () => void unblock()')
    assert.lengthOf(thread.match(/<ConfirmDialog/g) ?? [], 1)
    assert.include(thread, 'destructive={false}')
  })

  test('T-UI-082 what an answer said stands until a reload that started after it has ended', async ({
    assert,
  }) => {
    const inbox = code(await read('inertia/hooks/use_shop_inbox.ts'))
    // Those who wait are taken as a reload starts, so one already on its way never answers them.
    assert.match(inbox, /reload: \(done\) => \{\s*const told = waiting\.splice\(0\)/)
    assert.include(inbox, 'if (cancelled) waiting.unshift(...told)')
    // The page asks for no reload of its own: it goes through the layout's queue.
    for (const path of PAGE_FILES) assert.notInclude(code(await read(path)), 'router.reload', path)
    const answer = code(await read('inertia/hooks/use_inbox_answer.ts'))
    assert.include(answer, 'fresh: !held.reading && props !== held.under')
    // `show` asks for that reload, and only one that has worked ends the answer by itself.
    assert.match(answer, /setHeld\(mine\)\s*void readInbox\(\)\.then\(\(read\) =>/)
    assert.include(answer, 'return read ? null : { ...mine, reading: false, under }')
  })

  test('T-UI-082 the line about the emails shows only while they are stopped and chat is on, and the page has no way to stop them', async ({
    assert,
  }) => {
    const page = code(await read('inertia/pages/seller/messages.tsx'))
    assert.match(page, /\{emailsStopped && chat\.enabled \? \(\s*<StoppedEmails/)
    assert.isBelow(page.indexOf('</h1>'), page.indexOf('<StoppedEmails'))
    assert.isBelow(page.indexOf('<StoppedEmails'), page.indexOf('<InboxList'))
    // Below `lg` it goes with the heading while a thread shows.
    assert.match(page, /<StoppedEmails[^>]*className=\{cn\(open && 'max-lg:hidden'\)\}/)
    assert.include(
      code(await read('inertia/components/seller/stopped_emails.tsx')),
      'body: { stopped: false }'
    )
    for (const path of PAGE_FILES) {
      assert.notInclude(code(await read(path)), 'stopped: true', path)
    }
  })

  test('T-SHOP-017 the row and the thread say "Guest" in words only for is_guest, inside the row’s name, and the thread says "Sent as a guest", no more, only beside a message with written_as_guest', async ({
    assert,
  }) => {
    const chat = JSON.parse(await read('resources/lang/en/chat.json')) as Record<string, string>
    assert.equal(chat['inbox.guest'], 'Guest')
    assert.equal(chat['thread.as_guest'], 'Sent as a guest')
    const tag = code(await read('inertia/components/seller/guest_tag.tsx'))
    assert.include(tag, "{t('chat.inbox.guest')}")

    // In the row, the tag is content of the row's link after the name and before the hidden "unread": no aria-label, so the name holds it.
    const list = code(await read('inertia/components/seller/inbox_list.tsx'))
    const row = list.slice(list.indexOf('function Row('), list.indexOf('const PILL'))
    const link = row.slice(row.indexOf('<Link'), row.indexOf('</Link>'))
    assert.match(
      link,
      /\{name\}<\/span>\s*\{row\.customer\.is_guest \? <GuestTag \/> : null\}\s*\{row\.unread \? <span className="sr-only">/
    )
    assert.notInclude(row, 'aria-label')
    // The tags wrap under the name when they do not fit beside it: two tags left "Sita" as "S…" at 320 px.
    assert.match(row, /flex min-w-0 flex-wrap items-baseline/)
    assert.match(row, /<span className="max-w-full truncate text-sm font-semibold">\{name\}/)

    // In the thread's header, beside the heading, for a guest only.
    const thread = code(await read('inertia/components/seller/inbox_thread.tsx'))
    assert.match(thread, /<\/h2>\s*\{conversation\.customer\.is_guest \? <GuestTag \/> : null\}/)

    // The words under a message: beside its time, only when the member is true, and nowhere else.
    const messages = code(await read('inertia/components/chat/message_list.tsx'))
    assert.match(
      messages,
      /<time dateTime=\{message\.created_at\}>[^<]*<\/time>\s*\{message\.written_as_guest === true \? \(\s*<span>\{t\('chat\.thread\.as_guest'\)\}<\/span>\s*\) : null\}/
    )
    for (const source of [list, thread, messages, tag]) {
      assert.notInclude(source, 'Sent as a guest')
    }
  })

  test('T-SHOP-017 a chat that moves into an account while its thread is open marks what is held before the next page joins it', async ({
    assert,
  }) => {
    const hook = code(await read('inertia/hooks/use_inbox_thread.ts'))
    assert.match(
      hook,
      /if \(guestChat !== isGuest\) \{\s*setGuestChat\(isGuest\)\s*setThread\(\(current\) => withChatMoved\(current, \{ wasGuest: guestChat, isGuest \}\)\)\s*\}\s*[^]*?if \(seenMessages !== messages\) \{\s*setSeenMessages\(messages\)\s*setThread\(\(current\) => withNewest\(current, pageOf\(messages\)\)\)/
    )
    assert.include(hook, 'useState(conversation.customer.is_guest)')
  })

  test('T-SHOP-017 both routes render seller/messages behind the seller group, the conversation’s with a UUID matcher', async ({
    assert,
  }) => {
    const routes = await read('start/routes/seller.ts')
    assert.include(routes, "router.get('/messages', [MessagesController, 'index']).as('messages')")
    assert.match(
      routes,
      /\.get\('\/messages\/:conversationId', \[MessagesController, 'index'\]\)\s*\.as\('messages\.conversation'\)\s*\.where\('conversationId', router\.matchers\.uuid\(\)\)/
    )
    const controller = code(await read('app/controllers/seller/messaging/messages_controller.ts'))
    assert.include(controller, "assertShopPermission(ctx.shop, 'shop.messages.reply')")
    assert.include(controller, "assertShopGate(ctx.shop, 'messages_view')")
    // No chat switch closes the page: it is asked only for the line about the emails.
    assert.lengthOf(controller.match(/chatEnabled\(\)/g) ?? [], 1)
    assert.include(
      controller,
      'emails_stopped: (await chatEnabled()) && (await shopChatEmailsStopped(ctx.shop.id))'
    )
    assert.notInclude(controller, 'assertChatOpen')
    // `shop_id` is in the query of every read of the page.
    assert.include(controller, 'shopConversation(ctx.shop.id, conversationId)')
    assert.include(controller, 'conversationMessages({ shopId: ctx.shop.id }, conversationId')
    assert.include(controller, 'shopId: ctx.shop.id,')
  })

  test('T-SHOP-017 the words of the page are in the catalogs: the chat catalog for the inbox, the seller catalog for the shell', async ({
    assert,
  }) => {
    const seller = JSON.parse(await read('resources/lang/en/seller.json')) as Record<string, string>
    const chat = JSON.parse(await read('resources/lang/en/chat.json')) as Record<string, string>
    assert.equal(seller['nav.messages'], 'Messages')
    assert.equal(seller['messages.page_title'], 'Messages · {name}')
    assert.equal(chat['inbox.paused'], 'Chat is paused.')
    assert.equal(chat['inbox.suspended'], "This shop can't answer messages while it is suspended.")
    assert.equal(chat['inbox.empty_unread_heading'], 'No unread messages')
    assert.equal(chat['inbox.empty_heading'], 'No messages yet')
    assert.equal(chat['inbox.tag_cart'], 'From the cart')
    assert.equal(chat['inbox.tag_checkout'], 'From checkout')
    assert.equal(chat['inbox.mark_unread'], 'Mark as unread')
    assert.equal(chat['inbox.marked_unread'], 'Marked as unread.')
    assert.equal(chat['inbox.own_block'], 'You blocked {name}. Neither of you can write here.')
    assert.equal(
      chat['inbox.other_block'],
      "{name} has blocked this shop, so you can't write to them."
    )
    assert.equal(chat['inbox.unblocked'], 'You unblocked {name}.')
    assert.equal(chat['inbox.block_title'], 'Block {name}?')
    assert.equal(
      chat['inbox.block_body'],
      "Blocked people can't send this shop messages. You can unblock them later."
    )
    assert.equal(
      chat['inbox.emails_stopped'],
      'Chat emails are stopped, so nobody gets an email about new messages.'
    )
    assert.equal(chat['inbox.emails_on'], 'Chat emails are on again.')
    assert.equal(chat['emails.start'], 'Turn emails back on')
  })
})
