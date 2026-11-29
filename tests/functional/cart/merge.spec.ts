import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import { MessageBuilder } from '@adonisjs/core/helpers'
import { mergeGuestCartAtSignIn } from '#controllers/support/cart_session'
import { FACTORY_PASSWORD, UserFactory } from '#database/factories/user_factory'
import { ProductFactory } from '#database/factories/product_factory'
import { guestTokenHash, newGuestToken } from '#modules/cart/domain/guest_token'
import { clientNetwork } from '#modules/platform/rate_limits'
import { world } from '#tests/support/catalog'
import { send, signIn, statusOf } from '#tests/support/courier_http'
import {
  LOG_IN_PATH,
  forgetKeys,
  forgetLogin,
  guest,
  postJson,
  randomIPv4,
  type Guest,
} from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop } from '#tests/support/listings'
import { publishedTee } from '#tests/support/storefront_products'

/*
 * The guest-cart merge at sign-in, over HTTP (docs/04a §10.1 "Merge on
 * login"; docs/06 §13.3 `logIn`, §13.4 "Cart notices"; 01
 * AC-FR-CART-001-3; 02 AC-J03-02; R1-S part 4b). Guests and users make
 * their carts through the real cart operations where the cart is small
 * (`publishedTee`: black M with 2 to sell, white M with 15); the cart of
 * more than 50 lines is written directly. The user then signs in with
 * `logIn` from the guest's browser, whose jar holds `dripnepal_cart`; a
 * browser that must send a cookie it never received sends it in a `Cookie`
 * header.
 *
 * - T-CART-004: guest V × 3 into a user cart with V × 8 and W × 1 gives
 *   V × 10 and W × 1, the guest cart `merged`, `version` and `expires_at`
 *   of the user cart moved, and the next `getCart` carries one
 *   `merge_capped` notice for V's line and the read after it none; a
 *   capped line removed before that read leaves no notice; a user without a
 *   cart adopts the guest cart (`user_id` set, hash cleared, same lines); a
 *   second sign-in with the same token merges nothing; the sign-in answer
 *   clears the cookie, also when the token names no cart; no cookie, a
 *   cookie that is not a token and a refused sign-in change nothing, and
 *   the refused one keeps the cookie, so the next sign-in merges; lines
 *   over 50 are dropped oldest first with `merge_capped` notices whose
 *   `cart_item_id` is null; a moved line keeps the guest's
 *   `unit_price_minor_at_add`, an existing line the user's, so a
 *   `price_changed` notice survives.
 *
 * - T-CART-004, the notices wait in the session of one sign-in only: a user
 *   who signs out, or whose session another user signs in over, with an
 *   unread `merge_capped` notice leaves none for the next user; a merge that
 *   fails for any reason but a lost race is logged at `error`, with the
 *   SQLSTATE and no message.
 *
 * The failed merge of a lost race is in tests/concurrency/cart/merge.spec.ts,
 * which can hold a lock. The limiter keys each test makes are deleted after it
 * (docs/10 §3.3).
 */

const CART = '/api/v1/cart'
const ITEMS = '/api/v1/cart/items'
const COOKIE = 'dripnepal_cart'
const npr = (amountMinor: number) => ({ amount_minor: amountMinor, currency: 'NPR' })

const networks: string[] = []
const users: string[] = []
const tokenKeys: string[] = []
const signIns: { email: string; ip: string }[] = []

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
  for (const { email, ip } of signIns.splice(0)) await forgetLogin(email, ip)
}

// A guest on a client network of their own.
async function visitor(): Promise<Guest> {
  const ip = randomIPv4()
  networks.push(clientNetwork(ip))
  return guest(ip)
}

// An active user who has not signed in anywhere.
async function newUser() {
  const user = await UserFactory.create()
  await user.refresh()
  users.push(user.id)
  return user
}

// A user signed in with the test route, to make their cart; they are not the one who signs in later.
async function customer() {
  const user = await newUser()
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

const getCart = (client: Guest) => call(client, 'GET', CART)
const add = (client: Guest, variantId: string, quantity = 1) =>
  call(client, 'POST', ITEMS, { variant_id: variantId, quantity })
const remove = (client: Guest, lineId: string) => call(client, 'DELETE', `${ITEMS}/${lineId}`)

// The sign-in of `user` from `client`; `headers` may replace the cookies the jar would send.
function signInAs(
  client: Guest,
  user: { email: string },
  password = FACTORY_PASSWORD,
  headers: Record<string, string> = {}
) {
  signIns.push({ email: user.email, ip: client.ip })
  return postJson(client, LOG_IN_PATH, { email: user.email, password }, headers)
}

// The guest's cart cookie as the jar holds it, and its limiter keys for the clean-up.
function tokenOf(client: Guest) {
  const token = client.browser.cookie(COOKIE)
  if (token) tokenKeys.push((guestTokenHash(token) as Buffer).toString('hex'))
  return token
}

// The cookies a browser would send if it held the session of `client` and `token` as its cart cookie.
function withCartCookie(client: Guest, token: string) {
  const session = client.browser.cookie('dripnepal_session')
  const xsrf = client.browser.cookie('XSRF-TOKEN')
  return {
    Cookie: [`dripnepal_session=${session}`, `XSRF-TOKEN=${xsrf}`, `${COOKIE}=${token}`].join('; '),
  }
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

// The data of every session tagged with `userId`, as the store wrote it.
async function sessionsOf(userId: string) {
  const rows = await db.from('sessions').where('user_id', userId).select('id', 'data')
  return rows.map(
    (row) => new MessageBuilder().verify<Record<string, unknown>>(row.data, row.id) ?? {}
  )
}

const MERGE_NOTICES_KEY = 'cart_merge_notices'

const cartRow = (id: string) => db.from('carts').where('id', id).firstOrFail()
const guestCartRow = (token: string) =>
  db
    .from('carts')
    .where('guest_token_hash', guestTokenHash(token) as Buffer)
    .firstOrFail()
const versionOf = async (id: string) => {
  const cart = await cartRow(id)
  return cart.version as number
}
const cartStatus = async (id: string) => {
  const cart = await cartRow(id)
  return cart.status as string
}
const idsOf = async (cartId: string) => {
  const rows = await db.from('cart_items').where('cart_id', cartId).select('id')
  return rows.map((row) => row.id as string)
}
const userCartRows = (userId: string) => db.from('carts').where('user_id', userId)
const activeUserCart = (userId: string) =>
  db.from('carts').where({ user_id: userId, status: 'active' }).firstOrFail()
const lineOf = (cartId: string, variantId: string) =>
  db.from('cart_items').where({ cart_id: cartId, variant_id: variantId }).firstOrFail()
const linesOf = (cartId: string) => db.from('cart_items').where('cart_id', cartId)
const cartCount = async () => {
  const rows = await db.from('carts').select('id')
  return rows.length
}

// A cart's lines as `{ variant_id: quantity }`.
async function quantities(cartId: string) {
  const rows = await linesOf(cartId).select('variant_id', 'quantity')
  return Object.fromEntries(rows.map((row) => [row.variant_id as string, row.quantity as number]))
}

// The notices `getCart` shows `client` now, without the ones the stock and prices give.
async function mergeNotices(client: Guest) {
  const response = await getCart(client)
  const notices = response.body.data.notices as { kind: string }[]
  return notices.filter((notice) => notice.kind === 'merge_capped')
}

// Days between now and a cart's `expires_at`; a functional test's `now()` is one instant.
async function expiresInDays(cartId: string) {
  const result = await db.rawQuery(
    `SELECT extract(epoch FROM (expires_at - now())) / 86400 AS days FROM carts WHERE id = ?`,
    [cartId]
  )
  return Number(result.rows[0].days)
}

// A cart a day from expiring, so a push to 90 days is the merge's doing and not the default's.
const nearExpiry = (cartId: string) =>
  db
    .from('carts')
    .where('id', cartId)
    .update({ expires_at: db.raw(`now() + interval '1 day'`) })

// Two published variants: V (white M, 15 to sell) and W (black M, 2 to sell), both at Rs 1,299.
async function pair() {
  const w = await world()
  const made = await publishedTee(w)
  return { v: made.variants.get('WM')!, w: made.variants.get('BM')! }
}

test.group('T-CART-004 the guest cart merges into the user cart at sign-in', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-CART-004 guest V × 3 into user V × 8 and W × 1 gives V × 10 and W × 1, the guest cart merged, and one merge_capped notice on the next read only [AC-J03-02, AC-FR-CART-001-3]', async ({
    assert,
  }) => {
    const { v, w } = await pair()
    const { user, client: owner } = await customer()
    assert.equal(await statusOf(add(owner, v, 8)), 200)
    assert.equal(await statusOf(add(owner, w, 1)), 200)
    const before = await activeUserCart(user.id)
    await nearExpiry(before.id)

    const shopper = await visitor()
    assert.equal(await statusOf(add(shopper, v, 3)), 200)
    const token = tokenOf(shopper)!
    const guestBefore = await guestCartRow(token)

    const response = await signInAs(shopper, user)
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.user.id, user.id)

    assert.deepEqual(await quantities(before.id), { [v]: 10, [w]: 1 })
    const after = await cartRow(before.id)
    assert.equal(after.status, 'active')
    assert.equal(after.version, before.version + 1)
    assert.isAtLeast(await expiresInDays(before.id), 89.99)
    const guestAfter = await cartRow(guestBefore.id)
    assert.equal(guestAfter.status, 'merged')
    assert.lengthOf(await userCartRows(user.id), 1)
    // The sign-in answer drops the cookie, and the browser forgets it.
    assert.isTrue(clearsCartCookie(response), response.headers.getSetCookie().join(' | '))
    assert.isUndefined(shopper.browser.cookie(COOKIE))

    // The notice of the capped line is shown once.
    const vLine = await lineOf(before.id, v)
    const first = await getCart(shopper)
    assert.equal(first.status, 200, first.text)
    assert.deepEqual(first.body.data.notices, [
      { kind: 'merge_capped', cart_item_id: vLine.id, previous_unit_price: null, available: null },
    ])
    assert.equal(first.body.data.item_count, 11)
    assert.deepEqual(await mergeNotices(shopper), [])
  })

  test('T-CART-004 a capped line removed before the next cart read leaves no notice, and the notices are used up', async ({
    assert,
  }) => {
    const { v } = await pair()
    const { user, client: owner } = await customer()
    await add(owner, v, 8)
    const cart = await activeUserCart(user.id)
    const shopper = await visitor()
    await add(shopper, v, 3)
    assert.equal(await statusOf(signInAs(shopper, user)), 200)

    const vLine = await lineOf(cart.id, v)
    assert.equal(await statusOf(remove(shopper, vLine.id)), 200)
    assert.deepEqual(await mergeNotices(shopper), [])
    // Nothing is left to show after the line comes back.
    assert.equal(await statusOf(add(shopper, v, 1)), 200)
    assert.deepEqual(await mergeNotices(shopper), [])
  })

  test('T-CART-004 a user without a cart adopts the guest cart: user_id set, the hash cleared, the lines and the cart id kept', async ({
    assert,
  }) => {
    const { v, w } = await pair()
    const user = await newUser()
    const shopper = await visitor()
    await add(shopper, v, 3)
    await add(shopper, w, 1)
    const token = tokenOf(shopper)!
    const guestBefore = await guestCartRow(token)
    await nearExpiry(guestBefore.id)
    const lineIds = await idsOf(guestBefore.id)
    const carts = await cartCount()

    const response = await signInAs(shopper, user)
    assert.equal(response.status, 200, response.text)
    assert.isTrue(clearsCartCookie(response))

    assert.equal(await cartCount(), carts, 'no cart is made or lost')
    const adopted = await activeUserCart(user.id)
    assert.equal(adopted.id, guestBefore.id)
    assert.isNull(adopted.guest_token_hash)
    assert.equal(adopted.version, guestBefore.version + 1)
    assert.isAtLeast(await expiresInDays(adopted.id), 89.99)
    assert.deepEqual(await quantities(adopted.id), { [v]: 3, [w]: 1 })
    assert.sameMembers(await idsOf(adopted.id), lineIds)
    // The cart the guest saw is the user's now, with nothing to report.
    const read = await getCart(shopper)
    assert.equal(read.body.data.item_count, 4)
    assert.deepEqual(read.body.data.notices, [])
    // The old token names no cart any more: a browser that still sends it sees the empty cart.
    const stale = await visitor()
    const again = await call(stale, 'GET', CART, undefined, withCartCookie(stale, token))
    assert.equal(again.status, 200, again.text)
    assert.equal(again.body.data.version, 0)
  })

  test('T-CART-004 a second sign-in with the same cookie merges nothing', async ({ assert }) => {
    const { v } = await pair()
    const { user, client: owner } = await customer()
    await add(owner, v, 1)
    const cart = await activeUserCart(user.id)
    const shopper = await visitor()
    await add(shopper, v, 2)
    const token = tokenOf(shopper)!
    assert.equal(await statusOf(signInAs(shopper, user)), 200)
    assert.deepEqual(await quantities(cart.id), { [v]: 3 })
    const settled = await cartRow(cart.id)
    const carts = await cartCount()

    // Another device that still holds the old cookie signs in.
    const other = await visitor()
    const second = await signInAs(other, user, FACTORY_PASSWORD, withCartCookie(other, token))
    assert.equal(second.status, 200, second.text)
    assert.deepEqual(await quantities(cart.id), { [v]: 3 }, 'not merged twice')
    const unchanged = await cartRow(cart.id)
    assert.equal(unchanged.version, settled.version)
    assert.equal(await cartCount(), carts)
    assert.isTrue(clearsCartCookie(second), 'the cookie is cleared whether or not anything merged')
    assert.deepEqual(await mergeNotices(other), [])
    const guestCart = await guestCartRow(token)
    assert.equal(guestCart.status, 'merged')
  })

  test('T-CART-004 no cookie, a cookie that is not a token and a cookie naming no cart change nothing', async ({
    assert,
  }) => {
    const { v } = await pair()
    const { user, client: owner } = await customer()
    await add(owner, v, 2)
    const cart = await activeUserCart(user.id)
    const carts = await cartCount()

    // No cookie: the sign-in sets no cookie at all.
    const bare = await visitor()
    const plain = await signInAs(bare, user)
    assert.equal(plain.status, 200, plain.text)
    assert.lengthOf(cartCookies(plain), 0)

    // A value that is not exactly a token counts as no cookie: it is left alone.
    const odd = await visitor()
    const garbage = await signInAs(odd, user, FACTORY_PASSWORD, withCartCookie(odd, 'not-a-token'))
    assert.equal(garbage.status, 200, garbage.text)
    assert.lengthOf(cartCookies(garbage), 0)

    // A well-formed token that names no cart merges nothing, and the answer drops the cookie.
    const stranger = await visitor()
    const unknown = await signInAs(
      stranger,
      user,
      FACTORY_PASSWORD,
      withCartCookie(stranger, newGuestToken())
    )
    assert.equal(unknown.status, 200, unknown.text)
    assert.isTrue(clearsCartCookie(unknown))

    assert.deepEqual(await quantities(cart.id), { [v]: 2 })
    assert.equal(await versionOf(cart.id), cart.version)
    assert.equal(await cartCount(), carts)
    for (const client of [bare, odd, stranger]) {
      assert.deepEqual(await mergeNotices(client), [])
    }
  })

  test('T-CART-004 a refused sign-in neither merges nor clears the cookie, so the next sign-in merges', async ({
    assert,
  }) => {
    const { v } = await pair()
    const { user, client: owner } = await customer()
    await add(owner, v, 1)
    const cart = await activeUserCart(user.id)
    const shopper = await visitor()
    await add(shopper, v, 2)
    const token = tokenOf(shopper)!
    const guestBefore = await guestCartRow(token)

    const refused = await signInAs(shopper, user, `${FACTORY_PASSWORD}-wrong`)
    assert.equal(refused.status, 401, refused.text)
    assert.lengthOf(cartCookies(refused), 0)
    assert.equal(shopper.browser.cookie(COOKIE), token)
    assert.equal(await cartStatus(guestBefore.id), 'active')
    assert.deepEqual(await quantities(cart.id), { [v]: 1 })
    assert.equal(await versionOf(cart.id), cart.version)

    const accepted = await signInAs(shopper, user)
    assert.equal(accepted.status, 200, accepted.text)
    assert.deepEqual(await quantities(cart.id), { [v]: 3 })
    assert.equal(await cartStatus(guestBefore.id), 'merged')
  })

  test('T-CART-004 a moved line keeps the guest price and an existing line the user price, so price_changed survives the move', async ({
    assert,
  }) => {
    const { v, w } = await pair()
    const { user, client: owner } = await customer()
    // The user added W at Rs 1,299; its price then rose, and the guest added it at the new price.
    await add(owner, w, 1)
    await db.from('product_variants').where('id', w).update({ price_minor: 139900 })
    const cart = await activeUserCart(user.id)
    const shopper = await visitor()
    await add(shopper, w, 1)
    await add(shopper, v, 1)
    // V rose after the guest added it at Rs 1,299.
    await db.from('product_variants').where('id', v).update({ price_minor: 149900 })

    assert.equal(await statusOf(signInAs(shopper, user)), 200)

    const wLine = await lineOf(cart.id, w)
    const vLine = await lineOf(cart.id, v)
    assert.equal(wLine.quantity, 2)
    assert.equal(wLine.unit_price_minor_at_add, 129900, 'the user line keeps its price')
    assert.equal(vLine.quantity, 1)
    assert.equal(vLine.unit_price_minor_at_add, 129900, 'the moved line keeps the guest price')

    const read = await getCart(shopper)
    const changed = (
      read.body.data.notices as {
        kind: string
        cart_item_id: string
        previous_unit_price: unknown
      }[]
    )
      .filter((notice) => notice.kind === 'price_changed')
      .map((notice) => [notice.cart_item_id, notice.previous_unit_price])
    assert.sameDeepMembers(changed, [
      [wLine.id, npr(129900)],
      [vLine.id, npr(129900)],
    ])
  })

  test('T-CART-004 a user who signs out with an unread merge notice leaves none for the next user who signs in on the browser', async ({
    assert,
  }) => {
    const { v } = await pair()
    const { user: first, client: owner } = await customer()
    await add(owner, v, 8)
    const shopper = await visitor()
    await add(shopper, v, 3)
    assert.equal(await statusOf(signInAs(shopper, first)), 200)
    // The notice waits in the session; the first user never reads the cart.
    const waiting = await sessionsOf(first.id)
    assert.isTrue(waiting.some((data) => MERGE_NOTICES_KEY in data))

    assert.equal(await statusOf(call(shopper, 'DELETE', '/api/v1/auth/session')), 204)
    // As a browser does, a page visit picks up the new session's XSRF token before the next sign-in.
    await shopper.browser.open('/login')
    const second = await newUser()
    assert.equal(await statusOf(signInAs(shopper, second)), 200)
    const sessions = await sessionsOf(second.id)
    assert.lengthOf(sessions, 1)
    assert.notProperty(sessions[0], MERGE_NOTICES_KEY)
    assert.deepEqual(await mergeNotices(shopper), [])
  })

  test('T-CART-004 startSession forgets the notices of an earlier sign-in in the same session', async ({
    assert,
  }) => {
    const { v } = await pair()
    const { user: first, client: owner } = await customer()
    await add(owner, v, 8)
    const shopper = await visitor()
    await add(shopper, v, 3)
    assert.equal(await statusOf(signInAs(shopper, first)), 200)
    const waiting = await sessionsOf(first.id)
    assert.isTrue(waiting.some((data) => MERGE_NOTICES_KEY in data))

    // Another user signs in over the same session, with no sign-out between (`startSession`).
    const second = await newUser()
    const switched = await shopper.browser.request(`/__test__/courier/sign-in/${second.id}`)
    assert.equal(switched.status, 200)
    await switched.text()
    const sessions = await sessionsOf(second.id)
    assert.lengthOf(sessions, 1)
    assert.notProperty(sessions[0], MERGE_NOTICES_KEY)
    assert.deepEqual(await mergeNotices(shopper), [])
  })

  test('T-CART-004 a merge that fails for any reason but a lost race is logged at error with the SQLSTATE and no message', async ({
    assert,
  }) => {
    const logged: { level: string; fields: Record<string, unknown> }[] = []
    const ctx = {
      // A well-formed token, so the merge is tried.
      request: { plainCookie: () => newGuestToken() },
      logger: {
        warn: (fields: Record<string, unknown>) => logged.push({ level: 'warn', fields }),
        error: (fields: Record<string, unknown>) => logged.push({ level: 'error', fields }),
      },
    } as unknown as HttpContext
    // Not a UUID, so PostgreSQL refuses the lock query (22P02), which is no lost race.
    await mergeGuestCartAtSignIn(ctx, 'not-a-uuid')
    assert.lengthOf(logged, 1)
    assert.equal(logged[0].level, 'error')
    assert.deepEqual(Object.keys(logged[0].fields).sort(), ['error_class', 'event', 'sql_state'])
    assert.equal(logged[0].fields.event, 'cart.merge_failed')
    assert.equal(logged[0].fields.sql_state, '22P02')
    assert.notInclude(JSON.stringify(logged), 'not-a-uuid')
  })
})

/*
 * The 50-line cap needs 52 variants: the user cart holds 48 lines, and the
 * guest cart brings the user's variant S and four new ones.
 */
test.group('T-CART-004 lines over 50 are dropped', (group) => {
  group.each.teardown(forgetMade)

  test('T-CART-004 a merge into a cart of 48 lines takes two new lines and drops the other two, with notices that name no line', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const productIds: string[] = []
    for (let n = 0; n < 52; n++) {
      const product = await ProductFactory.merge({ shopId: shop.id }).apply('published').create()
      productIds.push(product.id)
    }
    const variants = (await db
      .from('product_variants')
      .whereIn('product_id', productIds)
      .select('id', 'price_minor')) as { id: string; price_minor: number }[]
    assert.lengthOf(variants, 52)
    await db
      .from('inventory_items')
      .whereIn(
        'variant_id',
        variants.map((variant) => variant.id)
      )
      .update({ on_hand: 20 })
    const ids = variants.map((variant) => variant.id)
    const priceOf = new Map(variants.map((variant) => [variant.id, variant.price_minor]))

    const user = await newUser()
    const [userCart] = await db
      .table('carts')
      .insert({ user_id: user.id, expires_at: db.raw(`now() + interval '90 days'`) })
      .returning('id')
    await db.table('cart_items').multiInsert(
      ids.slice(0, 48).map((variantId, index) => ({
        cart_id: userCart.id,
        variant_id: variantId,
        quantity: index === 0 ? 9 : 1,
        unit_price_minor_at_add: priceOf.get(variantId),
      }))
    )

    // The guest's lines, oldest first: S (the user has it), then four new variants.
    const token = newGuestToken()
    const [guestCart] = await db
      .table('carts')
      .insert({
        guest_token_hash: guestTokenHash(token),
        expires_at: db.raw(`now() + interval '30 days'`),
      })
      .returning('id')
    const guestLines = [
      { variantId: ids[0], quantity: 3 },
      { variantId: ids[48], quantity: 2 },
      { variantId: ids[49], quantity: 1 },
      { variantId: ids[50], quantity: 1 },
      { variantId: ids[51], quantity: 1 },
    ]
    await db.table('cart_items').multiInsert(
      guestLines.map((line, index) => ({
        cart_id: guestCart.id,
        variant_id: line.variantId,
        quantity: line.quantity,
        unit_price_minor_at_add: priceOf.get(line.variantId),
        created_at: new Date(Date.UTC(2026, 10, 1, 0, index)),
      }))
    )

    const shopper = await visitor()
    const response = await signInAs(shopper, user, FACTORY_PASSWORD, withCartCookie(shopper, token))
    assert.equal(response.status, 200, response.text)
    assert.isTrue(clearsCartCookie(response))

    const merged = await quantities(userCart.id)
    assert.lengthOf(Object.keys(merged), 50)
    assert.equal(merged[ids[0]], 10, 'S is capped at 10')
    assert.equal(merged[ids[48]], 2, 'the oldest new line is taken')
    assert.equal(merged[ids[49]], 1, 'the second new line is taken')
    assert.notProperty(merged, ids[50])
    assert.notProperty(merged, ids[51])
    assert.equal(await cartStatus(guestCart.id), 'merged')

    const sLine = await lineOf(userCart.id, ids[0])
    const first = await getCart(shopper)
    assert.equal(first.status, 200, first.text)
    const notices = (first.body.data.notices as { kind: string }[]).filter(
      (notice) => notice.kind === 'merge_capped'
    )
    assert.sameDeepMembers(notices, [
      { kind: 'merge_capped', cart_item_id: sLine.id, previous_unit_price: null, available: null },
      { kind: 'merge_capped', cart_item_id: null, previous_unit_price: null, available: null },
      { kind: 'merge_capped', cart_item_id: null, previous_unit_price: null, available: null },
    ])
    assert.deepEqual(await mergeNotices(shopper), [])
  })
})
