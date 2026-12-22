import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Group } from '@japa/runner/core'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { UserFactory } from '#database/factories/user_factory'
import { InvariantViolation } from '#exceptions/programming_errors'
import { ProviderUnavailableError } from '#exceptions/provider_errors'
import { chatPhotoKeys } from '#modules/media/domain/media_keys'
import { CLEANUP_MARGIN_HOURS } from '#modules/media/domain/media_limits'
import { cleanupAbandoned } from '#modules/media/jobs/cleanup_abandoned'
import { findSentChatPhoto, removeChatPhoto } from '#modules/messaging/actions/delete_chat_photo'
import { markConversationRead } from '#modules/messaging/actions/mark_read'
import { markShopConversationUnread } from '#modules/messaging/actions/mark_shop_unread'
import { setConversationBlock } from '#modules/messaging/actions/set_conversation_block'
import { setConversationEmails } from '#modules/messaging/actions/set_conversation_emails'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import { deleteLockedConversations } from '#modules/messaging/internal/delete_conversations'
import { deleteIdleVisitors, lockIdleVisitors } from '#modules/messaging/internal/idle_visitors'
import { checkMessageWaiting } from '#modules/messaging/jobs/message_waiting'
import {
  PHOTO_FILES_GROUP,
  PURGE_LIMITS,
  purgeExpiredChats,
  type PurgeResult,
} from '#modules/messaging/jobs/purge_expired'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import {
  DEAD_LETTER_RULES,
  JOB_QUEUES,
  type JobEnvelope,
  type JobPayloads,
} from '#modules/platform/jobs'
import { withTx } from '#modules/platform/tx'
import { JOB_HANDLERS, JOB_SCHEDULES } from '#start/jobs'
import { blocksOf, OPEN_CHAT } from '#tests/support/chat_blocks'
import {
  ageChat,
  guestWrites,
  replyEventsOf,
  shopEventsOf,
  shopWrites,
  takeCheck,
  type ChatEvent,
  type Side,
} from '#tests/support/chat_emails'
import { chatVisitor, forgetChatGuests, guestChat } from '#tests/support/chat_guests'
import { chatPhoto, type PhotoOptions } from '#tests/support/chat_photo_sends'
import { photoMessage, snapshot } from '#tests/support/chat_photo_views'
import { setSetting } from '#tests/support/checkout'
import { problemOf, settled } from '#tests/support/concurrency'
import { captureEmails } from '#tests/support/email'
import { forgetKeys } from '#tests/support/identity'
import { queued, useJobBoss } from '#tests/support/jobs'
import { activeShop, listed } from '#tests/support/listings'
import { captureLogs } from '#tests/support/logs'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import {
  emailCodeValues,
  guestConversationValues,
  insertConversation,
  insertUser,
  messageValues,
  type Row,
} from '#tests/support/schema_rows'
import { failReads } from '#tests/support/settings'
import { setShopStatus } from '#tests/support/shops'

/*
 * T-OPS-031: `messaging.purge_expired`, the nightly deletion of old chats (docs/04a §14.4 "The
 * deletion of old chats", §14.6 to §14.8; 03 §9; 11 §10.19; 01 AC-FR-SHOP-015-8; 00 A-71, A-78;
 * chat part C6), called as the worker calls it, on real rows and a fake object store.
 *
 * - which chats go: the last message alone decides, by the age of the setting; a hold keeps one, and
 *   a read mark, a mark as unread, a block, a stop of the emails and an unsent photo do not;
 * - what goes with one, and that no other row changes (whole rows are compared);
 * - the photos and their files, also with a store that fails;
 * - the bounds of a run, with small numbers and a clock of the test;
 * - the codes, the openings and the browsers of guests, each just inside and just past its time;
 * - what stays, the one log line, the jobs that arrive after their chat is gone, and how the queue
 *   is registered.
 *
 * The races are tests/concurrency/messaging/purge_expired.spec.ts. A functional test's `now()` is
 * the instant its transaction began, for the test and the job alike, so a time that is exactly at
 * a limit can be tested, and a time is always written relative to it.
 */

const PAST = '12 months 1 minute'
const INSIDE = '12 months -1 minutes'

const NOTHING: PurgeResult = {
  conversations: 0,
  photos: 0,
  codes: 0,
  openings: 0,
  browsers: 0,
  more: false,
}

type Chat = { id: string; shopId: string }
type Dispatch = JobPayloads['notifications.dispatch'] & JobEnvelope
type Send = JobPayloads['notifications.send_email'] & JobEnvelope

const ago = (interval: string) => db.raw('now() - ?::interval', [interval])
const ahead = (interval: string) => db.raw('now() + ?::interval', [interval])

// A conversation's times when its last message, the customer's, was written `interval` ago.
const lastMessage = (interval: string): Row => {
  const at = ago(interval)
  return { last_message_at: at, last_customer_message_at: at }
}

// A guest's chat with its message, by a browser of its own unless `values` names one.
const guestsChat = (shopId: string, interval: string, values: Row = {}) =>
  guestChat(shopId, { ...lastMessage(interval), ...values })

// An account's chat with its message.
async function accountsChat(shopId: string, interval: string, values: Row = {}) {
  const chat = await insertConversation(shopId, { ...lastMessage(interval), ...values })
  const [message] = await db
    .table('conversation_messages')
    .insert(messageValues(chat))
    .returning('id')
  return { ...chat, messageId: message.id as string }
}

// One photo of `chat` with every object it can have in the store, sent when `options` name a message.
async function filedPhoto(storage: MemoryObjectStorage, chat: Chat, options: PhotoOptions = {}) {
  const id = await chatPhoto(chat, 'customer', options)
  for (const key of chatPhotoKeys(chat.shopId, id)) {
    storage.upload('private', key, 2048, 'image/webp')
  }
  return id
}

const filesOf = (storage: MemoryObjectStorage, chat: Chat, photoId: string) =>
  chatPhotoKeys(chat.shopId, photoId).filter((key) => storage.has('private', key)).length

async function exists(chat: Chat) {
  const row = await db.from('conversations').where('id', chat.id).select('id').first()
  return row !== null
}

const countOf = async (table: string, where: Row) => {
  const rows = await db.from(table).where(where)
  return rows.length
}

async function photoRow(id: string) {
  const result = await db.rawQuery(
    `SELECT status, delete_after <= now() - make_interval(hours => ?::int) AS released
       FROM media_assets WHERE id = ?`,
    [CLEANUP_MARGIN_HOURS, id]
  )
  return result.rows[0] as { status: string; released: boolean | null }
}

async function openingOf(visitorId: string, chat: Chat, expiresAt: ReturnType<typeof ago>) {
  await db.table('chat_visitor_openings').insert({
    visitor_id: visitorId,
    conversation_id: chat.id,
    expires_at: expiresAt,
  })
}

const accountStarts = (userId: string, shopSlug: string) =>
  startConversation({
    customer: { kind: 'user', userId },
    guest: null,
    guestOrderNumbers: [],
    origin: null,
    shopSlug,
    entryPoint: 'cart',
    item: null,
    clientMessageId: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
  })

type World = { storage: MemoryObjectStorage }

function useWorld(group: Group): World {
  const world = {} as World
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    const made = fakeObjectStorage()
    world.storage = made.fake
    return () => made.restore()
  })
  group.each.teardown(forgetChatGuests)
  return world
}

test.group('T-OPS-031 which chats go', (group) => {
  const world = useWorld(group)

  test('T-OPS-031 a chat goes a minute after 12 months without a message, an account’s and a guest’s, with its messages, card, photos and openings, and no other row changes', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const otherShop = await activeShop()
    const product = await listed(shop, { title: 'Dhaka topi' })
    const buyer = await UserFactory.create()
    const starter = await chatVisitor()
    const reader = await chatVisitor()

    // What stays: a chat a minute younger, one exactly 12 months old, and a new one of another shop.
    const younger = await accountsChat(shop.id, INSIDE, { customer_user_id: buyer.id })
    const exactly = await guestsChat(shop.id, '12 months', { started_visitor_id: starter.id })
    const elsewhere = await guestsChat(otherShop.id, '1 day', { started_visitor_id: starter.id })
    await openingOf(reader.id, elsewhere, ahead('1 day'))
    const kept = await filedPhoto(world.storage, elsewhere, {
      message: { id: await photoMessage(elsewhere, 'shop'), position: 1 },
    })
    const before = await snapshot()

    const accounts = await accountsChat(shop.id, PAST, { customer_user_id: buyer.id })
    const guests = await guestsChat(shop.id, PAST, { started_visitor_id: starter.id })
    await db.table('conversation_messages').insert(
      messageValues(accounts, {
        kind: 'item',
        body: null,
        client_message_id: null,
        product_id: product.productId,
      })
    )
    const sent = await filedPhoto(world.storage, guests, {
      message: { id: await photoMessage(guests, 'customer'), position: 1 },
    })
    await openingOf(reader.id, guests, ahead('1 day'))

    const result = await purgeExpiredChats('req-purge')
    assert.deepEqual(result, { ...NOTHING, conversations: 2, photos: 1 })

    for (const chat of [accounts, guests]) {
      assert.isFalse(await exists(chat))
      assert.equal(await countOf('conversation_messages', { conversation_id: chat.id }), 0)
      assert.equal(await countOf('conversation_photos', { conversation_id: chat.id }), 0)
      assert.equal(await countOf('chat_visitor_openings', { conversation_id: chat.id }), 0)
    }
    for (const chat of [younger, exactly, elsewhere]) assert.isTrue(await exists(chat))

    // Every row that was there before is there still, whole; the sent photo leaves its tombstone.
    const after = await snapshot()
    after.media_assets = after.media_assets.filter((row) => !row.includes(sent))
    assert.deepEqual(after, before)
    assert.deepEqual(await photoRow(sent), { status: 'deleted', released: true })
    assert.equal(filesOf(world.storage, elsewhere, kept), 3)
  })

  test('T-OPS-031 a held chat stays however old, and goes with the next run after the hold is lifted', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const held = await guestsChat(shop.id, '40 months', { held_at: db.raw('now()') })
    const photo = await filedPhoto(world.storage, held)
    const before = await snapshot()

    assert.deepEqual(await purgeExpiredChats(null), NOTHING)
    assert.deepEqual(await snapshot(), before)
    assert.equal(filesOf(world.storage, held, photo), 3)

    await db.from('conversations').where('id', held.id).update({ held_at: null })
    assert.deepEqual(await purgeExpiredChats(null), { ...NOTHING, conversations: 1, photos: 1 })
    assert.isFalse(await exists(held))
  })

  type Old = Awaited<ReturnType<typeof accountsChat>>
  const buyerOf = (chat: Old) => ({ kind: 'user', userId: chat.customerUserId }) as const
  const NO_ACTIVITY: { label: string; act: (chat: Old) => Promise<unknown> }[] = [
    {
      label: 'the customer’s read',
      act: (chat) =>
        markConversationRead({
          scope: { customer: buyerOf(chat) },
          conversationId: chat.id,
          lastMessageId: chat.messageId,
        }),
    },
    {
      label: 'the shop’s read',
      act: (chat) =>
        markConversationRead({
          scope: { shopId: chat.shopId },
          conversationId: chat.id,
          lastMessageId: chat.messageId,
        }),
    },
    {
      label: 'a mark as unread',
      act: (chat) => markShopConversationUnread({ shopId: chat.shopId, conversationId: chat.id }),
    },
    {
      label: 'the shop’s block',
      act: (chat) =>
        setConversationBlock({
          scope: { shopId: chat.shopId },
          conversationId: chat.id,
          blocked: true,
        }),
    },
    {
      label: 'the customer’s block',
      act: (chat) =>
        setConversationBlock({
          scope: { customer: buyerOf(chat) },
          conversationId: chat.id,
          blocked: true,
        }),
    },
    {
      label: 'a stop of the emails',
      act: (chat) =>
        setConversationEmails({ customer: buyerOf(chat), conversationId: chat.id, stopped: true }),
    },
    { label: 'a photo that was not sent', act: (chat) => chatPhoto(chat, 'customer') },
    { label: 'a suspended shop', act: (chat) => setShopStatus(chat.shopId, 'suspended') },
    { label: 'chat switched off', act: () => setSetting('chat_enabled', false) },
  ]

  test('T-OPS-031 {label} keeps no old chat')
    .with(NO_ACTIVITY)
    .run(async ({ assert }, { act }) => {
      await setSetting('chat_enabled', true)
      const shop = await activeShop()
      const chat = await accountsChat(shop.id, PAST)
      await act(chat)
      const result = await purgeExpiredChats(null)
      assert.equal(result.conversations, 1)
      assert.isFalse(await exists(chat))
    })

  test('T-OPS-031 a block goes with its chat, and the customer can start a new one with that shop', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const buyer = await UserFactory.create()
    const old = await accountsChat(shop.id, PAST, { customer_user_id: buyer.id })
    await setConversationBlock({
      scope: { shopId: shop.id },
      conversationId: old.id,
      blocked: true,
    })
    const blocked = await blocksOf(old.id)
    assert.isTrue(blocked.follows)
    try {
      const refused = await settled(accountStarts(buyer.id, shop.slug))
      assert.equal(problemOf(refused), 'CHAT_BLOCKED')
      assert.equal(await countOf('conversations', { customer_user_id: buyer.id }), 1)

      await purgeExpiredChats(null)
      const started = await accountStarts(buyer.id, shop.slug)
      assert.isTrue(started.created)
      assert.notEqual(started.conversationId, old.id)
      assert.deepEqual(await blocksOf(started.conversationId), OPEN_CHAT)
    } finally {
      await forgetKeys('chat_start_user', buyer.id)
    }
  })

  test(
    'T-OPS-031 with chat_retention_months {setting}, a chat of {months} months less a minute stays and one a minute older goes'
  )
    .with([
      { setting: 6, months: 6 },
      { setting: 60, months: 60 },
    ])
    .run(async ({ assert }, { setting, months }) => {
      await setSetting('chat_retention_months', setting)
      const shop = await activeShop()
      const stays = await guestsChat(shop.id, `${months} months -1 minutes`)
      const goes = await guestsChat(shop.id, `${months} months 1 minute`)
      assert.deepEqual(await purgeExpiredChats(null), { ...NOTHING, conversations: 1 })
      assert.isTrue(await exists(stays))
      assert.isFalse(await exists(goes))
    })

  test('T-OPS-031 without the setting no chat goes, however old, and the guests’ leftovers still do', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const old = await guestsChat(shop.id, '61 months')
    await chatVisitor({ last_seen_at: ago('13 months') })
    await db.from('platform_settings').where('key', 'chat_retention_months').delete()
    let result: PurgeResult | undefined
    const lines = await captureLogs(async () => {
      result = await purgeExpiredChats(null)
    })
    assert.deepEqual(result, { ...NOTHING, browsers: 1 })
    assert.isTrue(await exists(old))
    assert.deepEqual(
      lines.filter((line) => line.level === 'warn').map((line) => line.fields),
      [
        {
          event: 'platform.setting_malformed',
          key: 'chat_retention_months',
          problem: 'missing',
        },
      ]
    )
  })

  test('T-OPS-031 a setting that cannot be read ends the run before anything is deleted', async ({
    assert,
  }) => {
    const shop = await activeShop()
    await guestsChat(shop.id, PAST)
    const browser = await chatVisitor({ last_seen_at: ago('13 months') })
    await db
      .table('chat_email_codes')
      .insert(emailCodeValues(browser.id, { expires_at: ago('2 days') }))
    const before = await snapshot()

    const broken = failReads()
    const lines = await captureLogs(async () => {
      try {
        await assert.rejects(() => purgeExpiredChats(null), /could not connect/)
      } finally {
        broken.restore()
      }
    })
    assert.equal(broken.state.reads, 1, 'the setting is the first thing it asks for')
    assert.deepEqual(await snapshot(), before)
    assert.lengthOf(
      lines.filter((line) => line.message === 'messaging.purge_expired'),
      0
    )
  })
})

test.group('T-OPS-031 the photos of the chats that go', (group) => {
  const world = useWorld(group)

  test('T-OPS-031 a sent photo of each side, an unsent one and one in the worker’s hands are released and their files deleted, and a photo of a chat that stays is untouched', async ({
    assert,
  }) => {
    const { storage } = world
    const shop = await activeShop()
    const old = await guestsChat(shop.id, PAST)
    const stays = await guestsChat(shop.id, INSIDE)
    const held = async (chat: Chat, side: Side) => ({
      message: { id: await photoMessage(chat, side), position: 1 },
      side,
    })
    const photos = [
      await filedPhoto(storage, old, await held(old, 'customer')),
      await filedPhoto(storage, old, await held(old, 'shop')),
      await filedPhoto(storage, old),
      await filedPhoto(storage, old, { status: 'processing' }),
    ]
    // One that is deleted already is not released again, and is not counted.
    const gone = await chatPhoto(old, 'customer', { status: 'deleted' })
    const goneBefore = await db.from('media_assets').where('id', gone).firstOrFail()
    const kept = [
      await filedPhoto(storage, stays, await held(stays, 'customer')),
      await filedPhoto(storage, stays),
    ]
    const keptBefore = await db.from('media_assets').whereIn('id', kept).orderBy('id')

    const result = await purgeExpiredChats('req-photos')
    assert.deepEqual(result, { ...NOTHING, conversations: 1, photos: photos.length })

    for (const id of photos) {
      assert.deepEqual(await photoRow(id), { status: 'deleted', released: true })
      assert.equal(filesOf(storage, old, id), 0)
    }
    assert.deepEqual(await db.from('media_assets').where('id', gone).firstOrFail(), goneBefore)
    assert.deepEqual(await db.from('media_assets').whereIn('id', kept).orderBy('id'), keptBefore)
    for (const id of kept) assert.equal(filesOf(storage, stays, id), 3)
    assert.isNotEmpty(storage.contexts)
    assert.isTrue(storage.contexts.every((context) => context.requestId === 'req-photos'))
  })

  test('T-OPS-031 with a store that fails the chats go all the same, no file is asked for after the first group of photos, and the nightly clean-up takes the files', async ({
    assert,
  }) => {
    const { storage } = world
    const shop = await activeShop()
    const first = await guestsChat(shop.id, '14 months')
    const second = await guestsChat(shop.id, '13 months')
    const photos: { chat: Chat; id: string }[] = []
    for (let made = 0; made < PHOTO_FILES_GROUP + 2; made++) {
      photos.push({ chat: first, id: await filedPhoto(storage, first) })
    }
    photos.push({ chat: second, id: await filedPhoto(storage, second) })
    // One failure for each photo of the first group: a call after them would succeed, and show.
    storage.failNext(new ProviderUnavailableError('s3', 'delete'), PHOTO_FILES_GROUP)

    const results: PurgeResult[] = []
    const lines = await captureLogs(async () => {
      results.push(await purgeExpiredChats(null, { conversationsPerBatch: 1 }))
    })
    assert.deepEqual(results, [{ ...NOTHING, conversations: 2, photos: photos.length }])
    assert.isFalse(await exists(first))
    assert.isFalse(await exists(second))
    assert.lengthOf(storage.contexts, PHOTO_FILES_GROUP, 'the store was asked for one group only')
    assert.lengthOf(storage.deleted, 0)
    for (const { id } of photos) {
      assert.deepEqual(await photoRow(id), { status: 'ready', released: true })
    }

    // The failure is one line with the class of the error and nothing more about it.
    const warnings = lines.filter((line) => line.fields.event === 'chat.photo_objects_not_deleted')
    assert.lengthOf(warnings, 1)
    assert.equal(warnings[0].level, 'warn')
    assert.deepEqual(warnings[0].fields, {
      event: 'chat.photo_objects_not_deleted',
      error_class: 'ProviderUnavailableError',
      sql_state: null,
    })

    assert.deepEqual(await cleanupAbandoned(null), { deleted: photos.length })
    for (const { chat, id } of photos) {
      assert.deepEqual(await photoRow(id), { status: 'deleted', released: true })
      assert.equal(filesOf(storage, chat, id), 0)
    }
  })

  test('T-OPS-031 one photo that fails does not keep the files of the others in its group', async ({
    assert,
  }) => {
    const { storage } = world
    const shop = await activeShop()
    const chat = await guestsChat(shop.id, PAST)
    const photos = [await filedPhoto(storage, chat), await filedPhoto(storage, chat)]
    storage.failNext(new ProviderUnavailableError('s3', 'delete'))

    assert.deepEqual(await purgeExpiredChats(null), { ...NOTHING, conversations: 1, photos: 2 })
    const left = photos.filter((id) => filesOf(storage, chat, id) > 0)
    assert.lengthOf(left, 1)
    assert.deepEqual(await cleanupAbandoned(null), { deleted: 1 })
  })

  test('T-OPS-031 the step alone deletes the chats it is given, of several shops, and answers their photos', async ({
    assert,
  }) => {
    const { storage } = world
    const shops = [await activeShop(), await activeShop()]
    const chats = [await guestsChat(shops[0].id, '1 day'), await guestsChat(shops[1].id, '1 day')]
    const other = await guestsChat(shops[0].id, '1 day')
    const photos = [await filedPhoto(storage, chats[0]), await filedPhoto(storage, chats[1])]
    const stays = await filedPhoto(storage, other)

    const { photoIds } = await withTx((trx) => deleteLockedConversations(trx, chats))
    assert.sameMembers(photoIds, photos)
    for (const chat of chats) assert.isFalse(await exists(chat))
    assert.isTrue(await exists(other))
    for (const id of photos) {
      assert.deepEqual(await photoRow(id), { status: 'ready', released: true })
    }
    const left = await photoRow(stays)
    assert.isFalse(left.released)
    assert.lengthOf(storage.deleted, 0, 'the files are the caller’s to delete')

    assert.deepEqual(await withTx((trx) => deleteLockedConversations(trx, [])), { photoIds: [] })
  })
})

test.group('T-OPS-031 the bounds of a run', (group) => {
  const world = useWorld(group)

  test('T-OPS-031 a run with nothing to do deletes nothing and has no more', async ({ assert }) => {
    const shop = await activeShop()
    await guestsChat(shop.id, '1 day')
    const before = await snapshot()
    assert.deepEqual(await purgeExpiredChats(null), NOTHING)
    assert.deepEqual(await snapshot(), before)
  })

  test('T-OPS-031 batches go on until one finds fewer chats than its size, and a run stops at its number, oldest first', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const chats: Chat[] = []
    // The oldest is made last, so that the order of the IDs is not the order of the ages.
    for (const months of [13, 14, 15, 16, 17]) {
      chats.unshift(await guestsChat(shop.id, `${months} months`))
    }
    const left = async () => {
      const there: boolean[] = []
      for (const chat of chats) there.push(await exists(chat))
      return there
    }

    const limits = { conversationsPerBatch: 2, conversationsPerRun: 3 }
    assert.deepEqual(await purgeExpiredChats(null, limits), {
      ...NOTHING,
      conversations: 3,
      more: true,
    })
    assert.deepEqual(await left(), [false, false, false, true, true])

    // 2 and then none: the empty batch ends the run before its number does.
    assert.deepEqual(await purgeExpiredChats(null, limits), { ...NOTHING, conversations: 2 })
    assert.deepEqual(await left(), [false, false, false, false, false])
  })

  test('T-OPS-031 the time of a run stops it between batches, the guests’ leftovers and the files included, and the next run takes the rest', async ({
    assert,
  }) => {
    const { storage } = world
    const shop = await activeShop()
    const first = await guestsChat(shop.id, '14 months')
    const second = await guestsChat(shop.id, '13 months')
    const photo = await filedPhoto(storage, first)
    const browser = await chatVisitor({ last_seen_at: ago('13 months') })
    await db
      .table('chat_email_codes')
      .insert(emailCodeValues(browser.id, { expires_at: ago('2 days') }))

    // The clock is read at the start and before the first batch, and jumps at the third look.
    let looks = 0
    const clock = () => (++looks > 2 ? 1_000 + PURGE_LIMITS.runMs : 1_000)
    const limits = { conversationsPerBatch: 1 }
    const stopped = await purgeExpiredChats(null, limits, clock)
    assert.deepEqual(stopped, { ...NOTHING, conversations: 1, photos: 1, more: true })
    assert.lengthOf(storage.contexts, 0, 'no file is asked for')
    assert.isFalse(await exists(first))
    assert.isTrue(await exists(second))
    assert.equal(await countOf('chat_email_codes', { visitor_id: browser.id }), 1)
    assert.equal(await countOf('chat_visitors', { id: browser.id }), 1)

    assert.deepEqual(await purgeExpiredChats(null, limits), {
      ...NOTHING,
      conversations: 1,
      codes: 1,
      browsers: 1,
    })
    assert.equal(filesOf(storage, first, photo), 3, 'the files are the nightly clean-up’s now')
    assert.deepEqual(await cleanupAbandoned(null), { deleted: 1 })
  })

  test('T-OPS-031 a millisecond before its time a run goes on', async ({ assert }) => {
    const { storage } = world
    const shop = await activeShop()
    const first = await guestsChat(shop.id, '14 months')
    const photo = await filedPhoto(storage, first)
    await guestsChat(shop.id, '13 months')
    let looks = 0
    const clock = () => (++looks > 1 ? PURGE_LIMITS.runMs - 1 : 0)
    assert.deepEqual(await purgeExpiredChats(null, { conversationsPerBatch: 1 }, clock), {
      ...NOTHING,
      conversations: 2,
      photos: 1,
    })
    assert.equal(filesOf(storage, first, photo), 0)
  })

  test('T-OPS-031 files that use up the time keep no chat, code, opening or browser: they go last, and what is left is the nightly clean-up’s', async ({
    assert,
  }) => {
    const { storage } = world
    const shop = await activeShop()
    const chat = await guestsChat(shop.id, '14 months')
    const younger = await guestsChat(shop.id, '13 months')
    const stays = await guestsChat(shop.id, '1 day')
    const asked = await chatVisitor()
    await db
      .table('chat_email_codes')
      .insert(emailCodeValues(asked.id, { expires_at: ago('2 days') }))
    const read = await chatVisitor()
    await openingOf(read.id, stays, ago('1 minute'))
    await chatVisitor({ last_seen_at: ago('13 months') })
    const photos: string[] = []
    for (let made = 0; made < PHOTO_FILES_GROUP + 1; made++) {
      photos.push(await filedPhoto(storage, chat))
    }
    // The time is up as soon as the store has deleted something.
    const clock = () => (storage.deleted.length > 0 ? PURGE_LIMITS.runMs : 0)
    assert.deepEqual(await purgeExpiredChats(null, { conversationsPerBatch: 1 }, clock), {
      conversations: 2,
      photos: photos.length,
      codes: 1,
      openings: 1,
      browsers: 1,
      more: false,
    })
    assert.isFalse(await exists(younger))
    assert.lengthOf(
      photos.filter((id) => filesOf(storage, chat, id) > 0),
      1
    )
    assert.deepEqual(await cleanupAbandoned(null), { deleted: 1 })
  })

  test('T-OPS-031 the leftovers go in batches of their own', async ({ assert }) => {
    const shop = await activeShop()
    const chat = await guestsChat(shop.id, '1 day')
    for (let made = 0; made < 3; made++) {
      const asked = await chatVisitor()
      await db
        .table('chat_email_codes')
        .insert(emailCodeValues(asked.id, { expires_at: ago('2 days') }))
      const read = await chatVisitor()
      await openingOf(read.id, chat, ago('1 minute'))
      await chatVisitor({ last_seen_at: ago('31 days') })
    }
    assert.deepEqual(await purgeExpiredChats(null, { rowsPerBatch: 2 }), {
      ...NOTHING,
      codes: 3,
      openings: 3,
      browsers: 3,
    })
  })

  test('T-OPS-031 a job’s limits are the documented ones, and one below 1 or not whole is refused', async ({
    assert,
  }) => {
    assert.deepEqual(PURGE_LIMITS, {
      conversationsPerBatch: 100,
      conversationsPerRun: 5_000,
      rowsPerBatch: 1_000,
      runMs: 600_000,
    })
    assert.equal(PHOTO_FILES_GROUP, 10)

    const shop = await activeShop()
    const old = await guestsChat(shop.id, PAST)
    for (const name of Object.keys(PURGE_LIMITS)) {
      for (const wrong of [0, -1, 1.5, Number.NaN]) {
        await assert.rejects(() => purgeExpiredChats(null, { [name]: wrong }), InvariantViolation)
      }
    }
    assert.isTrue(await exists(old))
  })
})

test.group('T-OPS-031 the codes, openings and browsers of guests', (group) => {
  useWorld(group)

  const CODES = [
    { label: 'an unused code, a minute past a day after its end,', end: '1 day 1 minute', goes: 1 },
    {
      label: 'a used code, a minute past a day after its end,',
      end: '1 day 1 minute',
      used: true,
      goes: 1,
    },
    { label: 'an unused code, exactly a day after its end,', end: '1 day', goes: 0 },
    { label: 'a used code, a minute short of it,', end: '1 day -1 minutes', used: true, goes: 0 },
    { label: 'a code that still works', end: '-10 minutes', goes: 0 },
  ]
  test('T-OPS-031 {label} goes: {goes}')
    .with(CODES)
    .run(async ({ assert }, { end, used, goes }) => {
      const browser = await chatVisitor()
      await db.table('chat_email_codes').insert(
        emailCodeValues(browser.id, {
          expires_at: ago(end),
          consumed_at: used ? ago('2 days') : null,
        })
      )
      assert.deepEqual(await purgeExpiredChats(null), { ...NOTHING, codes: goes })
      assert.equal(await countOf('chat_email_codes', { visitor_id: browser.id }), 1 - goes)
    })

  test('T-OPS-031 an ended opening goes, one that is open stays, and that of the browser which holds the chat stays, so a shop’s block still follows that browser', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const holder = await chatVisitor()
    const others = [await chatVisitor(), await chatVisitor(), await chatVisitor()]
    const chat = await guestsChat(shop.id, '40 days', { started_visitor_id: holder.id })
    await openingOf(holder.id, chat, ago('30 days'))
    await openingOf(others[0].id, chat, ago('30 days'))
    await openingOf(others[1].id, chat, ago('0 seconds'))
    await openingOf(others[2].id, chat, ahead('1 minute'))
    // The same browser holds this chat and not another that it once opened.
    const another = await guestsChat(shop.id, '40 days')
    await openingOf(holder.id, another, ago('30 days'))

    assert.deepEqual(await purgeExpiredChats(null), { ...NOTHING, openings: 3 })
    const left = await db.from('chat_visitor_openings').select('visitor_id', 'conversation_id')
    assert.sameDeepMembers(
      left.map((row) => [row.visitor_id, row.conversation_id]),
      [
        [holder.id, chat.id],
        [others[2].id, chat.id],
      ]
    )

    await setConversationBlock({
      scope: { shopId: shop.id },
      conversationId: chat.id,
      blocked: true,
    })
    const blocks = await blocksOf(chat.id)
    assert.isTrue(blocks.follows)
  })

  type Idle = {
    label: string
    seen: string
    verified?: true
    // The end of an opening of another guest's chat, or of a code, from now; negative is past.
    opening?: string
    code?: string
    used?: true
    named?: 'by a new chat' | 'by a held chat' | 'by a chat that goes'
    goes: 0 | 1
  }
  const BROWSERS: Idle[] = [
    { label: 'nothing, 30 days and a minute', seen: '30 days 1 minute', goes: 1 },
    { label: 'nothing, exactly 30 days', seen: '30 days', goes: 0 },
    { label: 'nothing, a minute short of 30 days', seen: '30 days -1 minutes', goes: 0 },
    { label: 'a verified email, 31 days', seen: '31 days', verified: true, goes: 0 },
    {
      label: 'a verified email, a minute short of 12 months',
      seen: INSIDE,
      verified: true,
      goes: 0,
    },
    { label: 'a verified email, exactly 12 months', seen: '12 months', verified: true, goes: 0 },
    { label: 'a verified email, 12 months and a minute', seen: PAST, verified: true, goes: 1 },
    { label: 'an open opening, 31 days', seen: '31 days', opening: '1 minute', goes: 0 },
    { label: 'an ended opening, 31 days', seen: '31 days', opening: '-1 minutes', goes: 1 },
    { label: 'an open opening, 12 months and a minute', seen: PAST, opening: '1 minute', goes: 1 },
    { label: 'a code that works, 31 days', seen: '31 days', code: '1 minute', goes: 0 },
    { label: 'a code that has ended, 31 days', seen: '31 days', code: '-1 minutes', goes: 1 },
    { label: 'a used code, 31 days', seen: '31 days', code: '1 minute', used: true, goes: 1 },
    { label: 'a code that works, 12 months and a minute', seen: PAST, code: '1 minute', goes: 1 },
    { label: 'a new chat, 13 months', seen: '13 months', named: 'by a new chat', goes: 0 },
    { label: 'a held chat, 13 months', seen: '13 months', named: 'by a held chat', goes: 0 },
    { label: 'a chat that goes, 31 days', seen: '31 days', named: 'by a chat that goes', goes: 1 },
  ]
  test('T-OPS-031 a browser with {label} after its last write goes: {goes}')
    .with(BROWSERS)
    .run(async ({ assert }, { seen, verified, opening, code, used, named, goes }) => {
      const shop = await activeShop()
      const browser = await chatVisitor({
        last_seen_at: ago(seen),
        ...(verified
          ? { verified_email: `idle-${randomUUID()}@example.com`, verified_at: ago(seen) }
          : {}),
      })
      if (opening) {
        await openingOf(browser.id, await guestsChat(shop.id, '1 day'), ahead(opening))
      }
      if (code) {
        await db.table('chat_email_codes').insert(
          emailCodeValues(browser.id, {
            expires_at: ahead(code),
            consumed_at: used ? ago('1 minute') : null,
          })
        )
      }
      const names = { started_visitor_id: browser.id }
      if (named === 'by a new chat') await guestsChat(shop.id, '1 day', names)
      if (named === 'by a held chat') {
        await guestsChat(shop.id, PAST, { ...names, held_at: ago('1 day') })
      }
      if (named === 'by a chat that goes') await guestsChat(shop.id, PAST, names)

      const result = await purgeExpiredChats(null)
      assert.equal(result.browsers, goes)
      assert.equal(await countOf('chat_visitors', { id: browser.id }), 1 - goes)
      if (goes === 1) {
        // What the row held goes with it.
        assert.equal(await countOf('chat_visitor_openings', { visitor_id: browser.id }), 0)
        assert.equal(await countOf('chat_email_codes', { visitor_id: browser.id }), 0)
      }
    })

  test('T-OPS-031 a browser that a conversation names after it was locked is not deleted, and the others are', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const started = await chatVisitor({ last_seen_at: ago('31 days') })
    const idle = await chatVisitor({ last_seen_at: ago('31 days') })
    // The two steps of one batch, with a start's conversation between them.
    const deleted = await withTx(async (trx) => {
      const locked = await lockIdleVisitors(trx, 10)
      assert.sameMembers(locked, [started.id, idle.id])
      await trx
        .table('conversations')
        .insert(guestConversationValues(shop.id, { started_visitor_id: started.id }))
      return deleteIdleVisitors(trx, locked)
    })
    assert.equal(deleted, 1)
    assert.equal(await countOf('chat_visitors', { id: started.id }), 1)
    assert.equal(await countOf('conversations', { started_visitor_id: started.id }), 1)
    assert.equal(await countOf('chat_visitors', { id: idle.id }), 0)
  })

  test('T-OPS-031 the second step deletes no browser but those it is given', async ({ assert }) => {
    const given = await chatVisitor({ last_seen_at: ago('31 days') })
    const idle = await chatVisitor({ last_seen_at: ago('31 days') })
    assert.equal(await withTx((trx) => deleteIdleVisitors(trx, [given.id])), 1)
    assert.equal(await withTx((trx) => deleteIdleVisitors(trx, [])), 0)
    assert.equal(await countOf('chat_visitors', { id: idle.id }), 1)
  })
})

test.group('T-OPS-031 what stays, and what is said', (group) => {
  const world = useWorld(group)

  test('T-OPS-031 the shop’s row of its emails and the audit rows stay, and the run writes no audit row', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const chat = await guestsChat(shop.id, PAST)
    await db.table('shop_chat_emails').insert({ shop_id: shop.id, stopped_at: ago('13 months') })
    const photo = await filedPhoto(world.storage, chat, {
      message: { id: await photoMessage(chat, 'customer'), position: 1 },
    })
    const found = await findSentChatPhoto(photo)
    assert.isNotNull(found)
    await removeChatPhoto(found!, randomUUID())
    const emails = await db.from('shop_chat_emails').where('shop_id', shop.id).firstOrFail()
    const { audit_logs: audits } = await snapshot()
    assert.equal(await countOf('audit_logs', { action: 'chat.photo_delete', subject_id: photo }), 1)

    assert.deepEqual(await purgeExpiredChats(null), { ...NOTHING, conversations: 1 })
    assert.deepEqual(
      await db.from('shop_chat_emails').where('shop_id', shop.id).firstOrFail(),
      emails
    )
    const after = await snapshot()
    assert.deepEqual(after.audit_logs, audits)
  })

  test('T-OPS-031 a run writes one line, with its counts and no ID, address or key', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const chat = await guestsChat(shop.id, PAST)
    const photo = await filedPhoto(world.storage, chat)
    const browser = await chatVisitor({ last_seen_at: ago('13 months') })

    const written = await captureLogs(async () => {
      await purgeExpiredChats('req-line')
    })
    // The database client's own `trace` lines are below the level that is written (config/logger.ts).
    const lines = written.filter((line) => line.level !== 'trace')
    assert.lengthOf(lines, 1)
    assert.equal(lines[0].level, 'info')
    assert.equal(lines[0].message, 'messaging.purge_expired')
    assert.deepEqual(lines[0].fields, { ...NOTHING, conversations: 1, photos: 1, browsers: 1 })
    const text = JSON.stringify(lines)
    for (const secret of [chat.id, photo, browser.id, shop.id, chat.guestEmail]) {
      assert.notInclude(text, secret)
    }
  })

  test('T-OPS-031 the job is registered daily at 02:15, retried 3 times, expires after 900 s, its dead letters discarded', ({
    assert,
  }) => {
    assert.deepInclude(JOB_SCHEDULES, {
      queue: 'messaging.purge_expired',
      cron: '15 2 * * *',
      data: {},
    })
    assert.isFunction(JOB_HANDLERS['messaging.purge_expired'])
    assert.equal(JOB_QUEUES['messaging.purge_expired'].retryLimit, 3)
    assert.isTrue(JOB_QUEUES['messaging.purge_expired'].retryBackoff)
    assert.equal(JOB_QUEUES['messaging.purge_expired'].expireInSeconds, 900)
    assert.equal(DEAD_LETTER_RULES['messaging.purge_expired'], 'discard')
    assert.isBelow(PURGE_LIMITS.runMs / 1000, JOB_QUEUES['messaging.purge_expired'].expireInSeconds)
  })
})

test.group('T-OPS-031 the jobs that arrive after their chat is gone', (group) => {
  useWorld(group)
  let emails: ReturnType<typeof captureEmails>
  group.each.setup(async () => {
    await setSetting('chat_enabled', true)
    emails = captureEmails()
    return () => emails.restore()
  })

  type Asked = { chat: Chat; visitorId: string }

  // A guest asked, through the action, so the check for the shop is queued.
  async function asked(): Promise<Asked> {
    const shop = await activeShop()
    const browser = await chatVisitor()
    const chat = await guestChat(shop.id, { started_visitor_id: browser.id })
    await guestWrites(browser.id, chat.id)
    return { chat, visitorId: browser.id }
  }

  // The same, and the shop answered.
  async function answered(): Promise<Asked> {
    const scene = await asked()
    await shopWrites(scene.chat.shopId, await insertUser(), scene.chat.id)
    return scene
  }

  // The email of `side`, claimed by the check as a worker runs it; its event.
  async function claimed(assert: Assert, { chat }: Asked, side: Side): Promise<ChatEvent> {
    await ageChat(chat.id, 11)
    await takeCheck(chat.id, side)
    assert.equal(await checkMessageWaiting(chat.id, side, null), 'emailed')
    const events =
      side === 'customer' ? await replyEventsOf(chat.id) : await shopEventsOf(chat.shopId)
    assert.lengthOf(events, 1)
    return events[0]
  }

  // The rows and send jobs of an event that was dispatched before its chat went.
  async function dispatched(event: ChatEvent) {
    const outcome = await dispatchNotification(event as Dispatch)
    if (outcome.kind !== 'queued') throw new Error(`the dispatch gave ${outcome.kind}`)
    const jobs = await queued<Send>('notifications.send_email')
    const sends = jobs.map((job) => job.data)
    return sends.filter((send) => outcome.deliveryIds.includes(send.delivery_id))
  }

  // The messages become 13 months old and the run deletes the chat; the claims keep their time.
  async function goes(assert: Assert, chat: Chat) {
    await db.rawQuery(
      `UPDATE conversations
          SET last_message_at = last_message_at - interval '13 months',
              last_customer_message_at = last_customer_message_at - interval '13 months',
              last_shop_message_at = last_shop_message_at - interval '13 months'
        WHERE id = ?`,
      [chat.id]
    )
    assert.deepEqual(await purgeExpiredChats(null), { ...NOTHING, conversations: 1 })
  }

  const deliveries = (event: ChatEvent) =>
    db.from('notification_deliveries').where('dedupe_key', 'like', `${event.event_id}:%`)

  test('T-OPS-031 a check of either side for a deleted chat ends as missing, and claims and sends nothing', async ({
    assert,
  }) => {
    const { chat } = await answered()
    await takeCheck(chat.id, 'customer')
    await takeCheck(chat.id, 'shop')
    await goes(assert, chat)
    for (const side of ['customer', 'shop'] as const) {
      assert.equal(await checkMessageWaiting(chat.id, side, null), 'missing')
    }
    assert.lengthOf(await replyEventsOf(chat.id), 0)
    assert.lengthOf(await shopEventsOf(chat.shopId), 0)
    assert.lengthOf(emails.fake.sent, 0)
  })

  test(
    'T-OPS-031 the event of an email to {side} whose chat is deleted gives no delivery row and no send'
  )
    .with([
      { side: 'customer' as const, reason: 'chat_missing' as const },
      { side: 'shop' as const, reason: 'not_waiting' as const },
    ])
    .run(async ({ assert }, { side, reason }) => {
      const scene = side === 'customer' ? await answered() : await asked()
      const event = await claimed(assert, scene, side)
      await goes(assert, scene.chat)

      assert.deepEqual(await dispatchNotification(event as Dispatch), { kind: 'dropped', reason })
      assert.lengthOf(await deliveries(event), 0)
      assert.lengthOf(await queued('notifications.send_email'), 0)
      assert.lengthOf(emails.fake.sent, 0)
    })

  test(
    'T-OPS-031 an email to {side} that was queued before its chat was deleted fails its row, which stays, and is not sent'
  )
    .with([
      { side: 'customer' as const, reason: 'recipient_unreachable' as const },
      { side: 'shop' as const, reason: 'superseded' as const },
    ])
    .run(async ({ assert }, { side, reason }) => {
      const scene = side === 'customer' ? await answered() : await asked()
      const event = await claimed(assert, scene, side)
      const sends = await dispatched(event)
      assert.isNotEmpty(sends)
      const rows = await deliveries(event).orderBy('id')
      await goes(assert, scene.chat)
      assert.deepEqual(await deliveries(event).orderBy('id'), rows, 'the run leaves the rows')

      for (const send of sends) {
        assert.deepEqual(await sendEmail(send), { kind: 'failed', reason })
      }
      const after = await deliveries(event).orderBy('id')
      assert.lengthOf(after, sends.length)
      for (const row of after) {
        assert.equal(row.status, 'failed')
        assert.equal(row.last_error, reason)
      }
      assert.lengthOf(emails.fake.sent, 0)
    })
})
