import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { productPath } from '#tests/support/catalog'
import { forgetMade, placedAccountOrder } from '#tests/support/checkout'
import { send } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'
import { act } from '#tests/support/storefront_products'

/*
 * T-ORD-105 (docs/04 §16.2, INV-08): an order reads as it was placed. After the shop renames the
 * product, changes its prices, takes it off sale and archives it, the customer's order and the
 * seller's order still have the titles, options and amounts of the day it was placed.
 */
test.group('T-ORD-105 an order after its product changes', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
  })
  group.each.teardown(forgetMade)

  test('T-ORD-105 a rename, a new price and an archive change neither the customer’s nor the seller’s order', async ({
    assert,
  }) => {
    const { w, made, client, number } = await placedAccountOrder()
    const read = async () => {
      const mine = await send(client.browser, 'GET', `/api/v1/me/orders/${number}`)
      const sellers = await send(
        w.owner,
        'GET',
        `/api/v1/seller/shops/${w.shop.slug}/orders/${number}-1`
      )
      assert.deepEqual([mine.status, sellers.status], [200, 200], mine.text + sellers.text)
      return { mine: mine.body.data, sellers: sellers.body.data }
    }
    const before = await read()
    const { title } = await db.from('products').where('id', made.productId).firstOrFail()
    assert.include(JSON.stringify(before.mine), title)
    assert.include(JSON.stringify(before.sellers), title)

    const { version } = await db.from('products').where('id', made.productId).firstOrFail()
    const renamed = await send(
      w.owner,
      'PATCH',
      productPath(w.shop.slug, made.productId),
      { title: 'Another name altogether' },
      { 'If-Match': `"${version}"` }
    )
    assert.equal(renamed.status, 200, renamed.text)
    await db
      .from('product_variants')
      .where('product_id', made.productId)
      .update({ price_minor: 999900, compare_at_price_minor: null })
    const archived = await act(w, made.productId, 'archive')
    assert.equal(archived.status, 200, archived.text)

    assert.deepEqual(await read(), before)
  })
})
