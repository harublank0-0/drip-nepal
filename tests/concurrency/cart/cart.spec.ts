import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { ProductFactory } from '#database/factories/product_factory'
import { UserFactory } from '#database/factories/user_factory'
import { DomainError } from '#exceptions/domain_error'
import { addCartItem } from '#modules/cart/actions/add_cart_item'
import type { CartOwner } from '#modules/cart/domain/cart_owner'
import { guestTokenHash, newGuestToken } from '#modules/cart/domain/guest_token'
import { purgeOwnerShop } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * The cart where real commits matter (docs/10 §3.3; docs/04a §10.1, §10.2;
 * docs/05 §4.4 level 2; R1-S part 4a). The action `addCartItem` is called
 * directly and every call commits on its own pool connection, so the cart
 * row lock (`SELECT … FOR UPDATE` after `INSERT … ON CONFLICT DO NOTHING`)
 * is what keeps one owner's writes apart.
 * - T-CART-101: concurrent first adds by one user, and by one guest token,
 *   leave exactly one active cart with the quantities summed (and capped at
 *   10), whether the adds are of one variant or of several, and `version`
 *   one more than the number of adds. Three rounds each, a fresh owner each
 *   round. Any rejection (a 23505 from `carts_active_user_store_key`, a deadlock,
 *   a lock timeout) fails the test.
 * - T-CART-102: with 49 lines, two concurrent adds of two new variants leave
 *   exactly 50 lines, one add accepted and the other 422 `too_many`, because
 *   the line count is read under the cart lock; two concurrent adds of the
 *   same new variant are both accepted and make one line of 2.
 * Each test makes its own shop, products and users (emails under one
 * prefix), then deletes their carts, the users, and the shop with its
 * catalog (`purgeOwnerShop`), as the migrator.
 */

const PREFIX = 'conc-cart-'
const ROUNDS = 3

let shop: OwnerShop | null = null
const hashes: Buffer[] = []

async function cleanUp() {
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    const users = await trx.from('users').where('email', 'like', `${PREFIX}%`).select('id')
    const ids = users.map((user) => user.id as string)
    // cart_items go with their cart; they must go before the variants they point at.
    if (ids.length > 0) await trx.from('carts').whereIn('user_id', ids).delete()
    if (hashes.length > 0) await trx.from('carts').whereIn('guest_token_hash', hashes).delete()
    if (ids.length > 0) await trx.from('users').whereIn('id', ids).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  hashes.length = 0
  if (shop) {
    const made = shop
    shop = null
    await purgeOwnerShop(made)
  }
}

// An owner's shop with `count` published products, each with its default variant and 20 units in stock.
async function stocked(count: number): Promise<string[]> {
  shop = await createOwnerShop()
  const variantIds: string[] = []
  for (let n = 0; n < count; n++) {
    const product = await ProductFactory.merge({ shopId: shop.shopId }).apply('published').create()
    const variant = await db.from('product_variants').where('product_id', product.id).firstOrFail()
    variantIds.push(variant.id as string)
  }
  await db.from('inventory_items').whereIn('variant_id', variantIds).update({ on_hand: 20 })
  return variantIds
}

async function newUser(label: string): Promise<CartOwner> {
  const user = await UserFactory.merge({
    email: `${PREFIX}${label}-${randomUUID()}@example.com`,
  }).create()
  return { kind: 'user', userId: user.id }
}

function newGuest(): CartOwner {
  const tokenHash = guestTokenHash(newGuestToken()) as Buffer
  hashes.push(tokenHash)
  return { kind: 'guest', tokenHash }
}

const cartsOf = (owner: CartOwner) =>
  owner.kind === 'user'
    ? db.from('carts').where('user_id', owner.userId)
    : db.from('carts').where('guest_token_hash', owner.tokenHash)

const linesOf = (cartId: string) => db.from('cart_items').where('cart_id', cartId).orderBy('id')

// The rejection reasons of settled calls, for a failure message.
const reasons = (results: PromiseSettledResult<unknown>[]) =>
  results
    .flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []))
    .join('; ')

type Owners = { label: string; make: (round: number) => Promise<CartOwner> | CartOwner }
const OWNERS: Owners[] = [
  { label: 'user', make: (round) => newUser(`race-${round}`) },
  { label: 'guest token', make: () => newGuest() },
  // A store's own cart (store part S2): each test makes its shop before it asks for the owner.
  {
    label: 'user in a store',
    make: async (round) => ({ ...(await newUser(`store-${round}`)), shopId: shop!.shopId }),
  },
  { label: 'guest token in a store', make: () => ({ ...newGuest(), shopId: shop!.shopId }) },
]

test.group('T-CART-101 one active cart per owner under a creation race', (group) => {
  group.each.teardown(cleanUp)

  test('T-CART-101 T-CART-006 first adds of one token in the marketplace and in a store at once make one cart in each', async ({
    assert,
  }) => {
    const [variantId] = await stocked(1)
    for (let round = 0; round < ROUNDS; round++) {
      const owner = newGuest()
      const store: CartOwner = { ...owner, shopId: shop!.shopId }
      const results = await Promise.allSettled(
        [owner, store, owner, store, owner].map((one) =>
          addCartItem(one, { variantId, quantity: 1 })
        )
      )
      assert.equal(reasons(results), '', `round ${round}`)
      const carts = await cartsOf(owner)
      const units: Record<string, number> = {}
      for (const cart of carts) {
        assert.equal(cart.status, 'active')
        const lines = await linesOf(cart.id)
        units[cart.shop_id ?? 'marketplace'] = lines[0].quantity
      }
      assert.lengthOf(carts, 2, `round ${round}`)
      assert.deepEqual(units, { marketplace: 3, [shop!.shopId]: 2 }, `round ${round}`)
    }
  }).timeout(30_000)

  for (const { label, make } of OWNERS) {
    test(`T-CART-101 concurrent first adds of one variant by one ${label} make one active cart with the quantities summed`, async ({
      assert,
    }) => {
      const [variantId] = await stocked(1)
      for (let round = 0; round < ROUNDS; round++) {
        const owner = await make(round)
        const results = await Promise.allSettled(
          Array.from({ length: 8 }, () => addCartItem(owner, { variantId, quantity: 1 }))
        )
        assert.equal(reasons(results), '', `round ${round}`)
        const carts = await cartsOf(owner)
        assert.lengthOf(carts, 1, `round ${round}: one cart`)
        assert.equal(carts[0].status, 'active')
        // The cart starts at version 1 and each of the 8 adds adds 1.
        assert.equal(carts[0].version, 9, `round ${round}: version`)
        const lines = await linesOf(carts[0].id)
        assert.lengthOf(lines, 1, `round ${round}: one line`)
        assert.deepInclude(lines[0], { variant_id: variantId, quantity: 8 })
      }
    })

    test(`T-CART-101 concurrent adds that go above 10 leave the line at 10, for one ${label}`, async ({
      assert,
    }) => {
      const [variantId] = await stocked(1)
      for (let round = 0; round < ROUNDS; round++) {
        const owner = await make(round)
        const results = await Promise.allSettled(
          Array.from({ length: 6 }, () => addCartItem(owner, { variantId, quantity: 2 }))
        )
        assert.equal(reasons(results), '', `round ${round}`)
        const carts = await cartsOf(owner)
        assert.lengthOf(carts, 1)
        const lines = await linesOf(carts[0].id)
        assert.lengthOf(lines, 1)
        assert.equal(lines[0].quantity, 10)
        // The cart lock orders the six adds: 2, 4, 6, 8 and 10 are sums, and the sixth finds the
        // line at 10 and caps it, so exactly one answer carries the notice.
        const capped = results.flatMap((result) =>
          result.status === 'fulfilled'
            ? result.value.notices.filter((notice) => notice.kind === 'quantity_capped')
            : []
        )
        assert.lengthOf(capped, 1)
      }
    })

    test(`T-CART-101 concurrent first adds of different variants by one ${label} make one cart with one line each`, async ({
      assert,
    }) => {
      const variantIds = await stocked(4)
      const owner = await make(0)
      const results = await Promise.allSettled(
        variantIds.map((variantId) => addCartItem(owner, { variantId, quantity: 1 }))
      )
      assert.equal(reasons(results), '')
      const carts = await cartsOf(owner)
      assert.lengthOf(carts, 1)
      assert.equal(carts[0].version, 5)
      const lines = await linesOf(carts[0].id)
      assert.sameMembers(
        lines.map((line) => line.variant_id as string),
        variantIds
      )
      // Every answer is a cart of the one owner: the last to commit holds all four lines.
      const sizes = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value.shops[0].items.length] : []
      )
      assert.equal(Math.max(...sizes), 4)
    })
  }
})

test.group('T-CART-102 the 50-line cap under concurrency', (group) => {
  group.each.teardown(cleanUp)

  // A cart of `owner` with the lines of `variantIds`: the first through the action, which makes
  // the cart, the rest written directly.
  async function cartWith(owner: CartOwner, variantIds: string[]) {
    await addCartItem(owner, { variantId: variantIds[0], quantity: 1 })
    const carts = await cartsOf(owner)
    const prices = await db
      .from('product_variants')
      .whereIn('id', variantIds)
      .select('id', 'price_minor')
    const priceOf = new Map(prices.map((row) => [row.id as string, row.price_minor as number]))
    await db.table('cart_items').multiInsert(
      variantIds.slice(1).map((variantId) => ({
        cart_id: carts[0].id,
        variant_id: variantId,
        quantity: 1,
        unit_price_minor_at_add: priceOf.get(variantId),
      }))
    )
    return carts[0].id as string
  }

  test('T-CART-102 two concurrent adds of two new variants to a cart of 49 lines leave 50: one accepted, one 422 too_many', async ({
    assert,
  }) => {
    const variantIds = await stocked(51)
    for (let round = 0; round < 2; round++) {
      const owner = await newUser(`cap-${round}`)
      const cartId = await cartWith(owner, variantIds.slice(0, 49))
      assert.lengthOf(await linesOf(cartId), 49)
      const results = await Promise.allSettled([
        addCartItem(owner, { variantId: variantIds[49], quantity: 1 }),
        addCartItem(owner, { variantId: variantIds[50], quantity: 1 }),
      ])
      const accepted = results.filter((result) => result.status === 'fulfilled')
      const refused = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : []
      )
      assert.lengthOf(accepted, 1, `round ${round}: ${reasons(results)}`)
      assert.lengthOf(refused, 1)
      const error = refused[0]
      assert.instanceOf(error, DomainError)
      assert.equal((error as DomainError).problemCode, 'VALIDATION_FAILED')
      assert.deepInclude((error as DomainError).options.errors?.[0], {
        field: 'variant_id',
        code: 'too_many',
      })
      assert.lengthOf(await linesOf(cartId), 50, `round ${round}: exactly 50 lines`)
    }
  })

  test('T-CART-102 two concurrent adds of the same new variant to a cart of 49 lines both succeed and make one line of 2', async ({
    assert,
  }) => {
    const variantIds = await stocked(50)
    const owner = await newUser('same')
    const cartId = await cartWith(owner, variantIds.slice(0, 49))
    const results = await Promise.allSettled([
      addCartItem(owner, { variantId: variantIds[49], quantity: 1 }),
      addCartItem(owner, { variantId: variantIds[49], quantity: 1 }),
    ])
    assert.equal(reasons(results), '')
    const lines = await linesOf(cartId)
    assert.lengthOf(lines, 50)
    const added = lines.find((line) => line.variant_id === variantIds[49])
    assert.equal(added?.quantity, 2)
  })
})
