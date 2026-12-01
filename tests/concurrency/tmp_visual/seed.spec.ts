// THROWAWAY (not committed): seeds dripnepal_test for a manual browser walk-through of /checkout.
import { test } from '@japa/runner'
import { writeFileSync } from 'node:fs'
import db from '@adonisjs/lucid/services/db'
import { UserFactory } from '#database/factories/user_factory'
import { world } from '#tests/support/catalog'
import { giveAccountPhone, savedAddress } from '#tests/support/checkout'
import { signIn } from '#tests/support/courier_http'
import { randomIPv4 } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { publishedTee } from '#tests/support/storefront_products'

test.group('tmp visual seed', () => {
  test('seed', async () => {
    await useJobBoss()
    const w = await world()
    const tee = await publishedTee(w)
    const shopper = await UserFactory.merge({ email: 'shopper@example.com', passwordHash: 'Visual-check-2026' }).create()
    await giveAccountPhone(shopper.id)
    const client = { browser: await signIn(shopper.id), ip: randomIPv4() }
    void client
    void savedAddress
    const nophone = await UserFactory.merge({ email: 'nophone@example.com', passwordHash: 'Visual-check-2026' }).create()
    const product = await db.from('products').where('id', tee.productId).first()
    writeFileSync(
      'tmp/visual_seed.json',
      JSON.stringify({ tee: { ...tee, variants: Object.fromEntries(tee.variants) }, shop: w.shop, shopper: shopper.email, nophone: nophone.email, product }, null, 2)
    )
  })
})
