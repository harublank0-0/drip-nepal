import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { storefrontProduct } from '#modules/catalog/queries'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { customerOrder, orderConfirmation, trackedOrder } from '#modules/orders/queries'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { storefrontProductPageJson } from '#transformers/catalog/storefront_transformer'
import { orderConfirmationJson } from '#transformers/checkout/order_confirmation_transformer'
import { customerOrderJson } from '#transformers/orders/customer_order_transformer'
import { trackedOrderJson } from '#transformers/orders/tracked_order_transformer'
import { forgetMade, insertAccountOrder, tee } from '#tests/support/checkout'
import { useJobBoss } from '#tests/support/jobs'
import { insertUser } from '#tests/support/schema_rows'

/*
 * T-SHOP-119, what customers get (01 AC-FR-SHOP-003-4): the product page and
 * the three order views send the shop's social handles as they are now, each
 * null until the shop fills it in. The pages build the links from them
 * (T-UI-070).
 */
const NONE = { whatsapp: null, instagram: null, tiktok: null, facebook: null }
const FILLED = {
  whatsapp: '+9779812345678',
  instagram: 'drip.nepal',
  tiktok: null,
  facebook: 'dripnepal',
}

test.group('T-SHOP-119 the shop’s social links on customer pages', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-119 the product page and every order view send them, as they are now', async ({
    assert,
  }) => {
    const { w, made } = await tee()
    const userId = await insertUser()
    const order = await insertAccountOrder(userId, [w.shop.shopId], { placedAt: new Date() })
    const owner = { customerUserId: userId }

    async function sent() {
      const product = (await storefrontProduct(made.publicId))!
      const tracked = trackedOrderJson((await trackedOrder(order.number, owner))!)
      const confirmed = orderConfirmationJson((await orderConfirmation(order.number, owner))!)
      const mine = customerOrderJson((await customerOrder(order.number, userId))!)
      return [
        storefrontProductPageJson(product, '').shop.social,
        tracked.shop_orders[0].shop_social,
        confirmed.shop_orders[0].shop_social,
        mine.shop_orders[0].shop_social,
      ]
    }

    assert.deepEqual(await sent(), [NONE, NONE, NONE, NONE])
    // Filled in after the order was placed: the pages show the shop's links of today.
    await db.from('shops').where('id', w.shop.shopId).update({
      whatsapp_e164: FILLED.whatsapp,
      instagram_handle: FILLED.instagram,
      facebook_page: FILLED.facebook,
    })
    assert.deepEqual(await sent(), [FILLED, FILLED, FILLED, FILLED])
  })
})
