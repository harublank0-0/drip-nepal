import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { accountChat, insertUser } from '#tests/support/schema_rows'
import { useJobBoss } from '#tests/support/jobs'
import { makeCompletedOrder, makeProduct, makeShop, SHAPES } from '../load/seed_shops.js'

/*
 * The rows of the practice restore (T-OPS-035, scripts/check_backup.sh): a shop with a product, a
 * guest's order that the app itself takes to `completed` with a note of the team, an account with a
 * chat, and an anonymised account. The app writes nearly all of it, so the rows are of the shape that the
 * constraints, the triggers and the sealed columns of production give them.
 *
 * Signing in and calling the API also leaves rows in `sessions`, `rate_limits` and the job queue:
 * the three things a backup must not hold.
 */
test('T-OPS-035 the data of the practice restore', async () => {
  await useJobBoss()
  const world = await makeShop('practice', 'Practice Shop')
  const product = await makeProduct(world, SHAPES[0], 0, () => 20)
  const orderId = await makeCompletedOrder(world, product.variantIds[0], '9841000035')
  const userId = await insertUser()
  await accountChat(world.shop.shopId, userId)

  const part = await db.from('shop_orders').where('order_id', orderId).firstOrFail()
  await db.table('shop_order_comments').insert({
    shop_id: world.shop.shopId,
    shop_order_id: part.id,
    audience: 'team',
    author_type: 'shop',
    author_user_id: userId,
    body: 'A note of the practice restore',
  })

  const id = randomUUID()
  await db.table('users').insert({
    id,
    email: `deleted-${id}@anonymized.invalid`,
    status: 'anonymized',
    anonymized_at: new Date(),
  })
})
