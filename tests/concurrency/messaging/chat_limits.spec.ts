import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import type { PostgreConfig } from '@adonisjs/lucid/types/database'
import { UserFactory } from '#database/factories/user_factory'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { startConversation } from '#modules/messaging/actions/start_conversation'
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
 * - more starts of accounts, and then more sends of guests, at once than the pool has connections
 *   are all answered: no limiter call, which takes a connection of its own, runs inside a start's
 *   or a send's transaction.
 */

const ROUNDS = 5

const start = (shop: OwnerShop, userId: string) =>
  startConversation({
    customer: { kind: 'user', userId },
    guest: null,
    guestOrderNumbers: [],
    origin: null,
    shopSlug: shop.slug,
    entryPoint: 'cart',
    item: null,
    clientMessageId: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
  })

// Runs the calls at once: all answer within 20 s.
async function allAnswered(assert: Assert, calls: (() => Promise<unknown>)[]) {
  let timer: NodeJS.Timeout | undefined
  const waited = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), 20_000)
  })
  const results = await Promise.race([Promise.allSettled(calls.map((run) => run())), waited])
  clearTimeout(timer)
  assert.notEqual(results, 'late', 'the calls did not answer within 20 s')
  assert.deepEqual(
    (results as PromiseSettledResult<unknown>[]).map((result) => result.status),
    calls.map(() => 'fulfilled')
  )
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
        await holder.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
          `chat:start:${shop.shopId}:${user.id}`,
        ])
        const both = Promise.all([start(shop, user.id), start(shop, user.id)])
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

  test('T-SEC-051 more starts of accounts, and more sends of guests, at once than the pool has connections are all answered', async ({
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
        const browser = await chatVisitor()
        const chat = await guestChat(shop.shopId, { started_visitor_id: browser.id })
        guests.push({ visitorId: browser.id, conversationId: chat.id })
      }

      await allAnswered(
        assert,
        userIds.map((userId) => () => start(shop, userId))
      )
      await allAnswered(
        assert,
        guests.map(
          ({ visitorId, conversationId }) =>
            () =>
              sendMessage({
                customer: { kind: 'guest', visitorId, verifiedEmail: null, openedIds: [] },
                conversationId,
                clientMessageId: randomUUID(),
                body: 'Is M in stock?',
              })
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
