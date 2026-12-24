import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import { takeGuestStartPoints } from '#modules/messaging/internal/start_limits'
import { chatTokenHash, newChatToken } from '#modules/messaging/queries'
import { customerShopOrderRef } from '#modules/orders/queries'
import { currentLegalVersions } from '#modules/platform/legal_documents'
import { clientNetwork, rateLimiter } from '#modules/platform/rate_limits'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import {
  callWith,
  chatCookieNow,
  chatCookies,
  chatVisitor,
  cookieValue,
  forgetChatGuests,
  guestChat,
  limitKeyOf,
  pointsOf,
} from '#tests/support/chat_guests'
import {
  PHONE,
  call,
  customer,
  forgetMade,
  insertAccountOrder,
  placedGuestOrder,
  setSetting,
  visitor,
} from '#tests/support/checkout'
import { forgetKeys, type Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop, listed } from '#tests/support/listings'
import { fakeClock } from '#tests/support/settings'
import { setShopStatus, setStorefront } from '#tests/support/shops'

/*
 * A guest starts a conversation (docs/06 §13.8 "Guests", §9.1; 07 §3.2 "The chat cookie", §4.6;
 * 04a §14.4, §14.6; 02 J-22; chat part C3): `startConversation` with `guest`
 * (`POST /api/v1/conversations`). The guest's browser is whatever `dn_chat` cookie a test sends
 * (`callWith`, tests/support/chat_guests.ts), so each test says exactly which. The race of two
 * first starts is `tests/concurrency/chat_guest_start.spec.ts`; the cookie after the start, the
 * later sends and the scope of the reads are `guest_scope.spec.ts`.
 *
 * - T-SHOP-019, the first start: with no well-formed cookie (none, or a malformed one) a start with
 *   `guest` is 401 with a fresh token, behind the chat switch and before the body, writing nothing;
 *   the same start with that token is 201, the cookie set once with its attributes and the same
 *   token (a well-formed one that no row holds keeps its token), only the token's SHA-256 stored,
 *   the name in NFC, the email in lower case, the server's time of the 18+ confirmation, the
 *   current privacy notice's version, no account and no author, the card and the message, and the
 *   answer without the email or the browser's row; the points of the calls and of the two start
 *   limits; sent once more it is 200 and makes no second conversation.
 * - T-SHOP-019, the refusals, each writing nothing and setting no cookie: `guest` and its
 *   members, the 401 of a browser that no row names and the 422 of one that is known, a signed-in
 *   user's `guest`, the order of the checks, an item that is refused.
 * - T-SHOP-019, a second start reuses the conversation, ignores `guest`, takes no point and renews
 *   the cookie; a retry after a lost answer is 200 with the first message, also once the shop is
 *   suspended; the browser's fourth new conversation in an hour and the network's past
 *   `guest_chats_per_network_hour` are 429, and a refusal gives its points back, but not a point
 *   whose window has less than 10 seconds left, which may already be a newer window's.
 * - T-SHOP-019, an order card: a guest order this session placed or looked up attaches and links
 *   `/track/{orderNumber}` while the session lists it; another's, an account's, another shop's, one
 *   the shop cannot see and an unknown one are 404.
 * - T-SEC-046, the start never reaches another's conversation: A's conversation with a shop, a
 *   start to it by B or by a user signed in on A's browser makes their own, and one that sends A's
 *   `client_message_id` never answers A's message.
 *
 * The limiter store commits on its own connection, so each test deletes the keys it made
 * (`forgetMade`, `forgetChatGuests`; docs/10 §3.3).
 */

const START = '/api/v1/conversations'
const LOOKUP = '/api/v1/orders/lookup'
const messagesPath = (conversationId: string) => `${START}/${conversationId}/messages`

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

// The [field, code] pairs of a problem's `errors`.
const fields = (body: { errors?: { field: string; code: string }[] }) =>
  (body.errors ?? []).map((item) => [item.field, item.code])

const contact = (overrides: Record<string, unknown> = {}) => ({
  name: 'Sita Shrestha',
  email: 'sita@example.com',
  age_confirmed: true,
  ...overrides,
})

// A guest's start from the cart, with a new `client_message_id` unless `overrides` name one.
function guestBody(shop: { slug: string }, overrides: Record<string, unknown> = {}) {
  return {
    shop_slug: shop.slug,
    entry_point: 'cart',
    item: null,
    client_message_id: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
    guest: contact(),
    ...overrides,
  }
}

// The same start without a `guest` member.
function withoutGuest(body: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'guest'))
}

const productItem = (publicId: string) => ({ type: 'product', product_public_id: publicId })

async function rowCount(table: string) {
  const rows = await db.from(table).count('* as n')
  return Number(rows[0].n)
}

// What the guest side of the database holds now, for "nothing was written".
async function written() {
  return {
    visitors: await rowCount('chat_visitors'),
    conversations: await rowCount('conversations'),
    messages: await rowCount('conversation_messages'),
  }
}

const conversationsOfVisitor = (visitorId: string) =>
  db.from('conversations').where('started_visitor_id', visitorId).orderBy('created_at')

const messagesOf = (conversationId: string) =>
  db
    .from('conversation_messages')
    .where('conversation_id', conversationId)
    .orderBy([
      { column: 'created_at', order: 'asc' },
      { column: 'id', order: 'asc' },
    ])

async function visitorOfToken(token: string) {
  const hash = chatTokenHash(token) as Buffer
  return db.from('chat_visitors').where('token_hash', hash).first()
}

// A shop with a listed product, and a guest browser that holds no cookie of its own yet.
async function scene() {
  const shop = await activeShop()
  const product = await listed(shop, { title: 'Linen kurta' })
  const client = await visitor()
  return { shop, product, client }
}

test.group('T-SHOP-019 a guest starts a conversation', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetAll)

  test('T-SHOP-019 the first start of a browser: with no cookie 401 and a fresh one, nothing written; with it 201, the cookie kept, the hash only, the guest’s contact and consent, the card and the message with no author', async ({
    assert,
  }) => {
    const { shop, product, client } = await scene()
    const clientMessageId = randomUUID()
    const start = guestBody(shop, {
      // The slug and the product's ID read in any case; the contact is trimmed, in NFC and lower case.
      shop_slug: shop.slug.toUpperCase(),
      entry_point: 'product',
      item: productItem(product.publicId.toLowerCase()),
      client_message_id: clientMessageId,
      body: '  Is M true to size?  ',
      guest: contact({ name: '  Zoe\u0308  ', email: '  Sita.Shrestha@Example.COM ' }),
    })
    const before = await written()
    const { seen, stop } = listen()
    try {
      // No cookie: 401 with a fresh token, and nothing is written, sent or counted as a start.
      const bare = await callWith(client, null, 'POST', START, start)
      assert.equal(bare.status, 401, bare.text)
      assert.equal(bare.body.code, 'UNAUTHENTICATED')
      const drawn = chatCookies(bare)
      assert.lengthOf(drawn, 1)
      const token = cookieValue(drawn[0])
      const hex = limitKeyOf(token)
      assert.match(token, /^[A-Za-z0-9_-]{43}$/)
      assert.deepEqual(await written(), before)
      assert.isNull(await pointsOf('chat_start_guest', hex))
      assert.isNull(await pointsOf('chat_start_guest_ip', clientNetwork(client.ip)))
      await nextTurn()
      assert.lengthOf(seen, 0)

      // The same start again, with the cookie it was given: the row is made and the token kept.
      const response = await callWith(client, token, 'POST', START, start)
      assert.equal(response.status, 201, response.text)

      // The cookie: set once, the token it was given, with the attributes of 07 §3.2.
      const cookies = chatCookies(response)
      assert.lengthOf(cookies, 1)
      assert.equal(cookieValue(cookies[0]), token)
      assert.match(cookies[0], /;\s*HttpOnly/i)
      assert.match(cookies[0], /;\s*SameSite=Lax/i)
      assert.match(cookies[0], /;\s*Path=\//i)
      assert.match(cookies[0], /;\s*Max-Age=31536000(;|$)/i)
      assert.notMatch(cookies[0], /;\s*Domain=/i)

      // One row for the browser, found by the token's SHA-256, which is all that is stored.
      assert.equal(await rowCount('chat_visitors'), before.visitors + 1)
      const browser = await visitorOfToken(token)
      assert.isNotNull(browser)
      assert.equal((browser.token_hash as Buffer).toString('hex'), hex)
      assert.isNull(browser.verified_email)

      const [conversation, ...others] = await conversationsOfVisitor(browser.id)
      assert.lengthOf(others, 0)
      assert.equal(conversation.shop_id, shop.id)
      assert.equal(conversation.started_from, 'product')
      assert.isNull(conversation.customer_user_id)
      assert.equal(conversation.guest_name, 'Zo\u00EB')
      assert.equal(conversation.guest_email, 'sita.shrestha@example.com')
      assert.equal(conversation.guest_notice_version, currentLegalVersions().privacy)
      // The server's time of the confirmation, not a client's.
      const stamp = await db.rawQuery(
        `SELECT abs(extract(epoch FROM now() - guest_age_confirmed_at)) < 60 AS recent
           FROM conversations WHERE id = ?`,
        [conversation.id]
      )
      assert.isTrue(stamp.rows[0].recent)

      const rows = await messagesOf(conversation.id)
      assert.deepEqual(
        rows.map((row) => [row.kind, row.author_side, row.author_user_id, row.shop_id]),
        [
          ['item', 'customer', null, shop.id],
          ['message', 'customer', null, shop.id],
        ]
      )
      const [card, message] = rows
      assert.equal(card.product_id, product.productId)
      assert.equal(message.body, 'Is M true to size?')
      assert.equal(message.client_message_id, clientMessageId)
      const times = await db.rawQuery(
        `SELECT c.last_message_at = m.created_at AS last_message,
                c.last_customer_message_at = m.created_at AS last_customer,
                c.customer_read_at = m.created_at AS customer_read
           FROM conversations c, conversation_messages m
          WHERE c.id = ? AND m.id = ?`,
        [conversation.id, message.id]
      )
      assert.deepEqual(times.rows[0], {
        last_message: true,
        last_customer: true,
        customer_read: true,
      })

      // The answer holds the conversation and the message, and nothing of the guest.
      assert.deepEqual(response.body.data, {
        conversation_id: conversation.id,
        message: {
          id: message.id,
          side: 'customer',
          kind: 'message',
          body: 'Is M true to size?',
          item: null,
          photo_count: 0,
          photos: [],
          created_at: message.created_at.toISOString(),
        },
      })
      for (const secret of ['sita.shrestha@example.com', browser.id, 'verified', token]) {
        assert.notInclude(response.text, secret)
      }

      // The points: the two calls (no known browser until the second one made its row) and the two start limits, one each.
      const network = clientNetwork(client.ip)
      assert.equal(await pointsOf('chat_guest_ip', network), 2)
      assert.equal(await pointsOf('chat_start_guest', hex), 1)
      assert.equal(await pointsOf('chat_start_guest_ip', network), 1)

      // A message signal on both channels; nothing of the guest in it.
      await nextTurn()
      assert.sameMembers(
        seen.map((signal) => signal.channel),
        [`chat/shops/${shop.id}`, `chat/conversations/${conversation.id}`]
      )
      assert.notInclude(JSON.stringify(seen), browser.id)

      // The browser is known now: the cookie it holds lists the conversation.
      assert.equal(client.browser.cookie(chatCookieNow()), token)
      const list = await callWith(client, token, 'GET', START)
      assert.equal(list.status, 200, list.text)
      assert.deepEqual(
        list.body.data.map((item: { id: string }) => item.id),
        [conversation.id]
      )

      // The same start once more with the cookie makes no second conversation: the first message again.
      const again = await callWith(client, token, 'POST', START, start)
      assert.equal(again.status, 200, again.text)
      assert.deepEqual(again.body.data, response.body.data)
      assert.lengthOf(await conversationsOfVisitor(browser.id), 1)
    } finally {
      stop()
    }
  })

  test('T-SHOP-019 a well-formed cookie that no row holds keeps its token, and the start makes its row', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const token = newChatToken()
    const hex = limitKeyOf(token)
    assert.isNull(await visitorOfToken(token))

    const response = await callWith(client, token, 'POST', START, guestBody(shop))
    assert.equal(response.status, 201, response.text)
    const cookies = chatCookies(response)
    assert.lengthOf(cookies, 1)
    assert.equal(cookieValue(cookies[0]), token)
    assert.isNotNull(await visitorOfToken(token))
    assert.equal(await pointsOf('chat_start_guest', hex), 1)
  })

  test('T-SHOP-019 a malformed cookie counts as none: 401 with a fresh token and nothing written, and the same start with that token is 201', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const start = guestBody(shop)
    const before = await written()
    const refused = await callWith(client, 'not-a-token', 'POST', START, start)
    assert.equal(refused.status, 401, refused.text)
    assert.equal(refused.body.code, 'UNAUTHENTICATED')
    const cookies = chatCookies(refused)
    assert.lengthOf(cookies, 1)
    const token = cookieValue(cookies[0])
    const hex = limitKeyOf(token)
    assert.notEqual(token, 'not-a-token')
    assert.isNotNull(chatTokenHash(token))
    assert.deepEqual(await written(), before)
    assert.isNull(await visitorOfToken(token))
    assert.isNull(await pointsOf('chat_start_guest', hex))

    const created = await callWith(client, token, 'POST', START, start)
    assert.equal(created.status, 201, created.text)
    assert.isNotNull(await visitorOfToken(token))
    assert.equal(cookieValue(chatCookies(created)[0]), token)
  })

  test('T-SHOP-019 a start with guest and no well-formed cookie is 401 behind the chat switch and before the body, takes a point of chat_guest_ip, and a paused chat sets no cookie', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const before = await written()
    const network = clientNetwork(client.ip)

    // The body is not read yet: an invalid one is 401 as well, with the fresh cookie.
    for (const [index, token] of [null, 'abc', ''].entries()) {
      const answer = await callWith(
        client,
        token,
        'POST',
        START,
        guestBody(shop, { body: '', guest: contact({ age_confirmed: false }) })
      )
      assert.equal(answer.status, 401, answer.text)
      assert.equal(answer.body.code, 'UNAUTHENTICATED')
      const cookies = chatCookies(answer)
      assert.lengthOf(cookies, 1)
      assert.isNotNull(chatTokenHash(cookieValue(cookies[0])))
      assert.equal(await pointsOf('chat_guest_ip', network), index + 1)
    }
    assert.deepEqual(await written(), before)

    // While chat is paused the switch comes first: 503, and no cookie.
    await setSetting('chat_enabled', false)
    const paused = await callWith(client, null, 'POST', START, guestBody(shop))
    assert.equal(paused.status, 503, paused.text)
    assert.lengthOf(chatCookies(paused), 0)
    assert.deepEqual(await written(), before)
  })

  test('T-SHOP-019 a guest start whose answer was lost, sent again with the same cookie and client_message_id, is 200 with the first message and one conversation', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    // The window's first call set this cookie; no row holds it yet.
    const token = newChatToken()
    const hex = limitKeyOf(token)
    const body = guestBody(shop)
    const first = await callWith(client, token, 'POST', START, body)
    assert.equal(first.status, 201, first.text)
    const before = await written()
    const { seen, stop } = listen()
    try {
      const again = await callWith(client, token, 'POST', START, body)
      assert.equal(again.status, 200, again.text)
      assert.deepEqual(again.body.data, first.body.data)
      assert.deepEqual(await written(), before)
      // The answer of a known browser renews the cookie with the same token.
      const renewed = chatCookies(again)
      assert.lengthOf(renewed, 1)
      assert.equal(cookieValue(renewed[0]), token)
      // A retry takes no point of the start limits, and sends no signal.
      assert.equal(await pointsOf('chat_start_guest', hex), 1)
      assert.equal(await pointsOf('chat_start_guest_ip', clientNetwork(client.ip)), 1)
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }

    // A repeat answers as its first call did, whatever has changed since: the shop is suspended
    // now, a new message is refused and the same message is not.
    await setShopStatus(shop.id, 'suspended')
    const retried = await callWith(client, token, 'POST', START, body)
    assert.equal(retried.status, 200, retried.text)
    assert.deepEqual(retried.body.data, first.body.data)
    const fresh = await callWith(client, token, 'POST', START, guestBody(shop))
    assert.equal(fresh.status, 404, fresh.text)
    assert.deepEqual(await written(), before)
  })

  test('T-SHOP-019 a second start reuses the conversation, ignores guest, takes no point and renews the cookie; an invalid guest is still 422', async ({
    assert,
  }) => {
    const { shop, product, client } = await scene()
    const token = newChatToken()
    const hex = limitKeyOf(token)
    const first = await callWith(client, token, 'POST', START, guestBody(shop))
    assert.equal(first.status, 201, first.text)
    const conversationId = first.body.data.conversation_id as string
    const network = clientNetwork(client.ip)
    const [kept] = await db.from('conversations').where('id', conversationId)

    // From a product, with a `guest` that would change the name and email if it were read.
    const second = await callWith(
      client,
      token,
      'POST',
      START,
      guestBody(shop, {
        entry_point: 'product',
        item: productItem(product.publicId),
        body: 'And is the blue one in stock?',
        guest: contact({ name: 'Somebody Else', email: 'else@example.com' }),
      })
    )
    assert.equal(second.status, 200, second.text)
    assert.equal(second.body.data.conversation_id, conversationId)
    const [after] = await db.from('conversations').where('id', conversationId)
    assert.equal(after.guest_name, kept.guest_name)
    assert.equal(after.guest_email, kept.guest_email)
    assert.equal(after.guest_notice_version, kept.guest_notice_version)
    assert.equal(after.started_from, 'cart')
    const kinds = await messagesOf(conversationId)
    assert.deepEqual(
      kinds.map((row) => row.kind),
      ['message', 'item', 'message']
    )
    // The cookie is renewed with the same token, and no point of the start limits is taken.
    const renewed = chatCookies(second)
    assert.lengthOf(renewed, 1)
    assert.equal(cookieValue(renewed[0]), token)
    assert.equal(await pointsOf('chat_start_guest', hex), 1)
    assert.equal(await pointsOf('chat_start_guest_ip', network), 1)

    // Without `guest`, or with `null`, the same.
    for (const body of [
      withoutGuest(guestBody(shop)),
      { ...withoutGuest(guestBody(shop)), guest: null },
    ]) {
      const third = await callWith(client, token, 'POST', START, body)
      assert.equal(third.status, 200, third.text)
      assert.equal(third.body.data.conversation_id, conversationId)
    }
    assert.equal(await pointsOf('chat_start_guest', hex), 1)

    // `guest` is checked whenever it is sent, even when it is ignored.
    const refused = await callWith(
      client,
      token,
      'POST',
      START,
      guestBody(shop, { guest: contact({ age_confirmed: false }) })
    )
    assert.equal(refused.status, 422, refused.text)
    assert.deepEqual(fields(refused.body), [['guest.age_confirmed', 'accepted']])
    assert.lengthOf(await messagesOf(conversationId), 5)
  })

  test('T-SHOP-019 guest and its members: 422 on the member, and each refusal writes nothing and sets no cookie', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const hexes: string[] = []
    const refusal = async (guest: unknown, label: string) => {
      const token = newChatToken()
      hexes.push(limitKeyOf(token))
      const before = await written()
      const response = await callWith(client, token, 'POST', START, guestBody(shop, { guest }))
      assert.equal(response.status, 422, `${label}: ${response.text}`)
      assert.equal(response.body.code, 'VALIDATION_FAILED')
      assert.lengthOf(chatCookies(response), 0, label)
      assert.deepEqual(await written(), before, label)
      return fields(response.body)
    }

    assert.deepEqual(await refusal(contact({ age_confirmed: false }), 'false'), [
      ['guest.age_confirmed', 'accepted'],
    ])
    assert.deepEqual(await refusal(contact({ age_confirmed: undefined }), 'missing'), [
      ['guest.age_confirmed', 'required'],
    ])
    for (const unticked of ['yes', 'on', 1]) {
      const [[field]] = await refusal(contact({ age_confirmed: unticked }), String(unticked))
      assert.equal(field, 'guest.age_confirmed')
    }
    assert.deepEqual(await refusal(contact({ name: '' }), 'blank name'), [
      ['guest.name', 'required'],
    ])
    assert.deepEqual(await refusal(contact({ name: undefined }), 'no name'), [
      ['guest.name', 'required'],
    ])
    assert.deepEqual(await refusal(contact({ name: 'n'.repeat(81) }), 'long name'), [
      ['guest.name', 'max_length'],
    ])
    assert.deepEqual(await refusal(contact({ name: 'Sita\u0000' }), 'NUL in the name'), [
      ['guest.name', 'invalid_character'],
    ])
    assert.deepEqual(await refusal(contact({ email: undefined }), 'no email'), [
      ['guest.email', 'required'],
    ])
    assert.deepEqual(await refusal(contact({ email: 'not-an-email' }), 'not an email'), [
      ['guest.email', 'email'],
    ])
    assert.deepEqual(await refusal(contact({ email: 'nobody@example.invalid' }), '.invalid'), [
      ['guest.email', 'reserved_domain'],
    ])
    assert.deepEqual(await refusal(contact({ email: `${'a'.repeat(250)}@x.co` }), 'long email'), [
      ['guest.email', 'max_length'],
    ])
    assert.deepEqual(await refusal(contact({ phone: '9841234567' }), 'phone'), [
      ['guest.phone', 'unknown_field'],
    ])
    assert.deepEqual(await refusal(contact({ verified: true }), 'verified'), [
      ['guest.verified', 'unknown_field'],
    ])
    assert.deepEqual(await refusal('Sita', 'not an object'), [['guest', 'object']])

    // A name of 80 characters is the longest, counted in code points, and an email in capitals is stored in lower case.
    const token = newChatToken()
    hexes.push(limitKeyOf(token))
    const name = '\u{1F600}'.repeat(80)
    const ok = await callWith(
      client,
      token,
      'POST',
      START,
      guestBody(shop, { guest: contact({ name, email: 'SITA@EXAMPLE.COM' }) })
    )
    assert.equal(ok.status, 201, ok.text)
    const row = await db
      .from('conversations')
      .where('id', ok.body.data.conversation_id)
      .select('guest_name', 'guest_email')
      .first()
    assert.equal(row.guest_name, name)
    assert.equal(row.guest_email, 'sita@example.com')

    // No refusal took a point of the start limits.
    for (const hex of hexes.slice(0, -1)) assert.isNull(await pointsOf('chat_start_guest', hex))
  })

  test('T-SHOP-019 no guest: 401 for a browser that no row names, 422 required for one that is known; a reused conversation needs none', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const elsewhere = await activeShop()
    const before = await written()

    // No cookie, a made-up cookie and a malformed one: 401, before the chat switch and the body, and no cookie and no row.
    const madeUp = newChatToken()
    for (const token of [null, madeUp, 'abc']) {
      for (const body of [withoutGuest(guestBody(shop)), { ...guestBody(shop), guest: null }]) {
        const response = await callWith(client, token, 'POST', START, body)
        assert.equal(response.status, 401, response.text)
        assert.equal(response.body.code, 'UNAUTHENTICATED')
        assert.lengthOf(chatCookies(response), 0)
      }
    }
    await setSetting('chat_enabled', false)
    const paused = await callWith(client, null, 'POST', START, { body: 'no other member' })
    assert.equal(paused.status, 401, paused.text)
    await setSetting('chat_enabled', true)
    assert.deepEqual(await written(), before)
    assert.isNull(await pointsOf('chat_start_guest', limitKeyOf(madeUp)))

    // A known browser that has chatted with another shop: 422 on `guest`, nothing written, no cookie, no start point.
    const known = await chatVisitor()
    await guestChat(elsewhere.id, { started_visitor_id: known.id })
    const after = await written()
    for (const body of [withoutGuest(guestBody(shop)), { ...guestBody(shop), guest: null }]) {
      const response = await callWith(client, known.token, 'POST', START, body)
      assert.equal(response.status, 422, response.text)
      assert.equal(response.body.code, 'VALIDATION_FAILED')
      assert.deepEqual(fields(response.body), [['guest', 'required']])
      assert.lengthOf(chatCookies(response), 0)
    }
    assert.deepEqual(await written(), after)
    assert.isNull(await pointsOf('chat_start_guest', known.hash.toString('hex')))
    assert.isNull(await pointsOf('chat_start_guest_ip', clientNetwork(client.ip)))

    // With `guest` the same browser starts its second chat, and then needs none for it.
    const created = await callWith(client, known.token, 'POST', START, guestBody(shop))
    assert.equal(created.status, 201, created.text)
    const reused = await callWith(
      client,
      known.token,
      'POST',
      START,
      withoutGuest(guestBody(shop, { body: 'Another question' }))
    )
    assert.equal(reused.status, 200, reused.text)
    assert.equal(reused.body.data.conversation_id, created.body.data.conversation_id)
  })

  test('T-SHOP-019 guest from a signed-in user is 422 not_allowed on guest; null and none are fine', async ({
    assert,
  }) => {
    const { shop } = await scene()
    const { user, client } = await customer()
    const before = await written()

    for (const guest of [contact(), { name: '' }, 'Sita']) {
      const response = await call(client, 'POST', START, guestBody(shop, { guest }))
      assert.equal(response.status, 422, response.text)
      assert.deepEqual(fields(response.body), [['guest', 'not_allowed']])
      // The account holds no chat cookie, so none is asked for: no 401, and no cookie in the answer.
      assert.lengthOf(chatCookies(response), 0)
    }
    // The body's own errors come first.
    const bad = await call(client, 'POST', START, guestBody(shop, { body: '' }))
    assert.equal(bad.status, 422, bad.text)
    assert.deepEqual(fields(bad.body), [['body', 'required']])
    assert.deepEqual(await written(), before)

    const none = await call(client, 'POST', START, withoutGuest(guestBody(shop)))
    assert.equal(none.status, 201, none.text)
    const nulled = await call(client, 'POST', START, guestBody(shop, { guest: null }))
    assert.equal(nulled.status, 200, nulled.text)
    // A signed-in user's conversation is the account's, with no guest column, and no cookie.
    const row = await db.from('conversations').where('customer_user_id', user.id).first()
    assert.isNull(row.guest_name)
    assert.isNull(row.started_visitor_id)
    assert.lengthOf(chatCookies(none), 0)
    assert.deepEqual(await written(), {
      ...before,
      conversations: before.conversations + 1,
      messages: before.messages + 2,
    })
  })

  test('T-SHOP-019 the order of the checks for a guest: the chat switch, the body, the shop, its status, then the item, and a refusal leaves no row and no point', async ({
    assert,
  }) => {
    const { shop, client } = await scene()
    const closed = await activeShop()
    await setShopStatus(closed.id, 'closed')
    const draft = await activeShop()
    await setStorefront(draft.id, { published: false, listed: true })
    const token = newChatToken()
    const hex = limitKeyOf(token)
    const before = await written()
    const send = (body: unknown) => callWith(client, token, 'POST', START, body)
    const check = async (
      response: { status: number; headers: Headers },
      status: number,
      label: string
    ) => {
      assert.equal(response.status, status, label)
      assert.lengthOf(chatCookies(response), 0, label)
      assert.deepEqual(await written(), before, label)
      assert.isNull(await pointsOf('chat_start_guest', hex), label)
      assert.isNull(await pointsOf('chat_start_guest_ip', clientNetwork(client.ip)), label)
    }

    // Paused chat is 503 before the body; the body (422) before the shop (404).
    await setSetting('chat_enabled', false)
    const paused = await send({ entry_point: 'home', guest: contact() })
    await check(paused, 503, 'paused')
    assert.equal(paused.body.detail, 'Chat is paused.')
    await setSetting('chat_enabled', true)
    const invalid = await send(guestBody({ slug: 'no-such-shop' }, { body: '' }))
    await check(invalid, 422, 'a bad body for an unknown shop')
    const unknown = await send(guestBody({ slug: 'no-such-shop' }))
    await check(unknown, 404, 'an unknown shop')
    const notActive = await send(guestBody(closed))
    await check(notActive, 404, 'a shop that is not active')
    const unpublished = await send(guestBody(draft))
    await check(unpublished, 404, 'a store that is a draft')
    // The item: a product that is not listed here (422), a shop order that is not this guest's (404).
    const unlisted = await send(
      guestBody(shop, { entry_point: 'product', item: productItem('ZZZZZZZZ') })
    )
    await check(unlisted, 422, 'a product that is not listed')
    assert.deepEqual(fields(unlisted.body), [['item.product_public_id', 'not_listed']])
    const noOrder = await send(
      guestBody(shop, {
        entry_point: 'order',
        item: { type: 'order', shop_order_number: 'DN-ZZZZZZZ-1' },
      })
    )
    await check(noOrder, 404, 'an unknown shop order')
    // An unknown member is refused like any other, before anything is read.
    const extra = await send(guestBody(shop, { shop_id: shop.id }))
    await check(extra, 422, 'an unknown member')
    assert.deepEqual(fields(extra.body), [['shop_id', 'unknown_field']])
  })
})

test.group('T-SHOP-019 the limits on the conversations a guest starts', (group) => {
  group.setup(async () => {
    await useJobBoss()
    // A limiter first built inside a test would keep that test's transaction (tests/bootstrap.ts):
    // build the ones the setting test uses, whose `requests` is the setting's, here.
    rateLimiter('chat_start_guest_ip', { requests: 2 })
    rateLimiter('chat_start_guest_ip', { requests: 3 })
  })
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetAll)

  test('T-SHOP-019 the fourth new conversation of one browser in an hour is 429 with Retry-After, nothing written, no cookie, and its point is given back', async ({
    assert,
  }) => {
    const client = await visitor()
    const network = clientNetwork(client.ip)
    const shops = [await activeShop(), await activeShop(), await activeShop(), await activeShop()]
    const token = newChatToken()
    const hex = limitKeyOf(token)

    for (const shop of shops.slice(0, 3)) {
      const response = await callWith(client, token, 'POST', START, guestBody(shop))
      assert.equal(response.status, 201, response.text)
    }
    assert.equal(await pointsOf('chat_start_guest', hex), 3)
    const before = await written()

    const refused = await callWith(client, token, 'POST', START, guestBody(shops[3]))
    assert.equal(refused.status, 429, refused.text)
    assert.equal(refused.body.code, 'RATE_LIMITED')
    assert.isAtLeast(Number(refused.headers.get('retry-after')), 1)
    assert.lengthOf(chatCookies(refused), 0)
    assert.deepEqual(await written(), before)
    // The browser's refused attempt is not kept, and the network's point was never taken for it.
    assert.equal(await pointsOf('chat_start_guest', hex), 3)
    assert.equal(await pointsOf('chat_start_guest_ip', network), 3)

    // A conversation it already has is reused, which no limit touches, even past the limit.
    const reused = await callWith(client, token, 'POST', START, guestBody(shops[0]))
    assert.equal(reused.status, 200, reused.text)
    assert.equal(await pointsOf('chat_start_guest', hex), 3)
  })

  test('T-SHOP-019 the sixth new conversation of one network in an hour is 429, and the refused browser gets its point back', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const client = await visitor()
    const network = clientNetwork(client.ip)
    const tokens = Array.from({ length: 6 }, () => newChatToken())
    const hexes = tokens.map((token) => limitKeyOf(token))

    for (const token of tokens.slice(0, 5)) {
      const response = await callWith(client, token, 'POST', START, guestBody(shop))
      assert.equal(response.status, 201, response.text)
    }
    assert.equal(await pointsOf('chat_start_guest_ip', network), 5)
    const before = await written()

    const refused = await callWith(client, tokens[5], 'POST', START, guestBody(shop))
    assert.equal(refused.status, 429, refused.text)
    assert.isAtLeast(Number(refused.headers.get('retry-after')), 1)
    assert.lengthOf(chatCookies(refused), 0)
    // No row of the sixth browser, and neither limit keeps a point for it.
    assert.deepEqual(await written(), before)
    assert.isNull(await visitorOfToken(tokens[5]))
    assert.equal((await pointsOf('chat_start_guest', hexes[5])) ?? 0, 0)
    assert.equal(await pointsOf('chat_start_guest_ip', network), 5)

    // A known browser of that network that reuses its conversation is not refused.
    const reused = await callWith(client, tokens[0], 'POST', START, guestBody(shop))
    assert.equal(reused.status, 200, reused.text)
  })

  test('T-SHOP-019 the network’s number is the setting guest_chats_per_network_hour, read when it is used', async ({
    assert,
  }) => {
    await setSetting('guest_chats_per_network_hour', 2)
    const shop = await activeShop()
    const client = await visitor()
    const tokens = Array.from({ length: 3 }, () => newChatToken())
    for (const token of tokens) limitKeyOf(token)

    for (const token of tokens.slice(0, 2)) {
      const response = await callWith(client, token, 'POST', START, guestBody(shop))
      assert.equal(response.status, 201, response.text)
    }
    const refused = await callWith(client, tokens[2], 'POST', START, guestBody(shop))
    assert.equal(refused.status, 429, refused.text)

    // Raised, the same browser starts its chat.
    await setSetting('guest_chats_per_network_hour', 3)
    const allowed = await callWith(client, tokens[2], 'POST', START, guestBody(shop))
    assert.equal(allowed.status, 201, allowed.text)
  })

  test('T-SHOP-019 a start that fails after the points were taken gives them back and leaves no row', async ({
    assert,
  }) => {
    // The validator keeps a name of more than 80 characters out of the action; called directly, the
    // action meets the column's CHECK after both points were taken (04a §14.4).
    const shop = await activeShop()
    const client = await visitor()
    const network = clientNetwork(client.ip)
    const token = newChatToken()
    const hex = limitKeyOf(token)
    const tokenHash = chatTokenHash(token) as Buffer
    const before = await written()

    await assert.rejects(() =>
      startConversation({
        customer: { kind: 'new_guest', tokenHash },
        guest: { name: 'n'.repeat(81), email: 'sita@example.com' },
        guestOrderNumbers: [],
        origin: { tokenHash, network },
        shopSlug: shop.slug,
        entryPoint: 'cart',
        item: null,
        clientMessageId: randomUUID(),
        body: 'Hello',
      })
    )
    assert.deepEqual(await written(), before)
    assert.equal((await pointsOf('chat_start_guest', hex)) ?? 0, 0)
    assert.equal((await pointsOf('chat_start_guest_ip', network)) ?? 0, 0)
  })
})

test.group('T-SHOP-019 the points of the start limits that are given back', (group) => {
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
  })
  group.each.teardown(forgetAll)

  test('T-SHOP-019 a point goes back only while its window has more than 10 seconds left', async ({
    assert,
  }) => {
    const HOUR = 60 * 60 * 1000
    const early = { client: await visitor(), token: newChatToken() }
    const late = { client: await visitor(), token: newChatToken() }
    const taken = async ({ client, token }: typeof early) => ({
      points: await takeGuestStartPoints({
        tokenHash: chatTokenHash(token) as Buffer,
        network: clientNetwork(client.ip),
      }),
      hex: limitKeyOf(token),
      network: clientNetwork(client.ip),
    })
    // Both are taken now, so both windows end an hour from now.
    const first = await taken(early)
    const second = await taken(late)
    for (const point of [first, second]) {
      assert.equal(await pointsOf('chat_start_guest', point.hex), 1)
      assert.equal(await pointsOf('chat_start_guest_ip', point.network), 1)
    }

    const clock = fakeClock()
    try {
      // 30 seconds of the window are left: the point goes back.
      clock.advance(HOUR - 30_000)
      await first.points.giveBack()
      // 5 seconds are left: the window may have ended in the store, so a point given back could
      // lower a newer window's count, and it stays.
      clock.advance(25_000)
      await second.points.giveBack()
    } finally {
      clock.restore()
    }

    assert.equal((await pointsOf('chat_start_guest', first.hex)) ?? 0, 0)
    assert.equal((await pointsOf('chat_start_guest_ip', first.network)) ?? 0, 0)
    assert.equal(await pointsOf('chat_start_guest', second.hex), 1)
    assert.equal(await pointsOf('chat_start_guest_ip', second.network), 1)
  })
})

test.group(
  'T-SEC-046 a start never reaches another guest’s or another user’s conversation',
  (group) => {
    group.setup(async () => {
      await useJobBoss()
    })
    group.each.setup(async () => {
      await setSetting('chat_enabled', true)
    })
    group.each.teardown(forgetAll)

    test('T-SEC-046 with A’s conversation with the shop, a start by B and by a user signed in on A’s browser each make their own and write nothing in A’s; A’s client_message_id never answers A’s message', async ({
      assert,
    }) => {
      const shop = await activeShop()
      const a = await chatVisitor()
      const chatA = await guestChat(shop.id, { started_visitor_id: a.id })
      const aMessage = await db
        .from('conversation_messages')
        .where('id', chatA.messageId)
        .select('client_message_id', 'body')
        .first()
      const aMessagesBefore = await messagesOf(chatA.id)
      const stolen = aMessage.client_message_id as string
      const { seen, stop } = listen()
      try {
        // B: a browser with a row of its own and no chat with the shop, sending A's key.
        const b = await chatVisitor()
        const clientB = await visitor()
        const answerB = await callWith(
          clientB,
          b.token,
          'POST',
          START,
          guestBody(shop, { client_message_id: stolen, body: 'B asks' })
        )
        assert.equal(answerB.status, 201, answerB.text)
        assert.notEqual(answerB.body.data.conversation_id, chatA.id)
        assert.notEqual(answerB.body.data.message.id, chatA.messageId)
        assert.equal(answerB.body.data.message.body, 'B asks')
        const [chatOfB] = await conversationsOfVisitor(b.id)
        assert.equal(chatOfB.id, answerB.body.data.conversation_id)

        // B again with the same key: B's own first message, never A's.
        const againB = await callWith(
          clientB,
          b.token,
          'POST',
          START,
          guestBody(shop, { client_message_id: stolen, body: 'B asks again' })
        )
        assert.equal(againB.status, 200, againB.text)
        assert.equal(againB.body.data.message.id, answerB.body.data.message.id)
        assert.equal(againB.body.data.message.body, 'B asks')

        // A browser that no row names yet: the same.
        const clientC = await visitor()
        const tokenC = newChatToken()
        limitKeyOf(tokenC)
        const answerC = await callWith(
          clientC,
          tokenC,
          'POST',
          START,
          guestBody(shop, { client_message_id: stolen, body: 'C asks' })
        )
        assert.equal(answerC.status, 201, answerC.text)
        assert.notEqual(answerC.body.data.message.id, chatA.messageId)
        assert.equal(answerC.body.data.message.body, 'C asks')

        // A user signed in on A's browser, holding A's cookie: the account's own conversation.
        const { user, client: account } = await customer()
        const answerU = await callWith(
          account,
          a.token,
          'POST',
          START,
          withoutGuest(guestBody(shop, { client_message_id: stolen, body: 'The account asks' }))
        )
        assert.equal(answerU.status, 201, answerU.text)
        assert.notEqual(answerU.body.data.conversation_id, chatA.id)
        assert.notEqual(answerU.body.data.message.id, chatA.messageId)
        const [chatOfUser] = await db.from('conversations').where('customer_user_id', user.id)
        assert.equal(chatOfUser.id, answerU.body.data.conversation_id)
        // The cookie of a signed-in caller is neither renewed nor replaced.
        assert.lengthOf(chatCookies(answerU), 0)

        // Nothing was written in A's conversation, and none of the signals names it.
        assert.deepEqual(await messagesOf(chatA.id), aMessagesBefore)
        assert.lengthOf(await conversationsOfVisitor(a.id), 1)
        await nextTurn()
        assert.notInclude(
          seen.map((signal) => signal.channel),
          `chat/conversations/${chatA.id}`
        )
      } finally {
        stop()
      }
    })

    test('T-SEC-046 a guest with a conversation of its own keeps writing there when another browser used the same client_message_id first', async ({
      assert,
    }) => {
      const shop = await activeShop()
      const a = await chatVisitor()
      const chatA = await guestChat(shop.id, { started_visitor_id: a.id })
      const aMessage = await db
        .from('conversation_messages')
        .where('id', chatA.messageId)
        .select('client_message_id')
        .first()
      const aKey = aMessage.client_message_id as string
      const b = await chatVisitor()
      const own = await guestChat(shop.id, { started_visitor_id: b.id })
      const client = await visitor()

      // B's conversation does not hold the key, A's does: B's start is a new message of B's own.
      const response = await callWith(
        client,
        b.token,
        'POST',
        START,
        withoutGuest(guestBody(shop, { client_message_id: aKey, body: 'B writes' }))
      )
      assert.equal(response.status, 200, response.text)
      assert.equal(response.body.data.conversation_id, own.id)
      assert.notEqual(response.body.data.message.id, chatA.messageId)
      assert.lengthOf(await messagesOf(chatA.id), 1)
      assert.lengthOf(await messagesOf(own.id), 2)
    })
  }
)

/*
 * The guest orders of a session (docs/06 §13.8 "Guests", "Item cards"; 07 §3.2, §4.6): a start with
 * an `order` item takes only a guest order, in the shop, that the shop can see, whose number this
 * browser's session lists: those it placed (`guest_orders`) and those it looked up
 * (`tracked_orders`). The orders are real ones, placed through `placeOrder` as the order-lookup
 * tests do, and the browser that placed one keeps its session.
 */
test.group('T-SHOP-019 a guest attaches an order of its session', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(async () => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    await setSetting('chat_enabled', true)
    return () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  const looked = new Set<string>()
  const lookedFrom = new Map<string, [string, string]>()
  group.each.teardown(async () => {
    await forgetAll()
    for (const number of looked) await forgetKeys('order_lookup_number', number)
    for (const [number, network] of lookedFrom.values()) {
      await forgetKeys('order_lookup_number_ip', number, network)
    }
    looked.clear()
    lookedFrom.clear()
  })

  // This browser looks the order up by its number and the mobile number: the order joins its tracked list.
  async function lookUp(assert: Assert, client: Guest, number: string) {
    looked.add(number)
    lookedFrom.set(`${number} ${client.ip}`, [number, clientNetwork(client.ip)])
    const response = await call(client, 'POST', LOOKUP, { order_number: number, phone: PHONE })
    assert.equal(response.status, 200, response.text)
  }

  const orderStart = (shopSlug: string, shopOrderNumber: string, overrides = {}) =>
    guestBody(
      { slug: shopSlug },
      {
        entry_point: 'order',
        item: { type: 'order', shop_order_number: shopOrderNumber },
        body: 'Where is my parcel?',
        ...overrides,
      }
    )

  test('T-SHOP-019 an order this session placed attaches, and its card links /track while the session lists it, then nothing', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const shop = placed.w.shop
    const shopOrderNumber = `${placed.number}-1`
    const token = newChatToken()
    limitKeyOf(token)

    const response = await callWith(
      placed.client,
      token,
      'POST',
      START,
      orderStart(shop.slug, shopOrderNumber.toLowerCase())
    )
    assert.equal(response.status, 201, response.text)
    const conversationId = response.body.data.conversation_id as string
    const rows = await messagesOf(conversationId)
    assert.deepEqual(
      rows.map((row) => [row.kind, row.author_user_id]),
      [
        ['item', null],
        ['message', null],
      ]
    )
    const so = await db.from('shop_orders').where('number', shopOrderNumber).first()
    assert.equal(rows[0].shop_order_id, so.id)
    const conversation = await db.from('conversations').where('id', conversationId).first()
    assert.equal(conversation.started_from, 'order')

    // The browser that placed the order links its tracking page, in the messages and in the list.
    const link = {
      type: 'order',
      shop_order_number: shopOrderNumber,
      url: `/track/${placed.number}`,
    }
    const messages = await callWith(placed.client, token, 'GET', messagesPath(conversationId))
    assert.equal(messages.status, 200, messages.text)
    const card = messages.body.data.find((item: { kind: string }) => item.kind === 'item')
    assert.deepEqual(card.item, link)
    const list = await callWith(placed.client, token, 'GET', START)
    assert.deepEqual(list.body.data[0].latest_item, link)

    // A browser with the same chat cookie and no such order in its session shows the number and links nothing.
    const other = await visitor()
    const bare = await callWith(other, token, 'GET', messagesPath(conversationId))
    assert.equal(bare.status, 200, bare.text)
    const bareCard = bare.body.data.find((item: { kind: string }) => item.kind === 'item')
    assert.deepEqual(bareCard.item, { ...link, url: null })
    const bareList = await callWith(other, token, 'GET', START)
    assert.deepEqual(bareList.body.data[0].latest_item, { ...link, url: null })
  })

  test('T-SHOP-019 an order this session looked up attaches, and links /track', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const shop = placed.w.shop
    const finder = await visitor()
    await lookUp(assert, finder, placed.number)
    const token = newChatToken()
    limitKeyOf(token)

    const response = await callWith(
      finder,
      token,
      'POST',
      START,
      orderStart(shop.slug, `${placed.number}-1`)
    )
    assert.equal(response.status, 201, response.text)
    const messages = await callWith(
      finder,
      token,
      'GET',
      messagesPath(response.body.data.conversation_id)
    )
    const card = messages.body.data.find((item: { kind: string }) => item.kind === 'item')
    assert.equal(card.item.url, `/track/${placed.number}`)
  })

  test('T-SHOP-019 another guest’s order, an account’s, another shop’s, one the shop cannot see and an unknown one are 404, and nothing is written', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const shop = placed.w.shop
    const shopOrderNumber = `${placed.number}-1`
    const elsewhere = await activeShop()
    const owner = await customer()
    const account = await insertAccountOrder(owner.user.id, [shop.shopId], { placedAt: new Date() })
    const stranger = await visitor()
    const before = await written()

    const attempts: [string, Guest, string, string][] = [
      // The order exists and is this shop's, but the stranger's session never listed it.
      ['another guest’s', stranger, shop.slug, shopOrderNumber],
      // An account's order, with the shop's slug.
      ['an account’s', placed.client, shop.slug, account.shopOrders[0].number],
      // This session's order, to another shop.
      ['another shop’s', placed.client, elsewhere.slug, shopOrderNumber],
      ['unknown', placed.client, shop.slug, 'DN-ZZZZZZZ-1'],
    ]
    for (const [label, client, slug, number] of attempts) {
      const token = newChatToken()
      const hex = limitKeyOf(token)
      const response = await callWith(client, token, 'POST', START, orderStart(slug, number))
      assert.equal(response.status, 404, `${label}: ${response.text}`)
      assert.equal(response.body.code, 'NOT_FOUND', label)
      assert.lengthOf(chatCookies(response), 0, label)
      assert.deepEqual(await written(), before, label)
      assert.isNull(await pointsOf('chat_start_guest', hex), label)
    }

    // One the shop cannot see yet (no `acceptance_due_at`) is the same 404 for the browser that placed it.
    await db
      .from('shop_orders')
      .where('number', shopOrderNumber)
      .update({ status: 'awaiting_payment', acceptance_due_at: null })
    const unseen = await callWith(
      placed.client,
      newChatToken(),
      'POST',
      START,
      orderStart(shop.slug, shopOrderNumber)
    )
    assert.equal(unseen.status, 404, unseen.text)
    assert.deepEqual(await written(), before)
  })

  test('T-SHOP-019 a list of order numbers never reaches an account’s order, and an account’s own order is not reached through a list', async ({
    assert,
  }) => {
    // No session can list an account's order (a lookup misses it), so the read itself is asked.
    const placed = await placedGuestOrder()
    const shop = placed.w.shop
    const owner = await customer()
    const account = await insertAccountOrder(owner.user.id, [shop.shopId], { placedAt: new Date() })
    const accountNumber = account.shopOrders[0].number

    const byAccountList = await customerShopOrderRef(
      { guestOrderNumbers: [account.number, placed.number] },
      shop.shopId,
      accountNumber
    )
    assert.isNull(byAccountList)
    const asAccount = await customerShopOrderRef(
      { userId: owner.user.id },
      shop.shopId,
      accountNumber
    )
    assert.equal(asAccount?.shopOrderId, account.shopOrders[0].id)

    // A guest order is reached by a list that holds its number, and by no account.
    const guestNumber = `${placed.number}-1`
    const byList = await customerShopOrderRef(
      { guestOrderNumbers: [placed.number] },
      shop.shopId,
      guestNumber
    )
    assert.isNotNull(byList)
    assert.isNull(await customerShopOrderRef({ guestOrderNumbers: [] }, shop.shopId, guestNumber))
    assert.isNull(await customerShopOrderRef({ userId: owner.user.id }, shop.shopId, guestNumber))
  })
})
