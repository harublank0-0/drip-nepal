import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { sendSms } from '#modules/notifications/jobs/send_sms'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'
import { waitForLockWaiter, purgeOwnerShop } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import {
  insertLocation,
  insertUser,
  orderValues,
  shippingAddress,
  shopOrderValues,
} from '#tests/support/schema_rows'
import { setSetting } from '#tests/support/checkout'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'
import { captureTexts } from '#tests/support/sms'

/*
 * T-NOT-012, the daily limit under concurrency (docs/10 §3.3; real
 * PostgreSQL): several claims of texts at the same moment cannot together pass
 * `order_sms_per_day`, because each claim counts and marks its row under one
 * advisory lock. The test holds every text's row, so that all the claims are
 * under way before the first can count, and then lets them go.
 */

const CLAIMS = 4

test.group('T-NOT-012 the daily limit with claims at the same time', (group) => {
  let shop: OwnerShop
  let texts: ReturnType<typeof captureTexts>
  const users: string[] = []
  const orders: string[] = []
  const deliveries: string[] = []

  group.each.setup(async () => {
    await insertLocation()
    shop = await createOwnerShop()
    texts = captureTexts()
    await setSetting('order_sms_enabled', true)
    await setSetting('order_sms_per_day', 1)
    return async () => {
      texts.restore()
      await setSetting('order_sms_enabled', false)
      await setSetting('order_sms_per_day', 300)
      const migrator = db.connection(MIGRATOR_CONNECTION)
      await migrator.from('notification_deliveries').whereIn('id', deliveries.splice(0)).delete()
      const made = orders.splice(0)
      await migrator.from('shop_orders').whereIn('order_id', made).delete()
      await migrator.from('orders').whereIn('id', made).delete()
      await migrator.from('users').whereIn('id', users.splice(0)).delete()
      await purgeOwnerShop(shop)
    }
  })

  // An order for a number of its own, with its text's `queued` row.
  async function queuedText(index: number) {
    const phone = `+97798000001${String(index).padStart(2, '0')}`
    const userId = await insertUser()
    users.push(userId)
    const [order] = await db
      .table('orders')
      .insert(
        orderValues(userId, {
          shipping_address: JSON.stringify({
            ...JSON.parse(shippingAddress()),
            recipient_name_enc: encryptField(
              'Sita Shrestha',
              'orders.shipping_address.recipient_name_enc'
            ),
            recipient_phone_enc: encryptField(phone, 'orders.shipping_address.recipient_phone_enc'),
          }),
        })
      )
      .returning(['id', 'number'])
    orders.push(order.id)
    await db
      .table('shop_orders')
      .insert(shopOrderValues(order.id, shop.shopId, `${order.number}-1`))
    const [row] = await db
      .table('notification_deliveries')
      .insert({
        dedupe_key: `${order.id}:order.placed.sms:${randomUUID()}`,
        channel: 'sms',
        template: 'order.placed.sms',
        to_address_hash: keyedHash(hmacKeys.notifyAddress.release(), phone),
      })
      .returning('id')
    deliveries.push(row.id)
    return {
      delivery_id: row.id as string,
      event: 'order.placed' as const,
      order_id: order.id as string,
      request_id: null,
      causation_id: null,
    }
  }

  test('T-NOT-012 four claims at once send one text where the daily limit is one', async ({
    assert,
  }) => {
    const jobs = []
    for (let index = 0; index < CLAIMS; index++) jobs.push(await queuedText(index))

    const holder = await db.transaction()
    let running: ReturnType<typeof sendSms>[] = []
    try {
      await holder.rawQuery(
        'SELECT id FROM notification_deliveries WHERE id = ANY(?::uuid[]) FOR UPDATE',
        [jobs.map((job) => job.delivery_id)]
      )
      running = jobs.map((job) => sendSms(job))
      // One claim waits on its row and the others on the lock of the claims (or, without
      // that lock, each on its row): either way all four are under way.
      await waitForLockWaiter('', CLAIMS)
      await holder.commit()
    } catch (error) {
      if (!holder.isCompleted) await holder.rollback()
      await Promise.allSettled(running)
      throw error
    }
    const outcomes = await Promise.all(running)

    assert.lengthOf(
      outcomes.filter((outcome) => outcome.kind === 'sent'),
      1
    )
    assert.deepEqual(
      outcomes.flatMap((outcome) => (outcome.kind === 'failed' ? [outcome.reason] : [])),
      ['daily_limit', 'daily_limit', 'daily_limit']
    )
    assert.lengthOf(texts.fake.sent, 1)
  })
})
