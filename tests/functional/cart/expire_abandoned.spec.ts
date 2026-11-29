import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { ProductFactory } from '#database/factories/product_factory'
import { UserFactory } from '#database/factories/user_factory'
import { InvariantViolation } from '#exceptions/programming_errors'
import { guestTokenHash, newGuestToken } from '#modules/cart/domain/guest_token'
import { EXPIRE_BATCH, expireAbandoned } from '#modules/cart/jobs/expire_abandoned'
import { activeShop } from '#tests/support/listings'

/*
 * T-CART-005: `cart.expire_abandoned` (docs/03 §9; docs/04a §10.1
 * `carts_expiry_idx`; R1-S part 4b), called as the worker calls it, with the
 * request ID of the job. An `active` cart whose `expires_at` has passed
 * becomes `abandoned`, a guest's and a user's alike, and nothing else of the
 * row changes (`version`, `expires_at` and the lines stay for the purge); a
 * cart that expires later, one that expires exactly now (`expires_at <
 * now()`), and one that is no longer `active` (`converted`, `merged`,
 * `abandoned`), however old, are left as they are. A rerun finds nothing.
 * The work goes in batches whose size is a parameter (the job uses
 * `EXPIRE_BATCH`, 1,000): it repeats until a batch changes fewer carts than
 * it could, so a size of 2 over 5 expired carts takes three batches and
 * over 4 takes three as well, the last one empty. The cart another
 * transaction holds is skipped, which needs real commits and is in
 * tests/concurrency/cart/expire_abandoned.spec.ts. A functional test's
 * `now()` is the instant its transaction began, so dates are written
 * relative to it.
 */

// Days from now: negative is past.
const days = (count: number) => db.raw('now() + make_interval(days => ?::int)', [count])

async function guestCart(values: { status?: string; expiresInDays: number }) {
  const [row] = await db
    .table('carts')
    .insert({
      guest_token_hash: guestTokenHash(newGuestToken()),
      status: values.status ?? 'active',
      expires_at: days(values.expiresInDays),
    })
    .returning('id')
  return row.id as string
}

async function userCart(values: { status?: string; expiresInDays: number }) {
  const user = await UserFactory.create()
  const [row] = await db
    .table('carts')
    .insert({
      user_id: user.id,
      status: values.status ?? 'active',
      expires_at: days(values.expiresInDays),
    })
    .returning('id')
  return row.id as string
}

async function statusOf(cartId: string) {
  const row = await db.from('carts').where('id', cartId).select('status').firstOrFail()
  return row.status as string
}

test.group('T-CART-005 cart.expire_abandoned', () => {
  test('T-CART-005 carts past expires_at become abandoned; later, exactly-now and non-active carts are left as they are', async ({
    assert,
  }) => {
    const expiredGuest = await guestCart({ expiresInDays: -1 })
    const expiredUser = await userCart({ expiresInDays: -40 })
    const later = await guestCart({ expiresInDays: 1 })
    const now = await guestCart({ expiresInDays: 0 })
    const converted = await userCart({ status: 'converted', expiresInDays: -5 })
    const merged = await guestCart({ status: 'merged', expiresInDays: -5 })
    const already = await guestCart({ status: 'abandoned', expiresInDays: -5 })
    const before = await db.from('carts').where('id', expiredGuest).firstOrFail()
    // A line of the expired cart stays until the purge job removes the cart.
    const shop = await activeShop()
    const product = await ProductFactory.merge({ shopId: shop.id }).apply('published').create()
    const variant = await db.from('product_variants').where('product_id', product.id).firstOrFail()
    await db.table('cart_items').insert({
      cart_id: expiredGuest,
      variant_id: variant.id,
      quantity: 2,
      unit_price_minor_at_add: 1000,
    })

    const result = await expireAbandoned('req-expiry')
    assert.deepEqual(result, { abandoned: 2, batches: 1 })

    assert.equal(await statusOf(expiredGuest), 'abandoned')
    assert.equal(await statusOf(expiredUser), 'abandoned')
    assert.equal(await statusOf(later), 'active')
    assert.equal(await statusOf(now), 'active', 'expires_at = now() has not passed')
    assert.equal(await statusOf(converted), 'converted')
    assert.equal(await statusOf(merged), 'merged')
    assert.equal(await statusOf(already), 'abandoned')

    // Only the status changed.
    const after = await db.from('carts').where('id', expiredGuest).firstOrFail()
    assert.equal(after.version, before.version)
    assert.deepEqual(after.expires_at, before.expires_at)
    assert.deepEqual(after.guest_token_hash, before.guest_token_hash)
    assert.lengthOf(await db.from('cart_items').where('cart_id', expiredGuest), 1)
  })

  test('T-CART-005 a rerun changes nothing', async ({ assert }) => {
    const expired = await guestCart({ expiresInDays: -2 })
    const first = await expireAbandoned(null)
    assert.equal(first.abandoned, 1)
    assert.equal(await statusOf(expired), 'abandoned')
    const second = await expireAbandoned(null)
    assert.deepEqual(second, { abandoned: 0, batches: 1 })
    assert.equal(await statusOf(expired), 'abandoned')
  })

  test('T-CART-005 more than one batch: it repeats until a batch changes fewer carts than its size', async ({
    assert,
  }) => {
    const five: string[] = []
    for (let n = 1; n <= 5; n++) five.push(await guestCart({ expiresInDays: -n }))
    const unexpired = await guestCart({ expiresInDays: 3 })

    // 2 + 2 + 1: the third batch changes fewer than 2 and ends the run.
    assert.deepEqual(await expireAbandoned(null, 2), { abandoned: 5, batches: 3 })
    for (const id of five) assert.equal(await statusOf(id), 'abandoned')
    assert.equal(await statusOf(unexpired), 'active')

    // A multiple of the size ends on an empty batch: 2 + 2 + 0.
    const four: string[] = []
    for (let n = 1; n <= 4; n++) four.push(await guestCart({ expiresInDays: -n }))
    assert.deepEqual(await expireAbandoned(null, 2), { abandoned: 4, batches: 3 })
    for (const id of four) assert.equal(await statusOf(id), 'abandoned')
  })

  test('T-CART-005 the job batch is 1,000 and a batch of none is refused', async ({ assert }) => {
    assert.equal(EXPIRE_BATCH, 1000)
    for (const size of [0, -1, 1.5]) {
      await assert.rejects(() => expireAbandoned(null, size), InvariantViolation)
    }
  })
})
