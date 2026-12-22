import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Group } from '@japa/runner/core'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { UserFactory } from '#database/factories/user_factory'
import {
  chatTokenHash,
  conversationChannel,
  customerChatSummary,
  newChatToken,
  signChatLink,
} from '#modules/messaging/queries'
import {
  blockedAt,
  blockedSignals,
  blocksOf,
  blockPath,
  contact,
  entersCode,
  forgetBlockLimits,
  inOrder,
  liftsBlock,
  OPEN,
  OPEN_CHAT,
  photoBody,
  setsBlock,
  signsIn,
  START,
  startBody,
  uploadsIn,
} from '#tests/support/chat_blocks'
import {
  callWith,
  chatCookies,
  chatGuest,
  forgetChatGuests,
  guestChat,
  limitKeyOf,
  withChatCookie,
  type ChatGuest,
} from '#tests/support/chat_guests'
import {
  customerParty,
  listen,
  memberOf,
  provedAtOf,
  sendBody,
  shopParty,
  startedBy,
  type Party,
  type Reply,
} from '#tests/support/chat_photo_sends'
import { call, customer, forgetMade, visitor } from '#tests/support/checkout'
import { rowsNow } from '#tests/support/database'
import type { Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { chatSwitchedOn, withStream } from '#tests/support/live'
import { fakeObjectStorage } from '#tests/support/object_storage'
import { accountChat, type Row } from '#tests/support/schema_rows'
import { createOwnerShop } from '#tests/support/shops'

/*
 * T-SEC-050, whom a shop's block follows, over HTTP (docs/07 §4.6 "Whom a shop's block follows"; 06
 * §13.8 "Blocking"; 04a §14.4; 02 J-22; chat part C6). A block of the shop stands on one
 * conversation, and follows whoever writes there on the customer's side once they have shown who they
 * are by the time of the block: an account by writing there, a guest by the browser that holds the
 * chat, with its email verified or an emailed link of the chat opened in it. It never follows an
 * email that somebody only typed: a stranger who types Sita's address must not be able to lock her
 * out of a shop. The cases (a) to (j) are the registry's (docs/10 §6), in its order. What a
 * block refuses, and the calls themselves, are `T-SHOP-022`, chat_blocks.spec.ts; the rule's SQL is
 * guest_scope.spec.ts; the job that emails no code for such a chat is
 * tests/functional/notifications/chat_code_email.spec.ts.
 *
 * What a person shows, they show as in life: a code is asked for and entered, a link is pressed and
 * a sign-in is made over HTTP. The chats that were there before are rows made straight in the tables.
 */

function useWorld(group: Group) {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.setup(() => {
    const made = fakeObjectStorage()
    return () => made.restore()
  })
  group.each.teardown(async () => {
    await forgetMade()
    await forgetChatGuests()
    await forgetBlockLimits()
  })
}

const freshEmail = () => `sita-${randomUUID()}@example.com`

const DAY_MS = 24 * 60 * 60 * 1000
const linkTo = (conversationId: string) =>
  signChatLink(hmacKeys.chatLink.release(), conversationId, new Date(Date.now() + 6 * DAY_MS))

type Chat = { id: string; shopId: string; messageId: string }

// A new active shop and one of its managers, who blocks and lifts.
async function newShop() {
  const made = await createOwnerShop()
  const manager = await memberOf(made)
  const party = (conversationId: string) =>
    shopParty(manager.request, made.slug, conversationId, manager.userId)
  return { id: made.shopId, slug: made.slug, staff: party('') }
}
type TestShop = Awaited<ReturnType<typeof newShop>>

// A chat that a guest started, with the shop, `hoursAgo` hours ago when a test needs an older one.
async function guestsChat(shop: TestShop, values: Row = {}, hoursAgo = 0): Promise<Chat> {
  const at = db.raw(`now() - interval '${hoursAgo} hours'`)
  const chat = await guestChat(shop.id, {
    last_message_at: at,
    last_customer_message_at: at,
    ...values,
  })
  uploadsIn(chat.id)
  return { id: chat.id, shopId: shop.id, messageId: chat.messageId }
}

// A chat of an account, in which the account has written.
async function accountsChat(shop: TestShop, userId: string): Promise<Chat> {
  const chat = await accountChat(shop.id, userId)
  uploadsIn(chat.id)
  return { id: chat.id, shopId: shop.id, messageId: chat.messageId }
}

// A browser on the customer's side: a guest's, by its cookie, or an account's, by its session.
const asGuest = (guest: ChatGuest): Party =>
  customerParty((...sent) => callWith(guest.client, guest.token, ...sent), '', null)
const asAccount = (client: Guest, userId: string): Party =>
  customerParty((...sent) => call(client, ...sent), '', userId)

// An account with `email`, verified, that has signed in on a browser holding `token`.
async function signedInOwner(email: string, token: string | null = null) {
  const user = await UserFactory.merge({ email }).create()
  await user.refresh()
  const client = await visitor()
  await signsIn(client, user, token)
  return { user, client, party: asAccount(client, user.id) }
}

const messagesIn = (chat: Chat) => `${START}/${chat.id}/messages`
const sends = (party: Party, chat: Chat) => party.request('POST', messagesIn(chat), sendBody())
const starts = (party: Party, shop: TestShop, guest?: string) =>
  party.request(
    'POST',
    START,
    startBody(shop.slug, guest === undefined ? {} : { guest: contact(guest) })
  )
const uploads = (party: Party, chat: Chat) =>
  party.request('POST', `${START}/${chat.id}/photos`, photoBody())
const presses = (party: Party, token: string) => party.request('POST', OPEN, { token })

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

type Item = { id: string; blocked_by_customer: boolean; blocked_by_shop: boolean }

async function itemsOf(party: Party): Promise<Item[]> {
  const list = await party.request('GET', party.conversations)
  if (list.status !== 200) throw new Error(`the list answered ${list.status}: ${list.text}`)
  return list.body.data as Item[]
}
const idsOf = (party: Party) => itemsOf(party).then((items) => items.map((item) => item.id))
const itemOf = (party: Party, chat: Chat) =>
  itemsOf(party).then((items) => items.find((item) => item.id === chat.id))

const countMessages = (chat: Chat) =>
  db
    .from('conversation_messages')
    .where('conversation_id', chat.id)
    .then((rows) => rows.length)

const accountOf = (chat: Chat) =>
  db
    .from('conversations')
    .where('id', chat.id)
    .firstOrFail()
    .then((row) => row.customer_user_id as string | null)

const followsIn = (chat: Chat) => blocksOf(chat.id).then((blocks) => blocks.follows)

const openings = (chat: Chat) =>
  db.from('chat_visitor_openings').where('conversation_id', chat.id).orderBy('visitor_id')

function assertRefused(assert: Assert, answer: Reply, by: 'customer' | 'shop', label: string) {
  assert.equal(answer.status, 403, `${label}: ${answer.text}`)
  assert.include(answer.body, { code: 'CHAT_BLOCKED', blocked_by: by }, label)
}

/*
 * `party` reaches the chat, reads it, and is refused every write in it, and by a start, which would
 * go into it or into another of theirs with the shop. Nothing is written.
 */
async function assertStopped(
  assert: Assert,
  party: Party,
  chat: Chat,
  shop: TestShop,
  label: string
) {
  const before = await countMessages(chat)
  const item = await itemOf(party, chat)
  assert.isTrue(item?.blocked_by_shop, `${label}: the list says that the shop has blocked it`)
  const read = await party.request('GET', messagesIn(chat))
  assert.equal(read.status, 200, `${label}: ${read.text}`)
  assertRefused(assert, await sends(party, chat), 'shop', `${label}: a send`)
  assertRefused(assert, await starts(party, shop), 'shop', `${label}: a start`)
  assertRefused(assert, await uploads(party, chat), 'shop', `${label}: an upload`)
  assert.equal(await countMessages(chat), before, label)
}

/*
 * For `party` the chat is not theirs: absent from the list, and 404 with the body of an unknown ID on
 * every operation that names it, with nothing written.
 */
async function assertNotTheirs(assert: Assert, party: Party, chat: Chat, label: string) {
  const before = { messages: await countMessages(chat), blocks: await blocksOf(chat.id) }
  assert.notInclude(await idsOf(party), chat.id, `${label}: the list`)
  const unknown = await party.request('GET', `${START}/${randomUUID()}/messages`)
  assert.equal(unknown.status, 404, unknown.text)
  for (const [operation, method, path, body] of [
    ['the messages', 'GET', messagesIn(chat), undefined],
    ['a send', 'POST', messagesIn(chat), sendBody()],
    ['a read mark', 'POST', `${START}/${chat.id}/read`, { last_message_id: chat.messageId }],
    ['an upload', 'POST', `${START}/${chat.id}/photos`, photoBody()],
    ['a block', 'POST', blockPath(party, chat.id), undefined],
    ['a lift', 'DELETE', blockPath(party, chat.id), undefined],
  ] as const) {
    const answer = await party.request(method, path, body)
    assert.equal(answer.status, 404, `${label}, ${operation}: ${answer.text}`)
    assert.deepEqual(
      withoutRequestId(answer.body),
      withoutRequestId(unknown.body),
      `${label}, ${operation}`
    )
  }
  assert.equal(await countMessages(chat), before.messages, label)
  assert.deepEqual(await blocksOf(chat.id), before.blocks, label)
}

// What the live channel of the chat answers a browser that subscribes to it.
const subscribes = (client: Guest, chat: Chat, headers: Record<string, string> = {}) =>
  withStream(client, (stream) => stream.subscribe(conversationChannel(chat.id)), { headers })

// A press by a visitor whose cookie no row holds yet: 404, and no row, opening or proof is left.
async function assertDeadLink(assert: Assert, chat: Chat, label: string) {
  const before = { openings: await openings(chat), proved: await provedAtOf(chat.id) }
  const client = await visitor()
  const token = newChatToken()
  limitKeyOf(token)
  const answer = await callWith(client, token, 'POST', OPEN, { token: linkTo(chat.id) })
  assert.equal(answer.status, 404, `${label}: ${answer.text}`)
  assert.equal(answer.body.code, 'NOT_FOUND', label)
  assert.lengthOf(chatCookies(answer), 0, label)
  const row = await db
    .from('chat_visitors')
    .where('token_hash', chatTokenHash(token) as Buffer)
    .first()
  assert.isNull(row, `${label}: no browser's row`)
  assert.deepEqual(await openings(chat), before.openings, `${label}: no opening`)
  assert.deepEqual(await provedAtOf(chat.id), before.proved, `${label}: no proof`)
}

/*
 * Sita's address, typed by a stranger: the stranger's browser and the chat it started with the shop,
 * and Sita's own browser, which has shown nothing yet.
 */
async function strangersChat() {
  const shop = await newShop()
  const email = freshEmail()
  const stranger = await chatGuest()
  const chat = await guestsChat(shop, { started_visitor_id: stranger.id, guest_email: email })
  const sita = await chatGuest()
  return { shop, email, stranger, chat, sita }
}

test.group('T-SEC-050 a typed email is never followed', (group) => {
  useWorld(group)

  test('T-SEC-050 (a) a chat under a typed email, whose browser has shown nothing: that browser is refused, and the owner of the address does not see it and starts a chat of their own, as a guest and in their account', async ({
    assert,
  }) => {
    const { shop, email, stranger, chat, sita } = await strangersChat()
    await setsBlock(shop.staff, chat.id)
    assert.isFalse(await followsIn(chat), 'nobody has shown who they are')
    await assertStopped(assert, asGuest(stranger), chat, shop, 'the stranger')
    assert.equal(await startedBy(chat.id), stranger.id)

    // Sita proves her address in her own browser: a code opens her chats, and this is none of them.
    await entersCode(sita, email)
    await assertNotTheirs(assert, asGuest(sita), chat, 'the owner of the address')
    const live = await subscribes(sita.client, chat, withChatCookie(sita.client, sita.token))
    assert.equal(live.status, 400)
    assert.equal(live.text, '')
    const started = await starts(asGuest(sita), shop, email)
    assert.equal(started.status, 201, started.text)
    const ownId = started.body.data.conversation_id as string
    assert.notEqual(ownId, chat.id)
    const own: Chat = { id: ownId, shopId: shop.id, messageId: started.body.data.message.id }
    const more = await sends(asGuest(sita), own)
    assert.equal(more.status, 201, more.text)
    assert.deepEqual(await idsOf(asGuest(sita)), [ownId])

    // She signs in: her own chat moves into the account, and the stranger's stays where it is.
    const owner = await signedInOwner(email, sita.token)
    assert.equal(await accountOf(own), owner.user.id)
    assert.isNull(await accountOf(chat))
    assert.equal(await startedBy(chat.id), stranger.id)
    assert.deepEqual(await idsOf(owner.party), [ownId])
    await assertNotTheirs(assert, owner.party, chat, 'her account')
    const served = await sends(owner.party, own)
    assert.equal(served.status, 201, served.text)

    // The link of an email from before the block opens it for nobody.
    await assertDeadLink(assert, chat, 'a visitor')
    const press = await presses(owner.party, linkTo(chat.id))
    assert.equal(press.status, 404, press.text)
    assert.isNull(await accountOf(chat), 'and moves nothing')
    // The stranger's browser, whose chat it is, is where it was: it reads, and is refused.
    await assertStopped(assert, asGuest(stranger), chat, shop, 'the stranger, later')
  })

  test('T-SEC-050 (d) a proof that comes after the block changes nothing: a code in the very browser, a code elsewhere, a press and a sign-in leave the block as it was set', async ({
    assert,
  }) => {
    const { shop, email, stranger, chat, sita } = await strangersChat()
    await setsBlock(shop.staff, chat.id)
    const standing = await blocksOf(chat.id)
    assert.isFalse(standing.follows)

    // The code marks the chat as proved, which counts for its emails and not for the block.
    await entersCode(stranger, email)
    assert.isNotNull(await provedAtOf(chat.id))
    assert.deepEqual(await blocksOf(chat.id), standing)
    await assertStopped(assert, asGuest(stranger), chat, shop, 'the browser that holds it')

    await entersCode(sita, email)
    assert.deepEqual(await blocksOf(chat.id), standing)
    await assertNotTheirs(assert, asGuest(sita), chat, 'another browser')
    const press = await presses(asGuest(stranger), linkTo(chat.id))
    assert.equal(press.status, 404, press.text)
    assert.deepEqual(await openings(chat), [])

    // A repeat of the block does not ask again either.
    await setsBlock(shop.staff, chat.id)
    assert.deepEqual(await blocksOf(chat.id), standing)

    // A sign-in in the browser that holds it deletes that browser's row: nobody is its customer now.
    const owner = await signedInOwner(email, stranger.token)
    assert.deepEqual(await blocksOf(chat.id), standing)
    assert.isNull(await accountOf(chat))
    assert.isNull(await startedBy(chat.id))
    await assertNotTheirs(assert, owner.party, chat, 'the account')

    // Lifted and set again, it is asked afresh: no browser holds the chat, so it follows nobody.
    await liftsBlock(shop.staff, chat.id)
    assert.include(await idsOf(asGuest(sita)), chat.id, 'a verified email opens it meanwhile')
    await setsBlock(shop.staff, chat.id)
    assert.isFalse(await followsIn(chat))
    await assertNotTheirs(assert, asGuest(sita), chat, 'another browser, again')
  })

  test('T-SEC-050 (h) an owner who had proved the address with a code before the block, and had not written there, is not followed: they start a new chat, and the stranger is refused', async ({
    assert,
  }) => {
    const { shop, email, stranger, chat, sita } = await strangersChat()
    await entersCode(sita, email)
    assert.isNotNull(await provedAtOf(chat.id), 'the code marked the stranger’s chat too')
    assert.include(await idsOf(asGuest(sita)), chat.id, 'and opened it, before the block')

    await setsBlock(shop.staff, chat.id)
    assert.isFalse(await followsIn(chat), 'who proved it does not write there')
    await assertNotTheirs(assert, asGuest(sita), chat, 'the owner')
    const started = await starts(asGuest(sita), shop, email)
    assert.equal(started.status, 201, started.text)
    assert.notEqual(started.body.data.conversation_id, chat.id)
    await assertStopped(assert, asGuest(stranger), chat, shop, 'the stranger')
  })

  test(
    'T-SEC-050 (h) an owner whose own {how} went into the stranger’s chat before the block is followed: there, in their other chats with the shop, in another browser with a right code and in the account, until it is lifted [07 §4.6, known limits]'
  )
    .with([{ how: 'send' as const }, { how: 'start' as const }])
    .run(async ({ assert }, { how }) => {
      const { shop, email, stranger, chat, sita } = await strangersChat()
      const own = await guestsChat(shop, { started_visitor_id: sita.id, guest_email: email }, 3)
      await entersCode(sita, email)
      // A question from any page of the shop goes into the newest chat that she reaches: this one.
      const wrote =
        how === 'send' ? await sends(asGuest(sita), chat) : await starts(asGuest(sita), shop)
      assert.equal(wrote.status, how === 'send' ? 201 : 200, wrote.text)
      if (how === 'start') assert.equal(wrote.body.data.conversation_id, chat.id)
      assert.equal(await startedBy(chat.id), sita.id, 'her message took it over')

      await setsBlock(shop.staff, chat.id)
      assert.isTrue(await followsIn(chat))
      await assertStopped(assert, asGuest(sita), chat, shop, 'the owner')
      assertRefused(assert, await sends(asGuest(sita), own), 'shop', 'her other chat')
      await assertNotTheirs(assert, asGuest(stranger), chat, 'the stranger, who lost it')

      const elsewhere = await chatGuest()
      await entersCode(elsewhere, email)
      await assertStopped(assert, asGuest(elsewhere), chat, shop, 'another browser of hers')
      assertRefused(assert, await sends(asGuest(elsewhere), own), 'shop', 'the other chat, there')
      const owner = await signedInOwner(email)
      assert.equal(await accountOf(chat), owner.user.id, 'the block went with the chat')
      assert.isTrue(await followsIn(chat))
      await assertStopped(assert, owner.party, chat, shop, 'her account')
      assertRefused(assert, await sends(owner.party, own), 'shop', 'the other chat, in the account')

      await liftsBlock(shop.staff, chat.id)
      for (const open of [chat, own]) {
        const answer = await sends(owner.party, open)
        assert.equal(answer.status, 201, answer.text)
      }
    })
})

test.group('T-SEC-050 a block follows whoever writes and has shown who they are', (group) => {
  useWorld(group)

  type Holder = {
    name: string
    make: (shop: TestShop, email: string) => Promise<{ holder: ChatGuest; chat: Chat }>
  }

  // A browser that presses the link of a chat somebody else's browser started, and writes there.
  async function wroteThroughLink(shop: TestShop, email: string) {
    const starter = await chatGuest()
    const chat = await guestsChat(shop, { started_visitor_id: starter.id, guest_email: email })
    const holder = await chatGuest()
    const press = await presses(asGuest(holder), linkTo(chat.id))
    if (press.status !== 200) throw new Error(`openChatLink answered ${press.status}`)
    const wrote = await sends(asGuest(holder), chat)
    if (wrote.status !== 201) throw new Error(`sendMessage answered ${wrote.status}`)
    return { holder, chat }
  }

  const HOLDERS: Holder[] = [
    {
      name: 'a guest whose own browser had verified the address',
      make: async (shop, email) => {
        const holder = await chatGuest()
        const chat = await guestsChat(shop, { started_visitor_id: holder.id, guest_email: email })
        await entersCode(holder, email)
        return { holder, chat }
      },
    },
    { name: 'a guest who wrote through an emailed link', make: wroteThroughLink },
    {
      name: 'a guest who wrote through an emailed link whose time has passed since',
      make: async (shop, email) => {
        const made = await wroteThroughLink(shop, email)
        await db
          .from('chat_visitor_openings')
          .where('conversation_id', made.chat.id)
          .update({ expires_at: db.raw(`now() - interval '1 day'`) })
        return made
      },
    },
  ]

  test(
    'T-SEC-050 (b) {name}: refused there, in another browser with a right code, and in the account after a sign-in, which still opens the chat by the old link while a visitor’s press is 404'
  )
    .with(HOLDERS)
    .run(async ({ assert }, { make }) => {
      const shop = await newShop()
      const email = freshEmail()
      const { holder, chat } = await make(shop, email)
      await setsBlock(shop.staff, chat.id)
      assert.isTrue(await followsIn(chat))
      await assertStopped(assert, asGuest(holder), chat, shop, 'the browser that holds it')

      const elsewhere = await chatGuest()
      await entersCode(elsewhere, email)
      await assertStopped(assert, asGuest(elsewhere), chat, shop, 'another browser')
      assert.equal(await startedBy(chat.id), holder.id, 'a refused write takes nothing over')
      await assertDeadLink(assert, chat, 'a visitor')
      // Not even the browser that has shown the address gets it from a link.
      const guestPress = await presses(asGuest(elsewhere), linkTo(chat.id))
      assert.equal(guestPress.status, 404, guestPress.text)

      // The account that takes the chat in takes the block with it, by a sign-in or by the link.
      const owner = await signedInOwner(email)
      assert.equal(await accountOf(chat), owner.user.id)
      assert.isTrue(await followsIn(chat))
      await assertStopped(assert, owner.party, chat, shop, 'the account')
      const press = await presses(owner.party, linkTo(chat.id))
      assert.equal(press.status, 200, press.text)
      assert.deepEqual(press.body, { data: { conversation_id: chat.id } })
      await assertDeadLink(assert, chat, 'a visitor, for the chat of an account')
    })

  test('T-SEC-050 (b) a chat whose block follows moves into an account by the press on its link too, when nobody has signed in since', async ({
    assert,
  }) => {
    const shop = await newShop()
    const { user, client } = await customer()
    const holder = await chatGuest()
    const chat = await guestsChat(shop, {
      started_visitor_id: holder.id,
      guest_email: user.email,
    })
    await entersCode(holder, user.email)
    await setsBlock(shop.staff, chat.id)

    const party = asAccount(client, user.id)
    assert.deepEqual(await idsOf(party), [])
    const press = await presses(party, linkTo(chat.id))
    assert.equal(press.status, 200, press.text)
    assert.equal(await accountOf(chat), user.id)
    await assertStopped(assert, party, chat, shop, 'the account')
  })

  test('T-SEC-050 (c) an account that has written in the chat is refused wherever it is signed in; signed out, the same person is a new guest and is served [07 §4.6, known limits]', async ({
    assert,
  }) => {
    const shop = await newShop()
    const { user, client } = await customer()
    const chat = await accountsChat(shop, user.id)
    await setsBlock(shop.staff, chat.id)
    assert.isTrue(await followsIn(chat))
    await assertStopped(assert, asAccount(client, user.id), chat, shop, 'here')
    const phone = await visitor()
    await signsIn(phone, user, null)
    await assertStopped(assert, asAccount(phone, user.id), chat, shop, 'on another device')

    const signedOut = await chatGuest()
    const started = await starts(asGuest(signedOut), shop, user.email)
    assert.equal(started.status, 201, started.text)
  })

  test(
    'T-SEC-050 (e) {who} with two chats with a shop, one of them blocked by it: a send, a start and an upload in the other are refused as the shop’s, though it is not marked; the shop writes there, and its list marks the one only'
  )
    .with([{ who: 'an account' as const }, { who: 'a guest browser' as const }])
    .run(async ({ assert }, { who }) => {
      const shop = await newShop()
      const otherShop = await newShop()
      let party: Party
      let blocked: Chat
      let other: Chat
      let elsewhere: Chat
      if (who === 'an account') {
        const { user, client } = await customer()
        party = asAccount(client, user.id)
        blocked = await accountsChat(shop, user.id)
        other = await accountsChat(shop, user.id)
        elsewhere = await accountsChat(otherShop, user.id)
      } else {
        const g = await chatGuest()
        party = asGuest(g)
        blocked = await guestsChat(shop, { started_visitor_id: g.id }, 3)
        other = await guestsChat(shop, { started_visitor_id: g.id })
        elsewhere = await guestsChat(otherShop, { started_visitor_id: g.id })
      }
      await setsBlock(shop.staff, blocked.id)
      assert.deepEqual(await blocksOf(other.id), OPEN_CHAT)

      const before = await countMessages(other)
      assertRefused(assert, await sends(party, other), 'shop', 'a send')
      assertRefused(assert, await starts(party, shop), 'shop', 'a start')
      assertRefused(assert, await uploads(party, other), 'shop', 'an upload')
      assert.equal(await countMessages(other), before)
      assert.isTrue(await itemOf(party, blocked).then((item) => item?.blocked_by_shop))
      assert.isFalse(await itemOf(party, other).then((item) => item?.blocked_by_shop))

      // The shop is not told that the two are one person's, and still answers in the other.
      assert.isTrue(await itemOf(shop.staff, blocked).then((item) => item?.blocked_by_shop))
      assert.isFalse(await itemOf(shop.staff, other).then((item) => item?.blocked_by_shop))
      const path = `${shop.staff.conversations}/${other.id}/messages`
      const answered = await shop.staff.request('POST', path, sendBody())
      assert.equal(answered.status, 201, answered.text)
      // Another shop's block is another shop's.
      const served = await sends(party, elsewhere)
      assert.equal(served.status, 201, served.text)

      await liftsBlock(shop.staff, blocked.id)
      const free = await sends(party, other)
      assert.equal(free.status, 201, free.text)
    })
})

test.group('T-SEC-050 the chats a block keeps from people, and gives back', (group) => {
  useWorld(group)

  test('T-SEC-050 (f) lifting the block opens all of it again: for the stranger, for the owner’s verified email, for an emailed link that has not expired, and for the next sign-in', async ({
    assert,
  }) => {
    const { shop, email, stranger, chat, sita } = await strangersChat()
    await entersCode(sita, email)
    const reader = await chatGuest()
    const pressed = await presses(asGuest(reader), linkTo(chat.id))
    assert.equal(pressed.status, 200, pressed.text)

    await setsBlock(shop.staff, chat.id)
    for (const [label, guest] of [
      ['the owner', sita],
      ['the link', reader],
    ] as const) {
      await assertNotTheirs(assert, asGuest(guest), chat, label)
    }
    await liftsBlock(shop.staff, chat.id)
    assert.deepEqual(await blocksOf(chat.id), OPEN_CHAT)
    for (const [label, guest] of [
      ['the stranger', stranger],
      ['the owner', sita],
      ['the link', reader],
    ] as const) {
      const item = await itemOf(asGuest(guest), chat)
      assert.isFalse(item?.blocked_by_shop, label)
      const read = await asGuest(guest).request('GET', messagesIn(chat))
      assert.equal(read.status, 200, `${label}: ${read.text}`)
    }
    const again = await presses(asGuest(reader), linkTo(chat.id))
    assert.equal(again.status, 200, again.text)
    const wrote = await sends(asGuest(stranger), chat)
    assert.equal(wrote.status, 201, wrote.text)
    const owner = await signedInOwner(email)
    assert.equal(await accountOf(chat), owner.user.id, 'the sign-in moves it, as before')
  })

  test('T-SEC-050 (g) a customer’s block is of the shop: set from one of their chats it stands in each with that shop, lifted from either it is gone from both, with a signal for each chat that changed, and no other chat changes', async ({
    assert,
  }) => {
    const shop = await newShop()
    const otherShop = await newShop()
    const { user, client } = await customer()
    const party = asAccount(client, user.id)
    const first = await accountsChat(shop, user.id)
    const second = await accountsChat(shop, user.id)
    const withOther = await accountsChat(otherShop, user.id)
    const stranger = await customer()
    const strangers = await accountsChat(shop, stranger.user.id)
    const staffSends = (chat: Chat, by: TestShop) =>
      by.staff.request('POST', `${by.staff.conversations}/${chat.id}/messages`, sendBody())

    const { seen, stop } = listen()
    try {
      await setsBlock(party, first.id)
      await nextTurn()
      assert.deepEqual(inOrder(seen.splice(0)), blockedSignals(first, second))
      assertRefused(assert, await staffSends(first, shop), 'customer', 'the shop, in the first')
      assertRefused(assert, await staffSends(second, shop), 'customer', 'the shop, in the second')
      for (const chat of [withOther, strangers]) {
        assert.deepEqual(await blocksOf(chat.id), OPEN_CHAT)
      }
      const toStranger = await staffSends(strangers, shop)
      assert.equal(toStranger.status, 201, toStranger.text)
      const fromOther = await staffSends(withOther, otherShop)
      assert.equal(fromOther.status, 201, fromOther.text)
      await nextTurn()
      seen.splice(0)

      // A chat that came to the account since is not covered until they block again, from any of them.
      const later = await accountsChat(shop, user.id)
      const standing = [await blocksOf(first.id), await blocksOf(second.id)]
      await setsBlock(party, second.id)
      await nextTurn()
      assert.deepEqual(inOrder(seen.splice(0)), blockedSignals(later), 'only the one that changed')
      assert.deepEqual([await blocksOf(first.id), await blocksOf(second.id)], standing)

      await liftsBlock(party, second.id)
      await nextTurn()
      assert.deepEqual(inOrder(seen.splice(0)), blockedSignals(first, second, later))
      for (const chat of [first, second, later]) {
        assert.deepEqual(await blocksOf(chat.id), OPEN_CHAT)
      }
      const again = await staffSends(first, shop)
      assert.equal(again.status, 201, again.text)
    } finally {
      stop()
    }
  })

  test('T-SEC-050 (g) a customer’s block reaches a stranger’s chat under their address: the stranger’s browser is told of it, is refused and can lift it there, and the owner’s own chat stays blocked [07 §4.6, known limits]', async ({
    assert,
  }) => {
    const { shop, email, stranger, chat, sita } = await strangersChat()
    const own = await guestsChat(shop, { started_visitor_id: sita.id, guest_email: email }, 3)
    await entersCode(sita, email)
    await setsBlock(asGuest(sita), own.id)

    const item = await itemOf(asGuest(stranger), chat)
    assert.isTrue(item?.blocked_by_customer)
    assertRefused(assert, await sends(asGuest(stranger), chat), 'customer', 'the stranger')

    await liftsBlock(asGuest(stranger), chat.id)
    const wrote = await sends(asGuest(stranger), chat)
    assert.equal(wrote.status, 201, wrote.text)
    assert.isNotNull(await blockedAt(own.id, 'customer'), 'the owner’s own chat')
    assertRefused(assert, await sends(asGuest(sita), own), 'customer', 'the owner')
  })

  test('T-SEC-050 (g) a guest’s block stands in every chat with the shop that the browser reaches, started, under its verified email or through a link, and in none that it does not reach', async ({
    assert,
  }) => {
    const shop = await newShop()
    const email = freshEmail()
    const g = await chatGuest()
    const started = await guestsChat(shop, { started_visitor_id: g.id })
    const underEmail = await guestsChat(shop, { guest_email: email })
    const linked = await guestsChat(shop)
    const nobodys = await guestsChat(shop)
    // The shop has blocked this one, and its block does not follow: it is not theirs for now.
    const kept = await guestsChat(shop, { guest_email: email })
    await entersCode(g, email)
    const press = await presses(asGuest(g), linkTo(linked.id))
    assert.equal(press.status, 200, press.text)
    await setsBlock(shop.staff, kept.id)

    await setsBlock(asGuest(g), linked.id)
    for (const chat of [started, underEmail, linked]) {
      assert.isNotNull(await blockedAt(chat.id, 'customer'))
    }
    for (const chat of [nobodys, kept]) assert.isNull(await blockedAt(chat.id, 'customer'))
    assert.notEqual(await startedBy(linked.id), g.id, 'a block takes no chat over')
    await liftsBlock(asGuest(g), started.id)
    for (const chat of [started, underEmail, linked]) {
      assert.deepEqual(await blocksOf(chat.id), OPEN_CHAT)
    }
  })

  test('T-SEC-050 (i) a stranger’s chat that a sign-in had moved into the owner’s account: blocked before the account wrote there, it is gone from the account until the shop lifts it; once the account has written, a block follows it', async ({
    assert,
  }) => {
    const { shop, email, stranger, chat } = await strangersChat()
    // The shop answered, so the chat is one that the account has not read.
    const answered = await shop.staff.request(
      'POST',
      `${shop.staff.conversations}/${chat.id}/messages`,
      sendBody()
    )
    assert.equal(answered.status, 201, answered.text)
    const owner = await signedInOwner(email)
    const who = { kind: 'user', userId: owner.user.id } as const
    assert.equal(await accountOf(chat), owner.user.id)
    assert.deepEqual(await customerChatSummary(who), { unread: 1, total: 1 })
    const before = await subscribes(owner.client, chat)
    assert.notEqual(before.status, 400, 'the control: the account follows the chat')

    await setsBlock(shop.staff, chat.id)
    assert.isFalse(await followsIn(chat), 'the account has not written there')
    await assertNotTheirs(assert, owner.party, chat, 'the account')
    await assertNotTheirs(assert, asGuest(stranger), chat, 'the browser that started it')
    assert.deepEqual(await customerChatSummary(who), { unread: 0, total: 0 })
    const live = await subscribes(owner.client, chat)
    assert.equal(live.status, 400)
    assert.equal(live.text, '')
    const press = await presses(owner.party, linkTo(chat.id))
    assert.equal(press.status, 404, press.text)
    await assertDeadLink(assert, chat, 'a visitor')
    const started = await starts(owner.party, shop)
    assert.equal(started.status, 201, started.text)
    assert.notEqual(started.body.data.conversation_id, chat.id)

    await liftsBlock(shop.staff, chat.id)
    assert.include(await idsOf(owner.party), chat.id, 'it is given back')
    const wrote = await sends(owner.party, chat)
    assert.equal(wrote.status, 201, wrote.text)
    await setsBlock(shop.staff, chat.id)
    assert.isTrue(await followsIn(chat))
    await assertStopped(assert, owner.party, chat, shop, 'the account that wrote')
  })

  test(
    'T-SEC-050 (j) a browser that only pressed a forwarded link: once the chat is blocked, and {how}, it answers 404 there, and the browser’s own chat with the shop is served, though the blocked one is newer'
  )
    .with([
      { how: 'the block follows its customer', verified: true },
      { how: 'the block follows nobody', verified: false },
    ])
    .run(async ({ assert }, { verified }) => {
      const { shop, email, stranger: holder, chat } = await strangersChat()
      if (verified) await entersCode(holder, email)
      const friend = await chatGuest()
      const own = await guestsChat(shop, { started_visitor_id: friend.id }, 3)
      const press = await presses(asGuest(friend), linkTo(chat.id))
      assert.equal(press.status, 200, press.text)
      assert.include(await idsOf(asGuest(friend)), chat.id, 'the control: the link opened it')

      await setsBlock(shop.staff, chat.id)
      assert.equal(await followsIn(chat), verified)
      const rows = await rowsNow()
      await assertNotTheirs(assert, asGuest(friend), chat, 'the friend')
      const repeated = await presses(asGuest(friend), linkTo(chat.id))
      assert.equal(repeated.status, 404, repeated.text)
      await assertDeadLink(assert, chat, 'a visitor')
      assert.deepEqual(await rowsNow(), rows, 'none of these calls wrote a row')

      // Its own chat with the shop is no part of it: the newer one is out of its reach.
      const started = await starts(asGuest(friend), shop)
      assert.equal(started.status, 200, started.text)
      assert.equal(started.body.data.conversation_id, own.id)
      const sent = await sends(asGuest(friend), own)
      assert.equal(sent.status, 201, sent.text)
      const upload = await uploads(asGuest(friend), own)
      assert.equal(upload.status, 201, upload.text)
      await assertStopped(assert, asGuest(holder), chat, shop, 'the browser that holds it')
    })
})
