import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import type { PostgreConfig, TransactionClientContract } from '@adonisjs/lucid/types/database'
import { UserFactory } from '#database/factories/user_factory'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import type { ChatCustomer } from '#modules/messaging/queries'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import { chatVisitor, forgetChatGuests, guestChat, pointsOf } from '#tests/support/chat_guests'
import { purgeOwnerShop, waitForLockWaiter } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { forgetKeys } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-SEC-051, the limit on an account's new conversations (`chat_start_user`, docs/06 §9.1; chat
 * part C6) when starts run at once, committed for real on separate connections (docs/10 §3.3).
 * Each call is the action's, so each is a request of its own.
 *
 * - two starts at once that make one conversation leave one point: both are held at the start's
 *   advisory lock, so both have read no conversation and taken one, and the one that makes none
 *   gives it back;
 * - more starts of accounts, then more sends of guests, and then more starts of guests that reuse a
 *   chat, at once than the pool has connections are all answered: no limiter call, which takes a
 *   connection of its own, runs inside a start's or a send's transaction.
 */

const ROUNDS = 5

const account = (userId: string): ChatCustomer => ({ kind: 'user', userId })

const browser = (visitorId: string): ChatCustomer => ({
  kind: 'guest',
  visitorId,
  verifiedEmail: null,
  openedIds: [],
})

const start = (shop: OwnerShop, customer: ChatCustomer) =>
  startConversation({
    customer,
    guest: null,
    guestOrderNumbers: [],
    origin: null,
    shopSlug: shop.slug,
    entryPoint: 'cart',
    item: null,
    clientMessageId: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
  })

// The lock of an account's starts with the shop (docs/04a §14.4 "Locks").
const lockPair = (trx: TransactionClientContract, shop: OwnerShop, userId: string) =>
  trx.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
    `chat:start:${shop.shopId}:${userId}`,
  ])

/*
 * Runs more calls at once than the pool has connections, and all answer within 20 s. `lock` takes,
 * on the migrator's connection, what each call's transaction waits for first, and lets go only once
 * every connection of the pool is inside such a transaction. A call that then asked for a second
 * connection would wait for one that nobody gives back.
 */
async function allAnswered(
  assert: Assert,
  poolMax: number,
  lock: (holder: TransactionClientContract) => Promise<unknown>,
  calls: (() => Promise<unknown>)[]
) {
  let timer: NodeJS.Timeout | undefined
  const holder = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await lock(holder)
    const settled = Promise.allSettled(calls.map((run) => run()))
    await poolWaits(holder, poolMax)
    await holder.commit()

    const waited = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), 20_000)
    })
    const results = await Promise.race([settled, waited])
    assert.notEqual(results, 'late', 'the calls did not answer within 20 s')
    assert.deepEqual(
      (results as PromiseSettledResult<unknown>[]).map((result) => result.status),
      calls.map(() => 'fulfilled')
    )
  } finally {
    clearTimeout(timer)
    if (!holder.isCompleted) await holder.rollback()
  }
}

// Until `count` connections to this database wait for a lock (at most 10 s). `pg_locks` shows every
// role's, and every database's of the server, where another test run may be waiting too.
async function poolWaits(holder: TransactionClientContract, count: number) {
  for (let tries = 0; tries < 100; tries++) {
    const result = await holder.rawQuery(
      `SELECT count(DISTINCT pid)::int AS waiting
         FROM pg_locks JOIN pg_stat_activity USING (pid)
        WHERE NOT granted AND datname = current_database()`
    )
    if (result.rows[0].waiting >= count) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`${count} connections never waited for a lock at once`)
}

// Deletes what was committed, as the migrator, then the shop and the limiter keys.
async function remove(shop: OwnerShop, userIds: string[], visitorIds: string[] = []) {
  await forgetChecksOfShops([shop.shopId])
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversations').where('shop_id', shop.shopId).delete()
    await trx.from('sessions').whereIn('user_id', userIds).delete()
    await trx.from('users').whereIn('id', userIds).delete()
    await trx.from('chat_visitors').whereIn('id', visitorIds).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(shop)
  for (const id of userIds) await forgetKeys('chat_start_user', id)
}

test.group('T-SEC-051 an account’s starts at once', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-SEC-051 two starts at once that make one conversation leave one start point', async ({
    assert,
  }) => {
    for (let round = 1; round <= ROUNDS; round++) {
      const shop = await createOwnerShop()
      const user = await UserFactory.create()
      const holder = await db.transaction()
      try {
        await lockPair(holder, shop, user.id)
        const both = Promise.all([start(shop, account(user.id)), start(shop, account(user.id))])
        await waitForLockWaiter('pg_advisory_xact_lock', 2)
        assert.equal(await pointsOf('chat_start_user', user.id), 2, `round ${round}: both took one`)
        await holder.commit()
        const answers = await both

        assert.deepEqual(
          answers.map((answer) => answer.created).sort(),
          [false, true],
          `round ${round}: one call created it`
        )
        assert.equal(await pointsOf('chat_start_user', user.id), 1, `round ${round}: points`)
      } finally {
        if (!holder.isCompleted) await holder.rollback()
        await remove(shop, [user.id])
      }
    }
  })

  test('T-SEC-051 more starts of accounts, and more sends and reusing starts of guests, at once than the pool has connections are all answered', async ({
    assert,
  }) => {
    const config = db.manager.get(db.primaryConnectionName)?.config as PostgreConfig
    const poolMax = config.pool?.max ?? 10
    const count = poolMax + 4
    const shop = await createOwnerShop()
    const userIds: string[] = []
    const guests: { visitorId: string; conversationId: string }[] = []
    try {
      for (let index = 0; index < count; index++) {
        const user = await UserFactory.create()
        userIds.push(user.id)
        const visitor = await chatVisitor()
        const chat = await guestChat(shop.shopId, { started_visitor_id: visitor.id })
        guests.push({ visitorId: visitor.id, conversationId: chat.id })
      }

      await allAnswered(
        assert,
        poolMax,
        async (holder) => {
          for (const userId of userIds) await lockPair(holder, shop, userId)
        },
        userIds.map((userId) => () => start(shop, account(userId)))
      )
      await allAnswered(
        assert,
        poolMax,
        (holder) =>
          holder
            .from('conversations')
            .whereIn(
              'id',
              guests.map((made) => made.conversationId)
            )
            .forUpdate(),
        guests.map(
          ({ visitorId, conversationId }) =>
            () =>
              sendMessage({
                customer: browser(visitorId),
                conversationId,
                clientMessageId: randomUUID(),
                body: 'Is M in stock?',
              })
        )
      )
      await allAnswered(
        assert,
        poolMax,
        (holder) =>
          holder
            .from('chat_visitors')
            .whereIn(
              'id',
              guests.map((made) => made.visitorId)
            )
            .forUpdate(),
        guests.map(
          ({ visitorId }) =>
            () =>
              start(shop, browser(visitorId))
        )
      )
    } finally {
      await remove(
        shop,
        userIds,
        guests.map((guest) => guest.visitorId)
      )
      await forgetChatGuests()
    }
  })
})
