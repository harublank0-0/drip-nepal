import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import transmit from '@adonisjs/transmit/services/main'
import { FACTORY_PASSWORD, UserFactory } from '#database/factories/user_factory'
import { adoptGuestConversations } from '#modules/messaging/actions/adopt_guest_conversations'
import { forgetChatVisitor } from '#modules/messaging/actions/forget_chat_visitor'
import { sendMessage } from '#modules/messaging/actions/send_message'
import {
  startConversation,
  type StartConversationCommand,
} from '#modules/messaging/actions/start_conversation'
import { appendMessage } from '#modules/messaging/internal/messages'
import { conversationInScope } from '#modules/messaging/queries'
import { clientNetwork } from '#modules/platform/rate_limits'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import {
  chatVisitor,
  forgetChatGuests,
  guestChat,
  pointsOf,
  verifiedVisitor,
  withChatCookie,
  type ChatVisitor,
} from '#tests/support/chat_guests'
import {
  anonymousSessionIds,
  commitWhileWaiting,
  deadlocks,
  describe,
  problemOf,
  purgeOwnerShop,
  removeSessions,
  settled,
  waitForLockWaiter,
  type Outcome,
} from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import {
  CONFIRM_PATH,
  LOG_IN_PATH,
  forgetKeys,
  forgetLogin,
  guest,
  postJson,
  randomIPv4,
} from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { captureLogs, type LogLine } from '#tests/support/logs'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * The move of a guest's chats into an account, and the delete of a browser's row at sign-in,
 * where real commits matter (docs/10 §3.3; docs/07 §3.2 "Cleared at sign-in", §4.6 "A guest's
 * chats move into the account"; 04a §14.4 "Locks"; 06 §13.3; chat part C3). Every call is a
 * request of its own on a connection of its own, and every test deletes what it committed
 * (`cleanup`). The actions are called directly, as the controllers call them: a sign-in is
 * `forgetChatVisitor` and then `adoptGuestConversations` (`signInOf`), a confirmation is the
 * second alone. A deadlock is found two ways: a call that rejects, and a line `db.deadlock_retry`
 * of `withTx`, which retries a deadlock once and would otherwise hide it.
 *
 * - T-SHOP-020, two sign-ins of one account at once, in two browsers that each started three chats
 *   under its address, and a sign-in against the move a `confirmEmail` makes, over the same
 *   chats, in several rounds: no deadlock, each conversation moved once, both rows deleted at
 *   the sign-ins, no signal sent. The chats are made in the opposite order to their IDs, with
 *   the newest message on the largest, so a lock taken in the order of an index or a scan is the
 *   reverse of the order of `id`.
 * - T-SHOP-020, the order itself, held still: a move half way, which holds the first conversation
 *   in `id` order and has not asked for the others, is not waited for by the delete of a browser's
 *   row, which asks for the first only; the same goes for a move that meets another move half
 *   way. Each test deadlocks if the statement under test locks its rows in any other order.
 * - T-SHOP-020, a guest's send against the move: a send that waits for a conversation the move has
 *   locked answers 404 and writes nothing; a send that holds the row first lands, and its message
 *   moves with the conversation with its null author, and the move sends no signal of its own.
 * - T-SHOP-020, a start whose newest conversation leaves its caller while it waits (04a §14.4
 *   "Locks"): it goes on with the next one it still reaches, writing in it and making none, and
 *   one that has no other makes a new conversation; neither takes a point of the start limits,
 *   since the plain read before the transaction saw a conversation and took none.
 * - T-SHOP-020, a step that fails never fails the sign-in or the confirmation (over HTTP): a
 *   browser's row and a conversation held past the 5-second lock timeout, in a sign-in, and a
 *   delete and a move that the database refuses with another error, in a sign-in and in a
 *   `confirmEmail`. Each answers 200, clears the cookie where it is a sign-in, and logs one line
 *   with the error's class and SQLSTATE and no value, at `warn` for the lost lock race and at
 *   `error` for the other; the step that did not fail still runs, and the chats that did not move
 *   move at the next sign-in or the same link again.
 */

const PREFIX = 'conc-adopt-'
const ROUNDS = 6

type Made = {
  shops: OwnerShop[]
  users: string[]
  visitors: string[]
  networks: string[]
  logins: { email: string; ip: string }[]
}

const newMade = (): Made => ({ shops: [], users: [], visitors: [], networks: [], logins: [] })

// Deletes what a test committed, as the migrator with the retention exemption for the append-only rows.
async function cleanup(made: Made, sessionsBefore?: ReadonlySet<string>) {
  await forgetChecksOfShops(made.shops.map((shop) => shop.shopId))
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.rawQuery(`SET LOCAL dripnepal.retention_purge = 'on'`)
    const shopIds = made.shops.map((shop) => shop.shopId)
    if (shopIds.length > 0) await trx.from('conversations').whereIn('shop_id', shopIds).delete()
    if (made.visitors.length > 0) {
      await trx.from('chat_visitors').whereIn('id', made.visitors).delete()
    }
    if (made.users.length > 0) {
      await trx.from('user_tokens').whereIn('user_id', made.users).delete()
      await trx.from('sessions').whereIn('user_id', made.users).delete()
      await trx.from('audit_logs').whereIn('subject_id', made.users).delete()
      await trx.from('users').whereIn('id', made.users).delete()
    }
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  for (const shop of made.shops) await purgeOwnerShop(shop)
  if (sessionsBefore) await removeSessions(sessionsBefore)
  for (const network of made.networks) await forgetKeys('chat_start_guest_ip', network)
  for (const { email, ip } of made.logins) await forgetLogin(email, ip)
  await forgetChatGuests()
}

async function newShop(made: Made) {
  const shop = await createOwnerShop()
  made.shops.push(shop)
  return shop
}

// An account with a verified email unless `pending`, whose address is the test's own.
async function newUser(made: Made, pending = false) {
  const factory = UserFactory.merge({ email: `${PREFIX}${randomUUID()}@example.com` })
  const user = await (pending ? factory.apply('pending_verification') : factory).create()
  await user.refresh()
  made.users.push(user.id)
  return user
}

// A guest browser's row and the token that names it, committed.
async function newBrowser(made: Made, verifiedEmail: string | null = null) {
  const browser = verifiedEmail ? await verifiedVisitor(verifiedEmail) : await chatVisitor()
  made.visitors.push(browser.id)
  return browser
}

function networkOf(made: Made) {
  const network = clientNetwork(randomIPv4())
  made.networks.push(network)
  return network
}

// IDs in ascending order, which is the order of a lock on them.
const ascendingIds = (count: number) =>
  Array.from({ length: count }, () => randomUUID()).sort((first, second) =>
    first < second ? -1 : 1
  )

/*
 * Guest conversations of `shopId` under `email` with the given IDs, `started[rank]` being the
 * browser that started the one with the `rank`-th smallest. They are made from the largest ID to
 * the smallest, and the newest message is on the largest, so that the order a scan gives, and
 * the one an index gives (newest first), are the reverse of the order a lock must be taken in.
 */
async function chatsWithIds(
  shopId: string,
  email: string,
  ids: string[],
  started: (string | null)[]
) {
  for (let rank = ids.length - 1; rank >= 0; rank--) {
    const time = new Date(Date.UTC(2026, 10, 1, 10, rank))
    await guestChat(shopId, {
      id: ids[rank],
      started_visitor_id: started[rank],
      guest_email: email,
      last_message_at: time,
      last_customer_message_at: time,
    })
  }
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

/*
 * What `logIn` does about chat, in its order and as `adoptGuestChatsAtSignIn` calls it: the delete
 * of the browser's row, then the move, each whatever the other did.
 */
async function signInOf(browser: ChatVisitor, userId: string) {
  const forgotten = await forgetChatVisitor(browser.hash)
  const adopted = await adoptGuestConversations(userId)
  return { forgotten, moved: adopted.moved }
}

const conversationsOf = (ids: string[]) =>
  db.from('conversations').whereIn('id', ids).orderBy('id').select('*')

const holderOf = async (conversationId: string) => {
  const trx = await db.transaction()
  await trx.rawQuery('SELECT id FROM conversations WHERE id = ? FOR UPDATE', [conversationId])
  return trx
}

async function release(trx: TransactionClientContract) {
  if (!trx.isCompleted) await trx.rollback()
}

// Runs `run` while `holder` holds its locks, and lets them go afterwards, whatever `run` did.
async function whileHolding<T>(holder: TransactionClientContract, run: () => Promise<T>) {
  try {
    return await run()
  } finally {
    await release(holder)
  }
}

test.group('T-SHOP-020 the sign-ins and the confirmation of one account at once', () => {
  test('T-SHOP-020 two sign-ins of one account at once, in two browsers that each started three chats under its address, deadlock nowhere and move each conversation once', async ({
    assert,
  }) => {
    const made = newMade()
    const { seen, stop } = listen()
    try {
      const shop = await newShop(made)
      for (let round = 1; round <= ROUNDS; round++) {
        const user = await newUser(made)
        const x = await newBrowser(made)
        const y = await newBrowser(made)
        const ids = ascendingIds(6)
        await chatsWithIds(shop.shopId, user.email, ids, [x.id, y.id, x.id, y.id, x.id, y.id])

        let results: PromiseSettledResult<Awaited<ReturnType<typeof signInOf>>>[] = []
        const lines = await captureLogs(async () => {
          results = await Promise.allSettled([signInOf(x, user.id), signInOf(y, user.id)])
        })
        const failed = results.flatMap((result) =>
          result.status === 'rejected' ? [describe(result.reason)] : []
        )
        assert.deepEqual(failed, [], `round ${round}`)
        assert.lengthOf(deadlocks(lines), 0, `round ${round}: no deadlock was retried`)

        const done = results.flatMap((result) =>
          result.status === 'fulfilled' ? [result.value] : []
        )
        assert.deepEqual(
          done.map((signIn) => signIn.forgotten),
          [true, true],
          `round ${round}: both rows were deleted`
        )
        assert.equal(
          done.reduce((all, signIn) => all + signIn.moved, 0),
          6,
          `round ${round}: each conversation moved once`
        )
        const rows = await conversationsOf(ids)
        for (const row of rows) {
          assert.equal(row.customer_user_id, user.id, `round ${round}`)
          assert.isNull(row.guest_email)
          assert.isNull(row.started_visitor_id)
        }
        assert.lengthOf(await db.from('chat_visitors').whereIn('id', [x.id, y.id]), 0)
      }
      await nextTurn()
      assert.lengthOf(seen, 0, 'a move sends no signal')
    } finally {
      stop()
      await cleanup(made)
    }
  }).timeout(60_000)

  test('T-SHOP-020 a sign-in against the move of a confirmEmail over the same chats deadlocks nowhere and moves each conversation once', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const shop = await newShop(made)
      for (let round = 1; round <= ROUNDS; round++) {
        const user = await newUser(made)
        const x = await newBrowser(made)
        const z = await newBrowser(made)
        const ids = ascendingIds(5)
        await chatsWithIds(shop.shopId, user.email, ids, [x.id, z.id, x.id, z.id, x.id])

        let results: [Outcome<{ moved: number }>, Outcome<{ moved: number }>] | undefined
        const lines = await captureLogs(async () => {
          results = await Promise.all([
            settled(signInOf(x, user.id)),
            // The controller of `confirmEmail` moves the chats of the account once it has answered.
            settled(adoptGuestConversations(user.id)),
          ])
        })
        for (const outcome of results!) {
          assert.isFalse('error' in outcome, `round ${round}: ${JSON.stringify(outcome)}`)
        }
        assert.lengthOf(deadlocks(lines), 0, `round ${round}: no deadlock was retried`)
        const [signIn, confirmation] = results!.map(
          (outcome) => (outcome as { value: { moved: number } }).value
        )
        assert.equal(signIn.moved + confirmation.moved, 5, `round ${round}: each moved once`)
        for (const row of await conversationsOf(ids)) {
          assert.equal(row.customer_user_id, user.id, `round ${round}`)
        }
        assert.isNull(await db.from('chat_visitors').where('id', x.id).first())
        assert.isNotNull(
          await db.from('chat_visitors').where('id', z.id).first(),
          'z is not forgotten'
        )
      }
    } finally {
      await cleanup(made)
    }
  }).timeout(60_000)
})

test.group('T-SHOP-020 the order of the locks, held still', () => {
  test('T-SHOP-020 the delete of a browser’s row locks its conversations in id order: a move that holds the first and then asks for the second does not wait for it', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const shop = await newShop(made)
      const user = await newUser(made)
      const x = await newBrowser(made)
      const [low, high] = ascendingIds(2)
      await chatsWithIds(shop.shopId, user.email, [low, high], [x.id, x.id])

      let outcome: Outcome<boolean> | undefined
      const lines = await captureLogs(async () => {
        // The move, half way: it holds the first conversation in id order and has asked for no other.
        const holder = await holderOf(low)
        const forgotten = settled(forgetChatVisitor(x.hash))
        try {
          await waitForLockWaiter('conversations')
          // The delete has the browser's row and asked for the first conversation only, so the second is free.
          await holder.rawQuery('SELECT id FROM conversations WHERE id = ? FOR UPDATE', [high])
          await holder.commit()
        } catch (error) {
          await release(holder)
          await forgotten
          throw error
        }
        // Inside the capture: the delete, which a wrong order has cancelled and retried, is over
        // before the capture ends, so the line `withTx` logs for the retry cannot arrive after it.
        outcome = await forgotten
      })

      assert.deepEqual(outcome, { value: true })
      assert.lengthOf(deadlocks(lines), 0, 'no deadlock was retried')
      assert.isNull(await db.from('chat_visitors').where('id', x.id).first())
      for (const row of await conversationsOf([low, high])) assert.isNull(row.started_visitor_id)
    } finally {
      await cleanup(made)
    }
  })

  test('T-SHOP-020 the move locks the conversations it moves in id order: a sign-in that holds the first and then asks for the others does not wait for it', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const shop = await newShop(made)
      const user = await newUser(made)
      const x = await newBrowser(made)
      const ids = ascendingIds(3)
      await chatsWithIds(shop.shopId, user.email, ids, [x.id, null, null])

      let outcome: Outcome<{ moved: number }> | undefined
      const lines = await captureLogs(async () => {
        // Another sign-in or confirmation, half way: it holds the first conversation in id order.
        const holder = await holderOf(ids[0])
        const moving = settled(adoptGuestConversations(user.id))
        try {
          await waitForLockWaiter('conversations')
          for (const id of ids.slice(1)) {
            await holder.rawQuery('SELECT id FROM conversations WHERE id = ? FOR UPDATE', [id])
          }
          await holder.commit()
        } catch (error) {
          await release(holder)
          await moving
          throw error
        }
        // Inside the capture, as above: the move is over before the capture ends.
        outcome = await moving
      })

      assert.deepEqual(outcome, { value: { moved: 3 } })
      assert.lengthOf(deadlocks(lines), 0, 'no deadlock was retried')
      for (const row of await conversationsOf(ids)) assert.equal(row.customer_user_id, user.id)
    } finally {
      await cleanup(made)
    }
  })
})

test.group('T-SHOP-020 a guest’s send against the move', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  // A guest's send to `conversationId`, as the browser `browserId` that started it.
  const sendTo = (browserId: string, conversationId: string, body: string) =>
    settled(
      sendMessage({
        customer: { kind: 'guest', visitorId: browserId, verifiedEmail: null, openedIds: [] },
        conversationId,
        clientMessageId: randomUUID(),
        body,
      })
    )

  const messagesOf = (conversationId: string) =>
    db.from('conversation_messages').where('conversation_id', conversationId).orderBy('id')

  test('T-SHOP-020 a send that waits for a conversation the move has locked answers 404 and writes nothing', async ({
    assert,
  }) => {
    const made = newMade()
    const { seen, stop } = listen()
    try {
      const shop = await newShop(made)
      const user = await newUser(made)
      const x = await newBrowser(made)
      const [low, high] = ascendingIds(2)
      await chatsWithIds(shop.shopId, user.email, [low, high], [x.id, null])
      const before = await messagesOf(low)

      const holder = await holderOf(high)
      let moving: Promise<Outcome<{ moved: number }>> | undefined
      let sending: Promise<Outcome<unknown>> | undefined
      try {
        // The move locks the first conversation, then waits for the second, which the holder has.
        moving = settled(adoptGuestConversations(user.id))
        await waitForLockWaiter('conversations', 1)
        // The send is for the first: it waits for the move.
        sending = sendTo(x.id, low, 'Too late')
        await waitForLockWaiter('conversations', 2)
        await holder.commit()
      } catch (error) {
        await release(holder)
        await moving
        await sending
        throw error
      }

      assert.deepEqual(await moving, { value: { moved: 2 } })
      const sent = await sending!
      assert.equal(problemOf(sent), 'NOT_FOUND', 'the send was refused')
      assert.deepEqual(await messagesOf(low), before, 'nothing was written')
      const [row] = await conversationsOf([low])
      assert.equal(row.customer_user_id, user.id)
      await nextTurn()
      assert.lengthOf(seen, 0, 'no signal was sent')
    } finally {
      stop()
      await cleanup(made)
    }
  })

  test('T-SHOP-020 a send that holds the row first lands before the move, which then moves the conversation with the new message and its null author, and sends no signal of its own', async ({
    assert,
  }) => {
    const made = newMade()
    const { seen, stop } = listen()
    try {
      const shop = await newShop(made)
      const user = await newUser(made)
      const x = await newBrowser(made)
      const [low, high] = ascendingIds(2)
      await chatsWithIds(shop.shopId, user.email, [low, high], [x.id, null])
      const before = await messagesOf(low)
      const clientMessageId = randomUUID()

      // The send, half way: it has the conversation's row and has written its message.
      const holder = await db.transaction()
      let moving: Promise<Outcome<{ moved: number }>> | undefined
      try {
        const conversation = await conversationInScope(
          { customer: { kind: 'guest', visitorId: x.id, verifiedEmail: null, openedIds: [] } },
          low,
          { client: holder, lock: true }
        )
        assert.isNotNull(conversation)
        await appendMessage(holder, conversation!, {
          side: 'customer',
          authorUserId: null,
          clientMessageId,
          body: 'Just before',
        })
        moving = settled(adoptGuestConversations(user.id))
        await waitForLockWaiter('conversations')
        await holder.commit()
      } catch (error) {
        await release(holder)
        await moving
        throw error
      }

      assert.deepEqual(await moving, { value: { moved: 2 } })
      const after = await messagesOf(low)
      assert.lengthOf(after, before.length + 1, 'the message landed')
      const landed = after.find((message) => message.client_message_id === clientMessageId)
      assert.isNotNull(landed)
      assert.isNull(landed.author_user_id, 'a guest’s message has no author, moved or not')
      for (const message of before) {
        assert.deepEqual(
          after.find((found) => found.id === message.id),
          message,
          'the messages of before are as they were'
        )
      }
      const [row] = await conversationsOf([low])
      assert.equal(row.customer_user_id, user.id)
      // The send's two signals are the only ones: the move sent none.
      await nextTurn()
      assert.deepEqual(
        seen.map((signal) => signal.channel).sort(),
        [`chat/conversations/${low}`, `chat/shops/${shop.shopId}`].sort()
      )
    } finally {
      stop()
      await cleanup(made)
    }
  })
})

test.group(
  'T-SHOP-020 a start whose newest conversation leaves its caller while it waits',
  (group) => {
    group.setup(async () => {
      await useJobBoss()
    })
    // As the start of a browser that has a row and no verified email, with a contact for a creation.
    function startOf(
      made: Made,
      shop: OwnerShop,
      browser: ChatVisitor,
      overrides: Partial<StartConversationCommand> = {}
    ): StartConversationCommand {
      return {
        customer: { kind: 'guest', visitorId: browser.id, verifiedEmail: null, openedIds: [] },
        guest: { name: 'Sita Shrestha', email: 'sita@example.com' },
        guestOrderNumbers: [],
        origin: { tokenHash: browser.hash, network: networkOf(made) },
        shopSlug: shop.slug,
        entryPoint: 'cart',
        item: null,
        clientMessageId: randomUUID(),
        body: 'Is it still there?',
        ...overrides,
      }
    }

    // As the move gives the conversation to the account, in the transaction a test holds open.
    const giveTo =
      (conversationId: string, userId: string) => async (trx: TransactionClientContract) => {
        await trx.from('conversations').where('id', conversationId).update({
          customer_user_id: userId,
          guest_name: null,
          guest_email: null,
          started_visitor_id: null,
          guest_age_confirmed_at: null,
          guest_notice_version: null,
        })
      }

    test('T-SHOP-020 it goes on with the next conversation it still reaches: that one is written in, no conversation is made, and no point is taken', async ({
      assert,
    }) => {
      const made = newMade()
      try {
        const shop = await newShop(made)
        const user = await newUser(made)
        const x = await newBrowser(made)
        const [older, newest] = ascendingIds(2)
        // The newest message is on `newest`, whatever its ID.
        await guestChat(shop.shopId, {
          id: newest,
          started_visitor_id: x.id,
          last_message_at: new Date(Date.UTC(2026, 10, 1, 11)),
          last_customer_message_at: new Date(Date.UTC(2026, 10, 1, 11)),
        })
        await guestChat(shop.shopId, {
          id: older,
          started_visitor_id: x.id,
          last_message_at: new Date(Date.UTC(2026, 10, 1, 10)),
          last_customer_message_at: new Date(Date.UTC(2026, 10, 1, 10)),
        })
        const command = startOf(made, shop, x)

        const trx = await db.transaction()
        const outcome = await commitWhileWaiting(trx, {
          write: giveTo(newest, user.id),
          request: () => settled(startConversation(command)),
          relation: 'conversations',
        })

        assert.isFalse('error' in outcome, JSON.stringify(outcome))
        const started = (outcome as { value: { created: boolean; conversationId: string } }).value
        assert.isFalse(started.created, 'a conversation was reused')
        assert.equal(started.conversationId, older, 'the next one the caller still reaches')
        const rows = await db.from('conversations').where('shop_id', shop.shopId)
        assert.lengthOf(rows, 2, 'none was made')
        const texts = await db
          .from('conversation_messages')
          .where('conversation_id', older)
          .where('client_message_id', command.clientMessageId)
        assert.lengthOf(texts, 1, 'the message is in the older conversation')
        const given = await db.from('conversations').where('id', newest).firstOrFail()
        assert.equal(given.customer_user_id, user.id)
        assert.isNull(await pointsOf('chat_start_guest', x.hash.toString('hex')))
        assert.isNull(await pointsOf('chat_start_guest_ip', command.origin!.network))
      } finally {
        await cleanup(made)
      }
    })

    test('T-SHOP-020 it makes a new conversation when it has no other, and takes no point of the start limits, since it took none before', async ({
      assert,
    }) => {
      const made = newMade()
      try {
        const shop = await newShop(made)
        const user = await newUser(made)
        const x = await newBrowser(made)
        const [only] = ascendingIds(1)
        await guestChat(shop.shopId, { id: only, started_visitor_id: x.id })
        const command = startOf(made, shop, x)

        const trx = await db.transaction()
        const outcome = await commitWhileWaiting(trx, {
          write: giveTo(only, user.id),
          request: () => settled(startConversation(command)),
          relation: 'conversations',
        })

        assert.isFalse('error' in outcome, JSON.stringify(outcome))
        const started = (outcome as { value: { created: boolean; conversationId: string } }).value
        assert.isTrue(started.created, 'a new conversation was made')
        assert.notEqual(started.conversationId, only)
        const rows = await db.from('conversations').where('shop_id', shop.shopId).orderBy('id')
        assert.lengthOf(rows, 2)
        const fresh = rows.find((row) => row.id === started.conversationId)
        assert.equal(fresh.started_visitor_id, x.id)
        assert.equal(fresh.guest_email, 'sita@example.com')
        assert.isNull(fresh.customer_user_id)
        // The plain read before the transaction saw the old conversation and took no point.
        assert.isNull(await pointsOf('chat_start_guest', x.hash.toString('hex')))
        assert.isNull(await pointsOf('chat_start_guest_ip', command.origin!.network))
      } finally {
        await cleanup(made)
      }
    })
  }
)

/*
 * The failures, over HTTP, since the answer, the cookie and the log line are the subject. A step
 * fails because a row is held past the 5-second lock timeout of `withTx`, which takes the two
 * tests that show the lost race a few seconds each, or because a trigger refuses it (`REFUSALS`),
 * which answers at once.
 */
type Answer = Awaited<ReturnType<typeof postJson>>

async function signInOver(made: Made, user: { email: string }, browser: ChatVisitor | null) {
  const client = await guest(randomIPv4())
  made.logins.push({ email: user.email, ip: client.ip })
  let answer: Answer | undefined
  const lines = await captureLogs(async () => {
    answer = await postJson(
      client,
      LOG_IN_PATH,
      { email: user.email, password: FACTORY_PASSWORD },
      withChatCookie(client, browser?.token ?? null)
    )
  })
  return { answer: answer!, lines }
}

// The one line of `event`, which holds the error's class and SQLSTATE and nothing else.
function failureOf(assert: Assert, lines: readonly LogLine[], event: string, answer: Answer) {
  const found = lines.filter((line) => line.fields.event === event)
  assert.lengthOf(found, 1, event)
  assert.deepEqual(Object.keys(found[0].fields).sort(), ['error_class', 'event', 'sql_state'])
  assert.equal(found[0].request_id, answer.headers.get('x-request-id'))
  return found[0]
}

const clearsCookie = (answer: Answer) =>
  answer.headers
    .getSetCookie()
    .some((line) => /^(__Host-)?dn_chat=;/.test(line) && /Expires=Thu, 01 Jan 1970/i.test(line))

// The verified email of the one browser whose row the trigger of `delete` refuses to delete.
const REFUSED_EMAIL = 'zz-refuse-forget@example.com'

/*
 * The statements of a trigger, made as the migrator, that refuses one step of a sign-in with an
 * error of SQLSTATE P0001, which is no lost race: `delete`, the delete of the row of the browser
 * with `REFUSED_EMAIL`, and `move`, the update that gives a guest conversation of this spec's
 * addresses (`PREFIX`) to an account. They replace what a killed run left behind.
 */
const REFUSALS = {
  delete: {
    create: [
      `CREATE OR REPLACE FUNCTION zz_refuse_forget_chat_visitor() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'refused' USING ERRCODE = 'P0001'; END $$`,
      `CREATE OR REPLACE TRIGGER zz_refuse_forget_chat_visitor BEFORE DELETE ON chat_visitors
         FOR EACH ROW WHEN (OLD.verified_email = 'zz-refuse-forget@example.com')
         EXECUTE FUNCTION zz_refuse_forget_chat_visitor()`,
    ],
    drop: [
      'DROP TRIGGER IF EXISTS zz_refuse_forget_chat_visitor ON chat_visitors',
      'DROP FUNCTION IF EXISTS zz_refuse_forget_chat_visitor()',
    ],
  },
  move: {
    create: [
      `CREATE OR REPLACE FUNCTION zz_refuse_move_conversation() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'refused' USING ERRCODE = 'P0001'; END $$`,
      `CREATE OR REPLACE TRIGGER zz_refuse_move_conversation BEFORE UPDATE ON conversations
         FOR EACH ROW WHEN (OLD.customer_user_id IS NULL AND NEW.customer_user_id IS NOT NULL
                            AND OLD.guest_email::text LIKE 'conc-adopt-%')
         EXECUTE FUNCTION zz_refuse_move_conversation()`,
    ],
    drop: [
      'DROP TRIGGER IF EXISTS zz_refuse_move_conversation ON conversations',
      'DROP FUNCTION IF EXISTS zz_refuse_move_conversation()',
    ],
  },
} as const

/*
 * Runs `run` while the trigger of `step` is in place, and drops it afterwards, also when `run`
 * throws: it would refuse the clean-up too.
 */
async function whileRefused<T>(step: keyof typeof REFUSALS, run: () => Promise<T>) {
  const migrator = db.connection(MIGRATOR_CONNECTION)
  try {
    for (const statement of REFUSALS[step].create) await migrator.rawQuery(statement)
    return await run()
  } finally {
    for (const statement of REFUSALS[step].drop) await migrator.rawQuery(statement)
  }
}

test.group('T-SHOP-020 a step that fails never fails the sign-in or the confirmation', (group) => {
  let sessionsBefore: ReadonlySet<string>
  group.each.setup(async () => {
    sessionsBefore = await anonymousSessionIds()
  })

  test('T-SHOP-020 with the browser’s row held past the lock timeout, the sign-in answers 200, clears the cookie, logs a warning of the class and SQLSTATE, and still moves the chats', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const shop = await newShop(made)
      const user = await newUser(made)
      const x = await newBrowser(made)
      const [chat] = ascendingIds(1)
      await chatsWithIds(shop.shopId, user.email, [chat], [x.id])

      const holder = await db.transaction()
      await holder.rawQuery('SELECT id FROM chat_visitors WHERE id = ? FOR UPDATE', [x.id])
      const { answer, lines } = await whileHolding(holder, () => signInOver(made, user, x))

      assert.equal(answer.status, 200, answer.text)
      assert.isTrue(clearsCookie(answer), 'the cookie is cleared all the same')
      const failure = failureOf(assert, lines, 'chat.browser_forget_failed', answer)
      assert.equal(failure.level, 'warn', 'a lost lock race')
      assert.equal(failure.fields.sql_state, '55P03')
      assert.isUndefined(lines.find((line) => line.fields.event === 'chat.move_failed'))
      const logged = JSON.stringify(
        lines.filter((line) => String(line.fields.event).startsWith('chat.'))
      )
      for (const secret of [user.email, x.token]) assert.notInclude(logged, secret)

      // The row stays, and the move ran whatever the delete did: the chat is the account's.
      assert.isNotNull(await db.from('chat_visitors').where('id', x.id).first())
      const [row] = await conversationsOf([chat])
      assert.equal(row.customer_user_id, user.id)
    } finally {
      await cleanup(made, sessionsBefore)
    }
  }).timeout(30_000)

  test('T-SHOP-020 with a conversation held past the lock timeout, the sign-in answers 200, clears the cookie and deletes the row, logs a warning, moves nothing, and the next sign-in moves the chats', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const shop = await newShop(made)
      const user = await newUser(made)
      const x = await newBrowser(made)
      const z = await newBrowser(made)
      const ids = ascendingIds(2)
      // The one the browser did not start is held, so only the move meets it.
      await chatsWithIds(shop.shopId, user.email, ids, [x.id, z.id])

      const holder = await holderOf(ids[1])
      const { answer, lines } = await whileHolding(holder, () => signInOver(made, user, x))

      assert.equal(answer.status, 200, answer.text)
      assert.isTrue(clearsCookie(answer))
      const failure = failureOf(assert, lines, 'chat.move_failed', answer)
      assert.equal(failure.level, 'warn')
      assert.equal(failure.fields.sql_state, '55P03')
      assert.isUndefined(lines.find((line) => line.fields.event === 'chat.browser_forget_failed'))
      const logged = JSON.stringify(
        lines.filter((line) => String(line.fields.event).startsWith('chat.'))
      )
      for (const secret of [user.email, x.token]) assert.notInclude(logged, secret)

      assert.isNull(await db.from('chat_visitors').where('id', x.id).first(), 'the delete ran')
      for (const row of await conversationsOf(ids)) assert.isNull(row.customer_user_id)

      // Nothing holds them now: the next sign-in, from a browser with no cookie, moves both.
      const next = await signInOver(made, user, null)
      assert.equal(next.answer.status, 200, next.answer.text)
      for (const row of await conversationsOf(ids)) assert.equal(row.customer_user_id, user.id)
    } finally {
      await cleanup(made, sessionsBefore)
    }
  }).timeout(30_000)

  test('T-SHOP-020 with the move refused by the database, confirmEmail answers 200 with the status alone, logs an error of the class and SQLSTATE, moves nothing, and the same link again moves the chats', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const shop = await newShop(made)
      const user = await newUser(made, true)
      const x = await newBrowser(made)
      const [chat] = ascendingIds(1)
      await chatsWithIds(shop.shopId, user.email, [chat], [x.id])
      const raw = randomBytes(32).toString('base64url')
      await db.table('user_tokens').insert({
        user_id: user.id,
        purpose: 'email_verification',
        token_hash: createHash('sha256').update(raw).digest(),
        expires_at: db.raw(`now() + interval '1 day'`),
      })
      const client = await guest(randomIPv4())

      const { answer, lines } = await whileRefused('move', async () => {
        let confirmed: Answer | undefined
        const logged = await captureLogs(async () => {
          confirmed = await postJson(client, CONFIRM_PATH, { token: raw })
        })
        return { answer: confirmed!, lines: logged }
      })

      assert.equal(answer.status, 200, answer.text)
      assert.deepEqual(answer.body, { data: { status: 'active' } })
      const failure = failureOf(assert, lines, 'chat.move_failed', answer)
      assert.equal(failure.level, 'error', 'anything but a lost race is an error')
      assert.equal(failure.fields.sql_state, 'P0001')
      assert.isUndefined(lines.find((line) => line.fields.event === 'chat.browser_forget_failed'))
      for (const secret of [user.email, 'refused']) {
        assert.notInclude(JSON.stringify(failure), secret)
      }
      const [held] = await conversationsOf([chat])
      assert.isNull(held.customer_user_id, 'nothing moved')
      const account = await db.from('users').where('id', user.id).firstOrFail()
      assert.equal(account.status, 'active', 'the confirmation itself went through')

      const again = await postJson(client, CONFIRM_PATH, { token: raw })
      assert.equal(again.status, 200, again.text)
      const [moved] = await conversationsOf([chat])
      assert.equal(moved.customer_user_id, user.id)
    } finally {
      await cleanup(made, sessionsBefore)
    }
  })

  test('T-SHOP-020 a delete that the database refuses is logged at error, and the sign-in answers 200, clears the cookie and still moves the chats', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const shop = await newShop(made)
      const user = await newUser(made)
      const x = await newBrowser(made, REFUSED_EMAIL)
      const [chat] = ascendingIds(1)
      await chatsWithIds(shop.shopId, user.email, [chat], [x.id])

      const { answer, lines } = await whileRefused('delete', () => signInOver(made, user, x))

      assert.equal(answer.status, 200, answer.text)
      assert.isTrue(clearsCookie(answer))
      const failure = failureOf(assert, lines, 'chat.browser_forget_failed', answer)
      assert.equal(failure.level, 'error', 'anything but a lost race is an error')
      assert.equal(failure.fields.sql_state, 'P0001')
      assert.notInclude(JSON.stringify(failure), 'refused')
      assert.isNotNull(await db.from('chat_visitors').where('id', x.id).first())
      const [row] = await conversationsOf([chat])
      assert.equal(row.customer_user_id, user.id)
    } finally {
      await cleanup(made, sessionsBefore)
    }
  }).timeout(30_000)
})
