import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { PostgreConfig } from '@adonisjs/lucid/types/database'
import { UserFactory } from '#database/factories/user_factory'
import { startConversation } from '#modules/messaging/actions/start_conversation'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import { pointsOf } from '#tests/support/chat_guests'
import { purgeOwnerShop } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { forgetKeys } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-SEC-051, the limit on an account's new conversations (`chat_start_user`, docs/06 §9.1; chat
 * part C6) when starts run at once, committed for real on separate connections (docs/10 §3.3).
 * Each call is the action's, so each is a request of its own.
 *
 * - two starts at once that make one conversation leave one point: both may take one, since the
 *   plain read sees no conversation yet, and the one that makes none gives it back;
 * - more starts at once than the pool has connections are all answered: no limiter call, which
 *   takes a connection of its own, runs inside a start's transaction.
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

// Deletes what was committed, as the migrator, then the shop and the limiter keys.
async function remove(shop: OwnerShop, userIds: string[]) {
  await forgetChecksOfShops([shop.shopId])
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversations').where('shop_id', shop.shopId).delete()
    await trx.from('sessions').whereIn('user_id', userIds).delete()
    await trx.from('users').whereIn('id', userIds).delete()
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
      try {
        const answers = await Promise.all([start(shop, user.id), start(shop, user.id)])

        assert.deepEqual(
          answers.map((answer) => answer.created).sort(),
          [false, true],
          `round ${round}: one call created it`
        )
        assert.equal(await pointsOf('chat_start_user', user.id), 1, `round ${round}: points`)
      } finally {
        await remove(shop, [user.id])
      }
    }
  })

  test('T-SEC-051 more starts at once than the pool has connections, each of its own account, are all answered', async ({
    assert,
  }) => {
    const config = db.manager.get(db.primaryConnectionName)?.config as PostgreConfig
    const poolMax = config.pool?.max ?? 10
    const shop = await createOwnerShop()
    const userIds: string[] = []
    try {
      for (let index = 0; index < poolMax + 4; index++) {
        const user = await UserFactory.create()
        userIds.push(user.id)
      }
      let timer: NodeJS.Timeout | undefined
      const waited = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), 20_000)
      })
      const all = Promise.allSettled(userIds.map((userId) => start(shop, userId)))
      const results = await Promise.race([all, waited])
      clearTimeout(timer)

      assert.notEqual(results, 'late', `the starts did not answer within 20 s (pool of ${poolMax})`)
      assert.deepEqual(
        (results as PromiseSettledResult<unknown>[]).map((result) => result.status),
        userIds.map(() => 'fulfilled')
      )
    } finally {
      await remove(shop, userIds)
    }
  })
})
