import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hmacKeys } from '#config/crypto'
import { UserFactory } from '#database/factories/user_factory'
import type { DomainError } from '#exceptions/domain_error'
import { adoptGuestConversations } from '#modules/messaging/actions/adopt_guest_conversations'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { sendShopMessage } from '#modules/messaging/actions/send_shop_message'
import { setConversationBlock } from '#modules/messaging/actions/set_conversation_block'
import { setShopChatEmails } from '#modules/messaging/actions/set_shop_chat_emails'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import { verifyChatCode } from '#modules/messaging/actions/verify_chat_code'
import { chatCodeHash } from '#modules/messaging/domain/chat_code'
import { appendMessage } from '#modules/messaging/internal/messages'
import type { ChatCustomer } from '#modules/messaging/queries'
import { blockedSignals, blocksOf, inOrder, OPEN_CHAT } from '#tests/support/chat_blocks'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import {
  chatVisitor,
  forgetChatGuests,
  guestChat,
  type ChatVisitor,
} from '#tests/support/chat_guests'
import { chatPhoto, listen } from '#tests/support/chat_photo_sends'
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
import { useJobBoss } from '#tests/support/jobs'
import { captureLogs, type LogLine } from '#tests/support/logs'
import { emailCodeValues } from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * The races of a block in a chat (`setConversationBlock`), committed for real on separate
 * connections (docs/10 §3.3; docs/06 §13.8 "Blocking"; 04a §14.4 "Locks"; 07 §4.6 "Whom a shop's
 * block follows"; chat part C6). Every call is the action itself, a request of its own, and every
 * test deletes what it committed (`removeRound`). A deadlock is found two ways: a call that rejects,
 * and a line `db.deadlock_retry` of `withTx`, which retries one once and would otherwise hide it.
 *
 * - T-SHOP-022, a block against a send, of either side, and against a guest's start in the same
 *   chat: the row's lock orders them, and no time is compared. When the block has answered, the chat
 *   holds every message it will ever hold: a call that answered wrote its message before that, and
 *   every other is 403 `CHAT_BLOCKED` with nothing stored; and so is one that begins afterwards.
 *   Held still, a send that waits for the block's transaction is refused.
 *   So is a block that waits for a send that has not committed, which stands after its message, and
 *   the shop's block against a guest's start into the same chat, held still in each order.
 * - T-SHOP-022, the signals of a block go after its commit, and a customer's block takes the rows of
 *   its conversations in `id` order.
 * - T-SEC-050, a shop's block against a right email code in the browser that holds the chat: the
 *   order of the two commits says whether the block follows, held still in each order and in several
 *   rounds at once.
 * - T-SEC-050, a start of an account that waits while the shop blocks the chat with a block that does
 *   not follow it: the start makes a conversation of its own.
 * - T-SHOP-022, a customer's block over two chats against a right code and a move into an account
 *   that take the same two: nothing deadlocks, and the two chats end alike.
 * - T-NOT-009, the shop's email switch pressed twice at once, on a shop without its row of
 *   `shop_chat_emails`: one audit row.
 */

const ROUNDS = 20
const FEW_ROUNDS = 8
const CODE = '482915'

type Chat = { id: string; shopId: string }

type Round = {
  shop: OwnerShop
  email: string
  // The browser that holds the chats, and two others.
  holder: ChatVisitor
  others: ChatVisitor[]
  chats: Chat[]
  userIds: string[]
}

// A new active shop with `count` chats that one guest browser started under one address, all committed.
async function newRound(count = 1): Promise<Round> {
  const shop = await createOwnerShop()
  const email = `conc-block-${randomUUID()}@example.com`
  const holder = await chatVisitor()
  const others = [await chatVisitor(), await chatVisitor()]
  const chats: Chat[] = []
  for (let made = 0; made < count; made++) {
    const chat = await guestChat(shop.shopId, { started_visitor_id: holder.id, guest_email: email })
    chats.push({ id: chat.id, shopId: shop.shopId })
  }
  // In `id` order, which is the order of the locks.
  chats.sort((a, b) => (a.id < b.id ? -1 : 1))
  return { shop, email, holder, others, chats, userIds: [] }
}

async function newAccount(round: Round) {
  const user = await UserFactory.merge({ email: round.email }).create()
  round.userIds.push(user.id)
  return user
}

// Deletes what a round committed, as the migrator, then the shop (`purgeOwnerShop`).
async function removeRound(round: Round) {
  await forgetChecksOfShops([round.shop.shopId])
  const visitorIds = [round.holder, ...round.others].map((browser) => browser.id)
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversations').where('shop_id', round.shop.shopId).delete()
    await trx.from('shop_chat_emails').where('shop_id', round.shop.shopId).delete()
    await trx.from('chat_visitors').whereIn('id', visitorIds).delete()
    if (round.userIds.length > 0) {
      await trx.from('sessions').whereIn('user_id', round.userIds).delete()
      await trx.from('users').whereIn('id', round.userIds).delete()
    }
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(round.shop)
  await forgetChatGuests()
}

// Runs `run` on a new round, which is removed whatever happens.
async function inRound(count: number, run: (round: Round) => Promise<void>) {
  const round = await newRound(count)
  try {
    await run(round)
  } finally {
    await removeRound(round)
  }
}

const guest = (browser: ChatVisitor, verifiedEmail: string | null = null): ChatCustomer => ({
  kind: 'guest',
  visitorId: browser.id,
  verifiedEmail,
  openedIds: [],
})

const shopBlocks = (round: Round, chat = round.chats[0], blocked = true) =>
  setConversationBlock({ scope: { shopId: round.shop.shopId }, conversationId: chat.id, blocked })

const customerBlocks = (customer: ChatCustomer, chat: Chat, blocked = true) =>
  setConversationBlock({ scope: { customer }, conversationId: chat.id, blocked })

const guestSends = (round: Round) =>
  sendMessage({
    customer: guest(round.holder),
    conversationId: round.chats[0].id,
    clientMessageId: randomUUID(),
    body: 'Is M in stock?',
  })

const shopSends = (round: Round) =>
  sendShopMessage({
    shopId: round.shop.shopId,
    authorUserId: round.shop.ownerId,
    conversationId: round.chats[0].id,
    clientMessageId: randomUUID(),
    body: 'Yes, M is in stock.',
  })

const starts = (round: Round, customer: ChatCustomer, photoIds: string[] = []) =>
  startConversation({
    customer,
    guest: null,
    guestOrderNumbers: [],
    origin: null,
    shopSlug: round.shop.slug,
    entryPoint: 'cart',
    item: null,
    clientMessageId: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
    photoIds,
  })

// Every message of the round's shop, whichever chat holds it.
const messagesOf = (round: Round) =>
  db
    .from('conversation_messages')
    .where('shop_id', round.shop.shopId)
    .then((rows) => rows.length)

const chatsOf = (round: Round) =>
  db
    .from('conversations')
    .where('shop_id', round.shop.shopId)
    .then((rows) => rows.length)

// A live code for the round's address in `browser`, whose digits are `CODE`.
const giveCode = (round: Round, browser: ChatVisitor) =>
  db.table('chat_email_codes').insert(
    emailCodeValues(browser.id, {
      email: round.email,
      code_hash: chatCodeHash(hmacKeys.chatCode.release(), CODE),
    })
  )

const entersCode = (round: Round, browser: ChatVisitor) =>
  verifyChatCode({ visitorId: browser.id, email: round.email, code: CODE })

// A rejection as a failure message: its class and code, never its text.
const failureOf = (outcome: Outcome<unknown>) =>
  'error' in outcome ? describe(outcome.error) : null

// The outcome of a call that has run; a race that never ran one fails here.
function answerOf(outcome: Outcome<unknown> | null) {
  if (outcome === null) throw new Error('a call of the race never ran')
  return outcome
}

function assertBlocked(assert: Assert, outcome: Outcome<unknown>, by: string, label: string) {
  assert.equal(problemOf(outcome), 'CHAT_BLOCKED', `${label}: ${failureOf(outcome) ?? 'answered'}`)
  const { error } = outcome as { error: unknown }
  assert.deepEqual((error as DomainError).options.extensions, { blocked_by: by }, label)
}

// The block of the shop as another transaction makes it, held open until the test commits it.
const holdShopBlock = (chat: Chat, follows: boolean) => (trx: TransactionClientContract) =>
  trx
    .from('conversations')
    .where('id', chat.id)
    .update({ shop_blocked_at: db.raw('clock_timestamp()'), shop_block_follows_customer: follows })

test.group('T-SHOP-022 a block and a write at once', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  const RACES = [
    {
      name: 'the shop’s block and a guest’s send',
      by: 'shop',
      block: (round: Round) => shopBlocks(round),
      write: (round: Round): Promise<unknown> => guestSends(round),
    },
    {
      name: 'the customer’s block and the shop’s send',
      by: 'customer',
      block: (round: Round) => customerBlocks(guest(round.holder), round.chats[0]),
      write: (round: Round): Promise<unknown> => shopSends(round),
    },
    {
      name: 'the shop’s block and a guest’s start in the same chat',
      by: 'shop',
      block: (round: Round) => shopBlocks(round),
      write: (round: Round): Promise<unknown> => starts(round, guest(round.holder)),
    },
  ]

  test(
    'T-SHOP-022 {name}: in 20 rounds a write that answered was stored when the block answered, every other is 403 with nothing stored, and one that begins afterwards is always 403'
  )
    .with(RACES)
    .timeout(120_000)
    .run(async ({ assert }, { by, block, write }) => {
      const lines: LogLine[] = []
      for (let at = 0; at < ROUNDS; at++) {
        await inRound(1, async (round) => {
          const label = `round ${at}`
          const before = await messagesOf(round)
          let blocked: Outcome<unknown> | null = null
          let written: Outcome<unknown> | null = null
          let atBlock = -1
          lines.push(
            ...(await captureLogs(async () => {
              // What the chat holds as soon as the block has answered, whatever the write does then.
              const calls = [
                async () => {
                  blocked = await settled(block(round))
                  atBlock = await messagesOf(round)
                },
                async () => {
                  written = await settled(write(round))
                },
              ]
              // Each goes first in half of the rounds.
              if (at % 2 === 1) calls.reverse()
              await Promise.all(calls.map((run) => run()))
            }))
          )
          assert.isNull(failureOf(answerOf(blocked)), `${label}: the block`)
          const answer = answerOf(written)
          const stored = (await messagesOf(round)) - before
          assert.equal(atBlock - before, stored, `${label}: nothing is stored after the block`)
          if ('value' in answer) assert.equal(stored, 1, `${label}: the write answered`)
          else {
            assertBlocked(assert, answer, by, label)
            assert.equal(stored, 0, `${label}: a refused write stores nothing`)
          }

          assertBlocked(assert, await settled(write(round)), by, `${label}, afterwards`)
          assert.equal((await messagesOf(round)) - before, stored, label)
          assert.equal(await chatsOf(round), 1, `${label}: no other chat was made`)
        })
      }
      assert.lengthOf(deadlocks(lines), 0)
    })

  test('T-SHOP-022 a send that waits for a block’s transaction is refused once it commits, and stores nothing', async ({
    assert,
  }) => {
    await inRound(1, async (round) => {
      const before = await messagesOf(round)
      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        write: holdShopBlock(round.chats[0], false),
        request: () => settled(guestSends(round)),
        relation: 'conversations',
      })
      assertBlocked(assert, outcome, 'shop', 'the send')
      assert.equal(await messagesOf(round), before)
    })
  })

  test('T-SHOP-022 a block that waits for a send that has not committed: the message is stored, the block stands after it, and the next send is refused', async ({
    assert,
  }) => {
    await inRound(1, async (round) => {
      const [chat] = round.chats
      const before = await messagesOf(round)
      const trx = await db.transaction()
      // What a send does, in a transaction that the test can hold open.
      const outcome = await commitWhileWaiting(trx, {
        write: (writer) =>
          appendMessage(writer, chat, {
            side: 'customer',
            authorUserId: null,
            clientMessageId: randomUUID(),
            body: 'Is M in stock?',
          }),
        request: () => settled(shopBlocks(round)),
        relation: 'conversations',
      })
      assert.isNull(failureOf(outcome))
      assert.equal(await messagesOf(round), before + 1)
      assert.isNotNull(await blocksOf(chat.id).then((blocks) => blocks.shop))
      assertBlocked(assert, await settled(guestSends(round)), 'shop', 'the next send')
      assert.equal(await messagesOf(round), before + 1)
    })
  })

  test('T-SHOP-022 a guest’s start into a chat that waits for the shop’s block is refused once it commits, and stores nothing', async ({
    assert,
  }) => {
    await inRound(1, async (round) => {
      const before = await messagesOf(round)
      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        write: holdShopBlock(round.chats[0], false),
        request: () => settled(starts(round, guest(round.holder))),
        relation: 'conversations',
      })
      assertBlocked(assert, outcome, 'shop', 'the start')
      assert.equal(await messagesOf(round), before)
      assert.equal(await chatsOf(round), 1, 'no other chat was made')
    })
  })

  test('T-SHOP-022 the shop’s block that waits for a guest’s start into the chat: the start’s message is stored, the block stands after it, and the next start is refused', async ({
    assert,
  }) => {
    await inRound(1, async (round) => {
      const [chat] = round.chats
      // The start is held after it has locked the chat, at the row of the photo it sends.
      const photoId = await chatPhoto(chat, 'customer')
      const before = await messagesOf(round)
      const held = await db.transaction()
      let started: Promise<Outcome<unknown>> | null = null
      let blocked: Promise<Outcome<void>> | null = null
      try {
        await held.rawQuery(
          'SELECT media_asset_id FROM conversation_photos WHERE media_asset_id = ? FOR UPDATE',
          [photoId]
        )
        started = settled(starts(round, guest(round.holder), [photoId]))
        await waitForLockWaiter('conversation_photos')
        blocked = settled(shopBlocks(round))
        await waitForLockWaiter('conversations')
        await held.commit()
        assert.isNull(failureOf(await started))
        assert.isNull(failureOf(await blocked))
      } finally {
        if (!held.isCompleted) await held.rollback()
        await started
        await blocked
      }
      assert.equal(await messagesOf(round), before + 1)
      assert.isNotNull(await blocksOf(chat.id).then((blocks) => blocks.shop))
      const next = await settled(starts(round, guest(round.holder)))
      assertBlocked(assert, next, 'shop', 'the next start')
      assert.equal(await messagesOf(round), before + 1)
      assert.equal(await chatsOf(round), 1, 'no other chat was made')
    })
  })

  test('T-SHOP-022 a customer’s block takes its chats in id order, waits holding none that comes later, and sends its signals once it has committed', async ({
    assert,
  }) => {
    await inRound(2, async (round) => {
      const [first, second] = round.chats
      const { seen, stop } = listen()
      const held = await db.transaction()
      let pending: Promise<Outcome<void>> | null = null
      try {
        await held.rawQuery('SELECT id FROM conversations WHERE id = ? FOR UPDATE', [first.id])
        // It names the later one, and waits for the earlier.
        pending = settled(customerBlocks(guest(round.holder), second))
        await waitForLockWaiter('conversations')
        const free = await held.rawQuery(
          'SELECT id FROM conversations WHERE id = ? FOR UPDATE SKIP LOCKED',
          [second.id]
        )
        assert.lengthOf(free.rows, 1, 'the later chat is not held while it waits')
        await nextTurn()
        assert.lengthOf(seen, 0, 'no signal before the commit')
        await held.commit()
        assert.isNull(failureOf(await pending))
        await nextTurn()
        assert.deepEqual(inOrder(seen), blockedSignals(first, second))
      } finally {
        if (!held.isCompleted) await held.rollback()
        await pending
        stop()
      }
    })
  })
})

test.group('T-SEC-050 a shop’s block while the customer shows who they are', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-SEC-050 a block that waits while the holding browser’s right code commits follows the customer: it reads the browser after the wait', async ({
    assert,
  }) => {
    await inRound(1, async (round) => {
      const [chat] = round.chats
      const trx = await db.transaction()
      // As `verifyChatCode` holds them: the browser's row, then the chat it marks.
      const outcome = await commitWhileWaiting(trx, {
        write: async (writer) => {
          await writer
            .from('chat_visitors')
            .where('id', round.holder.id)
            .update({ verified_email: round.email, verified_at: db.raw('now()') })
          await writer
            .from('conversations')
            .where('id', chat.id)
            .update({ guest_email_proved_at: db.raw('now()') })
        },
        request: () => settled(shopBlocks(round)),
        relation: 'conversations',
      })
      assert.isNull(failureOf(outcome))
      const blocks = await blocksOf(chat.id)
      assert.isNotNull(blocks.shop)
      assert.isTrue(blocks.follows)
    })
  })

  test('T-SEC-050 a right code that waits while the block commits is a proof that came after it: the code works, and the block does not follow', async ({
    assert,
  }) => {
    await inRound(1, async (round) => {
      const [chat] = round.chats
      await giveCode(round, round.holder)
      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        write: holdShopBlock(chat, false),
        request: () => settled(entersCode(round, round.holder)),
        relation: 'conversations',
      })
      assert.isNull(failureOf(outcome))
      const browser = await db.from('chat_visitors').where('id', round.holder.id).firstOrFail()
      assert.equal(browser.verified_email, round.email)
      assert.isFalse(await blocksOf(chat.id).then((blocks) => blocks.follows))
      // Another browser that proves the address does not get the chat, and the holder is refused.
      const elsewhere = await settled(customerBlocks(guest(round.others[0], round.email), chat))
      assert.equal(problemOf(elsewhere), 'NOT_FOUND')
      assertBlocked(assert, await settled(guestSends(round)), 'shop', 'the holder')
    })
  })

  test('T-SEC-050 the block and the right code at once, in several rounds: both succeed, nothing deadlocks, and whichever way the block follows it stays so', async ({
    assert,
  }) => {
    const lines: LogLine[] = []
    for (let at = 0; at < FEW_ROUNDS; at++) {
      await inRound(1, async (round) => {
        const [chat] = round.chats
        await giveCode(round, round.holder)
        lines.push(
          ...(await captureLogs(async () => {
            const calls = [() => shopBlocks(round), () => entersCode(round, round.holder)]
            if (at % 2 === 1) calls.reverse()
            const outcomes = await Promise.all(calls.map((run) => settled(run())))
            assert.deepEqual(outcomes.map(failureOf), [null, null], `round ${at}`)
          }))
        )
        const blocks = await blocksOf(chat.id)
        assert.isNotNull(blocks.shop, `round ${at}`)
        // What the block says is what another browser with the address meets.
        const elsewhere = await settled(customerBlocks(guest(round.others[0], round.email), chat))
        assert.equal(problemOf(elsewhere), blocks.follows ? null : 'NOT_FOUND', `round ${at}`)
        assert.equal(await blocksOf(chat.id).then((now) => now.follows), blocks.follows)
      })
    }
    assert.lengthOf(deadlocks(lines), 0)
  })

  test('T-SEC-050 an account’s start that waits for a chat while the shop blocks it, with a block that does not follow the account, makes a conversation of its own and writes nothing in the blocked one', async ({
    assert,
  }) => {
    await inRound(1, async (round) => {
      const [chat] = round.chats
      const account = await newAccount(round)
      // A sign-in has moved the stranger's chat in, and the account has not written there.
      assert.deepEqual(await adoptGuestConversations(account.id), { moved: 1 })
      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        write: holdShopBlock(chat, false),
        request: () => settled(starts(round, { kind: 'user', userId: account.id })),
        relation: 'conversations',
      })
      assert.isNull(failureOf(outcome))
      if (!('value' in outcome)) return
      assert.isTrue(outcome.value.created)
      assert.notEqual(outcome.value.conversationId, chat.id)
      const inBlocked = await db.from('conversation_messages').where('conversation_id', chat.id)
      assert.lengthOf(inBlocked, 1, 'only the stranger’s first message')
    })
  })
})

test.group('T-SHOP-022 a customer’s block over several chats', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-SHOP-022 a block of a browser that has proved the address, a right code in another and a move into the account take the same two chats at once: nothing deadlocks and the two end alike', async ({
    assert,
  }) => {
    const lines: LogLine[] = []
    for (let at = 0; at < FEW_ROUNDS; at++) {
      await inRound(2, async (round) => {
        const [first, second] = round.chats
        const [proved, other] = round.others
        const account = await newAccount(round)
        await giveCode(round, other)
        const outcomes: Outcome<unknown>[] = []
        lines.push(
          ...(await captureLogs(async () => {
            const calls: (() => Promise<unknown>)[] = [
              () => customerBlocks(guest(proved, round.email), at % 2 === 0 ? first : second),
              () => entersCode(round, other),
              () => adoptGuestConversations(account.id),
            ]
            // Another of the three goes first in each round.
            const from = at % calls.length
            const order = [...calls.slice(from), ...calls.slice(0, from)]
            outcomes.push(...(await Promise.all(order.map((run) => settled(run())))))
          }))
        )
        // The move first takes the chats from the browser, whose block is then 404 and changes none.
        const blocks = [await blocksOf(first.id), await blocksOf(second.id)]
        const stands = blocks.map((found) => found.customer !== null)
        assert.equal(stands[0], stands[1], `round ${at}: both or neither`)
        const refused = outcomes.map(problemOf).filter((code) => code !== null)
        assert.deepEqual(refused, stands[0] ? [] : ['NOT_FOUND'], `round ${at}`)
        const failures = outcomes.filter((outcome) => 'error' in outcome).length
        assert.equal(failures, refused.length, `round ${at}: no other failure`)
        const rows = await db.from('conversations').where('shop_id', round.shop.shopId)
        for (const row of rows) assert.equal(row.customer_user_id, account.id, `round ${at}`)
      })
    }
    assert.lengthOf(deadlocks(lines), 0)
  })

  test('T-SHOP-022 a block and a lift of the same customer at once leave the two chats alike, whichever comes last', async ({
    assert,
  }) => {
    for (let at = 0; at < FEW_ROUNDS; at++) {
      await inRound(2, async (round) => {
        const [first, second] = round.chats
        const customer = guest(round.holder)
        await customerBlocks(customer, first)
        const outcomes = await Promise.all([
          settled(customerBlocks(customer, second)),
          settled(customerBlocks(customer, first, false)),
        ])
        assert.deepEqual(outcomes.map(failureOf), [null, null], `round ${at}`)
        const blocks = [await blocksOf(first.id), await blocksOf(second.id)]
        assert.equal(blocks[0].customer !== null, blocks[1].customer !== null, `round ${at}`)
        await customerBlocks(customer, second, false)
        for (const chat of round.chats) assert.deepEqual(await blocksOf(chat.id), OPEN_CHAT)
      })
    }
  })
})

test.group('T-NOT-009 the shop’s email switch pressed twice at once', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-NOT-009 two stops at once on a shop without a row of its own both answer, and write exactly one audit row', async ({
    assert,
  }) => {
    await inRound(1, async (round) => {
      const { shopId, ownerId } = round.shop
      const stops = () =>
        settled(
          setShopChatEmails(
            { shopId, stopped: true },
            {
              actor: {
                type: 'shop_member',
                userId: ownerId,
                role: `shop:${shopId}:owner`,
                requestId: null,
                ipHash: Buffer.alloc(32),
              },
            }
          )
        )
      // Holding the shop's row keeps the first call's new row uncommitted, at its foreign key, and
      // the second call then waits for that row.
      const held = await db.transaction()
      let pending: Promise<Outcome<unknown>[]> | null = null
      try {
        await held.rawQuery('SELECT id FROM shops WHERE id = ? FOR UPDATE', [shopId])
        pending = Promise.all([stops(), stops()])
        await waitForLockWaiter('shop_chat_emails', 2)
        await held.commit()
        const outcomes = await pending
        assert.deepEqual(outcomes.map(failureOf), [null, null])
      } finally {
        if (!held.isCompleted) await held.rollback()
        await pending
      }
      const audits = await db
        .from('audit_logs')
        .where({ shop_id: shopId, action: 'shop.chat_emails_set' })
      assert.lengthOf(audits, 1)
    })
  })
})
