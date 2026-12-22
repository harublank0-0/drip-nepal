import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Group } from '@japa/runner/core'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { chatUploadKey } from '#modules/media/domain/media_keys'
import { chatTokenHash } from '#modules/messaging/queries'
import {
  block,
  blockPath,
  blockedAt,
  blockedSignals,
  blocksOf,
  contact,
  forgetBlockLimits,
  inOrder,
  liftsBlock,
  OPEN_CHAT,
  partiesOf,
  photoBody,
  START,
  startBody,
  setsBlock,
  unblock,
  uploadsIn,
} from '#tests/support/chat_blocks'
import {
  callWith,
  chatCookies,
  chatGuest,
  cookieValue,
  forgetChatGuests,
  guestChat,
  pointsOf,
} from '#tests/support/chat_guests'
import {
  accountScene,
  chatOf,
  chatPhoto,
  customerParty,
  fields,
  guestScene,
  linkScene,
  listen,
  memberOf,
  messagesOf,
  SCENES,
  sendBody,
  shopParty,
  snapshot,
  startedBy,
  verifiedScene,
  type Party,
  type Reply,
  type Scene,
} from '#tests/support/chat_photo_sends'
import { forgetViews, openPicture, sentPhoto, viewedBy } from '#tests/support/chat_photo_views'
import { call, customer, forgetMade } from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import type { Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { listed } from '#tests/support/listings'
import { chatSwitchedOn, signedInAs, switchChatOff } from '#tests/support/live'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import { accountChat, insertUser } from '#tests/support/schema_rows'
import { createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * T-SHOP-022, blocking in a chat, over HTTP (docs/06 §13.8 "Blocking", "Order of checks on a write"
 * and "Signals"; 04a §14.4; 01 AC-FR-SHOP-015-7; 02 J-21; chat part C6): `blockConversation`,
 * `unblockConversation`, `blockShopConversation` and `unblockShopConversation`, and what a block
 * changes for the operations beside them. Whom a shop's block follows is `T-SEC-050`,
 * chat_block_scope.spec.ts; the emails are `T-NOT-009` in message_waiting.spec.ts and in
 * tests/functional/notifications/chat_waiting_emails.spec.ts; the races are
 * tests/concurrency/messaging/chat_blocks.spec.ts.
 *
 * - each side blocks and lifts with 204, a repeat keeps the first time and sends no signal, a change
 *   sends one on both channels, both lists say who has blocked, and nothing else of the chat moves;
 * - a guest's block, its lifting and the repeat of each renew the `dn_chat` cookie, a refusal none;
 * - while a block stands the five writes answer 403 `CHAT_BLOCKED` with the caller's own side when
 *   both have blocked, and write nothing: every row they could touch, the queued checks and the
 *   points of the start and photo limits are compared, and the same calls succeed once it is lifted;
 * - the reads, a photo that was sent, the read marks, the finish of an upload and a retry of a
 *   message stored before the block still answer;
 * - the checks that come first: the switch, the query, the body, the shop's status, the permission,
 *   the gate, and the conversation in the caller's scope.
 */

type World = { storage: MemoryObjectStorage }

// A job queue, a fake object store and the chat switched on; the limiter's keys go after each test.
function useWorld(group: Group): World {
  const world = {} as World
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.setup(() => {
    const made = fakeObjectStorage()
    world.storage = made.fake
    return () => made.restore()
  })
  group.each.teardown(async () => {
    await forgetMade()
    await forgetChatGuests()
    await forgetBlockLimits()
    await forgetViews()
  })
  return world
}

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

// What `party`'s list says of a chat, or undefined when it does not list it.
async function listedFor(party: Party, conversationId: string) {
  const list = await party.request('GET', party.conversations)
  if (list.status !== 200) throw new Error(`the list answered ${list.status}: ${list.text}`)
  return (list.body.data as Record<string, unknown>[]).find((item) => item.id === conversationId)
}

const visitorOf = (id: string) => db.from('chat_visitors').where('id', id).firstOrFail()
const tokenHashOf = (id: string) => visitorOf(id).then((row) => row.token_hash as Buffer)
// The key of a guest browser's limits.
const hexOf = (id: string) => tokenHashOf(id).then((hash) => hash.toString('hex'))

type By = 'customer' | 'shop'
type Write = { label: string; by: By; status: number; run: () => Promise<Reply> }

/*
 * The five writes that a block refuses, each as it would succeed: a send and a start with a photo of
 * their own, the start with an item that is not in the chat yet, so that a refusal which came too
 * late would leave a card or a claimed photo; and an upload of each side. `status` is what each
 * answers in a chat that is open.
 */
async function fiveWrites(scene: Scene): Promise<Write[]> {
  const chat = chatOf(scene)
  const { customer: buyer, shop } = partiesOf(scene)
  uploadsIn(chat.id)
  const product = await listed(
    { id: scene.shopId, slug: scene.shopSlug, name: scene.shopName },
    { title: 'Linen kurta' }
  )
  const [forSend, forStart] = [await chatPhoto(chat, 'customer'), await chatPhoto(chat, 'customer')]
  const forShop = await chatPhoto(chat, 'shop')
  const uploadPath = (party: Party) => `${party.conversations}/${chat.id}/photos`
  return [
    {
      label: 'sendMessage',
      by: 'customer',
      status: 201,
      run: () => buyer.request('POST', buyer.messages, sendBody({ photo_ids: [forSend] })),
    },
    {
      label: 'startConversation',
      by: 'customer',
      status: 200,
      run: () =>
        buyer.request(
          'POST',
          START,
          startBody(scene.shopSlug, {
            entry_point: 'product',
            item: { type: 'product', product_public_id: product.publicId },
            photo_ids: [forStart],
          })
        ),
    },
    {
      label: 'createChatPhoto',
      by: 'customer',
      status: 201,
      run: () => buyer.request('POST', uploadPath(buyer), photoBody()),
    },
    {
      label: 'sendShopMessage',
      by: 'shop',
      status: 201,
      run: () => shop.request('POST', shop.messages, sendBody({ photo_ids: [forShop] })),
    },
    {
      label: 'createShopChatPhoto',
      by: 'shop',
      status: 201,
      run: () => shop.request('POST', uploadPath(shop), photoBody()),
    },
  ]
}

function assertBlocked(assert: Assert, answer: Reply, by: By, label: string) {
  assert.equal(answer.status, 403, `${label}: ${answer.text}`)
  assert.include(
    answer.body,
    {
      code: 'CHAT_BLOCKED',
      status: 403,
      title: 'Chat blocked',
      detail: "Messages can't be sent in this chat.",
      blocked_by: by,
    },
    label
  )
  assert.lengthOf(chatCookies(answer), 0, `${label}: a refusal renews no cookie`)
}

test.group('T-SHOP-022 a block is set and lifted', (group) => {
  const w = useWorld(group)

  test(
    'T-SHOP-022 {name} blocks and lifts with 204: a repeat keeps the first time and sends nothing, a change signals both channels, and both lists say who has blocked'
  )
    .with(SCENES)
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender, reader, conversationId } = scene
      const chat = chatOf(scene)
      const mine = sender.side
      const theirs = mine === 'customer' ? 'shop' : 'customer'
      const before = await snapshot([scene.shopId], w.storage)
      const flags = async (blocked: boolean) => {
        for (const party of [sender, reader]) {
          assert.deepInclude(
            await listedFor(party, chat.id),
            {
              [`blocked_by_${mine}`]: blocked,
              [`blocked_by_${theirs}`]: false,
            },
            `the ${party.side}'s list`
          )
        }
      }
      await flags(false)

      const { seen, stop } = listen()
      try {
        const set = await block(sender, conversationId)
        assert.equal(set.status, 204, set.text)
        assert.equal(set.text, '')
        const standing = await blocksOf(chat.id)
        assert.isNotNull(standing[mine])
        assert.isNull(standing[theirs])
        await nextTurn()
        assert.deepEqual(inOrder(seen), blockedSignals(chat))
        await flags(true)

        const again = await block(sender, conversationId)
        assert.equal(again.status, 204, again.text)
        assert.deepEqual(await blocksOf(chat.id), standing, 'the first time stays')
        await nextTurn()
        assert.lengthOf(seen, 2, 'a repeat sends nothing')

        const lifted = await unblock(sender, conversationId)
        assert.equal(lifted.status, 204, lifted.text)
        assert.equal(lifted.text, '')
        assert.deepEqual(await blocksOf(chat.id), OPEN_CHAT)
        await nextTurn()
        assert.deepEqual(inOrder(seen.slice(2)), blockedSignals(chat))
        await flags(false)

        const liftedAgain = await unblock(sender, conversationId)
        assert.equal(liftedAgain.status, 204, liftedAgain.text)
        assert.deepEqual(await blocksOf(chat.id), OPEN_CHAT)
        await nextTurn()
        assert.lengthOf(seen, 4, 'nor does a repeat of the lifting')
      } finally {
        stop()
      }
      // No message, no read mark, no time, no browser and no proof moved: a block is only a block.
      assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
    })

  test('T-SHOP-022 nobody lifts the other side’s block: each clears its own column and leaves the other’s time', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { customer: buyer, shop } = partiesOf(scene)
    const id = scene.conversationId
    await setsBlock(buyer, id)
    await setsBlock(shop, id)
    const both = await blocksOf(id)
    assert.isNotNull(both.customer)
    assert.isNotNull(both.shop)
    for (const party of [buyer, shop]) {
      assert.deepInclude(await listedFor(party, id), {
        blocked_by_customer: true,
        blocked_by_shop: true,
      })
    }

    await liftsBlock(buyer, id)
    assert.deepEqual(await blocksOf(id), { ...both, customer: null })
    // The customer's second lifting has nothing left to clear, and does not reach the shop's.
    await liftsBlock(buyer, id)
    assert.deepEqual(await blocksOf(id), { ...both, customer: null })

    await setsBlock(buyer, id)
    const { customer: later } = await blocksOf(id)
    await liftsBlock(shop, id)
    assert.deepEqual(await blocksOf(id), { shop: null, follows: false, customer: later })
  })

  test(
    'T-SHOP-022 {name}: a block, its lifting and the repeat of each renew the chat cookie with the same token; a refused one renews nothing, and an account’s sets none'
  )
    .with([
      { name: 'the browser that started the chat', make: guestScene },
      { name: 'a browser through an emailed link', make: linkScene },
      { name: 'a browser that verified the email', make: verifiedScene },
    ])
    .run(async ({ assert }, { make }) => {
      const scene = await make()
      const { sender, conversationId } = scene
      const visitorId = scene.visitorId as string
      const hash = await tokenHashOf(visitorId)
      const seenAt = () =>
        db
          .from('chat_visitors')
          .where('id', visitorId)
          .select(db.raw('last_seen_at::text AS seen'))
          .firstOrFail()
          .then((row) => row.seen as string)
      await db
        .from('chat_visitors')
        .where('id', visitorId)
        .update({ last_seen_at: db.raw(`now() - interval '2 days'`) })
      const stale = await seenAt()

      const refused = await block(sender, randomUUID())
      assert.equal(refused.status, 404, refused.text)
      assert.lengthOf(chatCookies(refused), 0)
      assert.equal(await seenAt(), stale, 'a refused one is no visit')

      for (const [label, run] of [
        ['block', block],
        ['a repeat of it', block],
        ['lift', unblock],
        ['a repeat of that', unblock],
      ] as const) {
        const answer = await run(sender, conversationId)
        assert.equal(answer.status, 204, `${label}: ${answer.text}`)
        const cookies = chatCookies(answer)
        assert.lengthOf(cookies, 1, label)
        assert.deepEqual(chatTokenHash(cookieValue(cookies[0])), hash, label)
        assert.match(cookies[0], /;\s*Max-Age=31536000(;|$)/i, label)
      }
      assert.notEqual(await seenAt(), stale, 'the browser was seen')

      const account = await accountScene()
      const set = await block(account.sender, account.conversationId)
      assert.equal(set.status, 204, set.text)
      assert.lengthOf(chatCookies(set), 0)
    })
})

test.group('T-SHOP-022 what a block refuses', (group) => {
  const w = useWorld(group)

  type Case = { who: string; make: () => Promise<Scene>; blocks: By[] }
  // Behind a shop's block a link reaches nothing and a verified email only a chat it follows
  // (T-SEC-050), so those two callers meet the customer's own block here.
  const CASES: Case[] = [
    { who: 'an account', make: accountScene, blocks: ['shop'] },
    { who: 'an account', make: accountScene, blocks: ['customer'] },
    { who: 'an account', make: accountScene, blocks: ['customer', 'shop'] },
    { who: 'a guest', make: guestScene, blocks: ['shop'] },
    { who: 'a guest', make: guestScene, blocks: ['customer'] },
    { who: 'a guest', make: guestScene, blocks: ['shop', 'customer'] },
    { who: 'a guest through an emailed link', make: linkScene, blocks: ['customer'] },
    { who: 'a guest with a verified email', make: verifiedScene, blocks: ['customer'] },
  ]

  test(
    'T-SHOP-022 {who}, blocked by {blocks}: the five writes are 403 CHAT_BLOCKED naming the caller’s own side when both have blocked, write nothing and take no point, and succeed once it is lifted'
  )
    .with(CASES)
    .run(async ({ assert }, { make, blocks }) => {
      const scene = await make()
      const { customer: buyer, shop } = partiesOf(scene)
      const id = scene.conversationId
      const partyOf = { customer: buyer, shop }
      const writes = await fiveWrites(scene)
      const starter = await startedBy(id)
      const hex = scene.visitorId === null ? null : await hexOf(scene.visitorId)
      const points = async () => ({
        customer: await pointsOf('chat_photo', id, 'customer'),
        shop: await pointsOf('chat_photo', id, 'shop'),
        browser: hex === null ? null : await pointsOf('chat_photo_guest', hex),
        starts: hex === null ? null : await pointsOf('chat_start_guest', hex),
      })
      for (const side of blocks) {
        const set = await block(partyOf[side], id)
        assert.equal(set.status, 204, set.text)
      }
      const before = await snapshot([scene.shopId], w.storage)

      const { seen, stop } = listen()
      try {
        for (const { label, by, run } of writes) {
          const named = blocks.length === 2 ? by : blocks[0]
          assertBlocked(assert, await run(), named, label)
          assert.deepEqual(
            await snapshot([scene.shopId], w.storage),
            before,
            `${label} wrote nothing, queued no check, signed no upload and took no chat over`
          )
        }
        await nextTurn()
        assert.lengthOf(seen, 0, 'no signal')
      } finally {
        stop()
      }
      assert.deepEqual(await points(), { customer: null, shop: null, browser: null, starts: null })
      assert.equal(await startedBy(id), starter, 'and no chat was taken over')

      // The control: the very same calls succeed when nothing stands, so the block refused them.
      for (const side of blocks) {
        const lifted = await unblock(partyOf[side], id)
        assert.equal(lifted.status, 204, lifted.text)
      }
      for (const { label, status, run } of writes) {
        const answer = await run()
        assert.equal(answer.status, status, `${label}: ${answer.text}`)
      }
      assert.equal(await startedBy(id), scene.visitorId, 'now the sender holds the chat')
      const taken = await points()
      assert.equal(taken.customer, 1)
      assert.equal(taken.shop, 1)
    })

  test('T-SHOP-022 a blocked start that names a new guest contact makes no second chat beside the blocked one', async ({
    assert,
  }) => {
    const scene = await guestScene()
    const { customer: buyer, shop } = partiesOf(scene)
    await setsBlock(shop, scene.conversationId)
    const before = await snapshot([scene.shopId], w.storage)
    const answer = await buyer.request(
      'POST',
      START,
      startBody(scene.shopSlug, { guest: contact(`other-${randomUUID()}@example.com`) })
    )
    assertBlocked(assert, answer, 'shop', 'a start with guest')
    assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
  })
})

test.group('T-SHOP-022 what still works while a block stands', (group) => {
  const w = useWorld(group)

  // A chat whose two parties open pictures too: a customer or a guest browser, and a manager.
  async function openScene(kind: 'an account' | 'a guest') {
    const made = await createOwnerShop()
    const manager = await memberOf(made)
    const memberClient = await signedInAs(manager.userId)
    let chatId: string
    let buyer: Party
    let client: Guest
    let token: string | undefined
    let viewKey: string
    if (kind === 'an account') {
      const { user, client: own } = await customer()
      const chat = await accountChat(made.shopId, user.id)
      chatId = chat.id
      client = own
      viewKey = user.id
      buyer = customerParty((...sent) => call(own, ...sent), chatId, user.id)
    } else {
      const g = await chatGuest()
      const chat = await guestChat(made.shopId, { started_visitor_id: g.id })
      chatId = chat.id
      client = g.client
      token = g.token
      viewKey = g.hash.toString('hex')
      buyer = customerParty((...sent) => callWith(g.client, g.token, ...sent), chatId, null)
    }
    viewedBy(viewKey)
    viewedBy(manager.userId)
    const shop = shopParty(manager.request, made.slug, chatId, manager.userId)
    return {
      chat: { id: chatId, shopId: made.shopId },
      shopSlug: made.slug,
      buyer,
      shop,
      picture: (party: Party, path: string) =>
        party.side === 'customer'
          ? openPicture(client, path, { token })
          : openPicture(memberClient, path),
    }
  }

  test(
    'T-SHOP-022 with both blocks standing, {kind} and the shop read, open a photo that was sent, mark read and finish an upload; the send that names it is what refuses'
  )
    .with([{ kind: 'an account' as const }, { kind: 'a guest' as const }])
    .run(async ({ assert }, { kind }) => {
      const s = await openScene(kind)
      const photos = {
        customer: await sentPhoto(w.storage, s.chat, 'customer'),
        shop: await sentPhoto(w.storage, s.chat, 'shop'),
      }
      const started = {
        customer: await chatPhoto(s.chat, 'customer', { status: 'pending_upload' }),
        shop: await chatPhoto(s.chat, 'shop', { status: 'pending_upload' }),
      }
      for (const id of [started.customer, started.shop]) {
        w.storage.upload('private', chatUploadKey(s.chat.shopId, id), 2048, 'image/jpeg')
      }
      await setsBlock(s.buyer, s.chat.id)
      await setsBlock(s.shop, s.chat.id)
      const texts = await messagesOf(s.chat.id)

      const { seen, stop } = listen()
      try {
        for (const [party, other] of [
          [s.buyer, 'shop'],
          [s.shop, 'customer'],
        ] as const) {
          assert.isDefined(await listedFor(party, s.chat.id), party.side)
          const thread = await party.request('GET', party.messages)
          assert.equal(thread.status, 200, thread.text)
          assert.lengthOf(thread.body.data, texts.length)
          const view = await s.picture(party, party.address(photos[other].id, 'thumb'))
          assert.equal(view.status, 200, party.side)
          assert.isTrue(view.body.equals(photos[other].bytes.thumb), 'the picture itself')

          const mark = await party.request('POST', `${party.conversations}/${s.chat.id}/read`, {
            last_message_id: photos[other].messageId,
          })
          assert.equal(mark.status, 204, mark.text)

          const base = `${party.conversations}/${s.chat.id}/photos/${started[party.side]}`
          const finished = await party.request('POST', `${base}/complete`, {})
          assert.equal(finished.status, 202, finished.text)
          assert.equal(finished.body.data.status, 'processing')
          const state = await party.request('GET', base)
          assert.equal(state.status, 200, state.text)
          const refused = await party.request(
            'POST',
            party.messages,
            sendBody({ photo_ids: [started[party.side]] })
          )
          assertBlocked(assert, refused, party.side, 'the send of the finished photo')
        }
        await nextTurn()
        assert.deepEqual(
          seen.map((signal) => (signal.payload as { type: string }).type),
          ['read', 'read', 'read', 'read'],
          'each mark signals both channels, and nothing else does'
        )
      } finally {
        stop()
      }
      assert.lengthOf(await messagesOf(s.chat.id), texts.length)
    })

  test('T-SHOP-022 a retry of a message that was stored before the block is 200 with that message, for a send, a start and the shop’s send, and writes nothing', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { customer: buyer, shop } = partiesOf(scene)
    const calls = [
      { party: buyer, path: buyer.messages, body: sendBody({ body: 'Is M in stock?' }) },
      { party: buyer, path: START, body: startBody(scene.shopSlug) },
      { party: shop, path: shop.messages, body: sendBody({ body: 'Yes, it is.' }) },
    ]
    const idIn = (answer: Reply) => (answer.body.data.message ?? answer.body.data).id as string
    const stored: string[] = []
    for (const { party, path, body } of calls) {
      const first = await party.request('POST', path, body)
      assert.oneOf(first.status, [200, 201], first.text)
      stored.push(idIn(first))
    }
    await setsBlock(buyer, scene.conversationId)
    await setsBlock(shop, scene.conversationId)
    const before = await snapshot([scene.shopId], w.storage)

    for (const [index, { party, path, body }] of calls.entries()) {
      const again = await party.request('POST', path, body)
      assert.equal(again.status, 200, again.text)
      assert.equal(idIn(again), stored[index])
      // Another ID with the same words is a new message, and is refused.
      const fresh = await party.request('POST', path, { ...body, client_message_id: randomUUID() })
      assertBlocked(assert, fresh, party.side, path)
    }
    assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
  })
})

test.group('T-SHOP-022 the checks that come before a block', (group) => {
  const w = useWorld(group)

  test('T-SHOP-022 the four take no query and no member: chat off is 503 first, a query string 400, a member 422 unknown_field, and only then an unknown chat 404 [T-SEC-003]', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const id = scene.conversationId
    const { seen, stop } = listen()
    try {
      for (const party of [scene.sender, scene.reader]) {
        for (const method of ['POST', 'DELETE']) {
          const label = `${party.side} ${method}`
          const path = blockPath(party, id)
          const query = await party.request(method, `${path}?reason=spam`, { reason: 'spam' })
          assert.equal(query.status, 400, `${label}: ${query.text}`)
          assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER', label)
          const member = await party.request(method, blockPath(party, randomUUID()), {
            blocked: true,
          })
          assert.equal(member.status, 422, `${label}: ${member.text}`)
          assert.deepEqual(fields(member.body), [['blocked', 'unknown_field']], label)
          const unknown = await party.request(method, blockPath(party, randomUUID()))
          assert.equal(unknown.status, 404, `${label}: ${unknown.text}`)
          assert.equal(unknown.body.code, 'NOT_FOUND', label)
        }
        assert.deepEqual(await blocksOf(id), OPEN_CHAT)
      }
      await nextTurn()
      assert.lengthOf(seen, 0)

      // An empty object is as good as no body at all.
      for (const party of [scene.sender, scene.reader]) {
        for (const method of ['POST', 'DELETE']) {
          const answer = await party.request(method, blockPath(party, id), {})
          assert.equal(answer.status, 204, `${party.side} ${method}: ${answer.text}`)
        }
      }

      await switchChatOff()
      for (const party of [scene.sender, scene.reader]) {
        for (const method of ['POST', 'DELETE']) {
          const paused = await party.request(
            method,
            `${blockPath(party, randomUUID())}?reason=spam`,
            { blocked: true }
          )
          assert.equal(paused.status, 503, `${party.side} ${method}: ${paused.text}`)
          assert.equal(paused.body.code, 'PROVIDER_UNAVAILABLE')
          assert.equal(paused.body.detail, 'Chat is paused.')
          assert.isNull(paused.headers.get('retry-after'))
        }
      }
      assert.deepEqual(await blocksOf(id), OPEN_CHAT)
    } finally {
      stop()
    }
  })

  test('T-SHOP-022 a shop that is not active answers a new message and an upload SHOP_NOT_ACTIVE before the block, on both sides', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { customer: buyer, shop } = partiesOf(scene)
    const id = scene.conversationId
    await setsBlock(buyer, id)
    await setsBlock(shop, id)
    await setShopStatus(scene.shopId, 'suspended')
    const before = await snapshot([scene.shopId], w.storage)
    for (const party of [buyer, shop]) {
      for (const [path, body] of [
        [party.messages, sendBody()],
        [`${party.conversations}/${id}/photos`, photoBody()],
      ] as const) {
        const answer = await party.request('POST', path, body)
        assert.equal(answer.status, 403, answer.text)
        assert.equal(answer.body.code, 'SHOP_NOT_ACTIVE', path)
      }
    }
    assert.deepEqual(await snapshot([scene.shopId], w.storage), before)
  })

  test('T-SHOP-022 the owner, a manager and an order_fulfiller block and lift; a catalog_editor and a viewer get 403 FORBIDDEN, whatever the switch, the query and the body [T-SEC-001]', async ({
    assert,
  }) => {
    const made = await createOwnerShop()
    const chat = await accountChat(made.shopId, await insertUser())
    const browser = await signIn(made.ownerId)
    const owner = shopParty(
      (method, path, body) => send(browser, method, path, body),
      made.slug,
      chat.id,
      made.ownerId
    )
    const asMember = async (role: string) => {
      const member = await memberOf(made, role)
      return { role, party: shopParty(member.request, made.slug, chat.id, member.userId) }
    }
    for (const { role, party } of [
      { role: 'owner', party: owner },
      await asMember('manager'),
      await asMember('order_fulfiller'),
    ]) {
      const set = await block(party, chat.id)
      assert.equal(set.status, 204, `${role}: ${set.text}`)
      assert.isNotNull(await blockedAt(chat.id, 'shop'), role)
      const lifted = await unblock(party, chat.id)
      assert.equal(lifted.status, 204, `${role}: ${lifted.text}`)
      assert.deepEqual(await blocksOf(chat.id), OPEN_CHAT, role)
    }

    await setsBlock(owner, chat.id)
    const standing = await blocksOf(chat.id)
    const refused = [await asMember('catalog_editor'), await asMember('viewer')]
    for (const off of [false, true]) {
      if (off) await switchChatOff()
      for (const { role, party } of refused) {
        for (const method of ['POST', 'DELETE']) {
          for (const [path, body] of [
            [blockPath(party, chat.id), undefined],
            [`${blockPath(party, randomUUID())}?x=1`, { blocked: true }],
          ] as const) {
            const answer = await party.request(method, path, body)
            assert.equal(answer.status, 403, `${role} ${method}: ${answer.text}`)
            assert.equal(answer.body.code, 'FORBIDDEN', role)
          }
        }
      }
    }
    assert.deepEqual(await blocksOf(chat.id), standing)
  })

  test('T-SHOP-022 a suspended shop blocks and lifts in both modes, and a closed one gets 403 SHOP_NOT_ACTIVE; the customer’s own block asks nothing about the shop', async ({
    assert,
  }) => {
    const scene = await accountScene()
    const { customer: buyer, shop } = partiesOf(scene)
    const id = scene.conversationId
    for (const mode of ['fulfill_existing', 'frozen'] as const) {
      await setShopStatus(scene.shopId, 'suspended', mode)
      const set = await block(shop, id)
      assert.equal(set.status, 204, `${mode}: ${set.text}`)
      assert.isNotNull(await blockedAt(id, 'shop'), mode)
      const lifted = await unblock(shop, id)
      assert.equal(lifted.status, 204, `${mode}: ${lifted.text}`)
      assert.deepEqual(await blocksOf(id), OPEN_CHAT, mode)
    }

    await setsBlock(shop, id)
    const standing = await blocksOf(id)
    await setShopStatus(scene.shopId, 'closed')
    for (const run of [block, unblock]) {
      const refused = await run(shop, id)
      assert.equal(refused.status, 403, refused.text)
      assert.equal(refused.body.code, 'SHOP_NOT_ACTIVE')
      assert.equal(refused.body.shop_status, 'closed')
    }
    assert.deepEqual(await blocksOf(id), standing)

    const set = await block(buyer, id)
    assert.equal(set.status, 204, set.text)
    assert.isNotNull(await blockedAt(id, 'customer'))
    const lifted = await unblock(buyer, id)
    assert.equal(lifted.status, 204, lifted.text)
    assert.deepEqual(await blocksOf(id), standing)
  })

  test('T-SHOP-022 another customer’s chat, another guest’s and another shop’s are 404 on all four with the body of an unknown ID, and nothing changes [T-SEC-001] [T-SEC-006] [T-SEC-046]', async ({
    assert,
  }) => {
    const account = await accountScene()
    const guest = await guestScene()
    const stranger = await customer()
    const browser = await chatGuest()
    const otherGuest = customerParty(
      (method, path, body) => callWith(browser.client, browser.token, method, path, body),
      guest.conversationId,
      null
    )
    const otherAccount = customerParty(
      (method, path, body) => call(stranger.client, method, path, body),
      account.conversationId,
      stranger.user.id
    )
    const chats = [account.conversationId, guest.conversationId]
    // A block of each side stands on both chats, so that a lifting would show too.
    for (const scene of [account, guest]) {
      const { customer: buyer, shop } = partiesOf(scene)
      await setsBlock(buyer, scene.conversationId)
      await setsBlock(shop, scene.conversationId)
    }
    const standing = [await blocksOf(chats[0]), await blocksOf(chats[1])]

    const { seen, stop } = listen()
    try {
      for (const [who, party, targets] of [
        ['another account', otherAccount, chats],
        ['another guest', otherGuest, chats],
        ['a guest, on an account’s chat', guest.sender, [account.conversationId]],
        ['an account, on a guest’s chat', account.sender, [guest.conversationId]],
        ['another shop, on an account’s chat', partiesOf(guest).shop, [account.conversationId]],
        ['another shop, on a guest’s chat', partiesOf(account).shop, [guest.conversationId]],
      ] as const) {
        for (const run of [block, unblock]) {
          const unknown = await run(party, randomUUID())
          assert.equal(unknown.status, 404, unknown.text)
          for (const id of targets) {
            const answer = await run(party, id)
            assert.equal(answer.status, 404, `${who}: ${answer.text}`)
            assert.deepEqual(withoutRequestId(answer.body), withoutRequestId(unknown.body), who)
            assert.lengthOf(chatCookies(answer), 0, who)
          }
        }
      }
      // Someone who is not of the shop gets the 404 of an unknown shop.
      const outsider = shopParty(
        (method, path, body) => call(stranger.client, method, path, body),
        account.shopSlug,
        account.conversationId,
        stranger.user.id
      )
      for (const run of [block, unblock]) {
        const answer = await run(outsider, account.conversationId)
        assert.equal(answer.status, 404, answer.text)
      }
      await nextTurn()
      assert.lengthOf(seen, 0)
    } finally {
      stop()
    }
    assert.deepEqual([await blocksOf(chats[0]), await blocksOf(chats[1])], standing)
  })
})
