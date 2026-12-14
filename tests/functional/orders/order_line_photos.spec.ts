import { test } from '@japa/runner'
import { variantPhotos } from '#modules/catalog/queries'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { customerOrder, orderConfirmation, trackedOrder } from '#modules/orders/queries'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { orderConfirmationJson } from '#transformers/checkout/order_confirmation_transformer'
import { customerOrderJson } from '#transformers/orders/customer_order_transformer'
import { trackedOrderJson } from '#transformers/orders/tracked_order_transformer'
import { forgetMade, insertAccountOrder, tee } from '#tests/support/checkout'
import { insertUser } from '#tests/support/schema_rows'
import { useJobBoss } from '#tests/support/jobs'

/*
 * T-UI-069 over the database: which photos a variant has, and that the tracking
 * page, the order-complete page and the account's order send a line's photo. The
 * test environment has no public media store, so only a kept photo has an address.
 */
const KEPT = 'https://media.example/p/kept-640.webp'

test.group('T-UI-069 the photos of order lines', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
  })
  group.each.teardown(forgetMade)

  test('T-UI-069 a variant’s own colour comes first, then the gallery in order', async ({
    assert,
  }) => {
    const { bm, wm } = await tee()
    const photos = await variantPhotos([bm, wm])
    const widths = (id: string) => photos.get(id)!.map((keys) => Object.keys(keys)[0])
    // The black back shot is second in the gallery and first for the black tee.
    assert.deepEqual(widths(bm), ['640', '320'])
    assert.deepEqual(widths(wm), ['320', '640'])
  })

  test('T-UI-069 the three order views send the kept photo, and null without one', async ({
    assert,
  }) => {
    const { w } = await tee()
    for (const imageUrl of [KEPT, undefined]) {
      const userId = await insertUser()
      const order = await insertAccountOrder(userId, [w.shop.shopId], {
        placedAt: new Date(),
        imageUrl,
      })
      const owner = { customerUserId: userId }
      const tracked = trackedOrderJson((await trackedOrder(order.number, owner))!)
      const confirmed = orderConfirmationJson((await orderConfirmation(order.number, owner))!)
      const mine = customerOrderJson((await customerOrder(order.number, userId))!)
      const expected = imageUrl ? { src: imageUrl, srcset: '' } : null
      assert.deepEqual(tracked.shop_orders[0].lines[0].image, expected)
      assert.deepEqual(confirmed.shop_orders[0].lines[0].image, expected)
      assert.deepEqual(mine.shop_orders[0].items[0].image, expected)
    }
  })
})
