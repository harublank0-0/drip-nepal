import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { addShopOrderComment } from '#modules/orders/actions/add_shop_order_comment'
import { syncCourierCommentsJob } from '#modules/orders/jobs/sync_courier_comments'
import { fakeCourier, type FakeCourier } from '#tests/support/courier'
import { useJobBoss } from '#tests/support/jobs'
import { commentRows, parcelWithCourier } from '#tests/support/order_comments'

/*
 * T-FUL-118, committed for real on separate connections (docs/10 §3.3; docs/05 §4.4, §6.3
 * "Comments"; docs/03 §9; vendor workspace part V4b): a comment that is being written while the
 * job of its parcel starts. Its own send was folded into that job (`stately`, one a parcel), so the
 * job must wait for the writer and find the comment: else nothing would post it until the poll.
 */
test.group('T-FUL-118 a comment and the job of its parcel', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-FUL-118 the job waits for a comment that is being written, and posts it', async ({
    assert,
  }) => {
    const world = await parcelWithCourier()
    const job = { shipment_id: world.shipmentId, shop_id: world.shopId }
    let run: Promise<unknown> = Promise.resolve()
    await db.transaction(async (trx) => {
      // The writer's own locks and row, held open (`addShopOrderComment`, `lockShipmentChain`).
      await trx.from('shipments').where('id', world.shipmentId).forUpdate().first()
      await trx.table('shop_order_comments').insert({
        shop_id: world.shopId,
        shop_order_id: world.shopOrder.id,
        shipment_id: world.shipmentId,
        audience: 'courier',
        author_type: 'shop',
        author_user_id: world.ownerId,
        body: 'Second floor',
        posting_state: 'pending',
      })
      run = syncCourierCommentsJob(job, { requestId: null })
      await new Promise((resolve) => setTimeout(resolve, 300))
      assert.lengthOf(courier.calls, 0, 'the job read before the comment was there')
    })
    await run
    const [row] = await commentRows(world)
    assert.equal(row.posting_state, 'posted')
  })

  test('T-FUL-118 many at once are each written once, and one job posts them all', async ({
    assert,
  }) => {
    const world = await parcelWithCourier()
    const words = ['one', 'two', 'three', 'four']
    await Promise.all(
      words.map((body) =>
        addShopOrderComment(
          {
            shopId: world.shopId,
            shopOrderNumber: world.shopOrder.number,
            audience: 'courier',
            body,
          },
          {
            actor: {
              type: 'shop_member',
              userId: world.ownerId,
              role: `shop:${world.shopId}:owner`,
              requestId: null,
            },
            idempotency: null,
            present: (comment) => comment,
          }
        )
      )
    )
    await syncCourierCommentsJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId },
      { requestId: null }
    )
    const rows = await commentRows(world)
    assert.sameMembers(
      rows.map((row) => row.body),
      words
    )
    assert.isTrue(rows.every((row) => row.posting_state === 'posted'))
    const posts = courier.calls.filter((call) => call.method === 'postComment')
    assert.lengthOf(posts, words.length)
  })
})
