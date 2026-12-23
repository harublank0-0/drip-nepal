import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { JOB_SCHEMA } from '#modules/platform/jobs'
import { setSetting } from '#tests/support/checkout'
import { waitForLockWaiter } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { queued, useJobBoss } from '#tests/support/jobs'
import { insertGuestOrder, shippingAddress } from '#tests/support/schema_rows'

/*
 * T-NOT-010, one text for one order under concurrency (docs/10 §3.3; real
 * PostgreSQL): two runs of the same event at the same moment both find no row
 * yet, and the unique `dedupe_key` lets one of them make the row and its job.
 * The test holds the table against inserts until both runs wait at theirs. The
 * order is a guest's with no email, so the text is the only row.
 */

test.group('T-NOT-010 the text of an order dispatched twice at the same time', (group) => {
  let orderId: string

  group.each.setup(async () => {
    await useJobBoss()
    await setSetting('order_sms_enabled', true)
    const order = await insertGuestOrder({
      shipping_address: JSON.stringify({
        ...JSON.parse(shippingAddress()),
        recipient_phone_enc: encryptField(
          '+9779800000200',
          'orders.shipping_address.recipient_phone_enc'
        ),
      }),
    })
    orderId = order.id
    return async () => {
      await setSetting('order_sms_enabled', false)
      await db.rawQuery(`DELETE FROM ${JOB_SCHEMA}.job WHERE data ->> 'order_id' = ?`, [orderId])
      const migrator = db.connection(MIGRATOR_CONNECTION)
      await migrator
        .from('notification_deliveries')
        .where('dedupe_key', 'like', `${orderId}:%`)
        .delete()
      await migrator.from('orders').where('id', orderId).delete()
    }
  })

  test('T-NOT-010 two runs at once make one row and one job', async ({ assert }) => {
    const event = {
      event: 'order.placed' as const,
      order_id: orderId,
      request_id: null,
      causation_id: null,
    }
    const holder = await db.transaction()
    let running: ReturnType<typeof dispatchNotification>[] = []
    try {
      await holder.rawQuery('LOCK TABLE notification_deliveries IN SHARE MODE')
      running = [dispatchNotification(event), dispatchNotification(event)]
      await waitForLockWaiter('notification_deliveries', 2)
      await holder.commit()
    } catch (error) {
      if (!holder.isCompleted) await holder.rollback()
      await Promise.allSettled(running)
      throw error
    }
    const outcomes = await Promise.all(running)

    assert.deepEqual(outcomes.map((outcome) => outcome.kind).sort(), ['dropped', 'queued'])
    const rows = await db
      .from('notification_deliveries')
      .where('dedupe_key', 'like', `${orderId}:%`)
      .select('id', 'template')
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].template, 'order.placed.sms')
    const jobs = await queued<{ order_id?: string; delivery_id: string }>('notifications.send_sms')
    const ours = jobs.filter((job) => job.data.order_id === orderId)
    assert.deepEqual(
      ours.map((job) => job.data.delivery_id),
      [rows[0].id]
    )
  })
})
