import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { ProductFactory } from '#database/factories/product_factory'
import { UserFactory } from '#database/factories/user_factory'
import { guestTokenHash, newGuestToken } from '#modules/cart/domain/guest_token'
import {
  clientNetwork,
  rateLimitKey,
  rateLimiter,
  type RateLimitName,
} from '#modules/platform/rate_limits'
import { world } from '#tests/support/catalog'
import { send, signIn, statusOf } from '#tests/support/courier_http'
import { forgetKeys, guest, randomIPv4, type Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop } from '#tests/support/listings'
import { setShopStatus } from '#tests/support/shops'
import { act, publishedPlain, publishedTee, type Made } from '#tests/support/storefront_products'

/*
 * The cart over HTTP (docs/06 §13.4 `getCart`, `addCartItem`,
 * `updateCartItem`, `removeCartItem`; 04a §10; 07 §4.6; 01 FR-CART-001,
 * FR-CART-002; R1-S part 4a). Products are made through the real draft,
 * variants, gallery and publish operations (`publishedTee`: black M with 2
 * to sell, black L with none, white M with 15, so `available_capped` 2, 0
 * and 10); stock, prices and statuses are then changed on their rows.
 * Guests are browsers with a session and XSRF cookie, each on its own
 * client network; users are signed in with the test sign-in route.
 *
 * - T-CART-003, the operations: a guest's `getCart` without a cookie is the
 *   empty cart with `version` 0 and sets no cookie; the first add creates the
 *   cart and sets `dripnepal_cart` (httpOnly, SameSite=Lax, 30 days), stores
 *   only the SHA-256 of the token and takes `expires_at` 30 days on; a
 *   repeated add sums, caps at 10 and says so; update and remove change one
 *   line and `version`; a signed-in user's cart is found by user, with 90
 *   days, and a guest cookie is ignored; an unknown, archived or unpublished
 *   variant and a suspended shop are 404; nothing available is 409
 *   `OUT_OF_STOCK`; a quantity outside 1 to 10 and an unknown member (a
 *   client price) are 422; a non-UUID line ID is 404; `cart_add` refuses the
 *   61st add of a minute; a guest's calls are keyed on a cart cookie that has
 *   a cart (`cart_guest`, `cart_add`) or else on the network (`cart_guest_ip`),
 *   so a made-up token is never a new bucket, and never `catalog_ip`.
 * - T-CART-002, the notices of `getCart`: `price_changed` and its
 *   acceptance, `insufficient_stock`, `out_of_stock`, `unavailable`; the
 *   subtotals leave out the last two.
 * - T-CART-102: a 51st distinct line is 422 `too_many`.
 * - T-SEC-006: another cart's line answers 404 as an unknown ID does.
 * - T-SEC-003: a client `unit_price`, `price` or `shop_id` is 422 `unknown_field`.
 *
 * The limiter store commits on its own connection, so each test deletes the
 * keys it made (docs/10 §3.3). A functional test's `now()` is one instant, so
 * the tests that depend on the order of lines set distinct `created_at`
 * values first.
 */

const CART = '/api/v1/cart'
const ITEMS = '/api/v1/cart/items'
const itemPath = (id: string) => `${ITEMS}/${id}`
const npr = (amountMinor: number) => ({ amount_minor: amountMinor, currency: 'NPR' })
const COOKIE = 'dripnepal_cart'

const networks: string[] = []
const users: string[] = []
const tokenKeys: string[] = []

async function forgetMade() {
  for (const network of networks.splice(0)) await forgetKeys('cart_guest_ip', network)
  for (const id of users.splice(0)) {
    await forgetKeys('api_user', id)
    await forgetKeys('cart_add', id)
  }
  for (const hex of tokenKeys.splice(0)) {
    await forgetKeys('cart_add', hex)
    await forgetKeys('cart_guest', hex)
  }
}

// A guest on a client network of their own.
async function visitor(): Promise<Guest> {
  const ip = randomIPv4()
  networks.push(clientNetwork(ip))
  return guest(ip)
}

// A signed-in user, active unless `state` says otherwise.
async function customer(state?: 'pending_verification') {
  const user = state ? await UserFactory.apply(state).create() : await UserFactory.create()
  await user.refresh()
  users.push(user.id)
  const ip = randomIPv4()
  networks.push(clientNetwork(ip))
  const client: Guest = { browser: await signIn(user.id), ip }
  return { user, client }
}

function call(
  client: Guest,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  return send(client.browser, method, path, body, { 'X-Forwarded-For': client.ip, ...headers })
}

const getCart = (client: Guest, headers: Record<string, string> = {}) =>
  call(client, 'GET', CART, undefined, headers)
const add = (client: Guest, variantId: string, quantity = 1, headers = {}) =>
  call(client, 'POST', ITEMS, { variant_id: variantId, quantity }, headers)
const update = (client: Guest, lineId: string, quantity: number) =>
  call(client, 'PATCH', itemPath(lineId), { quantity })
const remove = (client: Guest, lineId: string) => call(client, 'DELETE', itemPath(lineId))

// The guest's cart cookie as the browser holds it now, and its limiter key.
function tokenOf(client: Guest) {
  const token = client.browser.cookie(COOKIE)
  if (token) tokenKeys.push((guestTokenHash(token) as Buffer).toString('hex'))
  return token
}

// The `Set-Cookie` lines of the cart cookie in a response.
const cartCookies = (response: { headers: Headers }) =>
  response.headers.getSetCookie().filter((cookie) => cookie.startsWith(`${COOKIE}=`))

// Whether the answer clears the cart cookie: an empty value that has already expired.
const clearsCartCookie = (response: { headers: Headers }) => {
  const cookies = cartCookies(response)
  return (
    cookies.length === 1 &&
    cookies[0].startsWith(`${COOKIE}=;`) &&
    /Expires=Thu, 01 Jan 1970/i.test(cookies[0])
  )
}

// The cookie header of a guest who sends `value` as the cart cookie.
function cartCookieHeader(client: Guest, value: string) {
  const session = client.browser.cookie('dripnepal_session')
  const xsrf = client.browser.cookie('XSRF-TOKEN')
  return {
    Cookie: [`dripnepal_session=${session}`, `XSRF-TOKEN=${xsrf}`, `${COOKIE}=${value}`].join('; '),
  }
}

const hashOf = (token: string) => guestTokenHash(token) as Buffer
const cartOfToken = (token: string) => db.from('carts').where('guest_token_hash', hashOf(token))
const activeCartOfUser = (userId: string) =>
  db.from('carts').where({ user_id: userId, status: 'active' })
// The one cart of a token or of a user (lint: no member access on an await expression).
const tokenCart = (token: string) => cartOfToken(token).firstOrFail()
const userCart = (userId: string) => activeCartOfUser(userId).firstOrFail()
const lineRow = (lineId: string) => db.from('cart_items').where('id', lineId).firstOrFail()
const tokenCartId = async (token: string) => {
  const cart = await tokenCart(token)
  return cart.id as string
}
const tokenCartVersion = async (token: string) => {
  const cart = await tokenCart(token)
  return cart.version as number
}
const userCartVersion = async (userId: string) => {
  const cart = await userCart(userId)
  return cart.version as number
}
const storedPrice = async (lineId: string) => {
  const line = await lineRow(lineId)
  return line.unit_price_minor_at_add as number
}
// The lines of a cart as rows, oldest first, and one of them by position.
const lineAt = async (cartId: string, index: number) => {
  const rows = await linesOf(cartId)
  return rows[index]
}
const cartStatuses = async (userId: string) => {
  const rows = await db.from('carts').where('user_id', userId).select('status')
  return rows.map((row) => row.status as string)
}
// The notices `getCart` shows now.
const noticesOf = async (client: Guest) => {
  const response = await getCart(client)
  return response.body.data.notices as { kind: string; available: number | null }[]
}
// How many points a limiter key has taken, or null when it has none.
const consumed = async (name: RateLimitName, ...parts: string[]) => {
  const state = await rateLimiter(name).get(rateLimitKey(name, ...parts))
  return state ? state.consumed : null
}
// How many limiter rows exist, all of them or those of one 06 §9.1 row (by key prefix).
const limiterRows = async (prefix?: string) => {
  const query = db.from('rate_limits').select('key')
  if (prefix) query.where('key', 'like', `%${prefix}:%`)
  const rows = await query
  return rows.length
}
const linesOf = (cartId: string) =>
  db.from('cart_items').where('cart_id', cartId).orderBy('created_at').orderBy('id')
const cartCount = async () => {
  const rows = await db.from('carts').select('id')
  return rows.length
}

// Distinct creation times in the order of `lineIds`, so the order of lines is not left to chance.
async function orderLines(lineIds: string[]) {
  for (const [index, id] of lineIds.entries()) {
    await db
      .from('cart_items')
      .where('id', id)
      .update({ created_at: new Date(Date.UTC(2026, 10, 1, 0, index)) })
  }
}

// The days between now and a cart's `expires_at`, within a minute.
async function expiresInDays(cartId: string) {
  const result = await db.rawQuery(
    `SELECT extract(epoch FROM (expires_at - now())) / 86400 AS days FROM carts WHERE id = ?`,
    [cartId]
  )
  return Number(result.rows[0].days)
}

/*
 * Puts a cart a day from expiring. A functional test's `now()` is one instant, so the 30 or 90
 * days a fresh cart is given would look pushed even if no write pushed them: a test moves
 * `expires_at` back first, then asserts the write took it forward again.
 */
async function nearExpiry(
  cartId: string,
  assert: { approximately: (a: number, b: number, d: number) => void }
) {
  await db
    .from('carts')
    .where('id', cartId)
    .update({ expires_at: db.raw(`now() + interval '1 day'`) })
  assert.approximately(await expiresInDays(cartId), 1, 0.01)
}

type Tee = { w: Awaited<ReturnType<typeof world>>; made: Made; bm: string; bl: string; wm: string }

async function tee(): Promise<Tee> {
  const w = await world()
  const made = await publishedTee(w)
  return {
    w,
    made,
    bm: made.variants.get('BM')!,
    bl: made.variants.get('BL')!,
    wm: made.variants.get('WM')!,
  }
}

const LINE_MEMBERS = [
  'id',
  'variant_id',
  'product',
  'options',
  'image',
  'quantity',
  'unit_price',
  'compare_at',
  'line_total',
  'available_capped',
]

test.group('T-CART-003 the cart of a guest', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-CART-003 getCart without a cookie is the empty cart, version 0, and sets no cookie and makes no cart', async ({
    assert,
  }) => {
    const client = await visitor()
    const before = await cartCount()
    const response = await getCart(client)
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(response.body, {
      data: { version: 0, item_count: 0, shops: [], items_subtotal: npr(0), notices: [] },
    })
    assert.lengthOf(cartCookies(response), 0)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(await cartCount(), before)
    // A cookie that names no cart reads the same and makes none; the answer drops that cookie.
    const unknown = await getCart(client, cartCookieHeader(client, newGuestToken()))
    assert.equal(unknown.status, 200)
    assert.equal(unknown.body.data.version, 0)
    assert.isTrue(clearsCartCookie(unknown), unknown.headers.getSetCookie().join(' | '))
    assert.equal(await cartCount(), before)
  })

  test('T-CART-003 the first add creates the cart and sets the cookie; only the token hash is stored; the cart lasts 30 days', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const client = await visitor()
    const response = await add(client, wm, 2)
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.version, 2)
    assert.equal(response.body.data.item_count, 2)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')

    const cookies = cartCookies(response)
    assert.lengthOf(cookies, 1)
    const token = tokenOf(client)!
    assert.match(token, /^[A-Za-z0-9_-]{43}$/)
    assert.match(cookies[0], new RegExp(`^${COOKIE}=${token};`))
    assert.match(cookies[0], /;\s*HttpOnly/i)
    assert.match(cookies[0], /;\s*SameSite=Lax/i)
    assert.match(cookies[0], /;\s*Path=\//i)
    assert.match(cookies[0], /;\s*Max-Age=2592000(;|$)/i)
    // The test environment is not served over HTTPS, as the session cookie is not.
    assert.notMatch(cookies[0], /;\s*Secure/i)

    const carts = await cartOfToken(token)
    assert.lengthOf(carts, 1)
    const cart = carts[0]
    assert.isNull(cart.user_id)
    assert.equal(cart.status, 'active')
    assert.equal(cart.version, 2)
    assert.lengthOf(cart.guest_token_hash, 32)
    assert.isAtLeast(await expiresInDays(cart.id), 29.99)
    assert.isAtMost(await expiresInDays(cart.id), 30.01)
    // Neither the token nor the raw bytes are stored anywhere in the row.
    assert.notInclude(JSON.stringify(cart), token)
    const lines = await linesOf(cart.id)
    assert.lengthOf(lines, 1)
    assert.deepInclude(lines[0], { variant_id: wm, quantity: 2, unit_price_minor_at_add: 129900 })
    assert.equal(lines[0].currency, 'NPR')

    // A read finds the cart by the cookie and does not set it again.
    const read = await getCart(client)
    assert.equal(read.status, 200)
    assert.equal(read.body.data.version, 2)
    assert.equal(read.body.data.item_count, 2)
    assert.lengthOf(cartCookies(read), 0)
  })

  test('T-CART-003 getCart shows lines grouped by shop with their variant, options, image and prices, and no other member', async ({
    assert,
  }) => {
    const { w, made, bm, wm } = await tee()
    const client = await visitor()
    const first = await add(client, bm, 2)
    assert.equal(first.status, 200, first.text)
    const second = await add(client, wm, 1)
    assert.equal(second.status, 200, second.text)
    const lines = second.body.data.shops[0].items as { id: string; variant_id: string }[]
    const lineOf = (variantId: string) => lines.find((line) => line.variant_id === variantId)!
    // Every line of the test is created at one instant, so set the order the cart must show.
    await orderLines([lineOf(bm).id, lineOf(wm).id])

    const response = await getCart(client)
    assert.equal(response.status, 200, response.text)
    const data = response.body.data
    assert.sameMembers(Object.keys(data), [
      'version',
      'item_count',
      'shops',
      'items_subtotal',
      'notices',
    ])
    assert.equal(data.version, 3)
    assert.equal(data.item_count, 3)
    assert.lengthOf(data.shops, 1)
    const shop = data.shops[0]
    assert.sameMembers(Object.keys(shop), ['shop', 'items', 'items_subtotal'])
    assert.deepEqual(shop.shop, { slug: w.shop.slug, name: w.shop.name })
    assert.lengthOf(shop.items, 2)
    for (const item of shop.items) assert.sameMembers(Object.keys(item), LINE_MEMBERS)
    const href = `/p/organic-cotton-crew-tee-${made.publicId.toLowerCase()}`
    // Black M: the black image, 2 of its 3 units to sell (1 reserved), compare-at price kept.
    assert.deepEqual(shop.items[0], {
      id: lineOf(bm).id,
      variant_id: bm,
      product: { public_id: made.publicId, title: 'Organic cotton crew tee', href },
      options: [
        { name: 'Colour', label: 'Black' },
        { name: 'Size', label: 'M' },
      ],
      image: { alt: 'Black tee, back', srcset_keys: { 640: 'p/x/abcdef0123456789-640.webp' } },
      quantity: 2,
      unit_price: npr(129900),
      compare_at: npr(159900),
      line_total: npr(259800),
      available_capped: 2,
    })
    // White M: no white image, so the product's first, with the fallback alt text; 15 to sell, shown as 10.
    assert.deepEqual(shop.items[1], {
      id: lineOf(wm).id,
      variant_id: wm,
      product: { public_id: made.publicId, title: 'Organic cotton crew tee', href },
      options: [
        { name: 'Colour', label: 'White' },
        { name: 'Size', label: 'M' },
      ],
      image: {
        alt: 'Organic cotton crew tee',
        srcset_keys: { 320: 'p/x/abcdef0123456789-320.webp' },
      },
      quantity: 1,
      unit_price: npr(129900),
      compare_at: null,
      line_total: npr(129900),
      available_capped: 10,
    })
    // Black M has 2 to sell and 2 in the cart: no notice.
    assert.deepEqual(data.notices, [])
    assert.deepEqual(shop.items_subtotal, npr(389700))
    assert.deepEqual(data.items_subtotal, npr(389700))
    // No guest token, owner or shipping member leaks into the answer.
    assert.notInclude(response.text, 'guest_token')
    assert.notInclude(response.text, 'shipping')
  })

  test('T-CART-003 shops are grouped by their earliest line, each with its own subtotal', async ({
    assert,
  }) => {
    const first = await tee()
    const w2 = await world()
    const plain = await publishedPlain(w2, { priceMinor: 50000, onHand: 5 })
    const client = await visitor()
    // The plain product's line is the older one, so its shop comes first.
    const a = await add(client, first.wm, 1)
    const b = await add(client, plain.variants.get('PL')!, 3)
    assert.equal(a.status, 200, a.text)
    assert.equal(b.status, 200, b.text)
    const lines = (await linesOf(await tokenCartId(tokenOf(client)!))) as {
      id: string
      variant_id: string
    }[]
    await orderLines([
      lines.find((line) => line.variant_id === plain.variants.get('PL'))!.id,
      lines.find((line) => line.variant_id === first.wm)!.id,
    ])
    const response = await getCart(client)
    const shops = response.body.data.shops
    assert.deepEqual(
      shops.map((shop: { shop: { slug: string } }) => shop.shop.slug),
      [w2.shop.slug, first.w.shop.slug]
    )
    assert.deepEqual(shops[0].items_subtotal, npr(150000))
    assert.deepEqual(shops[1].items_subtotal, npr(129900))
    assert.deepEqual(response.body.data.items_subtotal, npr(279900))
    assert.equal(response.body.data.item_count, 4)
    // The plain product has no options and one image.
    assert.deepEqual(shops[0].items[0].options, [])
    assert.deepEqual(shops[0].items[0].image.srcset_keys, {
      320: 'p/x/abcdef0123456789-320.webp',
    })
  })

  test('T-CART-003 a repeated add sums, caps at 10 with a quantity_capped notice, keeps the line and its price, and bumps the version', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const client = await visitor()
    const created = await add(client, wm, 6)
    assert.equal(created.status, 200, created.text)
    const line = created.body.data.shops[0].items[0]
    assert.equal(line.quantity, 6)
    assert.deepEqual(created.body.data.notices, [])
    const cartId = await tokenCartId(tokenOf(client)!)

    await nearExpiry(cartId, assert)
    const more = await add(client, wm, 3)
    assert.equal(more.body.data.shops[0].items[0].quantity, 9)
    // The add pushed the cart's 30 days forward again.
    assert.approximately(await expiresInDays(cartId), 30, 0.01)
    assert.equal(more.body.data.shops[0].items[0].id, line.id)
    assert.deepEqual(more.body.data.notices, [])
    assert.equal(more.body.data.version, created.body.data.version + 1)

    const capped = await add(client, wm, 4)
    assert.equal(capped.status, 200, capped.text)
    assert.lengthOf(capped.body.data.shops[0].items, 1)
    assert.equal(capped.body.data.shops[0].items[0].quantity, 10)
    assert.equal(capped.body.data.item_count, 10)
    assert.deepEqual(capped.body.data.notices, [
      {
        kind: 'quantity_capped',
        cart_item_id: line.id,
        previous_unit_price: null,
        available: null,
      },
    ])
    assert.equal(capped.body.data.version, created.body.data.version + 2)

    // A line already at 10 stays there and says so again.
    const again = await add(client, wm, 1)
    assert.equal(again.body.data.shops[0].items[0].quantity, 10)
    assert.equal(again.body.data.notices[0].kind, 'quantity_capped')

    // The notice is information of the add only: a read does not repeat it.
    const read = await getCart(client)
    assert.deepEqual(read.body.data.notices, [])
    const rows = await linesOf(await tokenCartId(tokenOf(client)!))
    assert.lengthOf(rows, 1)
    assert.deepInclude(rows[0], { quantity: 10, unit_price_minor_at_add: 129900 })
  })

  test('T-CART-003 update sets one quantity and remove deletes one line, each bumps the version and renews the cookie; the cart outlives its last line', async ({
    assert,
  }) => {
    const { bm, wm } = await tee()
    const client = await visitor()
    await add(client, wm, 2)
    const both = await add(client, bm, 1)
    const items = both.body.data.shops[0].items as { id: string; variant_id: string }[]
    const wmLine = items.find((item) => item.variant_id === wm)!
    const bmLine = items.find((item) => item.variant_id === bm)!
    const token = tokenOf(client)!
    const cartId = await tokenCartId(token)
    const version = both.body.data.version as number

    await nearExpiry(cartId, assert)
    const updated = await update(client, wmLine.id, 5)
    assert.equal(updated.status, 200, updated.text)
    const updatedItems = updated.body.data.shops[0].items as {
      variant_id: string
      quantity: number
    }[]
    assert.equal(updatedItems.find((item) => item.variant_id === wm)!.quantity, 5)
    assert.equal(updatedItems.find((item) => item.variant_id === bm)!.quantity, 1)
    assert.equal(updated.body.data.version, version + 1)
    assert.equal(updated.body.data.item_count, 6)
    const renewed = cartCookies(updated)
    assert.lengthOf(renewed, 1)
    assert.match(renewed[0], new RegExp(`^${COOKIE}=${token};`))
    assert.match(renewed[0], /;\s*Max-Age=2592000(;|$)/i)
    assert.approximately(await expiresInDays(cartId), 30, 0.01)

    await nearExpiry(cartId, assert)
    const removed = await remove(client, bmLine.id)
    assert.equal(removed.status, 200, removed.text)
    assert.lengthOf(removed.body.data.shops[0].items, 1)
    assert.equal(removed.body.data.shops[0].items[0].id, wmLine.id)
    assert.equal(removed.body.data.version, version + 2)
    assert.lengthOf(cartCookies(removed), 1)
    assert.lengthOf(await linesOf(cartId), 1)
    assert.approximately(await expiresInDays(cartId), 30, 0.01)

    const emptied = await remove(client, wmLine.id)
    assert.equal(emptied.status, 200, emptied.text)
    assert.deepEqual(emptied.body.data, {
      version: version + 3,
      item_count: 0,
      shops: [],
      items_subtotal: npr(0),
      notices: [],
    })
    assert.lengthOf(await linesOf(cartId), 0)
    const kept = await tokenCart(token)
    assert.equal(kept.status, 'active')
    // The same line twice: the second is a 404.
    const twice = await remove(client, wmLine.id)
    assert.equal(twice.status, 404)
    assert.equal(twice.body.code, 'NOT_FOUND')
  })

  test('T-CART-003 a cookie that is not a token counts as none, and a well-formed token with no cart is used for the new one', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const client = await visitor()
    // Not a token (wrong length, wrong characters): update and remove have no cart.
    for (const value of [
      'garbage',
      'A'.repeat(42),
      `${'A'.repeat(42)}+`,
      '',
      `${'A'.repeat(42)}B`,
    ]) {
      const headers = cartCookieHeader(client, value)
      const cartless = await call(client, 'PATCH', itemPath(randomUUID()), { quantity: 1 }, headers)
      assert.equal(cartless.status, 404, `update with ${JSON.stringify(value)}`)
      const read = await getCart(client, headers)
      assert.equal(read.body.data.version, 0)
    }
    // An add with such a cookie makes a new token, not the cookie's value.
    const before = await cartCount()
    const made = await add(client, wm, 1, cartCookieHeader(client, 'garbage'))
    assert.equal(made.status, 200, made.text)
    const token = tokenOf(client)!
    assert.notEqual(token, 'garbage')
    assert.equal(await cartCount(), before + 1)

    // A well-formed token nobody has used: the add makes the cart for it and sets the same value.
    const other = await visitor()
    const mine = newGuestToken()
    tokenKeys.push(hashOf(mine).toString('hex'))
    const adopted = await add(other, wm, 1, cartCookieHeader(other, mine))
    assert.equal(adopted.status, 200, adopted.text)
    assert.equal(other.browser.cookie(COOKIE), mine)
    assert.lengthOf(await cartOfToken(mine), 1)

    // Its cart no longer active (checked out, expired or merged): the next add makes a second cart
    // for the same token, as the unique index covers active carts only.
    await db.from('carts').where('guest_token_hash', hashOf(mine)).update({ status: 'abandoned' })
    const again = await add(other, wm, 1)
    assert.equal(again.status, 200, again.text)
    assert.equal(again.body.data.item_count, 1)
    assert.equal(other.browser.cookie(COOKIE), mine)
    const carts = await cartOfToken(mine)
    assert.sameMembers(
      carts.map((cart) => cart.status),
      ['abandoned', 'active']
    )

    // Once that cart is gone too, a read finds it empty and drops the cookie.
    await db
      .from('carts')
      .where('guest_token_hash', hashOf(mine))
      .where('status', 'active')
      .update({ status: 'abandoned' })
    const empty = await getCart(other)
    assert.equal(empty.body.data.version, 0)
    assert.isTrue(clearsCartCookie(empty), empty.headers.getSetCookie().join(' | '))
    assert.isUndefined(other.browser.cookie(COOKIE), 'the browser dropped the cookie')
  })

  test('T-CART-003 update and remove of a guest without a cart are 404, and a query parameter or a non-UUID line is refused', async ({
    assert,
  }) => {
    const client = await visitor()
    const lineId = randomUUID()
    assert.equal(await statusOf(update(client, lineId, 1)), 404)
    assert.equal(await statusOf(remove(client, lineId)), 404)
    assert.lengthOf(cartCookies(await remove(client, lineId)), 0, 'a refusal sets no cookie')
    // The line ID must look like a UUID or the route does not match.
    for (const bad of [
      'not-a-uuid',
      '123',
      `${lineId}x`,
      lineId.toUpperCase().replace(/-/g, '_'),
    ]) {
      const patched = await call(client, 'PATCH', itemPath(bad), { quantity: 1 })
      assert.equal(patched.status, 404, `PATCH ${bad}`)
      assert.equal(patched.body.code, 'NOT_FOUND')
      const deleted = await call(client, 'DELETE', itemPath(bad))
      assert.equal(deleted.status, 404, `DELETE ${bad}`)
    }
    const query = await call(client, 'GET', `${CART}?expand=all`)
    assert.equal(query.status, 400)
    assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')
    const queryWrite = await call(client, 'POST', `${ITEMS}?quantity=2`, {
      variant_id: randomUUID(),
      quantity: 1,
    })
    assert.equal(queryWrite.status, 400)
    assert.equal(queryWrite.body.code, 'INVALID_QUERY_PARAMETER')
  })
})

test.group('T-CART-003 the cart of a signed-in user', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-CART-003 a signed-in user adds, updates and removes in their own cart, found by user, for 90 days, with no cookie', async ({
    assert,
  }) => {
    const { bm, wm } = await tee()
    const { user, client } = await customer()
    const empty = await getCart(client)
    assert.equal(empty.status, 200)
    assert.equal(empty.body.data.version, 0)

    const first = await add(client, wm, 2)
    assert.equal(first.status, 200, first.text)
    assert.lengthOf(cartCookies(first), 0)
    assert.equal(first.body.data.version, 2)
    const carts = await activeCartOfUser(user.id)
    assert.lengthOf(carts, 1)
    assert.isNull(carts[0].guest_token_hash)
    assert.isAtLeast(await expiresInDays(carts[0].id), 89.99)
    assert.isAtMost(await expiresInDays(carts[0].id), 90.01)

    const cartId = carts[0].id as string
    await nearExpiry(cartId, assert)
    const second = await add(client, bm, 1)
    assert.approximately(await expiresInDays(cartId), 90, 0.01)
    const items = second.body.data.shops[0].items as { id: string; variant_id: string }[]
    const wmLine = items.find((item) => item.variant_id === wm)!
    const bmLine = items.find((item) => item.variant_id === bm)!
    await nearExpiry(cartId, assert)
    const updated = await update(client, wmLine.id, 4)
    assert.equal(updated.status, 200, updated.text)
    assert.equal(updated.body.data.item_count, 5)
    assert.lengthOf(cartCookies(updated), 0)
    assert.approximately(await expiresInDays(cartId), 90, 0.01)
    await nearExpiry(cartId, assert)
    const removed = await remove(client, bmLine.id)
    assert.equal(removed.status, 200, removed.text)
    assert.approximately(await expiresInDays(cartId), 90, 0.01)
    assert.equal(removed.body.data.version, 5)
    assert.lengthOf(removed.body.data.shops[0].items, 1)

    // A second session of the same user finds the same cart, and adds to it.
    const other: Guest = { browser: await signIn(user.id), ip: client.ip }
    const read = await getCart(other)
    assert.equal(read.body.data.item_count, 4)
    const more = await add(other, wm, 1)
    assert.equal(more.body.data.item_count, 5)
    assert.lengthOf(await activeCartOfUser(user.id), 1)
  })

  test('T-CART-003 a guest cookie is ignored for a signed-in user, and the guest cart is not touched', async ({
    assert,
  }) => {
    const { bm, wm } = await tee()
    const client = await visitor()
    const guestAdd = await add(client, wm, 2)
    assert.equal(guestAdd.status, 200, guestAdd.text)
    const token = tokenOf(client)!
    const guestCart = await tokenCart(token)

    // The same browser signs in, still holding its cart cookie.
    const user = await UserFactory.create()
    await user.refresh()
    users.push(user.id)
    const signedIn = await client.browser.request(`/__test__/courier/sign-in/${user.id}`)
    await signedIn.text()
    assert.equal(client.browser.cookie(COOKIE), token)

    const read = await getCart(client)
    assert.equal(read.status, 200, read.text)
    assert.equal(read.body.data.version, 0, 'the guest cart is not the user cart')
    assert.equal(read.body.data.item_count, 0)

    const added = await add(client, bm, 1)
    assert.equal(added.status, 200, added.text)
    assert.lengthOf(cartCookies(added), 0)
    assert.equal(added.body.data.item_count, 1)
    const userCarts = await activeCartOfUser(user.id)
    assert.lengthOf(userCarts, 1)
    assert.notEqual(userCarts[0].id, guestCart.id)
    // The guest cart is as it was: active, its line, its version.
    const guestNow = await tokenCart(token)
    assert.equal(guestNow.status, 'active')
    assert.equal(guestNow.version, guestCart.version)
    const guestLines = await linesOf(guestCart.id)
    assert.lengthOf(guestLines, 1)
    assert.deepInclude(guestLines[0], { variant_id: wm, quantity: 2 })
  })

  test('T-CART-003 a user who has not verified their email may use the cart', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const { client } = await customer('pending_verification')
    const response = await add(client, wm, 1)
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.item_count, 1)
  })
})

test.group('T-CART-003 what addCartItem refuses', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-CART-003 an unknown, archived or unpublished variant and a suspended shop are 404, and make no cart and no cookie', async ({
    assert,
  }) => {
    const unknown = await visitor()
    const before = await cartCount()
    const missing = await add(unknown, randomUUID(), 1)
    assert.equal(missing.status, 404)
    assert.equal(missing.body.code, 'NOT_FOUND')
    assert.lengthOf(cartCookies(missing), 0)
    assert.isUndefined(unknown.browser.cookie(COOKIE))

    const { w, made, bm, wm } = await tee()
    await db.from('product_variants').where('id', bm).update({ status: 'archived' })
    const archived = await add(unknown, bm, 1)
    assert.equal(archived.status, 404, 'an archived variant')

    // A draft product's variant is not on the storefront.
    const draft = await ProductFactory.merge({ shopId: w.shop.shopId }).create()
    const draftVariant = await db.from('product_variants').where('product_id', draft.id).first()
    await db.from('inventory_items').where('variant_id', draftVariant.id).update({ on_hand: 5 })
    const drafted = await add(unknown, draftVariant.id, 1)
    assert.equal(drafted.status, 404, 'a draft')

    const offered = await add(unknown, wm, 1)
    assert.equal(offered.status, 200, 'the published variant is added')
    await act(w, made.productId, 'unpublish')
    const unpublished = await add(await visitor(), wm, 1)
    assert.equal(unpublished.status, 404, 'an unpublished product')
    assert.equal(unpublished.body.code, 'NOT_FOUND')

    const second = await tee()
    await setShopStatus(second.w.shop.shopId, 'suspended', 'fulfill_existing')
    const suspended = await add(await visitor(), second.wm, 1)
    assert.equal(suspended.status, 404, 'a suspended shop')
    // Only the one successful add made a cart.
    assert.equal(await cartCount(), before + 1)
  })

  test('T-CART-003 a variant with nothing available is 409 OUT_OF_STOCK with insufficient_stock and available 0, and the cart is unchanged', async ({
    assert,
  }) => {
    const { bl, wm } = await tee()
    const client = await visitor()
    const first = await add(client, wm, 2)
    assert.equal(first.status, 200, first.text)
    const token = tokenOf(client)!
    const cart = await tokenCart(token)
    const linesBefore = await linesOf(cart.id)

    const response = await add(client, bl, 1)
    assert.equal(response.status, 409, response.text)
    assert.equal(response.body.code, 'OUT_OF_STOCK')
    assert.lengthOf(response.body.errors, 1)
    assert.deepInclude(response.body.errors[0], {
      field: 'variant_id',
      code: 'insufficient_stock',
      available: 0,
    })
    assert.lengthOf(cartCookies(response), 0)
    const cartAfter = await tokenCart(token)
    assert.equal(cartAfter.version, cart.version)
    assert.deepEqual(await linesOf(cart.id), linesBefore)
    const read = await getCart(client)
    assert.equal(read.body.data.version, first.body.data.version)

    // All of the stock reserved, and no stock row at all, are nothing available too.
    await db.from('inventory_items').where('variant_id', wm).update({ reserved: 15 })
    const reserved = await add(client, wm, 1)
    assert.equal(reserved.status, 409)
    assert.equal(reserved.body.errors[0].available, 0)
    await db.from('inventory_items').where('variant_id', wm).delete()
    const noRow = await add(client, wm, 1)
    assert.equal(noRow.status, 409)
    assert.equal(noRow.body.code, 'OUT_OF_STOCK')
    assert.deepEqual(await linesOf(cart.id), linesBefore)

    // A guest with no cart is refused the same way and gets no cart and no cookie.
    const fresh = await visitor()
    const before = await cartCount()
    const refused = await add(fresh, bl, 1)
    assert.equal(refused.status, 409)
    assert.lengthOf(cartCookies(refused), 0)
    assert.equal(await cartCount(), before)
  })

  test('T-CART-003 a quantity above the stock is accepted and flagged insufficient_stock by the cart', async ({
    assert,
  }) => {
    const { bm } = await tee()
    const { client } = await customer()
    // Black M has 2 to sell.
    const response = await add(client, bm, 5)
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.shops[0].items[0].quantity, 5)
    assert.deepEqual(
      response.body.data.notices.map((notice: { kind: string; available: number | null }) => [
        notice.kind,
        notice.available,
      ]),
      [['insufficient_stock', 2]]
    )
  })

  test('T-CART-003 a quantity outside 1 to 10 or not an integer, and a bad variant_id, are 422 and write nothing', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const client = await visitor()
    const before = await cartCount()
    const cases: [string, Record<string, unknown>, string, string][] = [
      ['zero', { variant_id: wm, quantity: 0 }, 'quantity', 'range'],
      ['eleven', { variant_id: wm, quantity: 11 }, 'quantity', 'range'],
      ['negative', { variant_id: wm, quantity: -1 }, 'quantity', 'range'],
      ['a decimal', { variant_id: wm, quantity: 1.5 }, 'quantity', 'without_decimals'],
      ['a string', { variant_id: wm, quantity: '2' }, 'quantity', 'number'],
      ['missing', { variant_id: wm }, 'quantity', 'required'],
      ['no variant', { quantity: 1 }, 'variant_id', 'required'],
      ['not a uuid', { variant_id: 'abc', quantity: 1 }, 'variant_id', 'uuid'],
    ]
    for (const [label, body, field, code] of cases) {
      const response = await call(client, 'POST', ITEMS, body)
      assert.equal(response.status, 422, `${label}: ${response.text}`)
      assert.equal(response.body.code, 'VALIDATION_FAILED', label)
      assert.deepInclude(response.body.errors[0], { field, code }, label)
    }
    for (const [label, quantity] of [
      ['one', 1],
      ['ten', 10],
    ] as const) {
      const ok = await add(await visitor(), wm, quantity)
      assert.equal(ok.status, 200, `${label}: ${ok.text}`)
    }
    // Only the two good adds made a cart.
    assert.equal(await cartCount(), before + 2)
    // updateCartItem takes the same bounds.
    const { client: owner } = await customer()
    const made = await add(owner, wm, 1)
    const lineId = made.body.data.shops[0].items[0].id as string
    for (const quantity of [0, 11, 1.5, '3', null]) {
      const response = await call(owner, 'PATCH', itemPath(lineId), { quantity })
      assert.equal(response.status, 422, JSON.stringify(quantity))
      assert.equal(response.body.errors[0].field, 'quantity')
    }
    const missing = await call(owner, 'PATCH', itemPath(lineId), {})
    assert.equal(missing.status, 422)
    assert.deepInclude(missing.body.errors[0], { field: 'quantity', code: 'required' })
  })

  test('T-SEC-003 a client price, shop or any other member is 422 unknown_field and writes nothing', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const client = await visitor()
    const before = await cartCount()
    for (const member of ['unit_price', 'price', 'unit_price_minor_at_add', 'shop_id', 'cart_id']) {
      const response = await call(client, 'POST', ITEMS, {
        variant_id: wm,
        quantity: 1,
        [member]: 1,
      })
      assert.equal(response.status, 422, member)
      assert.equal(response.body.code, 'VALIDATION_FAILED')
      assert.deepInclude(response.body.errors[0], { field: member, code: 'unknown_field' })
    }
    assert.equal(await cartCount(), before)
    // The same on update and remove.
    const { client: owner } = await customer()
    const made = await add(owner, wm, 1)
    const lineId = made.body.data.shops[0].items[0].id as string
    const priced = await call(owner, 'PATCH', itemPath(lineId), { quantity: 2, unit_price: 1 })
    assert.equal(priced.status, 422)
    assert.deepInclude(priced.body.errors[0], { field: 'unit_price', code: 'unknown_field' })
    const removed = await call(owner, 'DELETE', itemPath(lineId), { quantity: 1 })
    assert.equal(removed.status, 422)
    assert.deepInclude(removed.body.errors[0], { field: 'quantity', code: 'unknown_field' })
    // Neither refused call changed the line.
    const line = await db.from('cart_items').where('id', lineId).first()
    assert.deepInclude(line, { quantity: 1, unit_price_minor_at_add: 129900 })
  })
})

test.group('T-CART-002 the notices of getCart', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  // One line of white M (129900) in a guest's cart; the line's ID.
  async function lineOfWhiteM(quantity = 2) {
    const fixture = await tee()
    const client = await visitor()
    const response = await add(client, fixture.wm, quantity)
    if (response.status !== 200) throw new Error(`addCartItem answered ${response.status}`)
    const lineId = response.body.data.shops[0].items[0].id as string
    return { ...fixture, client, lineId }
  }

  test('T-CART-002 a changed price gives price_changed with the stored price, the line shows the new one, and update accepts it', async ({
    assert,
  }) => {
    const { client, wm, lineId } = await lineOfWhiteM()
    await db.from('product_variants').where('id', wm).update({ price_minor: 139900 })
    const changed = await getCart(client)
    assert.deepEqual(changed.body.data.notices, [
      {
        kind: 'price_changed',
        cart_item_id: lineId,
        previous_unit_price: npr(129900),
        available: null,
      },
    ])
    const item = changed.body.data.shops[0].items[0]
    assert.deepEqual(item.unit_price, npr(139900))
    assert.deepEqual(item.line_total, npr(279800))
    // A changed price still counts in the subtotals.
    assert.deepEqual(changed.body.data.items_subtotal, npr(279800))

    // Adding more of the variant keeps the stored price, so the notice stays.
    const added = await add(client, wm, 1)
    assert.equal(added.body.data.notices[0].kind, 'price_changed')
    assert.deepEqual(added.body.data.notices[0].previous_unit_price, npr(129900))
    assert.equal(await storedPrice(lineId), 129900)

    // Update with the same quantity accepts the new price: the stored price is read again.
    const accepted = await update(client, lineId, 3)
    assert.equal(accepted.status, 200, accepted.text)
    assert.deepEqual(accepted.body.data.notices, [])
    assert.equal(await storedPrice(lineId), 139900)

    // A cheaper price is a change too, shown against the price accepted.
    await db.from('product_variants').where('id', wm).update({ price_minor: 119900 })
    const cheaper = await getCart(client)
    assert.deepEqual(cheaper.body.data.notices, [
      {
        kind: 'price_changed',
        cart_item_id: lineId,
        previous_unit_price: npr(139900),
        available: null,
      },
    ])
    // Removing the line clears it.
    const removed = await remove(client, lineId)
    assert.deepEqual(removed.body.data.notices, [])
  })

  test('T-CART-002 less stock than the line gives insufficient_stock with the available quantity; none gives out_of_stock alone', async ({
    assert,
  }) => {
    const { client, wm, lineId } = await lineOfWhiteM(5)
    const stock = (values: Record<string, number>) =>
      db.from('inventory_items').where('variant_id', wm).update(values)

    await stock({ on_hand: 3 })
    const low = await getCart(client)
    assert.deepEqual(low.body.data.notices, [
      { kind: 'insufficient_stock', cart_item_id: lineId, previous_unit_price: null, available: 3 },
    ])
    assert.equal(low.body.data.shops[0].items[0].available_capped, 3)
    // The line still counts: it can be bought at a lower quantity.
    assert.deepEqual(low.body.data.items_subtotal, npr(649500))

    // Reserved units are not available: 5 on hand, 3 reserved, 2 to sell.
    await stock({ on_hand: 5, reserved: 3 })
    const reserved = await getCart(client)
    assert.equal(reserved.body.data.notices[0].available, 2)

    // Exactly the quantity: no notice.
    await stock({ on_hand: 5, reserved: 0 })
    assert.deepEqual(await noticesOf(client), [])

    await stock({ on_hand: 0, reserved: 0 })
    const sold = await getCart(client)
    assert.deepEqual(sold.body.data.notices, [
      { kind: 'out_of_stock', cart_item_id: lineId, previous_unit_price: null, available: null },
    ])
    assert.equal(sold.body.data.shops[0].items[0].available_capped, 0)
    // A sold-out line is left out of the subtotals, but still counted in the badge.
    assert.deepEqual(sold.body.data.shops[0].items_subtotal, npr(0))
    assert.deepEqual(sold.body.data.items_subtotal, npr(0))
    assert.equal(sold.body.data.item_count, 5)
    assert.deepEqual(sold.body.data.shops[0].items[0].line_total, npr(649500))

    // On hand but all reserved, and a stock row that is gone, are sold out as well.
    await stock({ on_hand: 5, reserved: 5 })
    const reservedAll = await noticesOf(client)
    assert.equal(reservedAll[0].kind, 'out_of_stock')
    await db.from('inventory_items').where('variant_id', wm).delete()
    const noRow = await getCart(client)
    assert.deepEqual(
      noRow.body.data.notices.map((notice: { kind: string }) => notice.kind),
      ['out_of_stock']
    )
  })

  test('T-CART-002 a price change and sold out together give both notices, the price first', async ({
    assert,
  }) => {
    const { client, wm, lineId } = await lineOfWhiteM()
    await db.from('product_variants').where('id', wm).update({ price_minor: 100000 })
    await db.from('inventory_items').where('variant_id', wm).update({ on_hand: 0, reserved: 0 })
    const response = await getCart(client)
    assert.deepEqual(
      response.body.data.notices.map((notice: { kind: string; cart_item_id: string }) => [
        notice.kind,
        notice.cart_item_id,
      ]),
      [
        ['price_changed', lineId],
        ['out_of_stock', lineId],
      ]
    )
  })

  test('T-CART-002 an archived variant gives unavailable alone and is left out of the subtotals', async ({
    assert,
  }) => {
    const { client, bm, wm, lineId } = await lineOfWhiteM(2)
    const other = await add(client, bm, 1)
    assert.equal(other.status, 200, other.text)
    await db.from('product_variants').where('id', wm).update({ status: 'archived' })
    // The archived variant also changed price and sold out: still one notice.
    await db.from('inventory_items').where('variant_id', wm).update({ on_hand: 0, reserved: 0 })
    const response = await getCart(client)
    assert.deepEqual(response.body.data.notices, [
      { kind: 'unavailable', cart_item_id: lineId, previous_unit_price: null, available: null },
    ])
    const items = response.body.data.shops[0].items as {
      variant_id: string
      available_capped: number
    }[]
    assert.equal(items.find((item) => item.variant_id === wm)!.available_capped, 0)
    // Only black M (1 × 129900) counts.
    assert.deepEqual(response.body.data.items_subtotal, npr(129900))
    assert.equal(response.body.data.item_count, 3)
    // The line can still be removed.
    const removed = await remove(client, lineId)
    assert.equal(removed.status, 200, removed.text)
    assert.deepEqual(removed.body.data.notices, [])
  })

  test('T-CART-002 an unpublished product gives unavailable for each of its lines', async ({
    assert,
  }) => {
    const { client, w, made, bm, lineId } = await lineOfWhiteM(1)
    const other = await add(client, bm, 1)
    assert.equal(other.status, 200, other.text)
    await act(w, made.productId, 'unpublish')
    const response = await getCart(client)
    assert.sameMembers(
      response.body.data.notices.map((notice: { kind: string }) => notice.kind),
      ['unavailable', 'unavailable']
    )
    assert.include(
      response.body.data.notices.map((notice: { cart_item_id: string }) => notice.cart_item_id),
      lineId
    )
    assert.deepEqual(response.body.data.items_subtotal, npr(0))
    assert.equal(response.body.data.item_count, 2)
  })

  test('T-CART-002 a suspended shop gives unavailable for its lines only; another shop is counted and shown first when its line is older', async ({
    assert,
  }) => {
    const suspendedShop = await tee()
    const plainWorld = await world()
    const plain = await publishedPlain(plainWorld, { priceMinor: 50000, onHand: 5 })
    const client = await visitor()
    const a = await add(client, suspendedShop.wm, 1)
    const b = await add(client, plain.variants.get('PL')!, 2)
    assert.equal(a.status, 200, a.text)
    assert.equal(b.status, 200, b.text)
    const lines = (await linesOf(await tokenCartId(tokenOf(client)!))) as {
      id: string
      variant_id: string
    }[]
    const suspendedLine = lines.find((line) => line.variant_id === suspendedShop.wm)!
    const plainLine = lines.find((line) => line.variant_id === plain.variants.get('PL'))!
    await orderLines([suspendedLine.id, plainLine.id])
    await setShopStatus(suspendedShop.w.shop.shopId, 'suspended', 'fulfill_existing')

    const response = await getCart(client)
    assert.deepEqual(response.body.data.notices, [
      {
        kind: 'unavailable',
        cart_item_id: suspendedLine.id,
        previous_unit_price: null,
        available: null,
      },
    ])
    const [first, second] = response.body.data.shops
    assert.equal(first.shop.slug, suspendedShop.w.shop.slug)
    assert.deepEqual(first.items_subtotal, npr(0))
    assert.equal(second.shop.slug, plainWorld.shop.slug)
    assert.deepEqual(second.items_subtotal, npr(100000))
    assert.deepEqual(response.body.data.items_subtotal, npr(100000))
    assert.equal(response.body.data.item_count, 3)
  })

  test('T-CART-002 updateCartItem on an unavailable line succeeds, reads the price again, and the line keeps its unavailable notice', async ({
    assert,
  }) => {
    const { client, w, made, wm, lineId } = await lineOfWhiteM(2)
    await act(w, made.productId, 'unpublish')
    await db.from('product_variants').where('id', wm).update({ price_minor: 139900 })
    const before = await getCart(client)
    const response = await update(client, lineId, 4)
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.version, before.body.data.version + 1)
    const item = response.body.data.shops[0].items[0]
    assert.equal(item.quantity, 4)
    assert.equal(item.available_capped, 0)
    // An unavailable line carries no other notice, and its stored price was still read again.
    assert.deepEqual(response.body.data.notices, [
      { kind: 'unavailable', cart_item_id: lineId, previous_unit_price: null, available: null },
    ])
    assert.equal(await storedPrice(lineId), 139900)
    assert.deepEqual(response.body.data.items_subtotal, npr(0))
    const row = await lineRow(lineId)
    assert.equal(row.quantity, 4)
  })

  test('T-CART-002 notices of a signed-in user come from the same rules', async ({ assert }) => {
    const { wm } = await tee()
    const { client } = await customer()
    const made = await add(client, wm, 4)
    const lineId = made.body.data.shops[0].items[0].id as string
    await db.from('inventory_items').where('variant_id', wm).update({ on_hand: 2 })
    const response = await getCart(client)
    assert.deepEqual(response.body.data.notices, [
      { kind: 'insufficient_stock', cart_item_id: lineId, previous_unit_price: null, available: 2 },
    ])
  })
})

test.group('T-CART-102 a cart holds at most 50 lines', (group) => {
  group.each.teardown(forgetMade)

  test('T-CART-102 a 51st distinct line is 422 too_many and changes nothing, while an add to an existing line of a full cart works', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const productIds: string[] = []
    for (let n = 0; n < 51; n++) {
      const product = await ProductFactory.merge({ shopId: shop.id }).apply('published').create()
      productIds.push(product.id)
    }
    const variants = (await db
      .from('product_variants')
      .whereIn('product_id', productIds)
      .select('id', 'price_minor')) as { id: string; price_minor: number }[]
    assert.lengthOf(variants, 51)
    await db
      .from('inventory_items')
      .whereIn(
        'variant_id',
        variants.map((variant) => variant.id)
      )
      .update({ on_hand: 5 })

    const { user, client } = await customer()
    const first = await add(client, variants[0].id, 1)
    assert.equal(first.status, 200, first.text)
    const cart = await userCart(user.id)
    // Lines 2 to 50 are written directly: 49 adds would only exercise the limiters.
    await db.table('cart_items').multiInsert(
      variants.slice(1, 50).map((variant) => ({
        cart_id: cart.id,
        variant_id: variant.id,
        quantity: 1,
        unit_price_minor_at_add: variant.price_minor,
      }))
    )
    assert.lengthOf(await linesOf(cart.id), 50)
    const versionBefore = await userCartVersion(user.id)

    const refused = await add(client, variants[50].id, 1)
    assert.equal(refused.status, 422, refused.text)
    assert.equal(refused.body.code, 'VALIDATION_FAILED')
    assert.lengthOf(refused.body.errors, 1)
    assert.deepInclude(refused.body.errors[0], { field: 'variant_id', code: 'too_many' })
    assert.lengthOf(await linesOf(cart.id), 50)
    assert.equal(await userCartVersion(user.id), versionBefore)

    // A variant the cart already has is not a new line: adding to it works in a full cart.
    const existing = await add(client, variants[0].id, 2)
    assert.equal(existing.status, 200, existing.text)
    assert.equal(existing.body.data.item_count, 52)
    assert.lengthOf(await linesOf(cart.id), 50)
    assert.equal(await userCartVersion(user.id), versionBefore + 1)

    // Removing one line makes room for the 51st.
    const second = await lineAt(cart.id, 1)
    const lineId = second.id as string
    const removed = await remove(client, lineId)
    assert.equal(removed.status, 200, removed.text)
    const admitted = await add(client, variants[50].id, 1)
    assert.equal(admitted.status, 200, admitted.text)
    assert.lengthOf(await linesOf(cart.id), 50)
  })
})

test.group('T-SEC-006 a cart line is looked up only in the caller cart', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  // What a refusal shows a client: the status and the problem's own members, not its request ID.
  const refusal = (response: { status: number; body: Record<string, unknown> }) => ({
    status: response.status,
    code: response.body.code,
    title: response.body.title,
    detail: response.body.detail,
    type: response.body.type,
  })

  test('T-SEC-006 another user or another guest line is 404 on update and remove, like an unknown ID, and nothing changes', async ({
    assert,
  }) => {
    const { wm, bm } = await tee()
    const mine = await customer()
    const theirs = await customer()
    const myAdd = await add(mine.client, bm, 1)
    const theirAdd = await add(theirs.client, wm, 2)
    const myLine = myAdd.body.data.shops[0].items[0].id as string
    const theirLine = theirAdd.body.data.shops[0].items[0].id as string
    const theirCart = await userCart(theirs.user.id)
    const theirLinesBefore = await linesOf(theirCart.id)
    const unknownUpdate = await update(mine.client, randomUUID(), 3)
    const unknownRemove = await remove(mine.client, randomUUID())
    assert.equal(unknownUpdate.status, 404)

    // User against user.
    const foreignUpdate = await update(mine.client, theirLine, 7)
    const foreignRemove = await remove(mine.client, theirLine)
    assert.deepEqual(refusal(foreignUpdate), refusal(unknownUpdate))
    assert.deepEqual(refusal(foreignRemove), refusal(unknownRemove))
    assert.equal(foreignUpdate.body.code, 'NOT_FOUND')

    // Guest against guest, and across kinds.
    const guestOne = await visitor()
    const guestTwo = await visitor()
    const oneAdd = await add(guestOne, wm, 1)
    const twoAdd = await add(guestTwo, wm, 3)
    const oneLine = oneAdd.body.data.shops[0].items[0].id as string
    const twoLine = twoAdd.body.data.shops[0].items[0].id as string
    const twoCart = await tokenCart(tokenOf(guestTwo)!)
    const twoLinesBefore = await linesOf(twoCart.id)
    for (const [label, actor, line] of [
      ['guest on a guest line', guestOne, twoLine],
      ['guest on a user line', guestOne, theirLine],
      ['user on a guest line', mine.client, twoLine],
    ] as const) {
      const patched = await update(actor, line, 9)
      const deleted = await remove(actor, line)
      assert.deepEqual(refusal(patched), refusal(unknownUpdate), `${label}: update`)
      assert.deepEqual(refusal(deleted), refusal(unknownRemove), `${label}: remove`)
    }
    // Nothing of the owners changed: lines, versions, prices.
    assert.deepEqual(await linesOf(theirCart.id), theirLinesBefore)
    assert.deepEqual(await linesOf(twoCart.id), twoLinesBefore)
    assert.equal(await userCartVersion(theirs.user.id), theirCart.version)
    assert.equal(await tokenCartVersion(tokenOf(guestTwo)!), twoCart.version)
    // The callers own lines were untouched as well.
    assert.deepInclude(await db.from('cart_items').where('id', myLine).first(), { quantity: 1 })
    assert.deepInclude(await db.from('cart_items').where('id', oneLine).first(), { quantity: 1 })
    // Each still reaches their own line.
    assert.equal(await statusOf(update(mine.client, myLine, 2)), 200)
    assert.equal(await statusOf(update(guestOne, oneLine, 2)), 200)
  })

  test('T-SEC-006 a user without a cart and a line of a cart that is no longer active are 404', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const { user, client } = await customer()
    const none = await update(client, randomUUID(), 1)
    assert.equal(none.status, 404)
    assert.equal(await statusOf(remove(client, randomUUID())), 404)

    const made = await add(client, wm, 2)
    const lineId = made.body.data.shops[0].items[0].id as string
    const cart = await userCart(user.id)
    // The checkout converted the cart: its lines are not reachable, and the next read starts over.
    await db.from('carts').where('id', cart.id).update({ status: 'converted' })
    const stale = await update(client, lineId, 5)
    assert.equal(stale.status, 404)
    assert.equal(await statusOf(remove(client, lineId)), 404)
    assert.deepInclude(await db.from('cart_items').where('id', lineId).first(), { quantity: 2 })
    const read = await getCart(client)
    assert.equal(read.body.data.version, 0)
    // A new add makes a new active cart beside the converted one.
    const fresh = await add(client, wm, 1)
    assert.equal(fresh.status, 200, fresh.text)
    assert.sameMembers(await cartStatuses(user.id), ['converted', 'active'])
  })
})

test.group('T-CART-003 the limits of the cart', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-CART-003 the 61st add of a signed-in user in a minute is 429 and adds nothing, a refused add still counts, and the add is not charged to api_user', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const { user, client } = await customer()
    await rateLimiter('cart_add').set(rateLimitKey('cart_add', user.id), 58, '1 minute')
    // The 59th point goes to a refused call: the limit is charged before the validator.
    const invalid = await call(client, 'POST', ITEMS, { variant_id: wm, quantity: 0 })
    assert.equal(invalid.status, 422)
    const last = await add(client, wm, 1)
    assert.equal(last.status, 200, 'the 60th add passes')
    const refused = await add(client, wm, 1)
    assert.equal(refused.status, 429, refused.text)
    assert.equal(refused.body.code, 'RATE_LIMITED')
    assert.isNotNull(refused.headers.get('retry-after'))
    const cart = await userCart(user.id)
    const lines = await linesOf(cart.id)
    assert.lengthOf(lines, 1)
    assert.equal(lines[0].quantity, 1)
    // addCartItem is charged `cart_add` only, never `api_user`.
    assert.isNull(await rateLimiter('api_user').get(rateLimitKey('api_user', user.id)))

    // Another user is not affected, and their other operations take `api_user`, nothing else.
    const other = await customer()
    const made = await add(other.client, wm, 1)
    assert.equal(made.status, 200, made.text)
    const lineId = made.body.data.shops[0].items[0].id as string
    assert.equal(await statusOf(getCart(other.client)), 200)
    assert.equal(await statusOf(update(other.client, lineId, 2)), 200)
    assert.equal(await consumed('api_user', other.user.id), 2)
    assert.isNull(await consumed('catalog_ip', clientNetwork(other.client.ip)))
  })

  test('T-CART-003 the 61st add of a guest in a minute is 429, keyed on the hash of the token of their cart', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const client = await visitor()
    const first = await add(client, wm, 1)
    assert.equal(first.status, 200, first.text)
    const token = tokenOf(client)!
    const hex = hashOf(token).toString('hex')
    // The first add had no cart for its token, so it took the network's point, not cart_add.
    assert.isNull(await consumed('cart_add', hex))
    assert.equal(await statusOf(add(client, wm, 1)), 200)
    assert.equal(await consumed('cart_add', hex), 1)
    await rateLimiter('cart_add').set(rateLimitKey('cart_add', hex), 59, '1 minute')
    assert.equal(await statusOf(add(client, wm, 1)), 200, 'the 60th add passes')
    const refused = await add(client, wm, 1)
    assert.equal(refused.status, 429, refused.text)
    assert.equal(refused.body.code, 'RATE_LIMITED')
    assert.isNotNull(refused.headers.get('retry-after'))
    assert.lengthOf(cartCookies(refused), 0)
    const cart = await tokenCart(token)
    // The first add, the second and the 60th made 3; the refused 61st added nothing.
    assert.deepInclude(await lineAt(cart.id, 0), { quantity: 3 })
  })

  test('T-CART-003 a guest whose cookie has a cart takes cart_guest for getCart, update and remove and cart_add for the add, and no cart_guest_ip point after the first add', async ({
    assert,
  }) => {
    const { wm, bm } = await tee()
    const client = await visitor()
    const network = clientNetwork(client.ip)
    const made = await add(client, wm, 2)
    assert.equal(made.status, 200, made.text)
    const wmLine = made.body.data.shops[0].items[0].id as string
    const hex = hashOf(tokenOf(client)!).toString('hex')
    // The first add had no cart for its token: the network's point, nothing on the token.
    assert.equal(await consumed('cart_guest_ip', network), 1)
    assert.isNull(await consumed('cart_add', hex))
    assert.isNull(await consumed('cart_guest', hex))

    const second = await add(client, bm, 1)
    assert.equal(second.status, 200, second.text)
    const bmLine = (second.body.data.shops[0].items as { id: string; variant_id: string }[]).find(
      (item) => item.variant_id === bm
    )!.id
    assert.equal(await consumed('cart_add', hex), 1)
    assert.isNull(await consumed('cart_guest', hex))

    assert.equal(await statusOf(getCart(client)), 200)
    assert.equal(await consumed('cart_guest', hex), 1)
    assert.equal(await statusOf(update(client, wmLine, 3)), 200)
    assert.equal(await consumed('cart_guest', hex), 2)
    assert.equal(await statusOf(remove(client, bmLine)), 200)
    assert.equal(await consumed('cart_guest', hex), 3)
    // A refused call takes its point too: an unknown line is a 404.
    assert.equal(await statusOf(remove(client, randomUUID())), 404)
    assert.equal(await consumed('cart_guest', hex), 4)
    // None of them touched the network's key or the add's, and none took catalog_ip.
    assert.equal(await consumed('cart_guest_ip', network), 1)
    assert.equal(await consumed('cart_add', hex), 1)
    assert.isNull(await consumed('catalog_ip', network))
  })

  test('T-CART-003 past cart_guest the three calls are 429 and change nothing, and the add still works', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const client = await visitor()
    const made = await add(client, wm, 2)
    const lineId = made.body.data.shops[0].items[0].id as string
    const hex = hashOf(tokenOf(client)!).toString('hex')
    await rateLimiter('cart_guest').set(rateLimitKey('cart_guest', hex), 299, '1 minute')
    assert.equal(await statusOf(getCart(client)), 200, 'the 300th call passes')
    for (const refused of [getCart(client), update(client, lineId, 5), remove(client, lineId)]) {
      const response = await refused
      assert.equal(response.status, 429, response.text)
      assert.equal(response.body.code, 'RATE_LIMITED')
      assert.isNotNull(response.headers.get('retry-after'))
    }
    const cart = await tokenCart(tokenOf(client)!)
    assert.deepInclude(await lineAt(cart.id, 0), { quantity: 2 })
    // addCartItem has its own row: the same guest still adds.
    assert.equal(await statusOf(add(client, wm, 1)), 200)
  })

  test('T-CART-003 a guest without a well-formed cookie takes no limiter point for getCart, update and remove, and they read nothing', async ({
    assert,
  }) => {
    const client = await visitor()
    const network = clientNetwork(client.ip)
    const rowsBefore = await limiterRows()
    for (const headers of [{}, cartCookieHeader(client, 'garbage'), cartCookieHeader(client, '')]) {
      const read = await getCart(client, headers)
      assert.equal(read.status, 200, read.text)
      assert.equal(read.body.data.version, 0)
      const lineId = randomUUID()
      const patched = await call(client, 'PATCH', itemPath(lineId), { quantity: 1 }, headers)
      assert.equal(patched.status, 404)
      const deleted = await call(client, 'DELETE', itemPath(lineId), undefined, headers)
      assert.equal(deleted.status, 404)
    }
    assert.equal(await limiterRows(), rowsBefore, 'no key was made or moved')
    assert.isNull(await consumed('catalog_ip', network))
    assert.isNull(await consumed('cart_guest_ip', network))
  })

  test('T-CART-003 a guest with a made-up well-formed token takes cart_guest_ip, not cart_guest, for getCart, update and remove; getCart is empty, update and remove are 404, and each clears the cookie', async ({
    assert,
  }) => {
    const client = await visitor()
    const network = clientNetwork(client.ip)
    const made = newGuestToken()
    const hex = hashOf(made).toString('hex')
    tokenKeys.push(hex)
    const headers = cartCookieHeader(client, made)
    const before = await cartCount()

    const read = await getCart(client, headers)
    assert.equal(read.status, 200, read.text)
    assert.deepEqual(read.body.data, {
      version: 0,
      item_count: 0,
      shops: [],
      items_subtotal: npr(0),
      notices: [],
    })
    assert.equal(await consumed('cart_guest_ip', network), 1)
    const patched = await call(client, 'PATCH', itemPath(randomUUID()), { quantity: 1 }, headers)
    assert.equal(patched.status, 404)
    assert.equal(await consumed('cart_guest_ip', network), 2)
    const deleted = await call(client, 'DELETE', itemPath(randomUUID()), undefined, headers)
    assert.equal(deleted.status, 404)
    assert.equal(await consumed('cart_guest_ip', network), 3)
    // The token's own key was never made and nothing was created; each answer drops the cookie.
    assert.isNull(await consumed('cart_guest', hex))
    assert.isNull(await consumed('cart_add', hex))
    assert.equal(await cartCount(), before)
    assert.isTrue(clearsCartCookie(read), read.headers.getSetCookie().join(' | '))
    assert.isTrue(clearsCartCookie(patched))
    assert.isTrue(clearsCartCookie(deleted))
    assert.isNull(await consumed('catalog_ip', network))
    // With the cookie dropped, the next read is the free path: no point.
    assert.equal(await statusOf(getCart(client)), 200)
    assert.equal(await consumed('cart_guest_ip', network), 3)

    // Many made-up tokens share the network's one bucket instead of one bucket each.
    for (let n = 0; n < 3; n++) {
      const other = cartCookieHeader(client, newGuestToken())
      assert.equal(await statusOf(getCart(client, other)), 200)
    }
    assert.equal(await consumed('cart_guest_ip', network), 6)
  })

  test('T-CART-003 a cookieless add takes one cart_guest_ip point and no cart_add point, and the next add with the cookie it got takes cart_add and no cart_guest_ip', async ({
    assert,
  }) => {
    const { wm, bm } = await tee()
    const client = await visitor()
    const network = clientNetwork(client.ip)
    assert.isNull(await consumed('cart_guest_ip', network))
    const first = await add(client, wm, 1)
    assert.equal(first.status, 200, first.text)
    const hex = hashOf(tokenOf(client)!).toString('hex')
    assert.equal(await consumed('cart_guest_ip', network), 1)
    assert.isNull(await consumed('cart_add', hex), 'a fresh token is not a bucket')

    const second = await add(client, bm, 1)
    assert.equal(second.status, 200, second.text)
    assert.equal(await consumed('cart_add', hex), 1)
    assert.equal(await consumed('cart_guest_ip', network), 1, 'the cart exists: no network point')

    // A refused first add took its point too: it is charged before the validator.
    const other = await visitor()
    const invalid = await call(other, 'POST', ITEMS, { variant_id: wm, quantity: 0 })
    assert.equal(invalid.status, 422)
    assert.equal(await consumed('cart_guest_ip', clientNetwork(other.ip)), 1)
  })

  test('T-CART-003 past cart_guest_ip a cookieless add and a made-up-token getCart are 429 and create nothing, while a guest with a real cart still adds and reads from that network', async ({
    assert,
  }) => {
    const { wm, bm } = await tee()
    const owner = await visitor()
    const network = clientNetwork(owner.ip)
    const first = await add(owner, wm, 1)
    assert.equal(first.status, 200, first.text)
    await rateLimiter('cart_guest_ip').set(rateLimitKey('cart_guest_ip', network), 59, '1 minute')

    // Another browser on the same carrier address, with no cart. The 60th point is still free.
    const newcomer = await guest(owner.ip)
    const lastFree = await getCart(newcomer, cartCookieHeader(newcomer, newGuestToken()))
    assert.equal(lastFree.status, 200, lastFree.text)
    const before = await cartCount()
    const refused = await add(newcomer, wm, 1)
    assert.equal(refused.status, 429, refused.text)
    assert.equal(refused.body.code, 'RATE_LIMITED')
    assert.isNotNull(refused.headers.get('retry-after'))
    assert.lengthOf(cartCookies(refused), 0)
    assert.isUndefined(newcomer.browser.cookie(COOKIE))
    assert.equal(await cartCount(), before)

    // A made-up token and a malformed one are no cart either: the add, and the read of the first.
    const madeUp = cartCookieHeader(newcomer, newGuestToken())
    const readMadeUp = await getCart(newcomer, madeUp)
    assert.equal(readMadeUp.status, 429, readMadeUp.text)
    assert.lengthOf(cartCookies(readMadeUp), 0)
    assert.equal(await statusOf(add(newcomer, wm, 1, madeUp)), 429)
    assert.equal(await statusOf(add(newcomer, wm, 1, cartCookieHeader(newcomer, 'garbage'))), 429)
    assert.equal(await cartCount(), before)

    // The guest who already has a cart adds and reads from the same network.
    const more = await add(owner, bm, 1)
    assert.equal(more.status, 200, more.text)
    assert.equal(more.body.data.item_count, 2)
    assert.equal(await statusOf(getCart(owner)), 200)
    // A signed-in user on that network is not limited by it.
    const { client: signedIn } = await customer()
    const same: Guest = { browser: signedIn.browser, ip: owner.ip }
    assert.equal(await statusOf(add(same, wm, 1)), 200)

    // A token whose cart is no longer active is a token without a cart: it takes the point too.
    await db
      .from('carts')
      .where('guest_token_hash', hashOf(tokenOf(owner)!))
      .update({ status: 'abandoned' })
    const stale = await getCart(owner)
    assert.equal(stale.status, 429, stale.text)
    const staleAdd = await add(owner, wm, 1)
    assert.equal(staleAdd.status, 429, staleAdd.text)
    assert.equal(await cartCount(), before + 1, 'only the signed-in user made a cart')
  })

  test('T-CART-003 a signed-in user takes neither cart_guest nor cart_guest_ip, even holding a guest cookie', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const { user, client } = await customer()
    const network = clientNetwork(client.ip)
    const guestRows = await limiterRows('cart:guest')
    const networkRows = await limiterRows('cart:guest_ip')
    const made = await add(client, wm, 1)
    assert.equal(made.status, 200, made.text)
    const lineId = made.body.data.shops[0].items[0].id as string
    // A guest cookie, well-formed and naming no cart, rides along on every call.
    const cookie = cartCookieHeader(client, newGuestToken())
    assert.equal(await statusOf(getCart(client, cookie)), 200)
    assert.equal(
      await statusOf(call(client, 'PATCH', itemPath(lineId), { quantity: 2 }, cookie)),
      200
    )
    assert.equal(await statusOf(call(client, 'DELETE', itemPath(lineId), undefined, cookie)), 200)
    assert.equal(await statusOf(add(client, wm, 1, cookie)), 200)

    assert.equal(await limiterRows('cart:guest'), guestRows)
    assert.equal(await limiterRows('cart:guest_ip'), networkRows)
    assert.isNull(await consumed('cart_guest_ip', network))
    // What they do take: cart_add for the adds, api_user for the others.
    assert.equal(await consumed('cart_add', user.id), 2)
    assert.equal(await consumed('api_user', user.id), 3)
    assert.isNull(await consumed('catalog_ip', network))
  })
})
