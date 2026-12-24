import { randomUUID } from 'node:crypto'
import type { Assert } from '@japa/assert'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { FACTORY_PASSWORD, UserFactory } from '#database/factories/user_factory'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { world, type World } from '#tests/support/catalog'
import {
  ITEMS,
  PLACE,
  QUOTE,
  call,
  cartCookies,
  clearsCartCookie,
  customer,
  forgetMade,
  guestPlaceBody,
  npr,
  placeBody,
  savedAddress,
  tee,
  tokenOf,
  visitor,
  withCartCookie,
} from '#tests/support/checkout'
import { key, statusOf } from '#tests/support/courier_http'
import { LOG_IN_PATH, forgetLogin, postJson, type Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { setStorefront } from '#tests/support/shops'
import { publishedPlain } from '#tests/support/storefront_products'

/*
 * A cart in each store and one in the marketplace, and the channel an order keeps (01
 * FR-SHOP-016, proposed; docs/04a §10.1, §11.1; 06 §13.4; store part S2).
 *
 * - T-CART-006: a store's cart holds that store's products only, and lives beside the
 *   marketplace's under one cookie or one account; a line's ID says which cart a change means;
 *   what names no open store adds nothing; the limits and the cookie see a token's carts in every
 *   store; the sign-in merges each guest cart into the user's cart of the same store, and a
 *   notice of the merge shows in its own cart.
 * - T-CHK-022: `quoteCheckout` and `placeOrder` price and order the cart that `shop` names and
 *   leave the others; the order keeps `storefront` or `marketplace`, which no member sets, no
 *   update changes and the store's switch does not touch; the key covers `shop`; the cookie goes
 *   with the last cart.
 *
 * Two shops: the tee shop (white M at 129900) and a watch shop (one variant at 50000), both
 * delivering in the valley for 10000.
 */
const CART = '/api/v1/cart'
const TEE = 129900
const WATCH = 50000
const FEE = 10000

type Stores = {
  teeShop: { slug: string; shopId: string }
  watchShop: { slug: string; shopId: string }
  white: string
  watch: string
}

async function stores(): Promise<Stores> {
  const t = await tee()
  const w: World = await world()
  const plain = await publishedPlain(w, { priceMinor: WATCH, onHand: 8 })
  return { teeShop: t.w.shop, watchShop: w.shop, white: t.wm, watch: plain.variants.get('PL')! }
}

const add = (client: Guest, variantId: string, quantity: number, shop?: string | null) =>
  call(client, 'POST', ITEMS, {
    variant_id: variantId,
    quantity,
    ...(shop === undefined ? {} : { shop }),
  })
const cartIn = async (client: Guest, shop?: string) => {
  const response = await call(client, 'GET', shop ? `${CART}?shop=${shop}` : CART)
  if (response.status !== 200) throw new Error(`getCart answered ${response.status}`)
  return response.body.data
}
type Item = { id: string; variant_id: string; quantity: number }
const itemsOf = (cart: { shops: { items: Item[] }[] }) => cart.shops.flatMap((shop) => shop.items)
const held = (cart: { shops: { items: Item[] }[] }) =>
  Object.fromEntries(itemsOf(cart).map((item) => [item.variant_id, item.quantity]))

const cartsOfHash = (hash: Buffer) =>
  db.from('carts').where('guest_token_hash', hash).select('id', 'shop_id', 'status')

test.group('T-CART-006 a cart in each store', (group) => {
  const signIns: { email: string; ip: string }[] = []
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(async () => {
    await forgetMade()
    for (const { email, ip } of signIns.splice(0)) await forgetLogin(email, ip)
  })

  for (const who of ['guest', 'signed-in user'] as const) {
    test(`T-CART-006 a ${who} has one cart in the marketplace and one in each store, and nothing moves between them [AC-FR-SHOP-016-7]`, async ({
      assert,
    }) => {
      const s = await stores()
      const shopper = who === 'guest' ? { client: await visitor() } : await customer()
      const { client } = shopper

      const first = await add(client, s.white, 1, s.teeShop.slug)
      assert.equal(first.status, 200, first.text)
      const cookie = client.browser.cookie('dripnepal_cart')
      assert.equal(await statusOf(add(client, s.watch, 2, s.watchShop.slug)), 200)
      assert.equal(await statusOf(add(client, s.white, 3)), 200)
      // Null means the marketplace's cart, as leaving it out does; a slug's case does not matter.
      assert.equal(await statusOf(add(client, s.watch, 1, null)), 200)
      assert.equal(await statusOf(add(client, s.white, 1, s.teeShop.slug.toUpperCase())), 200)
      assert.equal(client.browser.cookie('dripnepal_cart'), cookie, 'one cookie for all of them')

      assert.deepEqual(held(await cartIn(client, s.teeShop.slug)), { [s.white]: 2 })
      assert.deepEqual(held(await cartIn(client, s.watchShop.slug)), { [s.watch]: 2 })
      assert.deepEqual(held(await cartIn(client)), { [s.white]: 3, [s.watch]: 1 })

      // A line is in one cart, so its ID is enough: the answer is that cart, and the others stay.
      const [line] = itemsOf(await cartIn(client, s.teeShop.slug))
      const updated = await call(client, 'PATCH', `${ITEMS}/${line.id}`, { quantity: 5 })
      assert.equal(updated.status, 200, updated.text)
      assert.deepEqual(held(updated.body.data), { [s.white]: 5 })
      assert.deepEqual(held(await cartIn(client)), { [s.white]: 3, [s.watch]: 1 })
      const removed = await call(client, 'DELETE', `${ITEMS}/${line.id}`)
      assert.equal(removed.status, 200, removed.text)
      assert.deepEqual(held(removed.body.data), {})
      assert.deepEqual(held(await cartIn(client, s.watchShop.slug)), { [s.watch]: 2 })
      assert.deepEqual(held(await cartIn(client)), { [s.white]: 3, [s.watch]: 1 })
      if (who === 'guest') tokenOf(client)
    })
  }

  test('T-CART-006 a store cart takes that store only: another shop, a draft store and an unknown slug are 404 and make no cart', async ({
    assert,
  }) => {
    const s = await stores()
    const client = await visitor()
    const before = await db.from('carts').count('* as n').firstOrFail()
    const refused = async (variantId: string, shop: string) => {
      const response = await add(client, variantId, 1, shop)
      assert.equal(response.status, 404, response.text)
      assert.lengthOf(cartCookies(response), 0)
    }
    await refused(s.watch, s.teeShop.slug)
    await refused(s.white, 'no-such-store')
    await setStorefront(s.teeShop.shopId, { published: false, listed: true })
    await refused(s.white, s.teeShop.slug)
    assert.deepEqual(await db.from('carts').count('* as n').firstOrFail(), before)

    // Outside the marketplace the store still sells in its own cart.
    await setStorefront(s.teeShop.shopId, { published: true, listed: false })
    const added = await add(client, s.white, 1, s.teeShop.slug)
    assert.equal(added.status, 200, added.text)
    tokenOf(client)

    // Back to a draft: the cart is still the customer's, and says that nothing in it can be bought.
    await setStorefront(s.teeShop.shopId, { published: false, listed: false })
    const closed = await cartIn(client, s.teeShop.slug)
    assert.deepEqual(held(closed), { [s.white]: 1 })
    assert.deepEqual(
      closed.notices.map((notice: { kind: string }) => notice.kind),
      ['unavailable']
    )
    assert.deepEqual(closed.items_subtotal, npr(0))
  })

  test('T-CART-006 T-SEC-003 a shop that is not a slug is refused, and an unknown one has the empty cart', async ({
    assert,
  }) => {
    const s = await stores()
    const client = await visitor()
    await add(client, s.white, 1)
    tokenOf(client)
    for (const shop of ['a', '-abc', 'a b c', 'x'.repeat(41), 7]) {
      const response = await call(client, 'POST', ITEMS, {
        variant_id: s.white,
        quantity: 1,
        shop,
      })
      assert.equal(response.status, 422, `${shop}: ${response.text}`)
      assert.deepEqual(
        response.body.errors.map((item: { field: string }) => item.field),
        ['shop']
      )
    }
    for (const query of ['shop=a', 'shop=a%00b', 'shop=x&shop=y', 'store=abc']) {
      const response = await call(client, 'GET', `${CART}?${query}`)
      assert.equal(response.status, 400, `${query}: ${response.text}`)
      assert.equal(response.body.code, 'INVALID_QUERY_PARAMETER')
    }
    const none = await cartIn(client, 'no-such-store')
    assert.deepInclude(none, { version: 0, item_count: 0, shops: [], notices: [] })
    // A draft store answers as a slug of no store does (AC-FR-SHOP-016-1).
    await setStorefront(s.watchShop.shopId, { published: false, listed: true })
    assert.deepEqual(await cartIn(client, s.watchShop.slug), none)
    assert.deepEqual(held(await cartIn(client)), { [s.white]: 1 })
    // A write that names a line takes no shop: the line says it.
    const [line] = itemsOf(await cartIn(client))
    const named = await call(client, 'PATCH', `${ITEMS}/${line.id}`, {
      quantity: 2,
      shop: s.teeShop.slug,
    })
    assert.equal(named.status, 422, named.text)
  })

  test('T-CART-006 a token with a cart in one store is a real one everywhere: cart_guest, and the cookie stays', async ({
    assert,
  }) => {
    const s = await stores()
    const client = await visitor()
    await add(client, s.white, 1, s.teeShop.slug)
    const { hash } = tokenOf(client)
    const read = await call(client, 'GET', CART)
    assert.equal(read.status, 200, read.text)
    assert.equal(read.body.data.version, 0)
    assert.lengthOf(cartCookies(read), 0)
    const points = await rateLimiter('cart_guest').get(
      rateLimitKey('cart_guest', hash.toString('hex'))
    )
    assert.equal(points?.consumed, 1)
  })

  test('T-SEC-006 a line of another caller is 404 whatever store it is in', async ({ assert }) => {
    const s = await stores()
    const owner = await visitor()
    await add(owner, s.white, 1, s.teeShop.slug)
    tokenOf(owner)
    const [line] = itemsOf(await cartIn(owner, s.teeShop.slug))
    const other = await visitor()
    await add(other, s.white, 1, s.teeShop.slug)
    tokenOf(other)
    const { client: user } = await customer()
    for (const client of [other, user]) {
      const changed = await call(client, 'PATCH', `${ITEMS}/${line.id}`, { quantity: 4 })
      assert.equal(changed.status, 404, changed.text)
      assert.equal(await statusOf(call(client, 'DELETE', `${ITEMS}/${line.id}`)), 404)
    }
    assert.deepEqual(held(await cartIn(owner, s.teeShop.slug)), { [s.white]: 1 })
  })

  test('T-CART-004 the sign-in merges each guest cart into the cart of the same store, and its notice shows there', async ({
    assert,
  }) => {
    const s = await stores()
    const { user, client: earlier } = await customer()
    // The account holds white M × 8 in the tee store and nothing in the marketplace.
    await add(earlier, s.white, 8, s.teeShop.slug)

    const shopper = await visitor()
    await add(shopper, s.white, 3, s.teeShop.slug)
    await add(shopper, s.watch, 1, s.watchShop.slug)
    await add(shopper, s.white, 2)
    const { hash } = tokenOf(shopper)
    signIns.push({ email: user.email, ip: shopper.ip })
    const signedIn = await postJson(shopper, LOG_IN_PATH, {
      email: user.email,
      password: FACTORY_PASSWORD,
    })
    assert.equal(signedIn.status, 200, signedIn.text)
    assert.isTrue(clearsCartCookie(signedIn))

    // The marketplace's cart was adopted, and has no notice; reading it keeps the store's notice.
    const market = await cartIn(shopper)
    assert.deepEqual(held(market), { [s.white]: 2 })
    assert.deepEqual(market.notices, [])
    assert.deepEqual(held(await cartIn(shopper, s.watchShop.slug)), { [s.watch]: 1 })
    const store = await cartIn(shopper, s.teeShop.slug)
    assert.deepEqual(held(store), { [s.white]: 10 })
    const [line] = itemsOf(store)
    assert.deepEqual(
      store.notices.map((notice: { kind: string; cart_item_id: string }) => [
        notice.kind,
        notice.cart_item_id,
      ]),
      [['merge_capped', line.id]]
    )
    const again = await cartIn(shopper, s.teeShop.slug)
    assert.deepEqual(again.notices, [], 'shown once')

    // One cart was merged; the two others are the user's now, without the token.
    const left = await cartsOfHash(hash)
    assert.deepEqual(
      left.map((cart) => [cart.shop_id, cart.status]),
      [[s.teeShop.shopId, 'merged']]
    )
    const mine = await db.from('carts').where({ user_id: user.id, status: 'active' })
    assert.sameMembers(
      mine.map((cart) => cart.shop_id),
      [null, s.teeShop.shopId, s.watchShop.shopId]
    )
  })

  test('T-CART-006 the database keeps one active cart per owner and store, and takes any number of closed ones', async ({
    assert,
  }) => {
    const s = await stores()
    const user = await UserFactory.create()
    const row = (values: object) => ({
      user_id: user.id,
      expires_at: new Date(Date.now() + 86_400_000),
      ...values,
    })
    await db.table('carts').insert(row({}))
    await db.table('carts').insert(row({ shop_id: s.teeShop.shopId }))
    for (const shopId of [null, s.teeShop.shopId]) {
      const trx = await db.transaction()
      const error = await trx
        .table('carts')
        .insert(row({ shop_id: shopId }))
        .then(
          () => null,
          (reason: { code: string; constraint: string }) => reason
        )
      await trx.rollback()
      assert.equal(error?.code, '23505')
      assert.equal(error?.constraint, 'carts_active_user_store_key')
      await db.table('carts').insert(row({ shop_id: shopId, status: 'converted' }))
    }
    const unknown = await db.transaction()
    const missing = await unknown
      .table('carts')
      .insert(row({ shop_id: randomUUID() }))
      .then(
        () => null,
        (reason: { constraint: string }) => reason
      )
    await unknown.rollback()
    assert.equal(missing?.constraint, 'carts_shop_fkey')
  })
})

test.group('T-CHK-022 the checkout of a store and the channel of its order', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    return () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  const place = (client: Guest, body: unknown, idempotencyKey = key(), token?: string) =>
    call(client, 'POST', PLACE, body, {
      'Idempotency-Key': idempotencyKey,
      ...(token ? withCartCookie(client, token) : {}),
    })
  const orderOf = (number: string) => db.from('orders').where('number', number).firstOrFail()
  const quoteBody = (shop?: string) => {
    const { guest, address } = guestPlaceBody(0, 1)
    return {
      guest: { name: guest.name, phone: guest.phone, email: guest.email },
      address,
      payment_method: 'cod',
      ...(shop ? { shop } : {}),
    }
  }
  const total = async (client: Guest, shop?: string) => {
    const quote = await call(client, 'POST', QUOTE, quoteBody(shop))
    if (quote.status !== 200) throw new Error(`quoteCheckout answered ${quote.status}`)
    return quote.body.data
  }

  const assertCookieKept = (assert: Assert, response: { headers: Headers }) =>
    assert.lengthOf(cartCookies(response), 0, 'the cookie still names a cart')

  test('T-CHK-022 a guest orders in a store that is not in the marketplace, then in the marketplace; each order keeps its channel [AC-FR-SHOP-016-4, AC-FR-SHOP-016-7]', async ({
    assert,
  }) => {
    const s = await stores()
    await setStorefront(s.teeShop.shopId, { published: true, listed: false })
    const client = await visitor()
    await add(client, s.white, 1, s.teeShop.slug)
    await add(client, s.watch, 2)
    const { token, hash } = tokenOf(client)

    const quoted = await total(client, s.teeShop.slug)
    assert.deepEqual(quoted.grand_total, npr(TEE + FEE))
    assert.deepEqual(
      quoted.shops.map((entry: { shop: { slug: string } }) => entry.shop.slug),
      [s.teeShop.slug]
    )
    const elsewhere = guestPlaceBody(TEE + FEE, quoted.cart_version)
    const body = { ...elsewhere, shop: s.teeShop.slug }
    const idempotencyKey = key()
    const direct = await place(client, body, idempotencyKey)
    assert.equal(direct.status, 201, direct.text)
    assertCookieKept(assert, direct)
    const directOrder = await orderOf(direct.body.data.number)
    assert.equal(directOrder.purchase_channel, 'storefront')
    const lines = await db.from('shop_orders').where('order_id', directOrder.id)
    assert.deepEqual(
      lines.map((row) => row.shop_id),
      [s.teeShop.shopId]
    )

    // The marketplace's cart was not touched, and the store's is empty again.
    assert.deepEqual(held(await cartIn(client)), { [s.watch]: 2 })
    assert.deepEqual(held(await cartIn(client, s.teeShop.slug)), {})

    // The same key for the marketplace's cart is another request, not a retry; a retry replays.
    const reused = await place(client, elsewhere, idempotencyKey)
    assert.equal(reused.status, 422, reused.text)
    assert.equal(reused.body.code, 'IDEMPOTENCY_KEY_REUSED')
    const replay = await place(client, body, idempotencyKey)
    assert.equal(replay.status, 201, replay.text)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    assertCookieKept(assert, replay)

    const market = await total(client)
    const second = await place(
      client,
      guestPlaceBody(WATCH * 2 + FEE, market.cart_version, { shop: null })
    )
    assert.equal(second.status, 201, second.text)
    assert.isTrue(clearsCartCookie(second), 'no cart is left under the cookie')
    const marketOrder = await orderOf(second.body.data.number)
    assert.equal(marketOrder.purchase_channel, 'marketplace')
    const spent = await cartsOfHash(hash)
    assert.deepEqual(
      spent.map((cart) => cart.status),
      ['converted', 'converted']
    )

    // The switch moves both ways and the orders stay as they were bought.
    for (const listed of [true, false]) {
      await setStorefront(s.teeShop.shopId, { published: true, listed })
      const { purchase_channel: channel } = await orderOf(direct.body.data.number)
      assert.equal(channel, 'storefront')
    }
    // The retry of the first order still answers it after the cookie is gone.
    const late = await place(client, body, idempotencyKey, token)
    assert.equal(late.status, 201, late.text)
    assert.equal(late.body.data.number, direct.body.data.number)
  })

  test('T-CHK-022 a signed-in customer orders the cart of the store they are in', async ({
    assert,
  }) => {
    const s = await stores()
    const { user, client } = await customer()
    await add(client, s.white, 1)
    await add(client, s.watch, 1, s.watchShop.slug)
    const addressId = await savedAddress(client)
    const quote = await call(client, 'POST', QUOTE, {
      address_id: addressId,
      payment_method: 'cod',
      shop: s.watchShop.slug,
    })
    assert.equal(quote.status, 200, quote.text)
    assert.deepEqual(quote.body.data.grand_total, npr(WATCH + FEE))
    const placed = await place(
      client,
      placeBody(addressId, WATCH + FEE, quote.body.data.cart_version, { shop: s.watchShop.slug })
    )
    assert.equal(placed.status, 201, placed.text)
    const order = await orderOf(placed.body.data.number)
    assert.equal(order.purchase_channel, 'storefront')
    assert.equal(order.customer_user_id, user.id)
    assert.deepEqual(held(await cartIn(client)), { [s.white]: 1 })
  })

  test('T-CHK-022 a store where the caller has no cart, an unknown slug included, is 409 CART_CHANGED for the quote and the order', async ({
    assert,
  }) => {
    const s = await stores()
    const client = await visitor()
    await add(client, s.white, 1)
    tokenOf(client)
    // A store with nothing in it, one that is a draft, and a slug of no store answer alike.
    const answers: { quote: unknown; order: unknown }[] = []
    const withoutId = (body: Record<string, unknown>) => ({ ...body, request_id: null })
    await setStorefront(s.watchShop.shopId, { published: false, listed: true })
    for (const shop of [s.teeShop.slug, s.watchShop.slug, 'no-such-store']) {
      const quote = await call(client, 'POST', QUOTE, quoteBody(shop))
      assert.equal(quote.status, 409, quote.text)
      assert.equal(quote.body.code, 'CART_CHANGED')
      const order = await place(client, guestPlaceBody(TEE + FEE, 2, { shop }))
      assert.equal(order.status, 409, order.text)
      assert.equal(order.body.code, 'CART_CHANGED')
      assertCookieKept(assert, order)
      answers.push({ quote: withoutId(quote.body), order: withoutId(order.body) })
    }
    assert.deepEqual(answers[1], answers[2])
    assert.deepEqual(held(await cartIn(client)), { [s.white]: 1 })
  })

  test('T-CHK-022 T-SEC-003 the channel is no member, and a placed order never changes it', async ({
    assert,
  }) => {
    const s = await stores()
    const client = await visitor()
    await add(client, s.white, 1)
    tokenOf(client)
    const named = await place(
      client,
      guestPlaceBody(TEE + FEE, 2, { purchase_channel: 'storefront' })
    )
    assert.equal(named.status, 422, named.text)
    assert.deepEqual(
      named.body.errors.map((item: { field: string; code: string }) => [item.field, item.code]),
      [['purchase_channel', 'unknown_field']]
    )
    const placed = await place(client, guestPlaceBody(TEE + FEE, 2))
    assert.equal(placed.status, 201, placed.text)
    const order = await orderOf(placed.body.data.number)
    assert.equal(order.purchase_channel, 'marketplace')
    const trx = await db.transaction()
    const error = await trx
      .from('orders')
      .where('id', order.id)
      .update({ purchase_channel: 'storefront' })
      .then(
        () => null,
        (reason: { code: string }) => reason
      )
    await trx.rollback()
    assert.equal(error?.code, 'P0001')
  })
})
