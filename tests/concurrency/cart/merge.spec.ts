import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import encryption from '@adonisjs/core/services/encryption'
import { CookieClient } from '@adonisjs/core/http'
import { FACTORY_PASSWORD, UserFactory } from '#database/factories/user_factory'
import { ProductFactory } from '#database/factories/product_factory'
import { addCartItem } from '#modules/cart/actions/add_cart_item'
import { mergeGuestCart } from '#modules/cart/actions/merge_guest_cart'
import type { CartOwner } from '#modules/cart/domain/cart_owner'
import { guestTokenHash, newGuestToken } from '#modules/cart/domain/guest_token'
import { commitWhileWaiting, purgeOwnerShop } from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import type { Browser } from '#tests/support/browser'
import { LOG_IN_PATH, forgetLogin, guest, postJson, randomIPv4 } from '#tests/support/identity'
import { captureLogs } from '#tests/support/logs'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * The guest-cart merge where real commits matter (docs/10 §3.3; docs/04a
 * §10.1 "Merge on login"; R1-S part 4b). `mergeGuestCart` is called directly
 * and every call commits on its own pool connection, so the row
 * locks on every active cart of both, taken `FOR UPDATE` in `id` order, and the
 * savepoint around the adoption are what keep the merge and the user's own writes apart.
 *
 * - T-CART-004, an adoption that meets a user cart made at the same moment:
 *   another transaction has inserted the user's cart but not committed it,
 *   so the merge sees none and tries to adopt; the unique index
 *   `carts_active_user_store_key` makes the adoption wait for that transaction,
 *   which commits, and the adoption fails with 23505. The merge retries
 *   once, now into that cart, and nothing reaches the caller: one active
 *   user cart holds the user's line and the guest's, the guest cart is
 *   `merged`.
 * - T-CART-004, two sign-ins at once with one cookie, with and without a
 *   user cart: one active user cart, each guest line counted once, no
 *   rejection (no 23505, deadlock or lock timeout).
 * - T-CART-004, a merge racing the user's own first add: one active user
 *   cart with the lines summed, whichever wins, in several rounds.
 * - T-CART-004, a merge that fails (the guest cart row is held past the
 *   5-second lock timeout of `withTx`) never fails the sign-in over HTTP:
 *   200, the cookie kept, one warning with the error's class and the
 *   request ID and no personal value, and the next sign-in merges.
 * Each test makes its own shop, products and users (emails under one
 * prefix), then deletes their carts, sessions and audit rows, the users, and
 * the shop with its catalog (`purgeOwnerShop`), as the migrator.
 */

const PREFIX = 'conc-merge-'
const ROUNDS = 3
const cookies = new CookieClient(encryption.use())

let shop: OwnerShop | null = null
const hashes: Buffer[] = []
const sessionIds = new Set<string>()
const signIns: { email: string; ip: string }[] = []

async function cleanUp() {
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.rawQuery(`SET LOCAL dripnepal.retention_purge = 'on'`)
    const users = await trx.from('users').where('email', 'like', `${PREFIX}%`).select('id')
    const ids = users.map((user) => user.id as string)
    // cart_items go with their cart; they must go before the variants they point at.
    if (ids.length > 0) await trx.from('carts').whereIn('user_id', ids).delete()
    if (hashes.length > 0) await trx.from('carts').whereIn('guest_token_hash', hashes).delete()
    if (ids.length > 0) {
      await trx.from('sessions').whereIn('user_id', ids).delete()
      await trx.from('audit_logs').whereIn('subject_id', ids).delete()
      await trx.from('users').whereIn('id', ids).delete()
    }
    if (sessionIds.size > 0) {
      await trx
        .from('sessions')
        .whereIn('id', [...sessionIds])
        .delete()
    }
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  hashes.length = 0
  sessionIds.clear()
  for (const { email, ip } of signIns.splice(0)) await forgetLogin(email, ip)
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

async function newUser(label: string) {
  const user = await UserFactory.merge({
    email: `${PREFIX}${label}-${randomUUID()}@example.com`,
  }).create()
  await user.refresh()
  return user
}

const userOwner = (userId: string): CartOwner => ({ kind: 'user', userId })

// A guest with a token, for a test that sends it as a cookie.
function guestWithToken() {
  const token = newGuestToken()
  const tokenHash = guestTokenHash(token) as Buffer
  hashes.push(tokenHash)
  return { token, tokenHash, owner: { kind: 'guest', tokenHash } as CartOwner }
}

// A guest cart with the given lines, made through `addCartItem`.
async function guestCartWith(lines: [variantId: string, quantity: number][]) {
  const made = guestWithToken()
  for (const [variantId, quantity] of lines) {
    await addCartItem(made.owner, { variantId, quantity })
  }
  return made
}

const userCarts = (userId: string) => db.from('carts').where('user_id', userId)
const activeGuestCarts = (tokenHash: Buffer) =>
  db.from('carts').where({ guest_token_hash: tokenHash, status: 'active' })

async function quantities(cartId: string) {
  const rows = await db.from('cart_items').where('cart_id', cartId).select('variant_id', 'quantity')
  return Object.fromEntries(rows.map((row) => [row.variant_id as string, row.quantity as number]))
}

// The rejection reasons of settled calls, for a failure message.
const reasons = (results: PromiseSettledResult<unknown>[]) =>
  results
    .flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []))
    .join('; ')

test.group('T-CART-004 the merge under concurrency', (group) => {
  group.each.teardown(cleanUp)

  test('T-CART-004 an adoption that meets a user cart committed meanwhile merges into it, and the violation never reaches the caller', async ({
    assert,
  }) => {
    const [v1, v2, v3] = await stocked(3)
    const user = await newUser('adopt')
    const guestCart = await guestCartWith([
      [v1, 2],
      [v2, 1],
    ])
    const writer = await db.transaction()
    const notices = await commitWhileWaiting(writer, {
      // The user's cart exists in the other transaction only, so the merge cannot see it yet.
      write: async (other) => {
        const made = await other.rawQuery(
          `INSERT INTO carts (user_id, expires_at) VALUES (?, now() + interval '90 days') RETURNING id`,
          [user.id]
        )
        const cartId: string = made.rows[0].id
        await other.rawQuery(
          `INSERT INTO cart_items (cart_id, variant_id, quantity, unit_price_minor_at_add)
           VALUES (?, ?, 3, 1000), (?, ?, 1, 1000)`,
          [cartId, v1, cartId, v3]
        )
      },
      request: () => mergeGuestCart(user.id, guestCart.tokenHash),
      relation: 'carts',
    })
    assert.deepEqual(notices, [])

    const carts = await userCarts(user.id)
    assert.lengthOf(carts, 1, 'one cart for the user')
    assert.equal(carts[0].status, 'active')
    assert.deepEqual(await quantities(carts[0].id), { [v1]: 5, [v2]: 1, [v3]: 1 })
    assert.lengthOf(await activeGuestCarts(guestCart.tokenHash), 0)
    const merged = await db.from('carts').where('guest_token_hash', guestCart.tokenHash)
    assert.lengthOf(merged, 1)
    assert.equal(merged[0].status, 'merged')
  }).timeout(30_000)

  for (const withUserCart of [false, true]) {
    test(`T-CART-004 two sign-ins at once with one cookie merge the guest cart once ${withUserCart ? 'into a user cart' : 'by adoption'}`, async ({
      assert,
    }) => {
      const [v1, v2] = await stocked(2)
      for (let round = 0; round < ROUNDS; round++) {
        const user = await newUser(`twice-${round}`)
        if (withUserCart) await addCartItem(userOwner(user.id), { variantId: v1, quantity: 3 })
        const guestCart = await guestCartWith([
          [v1, 2],
          [v2, 1],
        ])
        const results = await Promise.allSettled([
          mergeGuestCart(user.id, guestCart.tokenHash),
          mergeGuestCart(user.id, guestCart.tokenHash),
        ])
        assert.equal(reasons(results), '', `round ${round}`)
        const carts = await userCarts(user.id)
        assert.lengthOf(carts, 1, `round ${round}: one user cart`)
        assert.equal(carts[0].status, 'active')
        assert.deepEqual(
          await quantities(carts[0].id),
          { [v1]: withUserCart ? 5 : 2, [v2]: 1 },
          `round ${round}: each guest line counted once`
        )
        assert.lengthOf(await activeGuestCarts(guestCart.tokenHash), 0, `round ${round}`)
      }
    }).timeout(30_000)
  }

  test('T-CART-004 T-CART-006 two sign-ins at once with carts in the marketplace and in a store move each cart once, into its own', async ({
    assert,
  }) => {
    const [v1, v2] = await stocked(2)
    const { shopId } = shop!
    for (let round = 0; round < ROUNDS; round++) {
      const user = await newUser(`stores-${round}`)
      // The user has a cart in the store only, so one guest cart merges and the other is adopted.
      await addCartItem({ ...userOwner(user.id), shopId }, { variantId: v1, quantity: 1 })
      const guestCart = await guestCartWith([[v2, 2]])
      await addCartItem({ ...guestCart.owner, shopId }, { variantId: v1, quantity: 4 })
      const results = await Promise.allSettled([
        mergeGuestCart(user.id, guestCart.tokenHash),
        mergeGuestCart(user.id, guestCart.tokenHash),
        addCartItem(userOwner(user.id), { variantId: v2, quantity: 1 }),
      ])
      assert.equal(reasons(results), '', `round ${round}`)
      const carts = await userCarts(user.id)
      const held = Object.fromEntries(
        await Promise.all(
          carts.map(async (cart) => [cart.shop_id ?? 'marketplace', await quantities(cart.id)])
        )
      )
      assert.lengthOf(carts, 2, `round ${round}`)
      assert.deepEqual(
        held,
        { marketplace: { [v2]: 3 }, [shopId]: { [v1]: 5 } },
        `round ${round}: each line counted once, in its own cart`
      )
      assert.lengthOf(await activeGuestCarts(guestCart.tokenHash), 0, `round ${round}`)
    }
  }).timeout(30_000)

  test('T-CART-004 a merge racing the user first add ends with one active user cart and the lines summed', async ({
    assert,
  }) => {
    const [v1] = await stocked(1)
    for (let round = 0; round < 5; round++) {
      const user = await newUser(`race-${round}`)
      const guestCart = await guestCartWith([[v1, 2]])
      const results = await Promise.allSettled([
        mergeGuestCart(user.id, guestCart.tokenHash),
        addCartItem(userOwner(user.id), { variantId: v1, quantity: 1 }),
      ])
      assert.equal(reasons(results), '', `round ${round}`)
      const carts = await userCarts(user.id)
      assert.lengthOf(carts, 1, `round ${round}: one user cart`)
      assert.equal(carts[0].status, 'active')
      assert.deepEqual(await quantities(carts[0].id), { [v1]: 3 }, `round ${round}`)
      assert.lengthOf(await activeGuestCarts(guestCart.tokenHash), 0, `round ${round}`)
    }
  }).timeout(30_000)
})

type Answer = Awaited<ReturnType<typeof postJson>>

const sessionIdOf = (browser: Browser) => {
  const value = browser.cookie('dripnepal_session')
  return value ? (cookies.unsign('dripnepal_session', decodeURIComponent(value)) as string) : null
}

test.group('T-CART-004 a failed merge never fails the sign-in', (group) => {
  group.each.teardown(cleanUp)

  test('T-CART-004 with the guest cart row held past the lock timeout, the sign-in answers 200, keeps the cookie and logs a warning, and the next sign-in merges', async ({
    assert,
  }) => {
    const [variantId] = await stocked(1)
    const user = await newUser('failed')
    await addCartItem(userOwner(user.id), { variantId, quantity: 1 })
    const userCart = await userCarts(user.id).firstOrFail()
    const guestCart = await guestCartWith([[variantId, 2]])
    const guestRow = await db
      .from('carts')
      .where('guest_token_hash', guestCart.tokenHash)
      .firstOrFail()

    const client = await guest(randomIPv4())
    signIns.push({ email: user.email, ip: client.ip })
    const session = client.browser.cookie('dripnepal_session')
    const xsrf = client.browser.cookie('XSRF-TOKEN')
    const cookie = [
      `dripnepal_session=${session}`,
      `XSRF-TOKEN=${xsrf}`,
      `dripnepal_cart=${guestCart.token}`,
    ].join('; ')

    // The row is held, so the merge's lock waits out `withTx`'s 5-second lock timeout and fails.
    const holder = await db.transaction()
    const out: { answer: Answer | null } = { answer: null }
    let lines: Awaited<ReturnType<typeof captureLogs>> = []
    try {
      await holder.rawQuery('SELECT id FROM carts WHERE id = ? FOR UPDATE', [guestRow.id])
      lines = await captureLogs(async () => {
        out.answer = await postJson(
          client,
          LOG_IN_PATH,
          { email: user.email, password: FACTORY_PASSWORD },
          { Cookie: cookie }
        )
      })
    } finally {
      await holder.rollback()
    }
    const sessionId = sessionIdOf(client.browser)
    if (sessionId) sessionIds.add(sessionId)

    const response = out.answer!
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.user.id, user.id)
    const cartCookies = response.headers
      .getSetCookie()
      .filter((line) => line.startsWith('dripnepal_cart='))
    assert.lengthOf(cartCookies, 0, 'the cookie is kept')
    const warned = lines.filter((line) => line.fields.event === 'cart.merge_failed')
    assert.lengthOf(warned, 1)
    assert.equal(warned[0].level, 'warn')
    assert.isString(warned[0].fields.error_class)
    assert.equal(warned[0].request_id, response.headers.get('x-request-id'))
    const logged = JSON.stringify(warned)
    assert.notInclude(logged, user.email)
    assert.notInclude(logged, guestCart.token)
    assert.deepEqual(Object.keys(warned[0].fields).sort(), ['error_class', 'event', 'sql_state'])
    assert.equal(warned[0].fields.sql_state, '55P03', 'a lock timeout, a lost race, so a warning')

    assert.deepEqual(await quantities(userCart.id), { [variantId]: 1 })
    assert.lengthOf(await activeGuestCarts(guestCart.tokenHash), 1)

    // Nothing holds the row now: the guest cart merges at the next sign-in.
    const other = await guest(randomIPv4())
    signIns.push({ email: user.email, ip: other.ip })
    const otherCookie = [
      `dripnepal_session=${other.browser.cookie('dripnepal_session')}`,
      `XSRF-TOKEN=${other.browser.cookie('XSRF-TOKEN')}`,
      `dripnepal_cart=${guestCart.token}`,
    ].join('; ')
    const next = await postJson(
      other,
      LOG_IN_PATH,
      { email: user.email, password: FACTORY_PASSWORD },
      { Cookie: otherCookie }
    )
    const otherSession = sessionIdOf(other.browser)
    if (otherSession) sessionIds.add(otherSession)
    assert.equal(next.status, 200, next.text)
    assert.deepEqual(await quantities(userCart.id), { [variantId]: 3 })
    assert.lengthOf(await activeGuestCarts(guestCart.tokenHash), 0)
  }).timeout(30_000)
})
