import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hmacKeys } from '#config/crypto'
import { UserFactory } from '#database/factories/user_factory'
import { chatPhotoKeys } from '#modules/media/domain/media_keys'
import { adoptGuestConversations } from '#modules/messaging/actions/adopt_guest_conversations'
import { createChatPhoto } from '#modules/messaging/actions/create_chat_photo'
import { forgetChatVisitor } from '#modules/messaging/actions/forget_chat_visitor'
import { markConversationRead } from '#modules/messaging/actions/mark_read'
import { markShopConversationUnread } from '#modules/messaging/actions/mark_shop_unread'
import { openChatLink, type ChatLinkCaller } from '#modules/messaging/actions/open_chat_link'
import { requestChatCode, type CodeBrowser } from '#modules/messaging/actions/request_chat_code'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { sendShopMessage } from '#modules/messaging/actions/send_shop_message'
import { setChatEmails } from '#modules/messaging/actions/set_chat_emails'
import { setConversationBlock } from '#modules/messaging/actions/set_conversation_block'
import { setConversationEmails } from '#modules/messaging/actions/set_conversation_emails'
import {
  startConversation,
  type StartCustomer,
} from '#modules/messaging/actions/start_conversation'
import { signStopLink } from '#modules/messaging/domain/chat_link'
import { deleteLockedConversations } from '#modules/messaging/internal/delete_conversations'
import { deleteIdleVisitors, lockIdleVisitors } from '#modules/messaging/internal/idle_visitors'
import { purgeExpiredChats, type PurgeResult } from '#modules/messaging/jobs/purge_expired'
import {
  chatTokenHash,
  newChatToken,
  signChatLink,
  type ChatCustomer,
} from '#modules/messaging/queries'
import { JOB_SCHEMA } from '#modules/platform/jobs'
import { clientNetwork } from '#modules/platform/rate_limits'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import {
  chatVisitor,
  forgetChatCodes,
  forgetChatGuests,
  guestChat,
  type ChatVisitor,
} from '#tests/support/chat_guests'
import { chatPhoto } from '#tests/support/chat_photo_sends'
import {
  commitWhileWaiting,
  deadlocks,
  describe,
  problemOf,
  purgeOwnerShop,
  settled,
  waitForLockWaiter,
  type Outcome,
} from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { forgetKeys, randomIPv4 } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { captureLogs, type LogLine } from '#tests/support/logs'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import { emailCodeValues, type Row } from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-OPS-031, the races of the nightly deletion of old chats (docs/04a §14.4 "The deletion of old
 * chats", "A writer that meets the deletion", §14.6 "Deleting idle rows"; chat part C6), committed
 * for real on separate connections (docs/10 §3.3). Every call is the action or the job itself, a
 * request of its own, and every test deletes what it committed (`removeRound`).
 *
 * - a send that holds its chat when the job comes: the chat is skipped, and its new message keeps it;
 *   a send, and a hold, at the same moment as the job: whichever is first, nothing is half done;
 * - every write that waits for a chat being deleted answers 404 and leaves nothing: held still by a
 *   transaction that deletes the chat as the job does (`deleteLockedConversations`) and commits
 *   once the write waits. A start makes a new conversation, and a sign-in, like a guest's close,
 *   succeeds without the chat;
 * - two runs at once delete each chat once;
 * - the browser of a start: one that holds the row keeps it, one at the same moment is refused or
 *   keeps it, and one that waits for the delete, like a code request and a press on a link, is 401
 *   and starts again with the same cookie.
 *
 * That a browser which a conversation names after the job's first look is not deleted cannot be held
 * still here, since the job waits for no lock: its second step is tested alone, in
 * tests/functional/messaging/purge_expired.spec.ts.
 *
 * A deadlock is found two ways: a call that rejects, and a line `db.deadlock_retry` of `withTx`,
 * which retries a deadlock once and would otherwise hide it.
 */

const ROUNDS = 12

type Chat = { id: string; shopId: string; messageId: string }
type Round = {
  shop: OwnerShop
  email: string
  // The browser that holds the chats, and one that reads.
  holder: ChatVisitor
  reader: ChatVisitor
  chats: Chat[]
  userIds: string[]
  // Token hashes and client networks that a test used beside those.
  hashes: Buffer[]
  networks: string[]
}

const ago = (interval: string) => db.raw('now() - ?::interval', [interval])

// A chat of the round's holder, under the round's address, whose last message is `interval` old.
async function addChat(round: Round, interval: string, values: Row = {}): Promise<Chat> {
  const at = ago(interval)
  const chat = await guestChat(round.shop.shopId, {
    started_visitor_id: round.holder.id,
    guest_email: round.email,
    last_message_at: at,
    last_customer_message_at: at,
    ...values,
  })
  const made = { id: chat.id, shopId: chat.shopId, messageId: chat.messageId }
  round.chats.push(made)
  return made
}

// A new active shop with `count` chats that are 13 months old, all committed.
async function newRound(count: number, holder: Row = {}): Promise<Round> {
  const round: Round = {
    shop: await createOwnerShop(),
    email: `conc-purge-${randomUUID()}@example.com`,
    holder: await chatVisitor(holder),
    reader: await chatVisitor(),
    chats: [],
    userIds: [],
    hashes: [],
    networks: [],
  }
  for (let made = 0; made < count; made++) await addChat(round, '13 months')
  return round
}

// Deletes what a round committed, as the migrator, then the shop (`purgeOwnerShop`), and its limits.
async function removeRound(round: Round) {
  const { shop } = round
  const hashes = [round.holder.hash, round.reader.hash, ...round.hashes]
  await forgetChecksOfShops([shop.shopId])
  const rows = await db.from('conversations').where('shop_id', shop.shopId).select('id')
  const chatIds = [...round.chats.map((chat) => chat.id), ...rows.map((row) => row.id as string)]
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    // The `chat_code.issued` jobs of the round's browsers, which would stay queued.
    const browsers = await trx.from('chat_visitors').whereIn('token_hash', hashes).select('id')
    const codes = await trx
      .from('chat_email_codes')
      .whereIn(
        'visitor_id',
        browsers.map((row) => row.id as string)
      )
      .select('id')
    await trx.rawQuery(
      `DELETE FROM ${JOB_SCHEMA}.job
        WHERE name = 'notifications.dispatch' AND data->>'chat_email_code_id' = ANY(?::text[])`,
      [codes.map((row) => row.id as string)]
    )
    await trx.from('conversations').where('shop_id', shop.shopId).delete()
    await trx.from('shop_chat_emails').where('shop_id', shop.shopId).delete()
    await trx.from('chat_visitors').whereIn('token_hash', hashes).delete()
    if (round.userIds.length > 0) {
      await trx.from('sessions').whereIn('user_id', round.userIds).delete()
      await trx.from('users').whereIn('id', round.userIds).delete()
    }
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(shop)
  await forgetChatGuests()
  await forgetChatCodes(round.email)
  for (const id of round.userIds) await forgetKeys('chat_start_user', id)
  for (const id of chatIds) {
    await forgetKeys('chat_message_chat', id)
    await forgetKeys('chat_photo', id, 'customer')
    await forgetKeys('chat_photo', id, 'shop')
  }
  for (const network of round.networks) {
    await forgetKeys('chat_start_guest_ip', network)
    await forgetKeys('chat_code_ip', network)
  }
}

// Runs `run` on a new round, which is removed whatever happens.
async function inRound(count: number, run: (round: Round) => Promise<void>, holder: Row = {}) {
  const round = await newRound(count, holder)
  try {
    await run(round)
  } finally {
    await removeRound(round)
  }
}

async function newAccount(round: Round, email?: string) {
  const user = await UserFactory.merge(email ? { email } : {}).create()
  round.userIds.push(user.id)
  return user
}

// A chat of an account, 13 months old, with its message.
async function accountsChat(round: Round, userId: string) {
  return addChat(round, '13 months', {
    customer_user_id: userId,
    started_visitor_id: null,
    guest_name: null,
    guest_email: null,
    guest_age_confirmed_at: null,
    guest_notice_version: null,
  })
}

const guest = (browser: ChatVisitor): ChatCustomer => ({
  kind: 'guest',
  visitorId: browser.id,
  verifiedEmail: null,
  openedIds: [],
})

const guestSends = (round: Round, photoIds: string[] = []) =>
  sendMessage({
    customer: guest(round.holder),
    conversationId: round.chats[0].id,
    clientMessageId: randomUUID(),
    body: 'Do you still have it?',
    photoIds,
  })

function originOf(round: Round, tokenHash: Buffer) {
  const network = clientNetwork(randomIPv4())
  round.networks.push(network)
  return { tokenHash, network }
}

// A start of an account, or of a guest's browser with what a creation asks for.
const starts = (round: Round, customer: StartCustomer, tokenHash: Buffer | null = null) =>
  startConversation({
    customer,
    guest: tokenHash ? { name: 'Sita Shrestha', email: round.email } : null,
    guestOrderNumbers: [],
    origin: tokenHash ? originOf(round, tokenHash) : null,
    shopSlug: round.shop.slug,
    entryPoint: 'cart',
    item: null,
    clientMessageId: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
  })

const DAY_MS = 24 * 60 * 60 * 1000
const presses = (chat: Chat, caller: ChatLinkCaller) =>
  openChatLink({
    token: signChatLink(hmacKeys.chatLink.release(), chat.id, new Date(Date.now() + 6 * DAY_MS)),
    caller,
  })

const uploads = (round: Round, side: 'customer' | 'shop') =>
  createChatPhoto({
    scope: side === 'customer' ? { customer: guest(round.holder) } : { shopId: round.shop.shopId },
    conversationId: round.chats[0].id,
    mime: 'image/jpeg',
    bytes: 2048,
    uploadedBy: side === 'shop' ? round.shop.ownerId : null,
    guestTokenHash: side === 'customer' ? round.holder.hash : null,
    requestId: null,
  })

// The deletion of `chat` as a batch of the job makes it, held open until the test commits it.
const deletes = (chat: Chat) => async (trx: TransactionClientContract) => {
  await trx.rawQuery('SELECT id FROM conversations WHERE id = ? FOR UPDATE', [chat.id])
  await deleteLockedConversations(trx, [chat])
}

// The deletion of the holder's row as a batch of the job makes it, in its two steps.
const deletesBrowser = (round: Round) => async (trx: TransactionClientContract) => {
  const locked = await lockIdleVisitors(trx, 1_000)
  if (!locked.includes(round.holder.id)) throw new Error('the browser of the round is not idle')
  if ((await deleteIdleVisitors(trx, [round.holder.id])) !== 1) {
    throw new Error('the browser of the round was not deleted')
  }
}

// How many rows of `table` the round's shop has.
const countOf = async (table: string, round: Round) => {
  const rows = await db.from(table).where('shop_id', round.shop.shopId)
  return rows.length
}

const chatRow = (chat: Chat) => db.from('conversations').where('id', chat.id).first()
const visitorRow = (tokenHash: Buffer) =>
  db.from('chat_visitors').where('token_hash', tokenHash).first()

// A rejection as a failure message: its class and code, never its text.
const failureOf = (outcome: Outcome<unknown>) =>
  'error' in outcome ? describe(outcome.error) : null

function valueOf<T>(assert: Assert, outcome: Outcome<T>, label: string): T {
  if ('value' in outcome) return outcome.value
  return assert.fail(`${label} failed: ${describe(outcome.error)}`)
}

test.group('T-OPS-031 a write against the deletion of its chat', (group) => {
  let storage: MemoryObjectStorage
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    const made = fakeObjectStorage()
    storage = made.fake
    return () => made.restore()
  })

  test('T-OPS-031 a chat that a send holds is skipped without a wait, and the new message keeps it afterwards', async ({
    assert,
  }) => {
    await inRound(1, async (round) => {
      const [chat] = round.chats
      const photo = await chatPhoto(chat, 'customer')
      // The photo's row is held by another transaction, so the send stands still with its chat locked.
      const blocker = await db.transaction()
      await blocker.rawQuery(
        'SELECT 1 FROM conversation_photos WHERE media_asset_id = ? FOR UPDATE',
        [photo]
      )
      const sending = settled(guestSends(round, [photo]))
      let during: PurgeResult
      try {
        await waitForLockWaiter('conversation_photos')
        during = await purgeExpiredChats(null)
      } finally {
        await blocker.rollback()
        await sending
      }
      assert.equal(during.conversations, 0)
      assert.isNull(failureOf(await sending))
      assert.equal(await countOf('conversation_messages', round), 2)

      const afterwards = await purgeExpiredChats(null)
      assert.equal(afterwards.conversations, 0)
      assert.isNotNull(await chatRow(chat))
      assert.equal(await countOf('conversation_photos', round), 1)
    })
  })

  test('T-OPS-031 a send and the job at once: the chat stays with the message, or is gone and the send is 404', async ({
    assert,
  }) => {
    const lines: LogLine[] = []
    for (let at = 0; at < ROUNDS; at++) {
      await inRound(1, async (round) => {
        const label = `round ${at}`
        const outcomes: { send?: Outcome<unknown>; run?: Outcome<PurgeResult> } = {}
        const calls = [
          async () => {
            outcomes.send = await settled(guestSends(round))
          },
          async () => {
            outcomes.run = await settled(purgeExpiredChats(null))
          },
        ]
        // Each goes first in half of the rounds.
        if (at % 2 === 1) calls.reverse()
        lines.push(
          ...(await captureLogs(async () => {
            await Promise.all(calls.map((call) => call()))
          }))
        )
        const run = valueOf(assert, outcomes.run!, `${label}: the job`)
        if ('value' in outcomes.send!) {
          assert.equal(run.conversations, 0, `${label}: the message kept the chat`)
          assert.isNotNull(await chatRow(round.chats[0]), label)
          assert.equal(await countOf('conversation_messages', round), 2, label)
        } else {
          assert.equal(
            problemOf(outcomes.send!),
            'NOT_FOUND',
            `${label}: ${failureOf(outcomes.send!)}`
          )
          assert.equal(run.conversations, 1, label)
          assert.isNull(await chatRow(round.chats[0]), label)
          assert.equal(await countOf('conversation_messages', round), 0, label)
        }
      })
    }
    assert.lengthOf(deadlocks(lines), 0)
  }).timeout(120_000)

  test('T-OPS-031 a hold and the job at once: a hold that was set keeps the chat', async ({
    assert,
  }) => {
    for (let at = 0; at < ROUNDS; at++) {
      await inRound(1, async (round) => {
        const label = `round ${at}`
        const [chat] = round.chats
        const seen = { held: false, deleted: -1 }
        const calls = [
          async () => {
            const held = await db.rawQuery(
              'UPDATE conversations SET held_at = now() WHERE id = ? RETURNING id',
              [chat.id]
            )
            seen.held = held.rows.length === 1
          },
          async () => {
            const run = await purgeExpiredChats(null)
            seen.deleted = run.conversations
          },
        ]
        // Each goes first in half of the rounds.
        if (at % 2 === 1) calls.reverse()
        await Promise.all(calls.map((call) => call()))
        const row = await chatRow(chat)
        assert.equal(row !== null, seen.held, `${label}: held, and so there`)
        assert.equal(seen.deleted, seen.held ? 0 : 1, label)
      })
    }
  }).timeout(120_000)

  type Writer = { name: string; write: (round: Round, fresh: Buffer) => Promise<unknown> }
  const shopScope = (round: Round) => ({ shopId: round.shop.shopId })
  const customerScope = (round: Round) => ({ customer: guest(round.holder) })
  const WRITERS: Writer[] = [
    { name: 'a guest’s send', write: (round) => guestSends(round) },
    {
      name: 'the shop’s send',
      write: (round) =>
        sendShopMessage({
          shopId: round.shop.shopId,
          authorUserId: round.shop.ownerId,
          conversationId: round.chats[0].id,
          clientMessageId: randomUUID(),
          body: 'Yes, M is in stock.',
        }),
    },
    ...[
      { side: 'the customer’s', scope: customerScope },
      { side: 'the shop’s', scope: shopScope },
    ].flatMap(({ side, scope }): Writer[] => [
      {
        name: `${side} read mark`,
        write: (round) =>
          markConversationRead({
            scope: scope(round),
            conversationId: round.chats[0].id,
            lastMessageId: round.chats[0].messageId,
          }),
      },
      ...[true, false].map((blocked) => ({
        name: `${side} ${blocked ? 'block' : 'lifting of a block'}`,
        write: (round: Round) =>
          setConversationBlock({
            scope: scope(round),
            conversationId: round.chats[0].id,
            blocked,
          }),
      })),
    ]),
    {
      name: 'a mark as unread',
      write: (round) =>
        markShopConversationUnread({
          shopId: round.shop.shopId,
          conversationId: round.chats[0].id,
        }),
    },
    {
      name: 'the switch of the emails',
      write: (round) =>
        setConversationEmails({
          customer: guest(round.holder),
          conversationId: round.chats[0].id,
          stopped: true,
        }),
    },
    ...[true, false].map((stopped) => ({
      name: `a press on a stop link that ${stopped ? 'stops' : 'starts'} the emails`,
      write: (round: Round) =>
        setChatEmails({
          token: signStopLink(hmacKeys.chatLink.release(), {
            side: 'customer',
            conversationId: round.chats[0].id,
          }),
          stopped,
        }),
    })),
    {
      name: 'a press on an emailed link in a known browser',
      write: (round) => presses(round.chats[0], { kind: 'guest', visitorId: round.reader.id }),
    },
    {
      name: 'a press on an emailed link in a new browser',
      write: (round, fresh) => presses(round.chats[0], { kind: 'new_guest', tokenHash: fresh }),
    },
    { name: 'a guest’s upload', write: (round) => uploads(round, 'customer') },
    { name: 'the shop’s upload', write: (round) => uploads(round, 'shop') },
  ]

  test('T-OPS-031 {name} that waits for the deletion is 404 and writes nothing')
    .with(WRITERS)
    .run(async ({ assert }, { name, write }) => {
      await inRound(1, async (round) => {
        const fresh = chatTokenHash(newChatToken()) as Buffer
        round.hashes.push(fresh)
        const outcome = await commitWhileWaiting(await db.transaction(), {
          write: deletes(round.chats[0]),
          request: () => settled(write(round, fresh)),
          relation: 'conversations',
        })
        assert.equal(problemOf(outcome), 'NOT_FOUND', `${name}: ${failureOf(outcome)}`)
        for (const table of [
          'conversations',
          'conversation_messages',
          'conversation_photos',
          'media_assets',
          'shop_chat_emails',
        ]) {
          assert.equal(await countOf(table, round), 0, `${name}: ${table}`)
        }
        assert.isNull(await visitorRow(fresh), `${name}: the new browser’s row`)
        assert.lengthOf(
          await db.from('chat_visitor_openings').where('visitor_id', round.reader.id),
          0,
          `${name}: openings`
        )
      })
    })

  test('T-OPS-031 a start of {who} that waits for the deletion makes a new conversation')
    .with([{ who: 'an account' }, { who: 'a guest' }])
    .run(async ({ assert }, { who }) => {
      await inRound(0, async (round) => {
        const user = await newAccount(round)
        const old =
          who === 'an account'
            ? await accountsChat(round, user.id)
            : await addChat(round, '13 months')
        const outcome = await commitWhileWaiting(await db.transaction(), {
          write: deletes(old),
          request: () =>
            settled(
              who === 'an account'
                ? starts(round, { kind: 'user', userId: user.id })
                : starts(round, guest(round.holder), round.holder.hash)
            ),
          relation: 'conversations',
        })
        const started = valueOf(assert, outcome, `the start of ${who}`)
        assert.isTrue(started.created)
        assert.notEqual(started.conversationId, old.id)
        assert.equal(await countOf('conversations', round), 1)
        assert.equal(await countOf('conversation_messages', round), 1)
        const row = await db.from('conversations').where('id', started.conversationId).firstOrFail()
        assert.equal(row.customer_user_id, who === 'an account' ? user.id : null)
        assert.equal(row.started_visitor_id, who === 'an account' ? null : round.holder.id)
      })
    })

  test('T-OPS-031 the two steps of a sign-in, each waiting for the deletion of a chat, succeed, and only the chat that is left moves', async ({
    assert,
  }) => {
    await inRound(2, async (round) => {
      const [first, second] = round.chats
      const young = await addChat(round, '1 day')
      const user = await newAccount(round, round.email)

      // The browser's row goes, as it does when a guest closes their chats.
      const forgotten = await commitWhileWaiting(await db.transaction(), {
        write: deletes(first),
        request: () => settled(forgetChatVisitor(round.holder.hash)),
        relation: 'conversations',
      })
      assert.deepEqual(forgotten, { value: true })
      assert.isNull(await visitorRow(round.holder.hash))

      const moved = await commitWhileWaiting(await db.transaction(), {
        write: deletes(second),
        request: () => settled(adoptGuestConversations(user.id)),
        relation: 'conversations',
      })
      assert.deepEqual(moved, { value: { moved: 1 } })

      const left = await db.from('conversations').where('shop_id', round.shop.shopId)
      assert.deepEqual(
        left.map((row) => [row.id, row.customer_user_id]),
        [[young.id, user.id]]
      )
    })
  })

  test('T-OPS-031 two runs at once delete each chat, photo and code once, and nothing deadlocks', async ({
    assert,
  }) => {
    const CHATS = 9
    const CODES = 5
    const lines: LogLine[] = []
    for (let at = 0; at < 4; at++) {
      await inRound(CHATS, async (round) => {
        const label = `round ${at}`
        const photos: string[] = []
        for (const chat of round.chats) {
          const id = await chatPhoto(chat, 'customer')
          for (const key of chatPhotoKeys(chat.shopId, id)) {
            storage.upload('private', key, 2048, 'image/webp')
          }
          photos.push(id)
        }
        for (let made = 0; made < CODES; made++) {
          const used = { expires_at: ago('2 days'), consumed_at: ago('2 days') }
          await db.table('chat_email_codes').insert(emailCodeValues(round.reader.id, used))
        }
        const limits = { conversationsPerBatch: 2, rowsPerBatch: 1 }
        const runs: Outcome<PurgeResult>[] = []
        lines.push(
          ...(await captureLogs(async () => {
            runs.push(
              ...(await Promise.all([
                settled(purgeExpiredChats(null, limits)),
                settled(purgeExpiredChats(null, limits)),
              ]))
            )
          }))
        )
        const results = runs.map((run) => valueOf(assert, run, label))
        const sum = (of: (result: PurgeResult) => number) =>
          results.reduce((total, result) => total + of(result), 0)
        assert.equal(
          sum((result) => result.conversations),
          CHATS,
          `${label}: chats`
        )
        assert.equal(
          sum((result) => result.photos),
          CHATS,
          `${label}: photos`
        )
        assert.equal(
          sum((result) => result.codes),
          CODES,
          `${label}: codes`
        )
        assert.equal(await countOf('conversations', round), 0, label)
        assert.equal(await countOf('conversation_messages', round), 0, label)
        const assets = await db.from('media_assets').whereIn('id', photos).select('status')
        assert.lengthOf(assets, CHATS)
        assert.isTrue(
          assets.every((asset) => asset.status === 'deleted'),
          `${label}: every photo is deleted`
        )
        for (const id of photos) {
          for (const key of chatPhotoKeys(round.shop.shopId, id)) {
            assert.isFalse(storage.has('private', key), `${label}: ${key}`)
          }
        }
      })
    }
    assert.lengthOf(deadlocks(lines), 0)
  }).timeout(120_000)
})

test.group('T-OPS-031 a guest’s browser against its deletion', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  const IDLE = () => ({ last_seen_at: ago('31 days') })

  test('T-OPS-031 a start that holds the row of an idle browser keeps it: the job skips it, and the chat has its browser', async ({
    assert,
  }) => {
    await inRound(
      0,
      async (round) => {
        const { holder, shop } = round
        // The start takes its browser's row and then waits for the lock of its pair, held here.
        const blocker = await db.transaction()
        await blocker.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
          `chat:start:${shop.shopId}:${holder.id}`,
        ])
        const starting = settled(starts(round, guest(holder), holder.hash))
        let during: PurgeResult
        try {
          await waitForLockWaiter('pg_advisory_xact_lock')
          during = await purgeExpiredChats(null)
        } finally {
          await blocker.rollback()
          await starting
        }
        assert.equal(during.browsers, 0)
        const started = valueOf(assert, await starting, 'the start')
        // The row is as idle as it was, and the job leaves it for the chat that names it.
        const afterwards = await purgeExpiredChats(null)
        assert.equal(afterwards.browsers, 0)
        const row = await db.from('conversations').where('id', started.conversationId).firstOrFail()
        assert.equal(row.started_visitor_id, holder.id)
      },
      IDLE()
    )
  })

  test('T-OPS-031 a start of an idle browser and the job at once: the chat has its browser, or the start is 401 and there is no chat', async ({
    assert,
  }) => {
    const lines: LogLine[] = []
    for (let at = 0; at < ROUNDS; at++) {
      await inRound(
        0,
        async (round) => {
          const label = `round ${at}`
          const { holder } = round
          const outcomes: {
            start?: Outcome<{ conversationId: string }>
            run?: Outcome<PurgeResult>
          } = {}
          const calls = [
            async () => {
              outcomes.start = await settled(starts(round, guest(holder), holder.hash))
            },
            async () => {
              // The start reads the shop and takes its limits first, so the job comes a little later.
              await new Promise((resolve) => setTimeout(resolve, (at % 6) * 4))
              outcomes.run = await settled(purgeExpiredChats(null))
            },
          ]
          lines.push(
            ...(await captureLogs(async () => {
              await Promise.all(calls.map((call) => call()))
            }))
          )
          const run = valueOf(assert, outcomes.run!, `${label}: the job`)
          const chats = await db.from('conversations').where('shop_id', round.shop.shopId)
          if ('value' in outcomes.start!) {
            assert.equal(run.browsers, 0, label)
            assert.lengthOf(chats, 1, label)
            assert.equal(
              chats[0].started_visitor_id,
              holder.id,
              `${label}: the chat has its browser`
            )
          } else {
            assert.equal(
              problemOf(outcomes.start!),
              'UNAUTHENTICATED',
              `${label}: ${failureOf(outcomes.start!)}`
            )
            assert.equal(run.browsers, 1, label)
            assert.lengthOf(chats, 0, label)
          }
        },
        IDLE()
      )
    }
    assert.lengthOf(deadlocks(lines), 0)
  }).timeout(120_000)

  const asksForCode = (round: Round, browser: CodeBrowser) => {
    const ip = randomIPv4()
    round.networks.push(clientNetwork(ip))
    return requestChatCode({ browser, email: round.email, ip, requestId: null })
  }

  const LATE: {
    name: string
    known: (round: Round, chat: Chat) => Promise<unknown>
    again: (round: Round, chat: Chat) => Promise<unknown>
  }[] = [
    {
      name: 'a start',
      known: (round) => starts(round, guest(round.holder), round.holder.hash),
      again: (round) =>
        starts(round, { kind: 'new_guest', tokenHash: round.holder.hash }, round.holder.hash),
    },
    {
      name: 'a request for a code',
      known: (round) => asksForCode(round, { kind: 'guest', visitorId: round.holder.id }),
      again: (round) => asksForCode(round, { kind: 'new_guest', tokenHash: round.holder.hash }),
    },
    {
      name: 'a press on an emailed link',
      known: (round, chat) => presses(chat, { kind: 'guest', visitorId: round.holder.id }),
      again: (round, chat) => presses(chat, { kind: 'new_guest', tokenHash: round.holder.hash }),
    },
  ]

  test(
    'T-OPS-031 {name} that waits for the deletion of its browser’s row is 401 and writes nothing, and the next one with the same cookie makes a new row'
  )
    .with(LATE)
    .run(async ({ assert }, { name, known, again }) => {
      await inRound(
        0,
        async (round) => {
          const { holder } = round
          // A chat of another browser, which the press opens.
          const chat = await addChat(round, '1 day', { started_visitor_id: round.reader.id })
          const outcome = await commitWhileWaiting(await db.transaction(), {
            write: deletesBrowser(round),
            request: () => settled(known(round, chat)),
            relation: 'chat_visitors',
          })
          assert.equal(problemOf(outcome), 'UNAUTHENTICATED', `${name}: ${failureOf(outcome)}`)
          assert.equal(await countOf('conversations', round), 1, `${name}: only the other’s chat`)
          assert.equal(await countOf('conversation_messages', round), 1, name)
          assert.isNull(await visitorRow(holder.hash), name)
          assert.lengthOf(
            await db.from('chat_visitor_openings').where('conversation_id', chat.id),
            0,
            name
          )

          assert.isNull(failureOf(await settled(again(round, chat))), `${name}: again`)
          const row = await visitorRow(holder.hash)
          assert.isNotNull(row)
          assert.notEqual(row?.id, holder.id, `${name}: a new row for the same token`)
        },
        IDLE()
      )
    })
})
