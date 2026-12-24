import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { UserFactory } from '#database/factories/user_factory'
import { guestTokenHash, newGuestToken } from '#modules/cart/domain/guest_token'
import { OPEN_ORDERS_MESSAGE } from '#modules/checkout/domain/quote'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { phoneBlindIndex } from '#modules/platform/crypto/blind_index'
import {
  clientNetwork,
  rateLimitKey,
  rateLimiter,
  type RateLimitName,
} from '#modules/platform/rate_limits'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { formatNPR } from '#shared/format/money'
import { fields, world, type World } from '#tests/support/catalog'
import {
  fakeCourier,
  insertEncryptedPickupAddress,
  insertNcmAccount,
  type FakeCourier,
} from '#tests/support/courier'
import { send, signIn, statusOf } from '#tests/support/courier_http'
import { forgetKeys, guest, randomIPv4, type Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import {
  insertGuestOrder,
  insertOrder,
  insertShop,
  next,
  phoneHash,
  shopOrderValues,
} from '#tests/support/schema_rows'
import { publishedPlain, publishedTee, type Made } from '#tests/support/storefront_products'

/*
 * `quoteCheckout` over HTTP (docs/06 §13.4, §14.4; 05 §3.3, §4.1; 01
 * FR-CHK-001, FR-CHK-007; 02 AC-J05-08, AC-J05-09, AC-J05-14; 00 A-60; R1-S
 * part 4e). Products are made through the real draft, variants, gallery and
 * publish operations (`publishedTee`: black M with 2 to sell at 129900, black L
 * with none at 139900, white M with 15 at 129900; `publishedPlain`: one variant
 * without options); the shop covers Kathmandu (306) and Kaski (405) at a zone
 * rate of 10000 for the valley and 15050 outside it (`configureShipping`).
 * Guests are browsers with a session, an XSRF cookie and a cart cookie, each
 * on its own client network; users are signed in with the test sign-in route
 * and keep their addresses through `createAddress`. Orders that count against
 * the COD limit are inserted as rows with the builders of
 * tests/support/schema_rows.ts, as no `placeOrder` exists yet (part 4f).
 *
 * - T-CHK-013 (new), the quote: a signed-in quote of a one-shop cart (lines,
 *   variant label, subtotal, fee and estimate of the zone rate, total, grand
 *   total, cart version, COD available) and the same cart quoted by a guest
 *   with contact and address in the body; the courier rate and the zone-rate
 *   fallback for the fee; a shop that does not cover the district, or has no
 *   rate for its zone, is a `delivery_not_available` problem on `shops.N` with
 *   null fee, total and estimate, and a grand total without it; flagged
 *   lines are problems on `shops.N.lines.M` and out-of-stock and unavailable
 *   lines stay out of the subtotal, a group of flagged lines still having
 *   its fee; COD is unavailable over the value cap (exactly the cap is
 *   accepted), and when the account's or the phone's open COD orders reach
 *   the limit (a delivered or returned parcel and a cancelled shop order do
 *   not count, an accepted one does; for the account, a delivered one whose
 *   cash was not collected does too); no cart and an empty cart are 409
 *   `CART_CHANGED`; the kill switch is 503 `PROVIDER_UNAVAILABLE` with the
 *   banner text and nothing read; `payment_method` other than `cod` is 422;
 *   a guest's phone, location chain and ward are 422 with the codes of
 *   `createAddress`; a pending_verification user is 403 `EMAIL_NOT_VERIFIED`
 *   and cannot use the guest members; the guest's limits are the cart's.
 * - T-SEC-006: another user's, an archived and an unknown `address_id` are 404
 *   with one body.
 * - T-SEC-003: a client price, total or `shop_id`, the guest members of a
 *   signed-in user and `address_id` of a guest are 422 `unknown_field`.
 * - T-SEC-013: an unsafe call without `X-XSRF-TOKEN` is 403.
 *
 * The limiter store commits on its own connection, so each test deletes the
 * keys it made (docs/10 §3.3). The checkout-status read is not cached for this
 * operation, but the banner tests reset the cache and so does each test here
 * that changes the setting. A functional test's `now()` is one instant, so the
 * tests that depend on the order of lines set distinct `created_at` values.
 */

const QUOTE = '/api/v1/checkout/quote'
const ADDRESSES = '/api/v1/me/addresses'
const ITEMS = '/api/v1/cart/items'
const COOKIE = 'dripnepal_cart'
const npr = (amountMinor: number) => ({ amount_minor: amountMinor, currency: 'NPR' })

const KATHMANDU = { province_code: '3', district_code: '306', local_level_code: '30608' }
const LALITPUR = { province_code: '3', district_code: '308', local_level_code: '30802' }
const POKHARA = { province_code: '4', district_code: '405', local_level_code: '40504' }
const PHONE = '9841234567'
// The blind index of the guest's number, read when a test needs it (it needs the key of the run).
const phoneHashOfGuest = () => phoneBlindIndex('+9779841234567')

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

const add = (client: Guest, variantId: string, quantity = 1) =>
  call(client, 'POST', ITEMS, { variant_id: variantId, quantity })
const quote = (client: Guest, body: unknown, headers: Record<string, string> = {}) =>
  call(client, 'POST', QUOTE, body, headers)

type Line = { id: string; variant_id: string }

// The ID of the line of `variantId` in a cart answer.
const lineOf = (response: { body: { data: { shops: { items: Line[] }[] } } }, variantId: string) =>
  response.body.data.shops
    .flatMap((shop) => shop.items)
    .find((item) => item.variant_id === variantId)!.id

// Adds `variantId` and answers the ID of its line.
async function addLine(client: Guest, variantId: string, quantity = 1) {
  const response = await add(client, variantId, quantity)
  if (response.status !== 200) throw new Error(`addCartItem answered ${response.status}`)
  return lineOf(response, variantId)
}

const hashOf = (token: string) => guestTokenHash(token) as Buffer
const cookieHeader = (client: Guest, value: string) => ({
  Cookie: [
    `dripnepal_session=${client.browser.cookie('dripnepal_session')}`,
    `XSRF-TOKEN=${client.browser.cookie('XSRF-TOKEN')}`,
    `${COOKIE}=${value}`,
  ].join('; '),
})
// The guest's cart cookie as the browser holds it, and its limiter key.
function tokenOf(client: Guest) {
  const token = client.browser.cookie(COOKIE)
  if (token) tokenKeys.push(hashOf(token).toString('hex'))
  return token!
}
const hexOf = (client: Guest) => hashOf(tokenOf(client)).toString('hex')
const cartCookies = (response: { headers: Headers }) =>
  response.headers.getSetCookie().filter((cookie) => cookie.startsWith(`${COOKIE}=`))
const clearsCartCookie = (response: { headers: Headers }) => {
  const cookies = cartCookies(response)
  return (
    cookies.length === 1 &&
    cookies[0].startsWith(`${COOKIE}=;`) &&
    /Expires=Thu, 01 Jan 1970/i.test(cookies[0])
  )
}

const cartOfUser = async (userId: string) => {
  const cart = await db.from('carts').where({ user_id: userId, status: 'active' }).firstOrFail()
  return { id: cart.id as string, version: cart.version as number }
}
const cartOfToken = async (token: string) => {
  const cart = await db.from('carts').where('guest_token_hash', hashOf(token)).firstOrFail()
  return { id: cart.id as string, version: cart.version as number }
}
const countOf = async (table: string) => {
  const rows = await db.from(table).select('id')
  return rows.length
}
// How many points a limiter key has taken, or null when it has none.
const consumed = async (name: RateLimitName, ...parts: string[]) => {
  const state = await rateLimiter(name).get(rateLimitKey(name, ...parts))
  return state ? state.consumed : null
}
const limiterRows = async () => {
  const rows = await db.from('rate_limits').select('key')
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

const setSetting = (key: string, value: unknown) =>
  db.rawQuery(
    `INSERT INTO platform_settings (key, value) VALUES (?, ?::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, JSON.stringify(value)]
  )

type Tee = { w: World; made: Made; bm: string; bl: string; wm: string }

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

function addressBody(overrides: Record<string, unknown> = {}) {
  return {
    label: 'Home',
    recipient_name: 'Sita Shrestha',
    recipient_phone: PHONE,
    ...KATHMANDU,
    ward_no: 5,
    area_tole: 'Thamel',
    street_landmark: null,
    ...overrides,
  }
}

// A saved address of a signed-in user, made through `createAddress`.
async function savedAddress(client: Guest, overrides: Record<string, unknown> = {}) {
  const response = await call(client, 'POST', ADDRESSES, addressBody(overrides))
  if (response.status !== 201) throw new Error(`createAddress answered ${response.status}`)
  return response.body.data.id as string
}

const signedBody = (addressId: string, overrides: Record<string, unknown> = {}) => ({
  address_id: addressId,
  payment_method: 'cod',
  ...overrides,
})

function guestBody(overrides: Record<string, unknown> = {}) {
  return {
    guest: { name: 'Sita Shrestha', phone: PHONE, email: 'sita@example.com' },
    address: {
      ...KATHMANDU,
      ward_no: 5,
      area_tole: 'Thamel',
      street_landmark: 'Near the Garden of Dreams',
    },
    payment_method: 'cod',
    ...overrides,
  }
}

/*
 * The quote of the cart of a tee shop holding black M twice and white M once,
 * delivered to Kathmandu at the valley's zone rate (10000, 0 to 1 days).
 */
function teeQuote(
  w: World,
  lineIds: { bm: string; wm: string },
  version: number,
  overrides: { cod?: boolean } = {}
) {
  const title = 'Organic cotton crew tee'
  return {
    cart_version: version,
    payment_methods: [{ method: 'cod', available: overrides.cod ?? true }],
    shops: [
      {
        shop: { slug: w.shop.slug, name: w.shop.name },
        lines: [
          {
            cart_item_id: lineIds.bm,
            title,
            variant_label: 'Colour: Black / Size: M',
            quantity: 2,
            unit_price: npr(129900),
            line_total: npr(259800),
          },
          {
            cart_item_id: lineIds.wm,
            title,
            variant_label: 'Colour: White / Size: M',
            quantity: 1,
            unit_price: npr(129900),
            line_total: npr(129900),
          },
        ],
        items_subtotal: npr(389700),
        shipping_fee: npr(10000),
        total: npr(399700),
        delivery_estimate_days: { min: 0, max: 1 },
      },
    ],
    grand_total: npr(399700),
    problems: [],
  }
}

// The same body without its request ID, to compare two refusals.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'request_id'))

const QUOTE_MEMBERS = ['cart_version', 'payment_methods', 'shops', 'grand_total', 'problems']
const GROUP_MEMBERS = [
  'shop',
  'lines',
  'items_subtotal',
  'shipping_fee',
  'total',
  'delivery_estimate_days',
]
const LINE_MEMBERS = [
  'cart_item_id',
  'title',
  'variant_label',
  'quantity',
  'unit_price',
  'line_total',
]

test.group('T-CHK-013 the quote of a cart', (group) => {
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

  test('T-CHK-013 a signed-in quote of a one-shop cart prices lines, shipping, totals and COD at the zone rate, and writes nothing', async ({
    assert,
  }) => {
    const { w, bm, wm } = await tee()
    const { user, client } = await customer()
    const bmLine = await addLine(client, bm, 2)
    const wmLine = await addLine(client, wm, 1)
    await orderLines([bmLine, wmLine])
    const addressId = await savedAddress(client)
    const cart = await cartOfUser(user.id)
    assert.equal(cart.version, 3)
    const orders = await countOf('orders')
    const apiPoints = (await consumed('api_user', user.id)) ?? 0

    const response = await quote(client, signedBody(addressId))
    assert.equal(response.status, 200, response.text)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.sameMembers(Object.keys(response.body), ['data'])
    const data = response.body.data
    assert.sameMembers(Object.keys(data), QUOTE_MEMBERS)
    assert.sameMembers(Object.keys(data.shops[0]), GROUP_MEMBERS)
    for (const line of data.shops[0].lines) assert.sameMembers(Object.keys(line), LINE_MEMBERS)
    assert.deepEqual(data, teeQuote(w, { bm: bmLine, wm: wmLine }, 3))

    // A read: the cart, its lines, the stock and the orders are as they were, and no cookie is set.
    assert.deepEqual(await cartOfUser(user.id), cart)
    assert.equal(await countOf('orders'), orders)
    const stock = await db.from('inventory_items').where('variant_id', bm).firstOrFail()
    assert.equal(stock.reserved, 1)
    assert.lengthOf(cartCookies(response), 0)
    // A signed-in call takes `api_user` in the middleware and no guest point.
    assert.equal(await consumed('api_user', user.id), apiPoints + 1)
    assert.isNull(await consumed('cart_guest_ip', clientNetwork(client.ip)))
  })

  test('T-CHK-013 a guest quote with contact and address in the body prices the same cart the same way and renews no cookie', async ({
    assert,
  }) => {
    const { w, bm, wm } = await tee()
    const client = await visitor()
    const bmLine = await addLine(client, bm, 2)
    const wmLine = await addLine(client, wm, 1)
    await orderLines([bmLine, wmLine])
    const token = tokenOf(client)
    const hex = hexOf(client)
    const cart = await cartOfToken(token)
    assert.equal(cart.version, 3)
    const cartPoints = (await consumed('cart_guest_ip', clientNetwork(client.ip))) ?? 0

    const response = await quote(client, guestBody())
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(response.body.data, teeQuote(w, { bm: bmLine, wm: wmLine }, 3))
    assert.deepEqual(await cartOfToken(token), cart)
    assert.lengthOf(cartCookies(response), 0)
    // The cart's guest rule: `cart_guest` on the token, nothing on the network, no `api_user`.
    assert.equal(await consumed('cart_guest', hex), 1)
    assert.equal(await consumed('cart_guest_ip', clientNetwork(client.ip)), cartPoints)

    // The email may be left out or blank, and the landmark null; a typed email is trimmed and lower-cased.
    const noEmail = await quote(
      client,
      guestBody({ guest: { name: 'Sita Shrestha', phone: '+977 984-1234567' } })
    )
    assert.equal(noEmail.status, 200, noEmail.text)
    const blank = await quote(
      client,
      guestBody({ guest: { name: 'Sita', phone: PHONE, email: '' } })
    )
    assert.equal(blank.status, 200, blank.text)
    // Spaces are no email either, not a too short one.
    const spaces = await quote(
      client,
      guestBody({ guest: { name: 'Sita', phone: PHONE, email: '   ' } })
    )
    assert.equal(spaces.status, 200, spaces.text)
    assert.deepEqual(spaces.body.data, response.body.data)
    const shouting = await quote(
      client,
      guestBody({ guest: { name: 'Sita', phone: PHONE, email: ' SITA@Example.COM ' } })
    )
    assert.equal(shouting.status, 200, shouting.text)
    assert.deepEqual(shouting.body.data, response.body.data)
  })

  test('T-CHK-013 a district the shop does not cover is a delivery_not_available problem on its group, which stays with null fee, total and estimate, and the grand total leaves it out', async ({
    assert,
  }) => {
    const first = await tee()
    const second = await world()
    const plain = await publishedPlain(second, { priceMinor: 350000, onHand: 5 })
    // The first shop also covers Lalitpur (the valley zone); the second covers Kathmandu and Kaski only.
    await db
      .table('shop_delivery_coverage')
      .insert({ shop_id: first.w.shop.shopId, district_code: '308' })
    const { client } = await customer()
    const firstLine = await addLine(client, first.bm, 1)
    const secondLine = await addLine(client, plain.variants.get('PL')!, 1)
    await orderLines([firstLine, secondLine])
    const addressId = await savedAddress(client, LALITPUR)

    const response = await quote(client, signedBody(addressId))
    assert.equal(response.status, 200, response.text)
    const data = response.body.data
    assert.lengthOf(data.shops, 2)
    assert.deepEqual(data.shops[0].shop, { slug: first.w.shop.slug, name: first.w.shop.name })
    assert.deepEqual(data.shops[0].shipping_fee, npr(10000))
    assert.deepEqual(data.shops[0].total, npr(139900))
    assert.deepEqual(data.shops[0].delivery_estimate_days, { min: 0, max: 1 })
    // The group of the shop that does not deliver stays, with its lines and subtotal, and nulls.
    const dropped = data.shops[1]
    assert.sameMembers(Object.keys(dropped), GROUP_MEMBERS)
    assert.deepEqual(dropped.shop, { slug: second.shop.slug, name: second.shop.name })
    assert.deepEqual(dropped.lines, [
      {
        cart_item_id: secondLine,
        title: 'Organic cotton crew tee',
        variant_label: '',
        quantity: 1,
        unit_price: npr(350000),
        line_total: npr(350000),
      },
    ])
    assert.deepEqual(dropped.items_subtotal, npr(350000))
    assert.isNull(dropped.shipping_fee)
    assert.isNull(dropped.total)
    assert.isNull(dropped.delivery_estimate_days)
    assert.deepEqual(data.problems, [
      {
        field: 'shops.1',
        code: 'delivery_not_available',
        message: `${second.shop.name} does not deliver to Lalitpur.`,
      },
    ])
    // The grand total is what the customer pays without that shop's lines; COD is judged on it.
    assert.deepEqual(data.grand_total, npr(139900))
    await setSetting('cod_max_order_value_minor', 139900)
    const capped = await quote(client, signedBody(addressId))
    assert.deepEqual(capped.body.data.payment_methods, [{ method: 'cod', available: true }])
  })

  test('T-CHK-013 a covered district whose zone has no rate is delivery_not_available too, for a guest', async ({
    assert,
  }) => {
    const { w } = await tee()
    const plain = await publishedPlain(w, { priceMinor: 50000, onHand: 5 })
    await db
      .from('shop_shipping_rates')
      .where({ shop_id: w.shop.shopId, zone_code: 'ktm_valley' })
      .delete()
    const client = await visitor()
    await addLine(client, plain.variants.get('PL')!, 2)

    const response = await quote(client, guestBody())
    assert.equal(response.status, 200, response.text)
    const data = response.body.data
    assert.isNull(data.shops[0].shipping_fee)
    assert.isNull(data.shops[0].total)
    assert.isNull(data.shops[0].delivery_estimate_days)
    assert.deepEqual(data.shops[0].items_subtotal, npr(100000))
    assert.deepEqual(data.problems, [
      {
        field: 'shops.0',
        code: 'delivery_not_available',
        message: `${w.shop.name} does not deliver to Kathmandu.`,
      },
    ])
    assert.deepEqual(data.grand_total, npr(0))
  })

  test('T-CHK-013 flagged lines are problems on shops.N.lines.M, the out-of-stock and unavailable lines stay in their group but out of the subtotal', async ({
    assert,
  }) => {
    const { w, bm, bl, wm } = await tee()
    const plain = await publishedPlain(w, { priceMinor: 50000, onHand: 5 })
    const pl = plain.variants.get('PL')!
    const { client } = await customer()
    await db.from('inventory_items').where('variant_id', bl).update({ on_hand: 5 })
    const bmLine = await addLine(client, bm, 2)
    const wmLine = await addLine(client, wm, 3)
    const blLine = await addLine(client, bl, 1)
    const plLine = await addLine(client, pl, 1)
    await orderLines([bmLine, wmLine, blLine, plLine])
    // Black M: dearer, and only 1 left for 2 (on hand 2, 1 reserved). White M: archived. Black L: sold out.
    await db.from('product_variants').where('id', bm).update({ price_minor: 139900 })
    await db.from('inventory_items').where('variant_id', bm).update({ on_hand: 2 })
    await db.from('product_variants').where('id', wm).update({ status: 'archived' })
    await db.from('inventory_items').where('variant_id', bl).update({ on_hand: 0 })
    const addressId = await savedAddress(client)

    const response = await quote(client, signedBody(addressId))
    assert.equal(response.status, 200, response.text)
    const data = response.body.data
    const title = 'Organic cotton crew tee'
    assert.deepEqual(data.shops[0].lines, [
      {
        cart_item_id: bmLine,
        title,
        variant_label: 'Colour: Black / Size: M',
        quantity: 2,
        unit_price: npr(139900),
        line_total: npr(279800),
      },
      {
        cart_item_id: wmLine,
        title,
        variant_label: 'Colour: White / Size: M',
        quantity: 3,
        unit_price: npr(129900),
        line_total: npr(389700),
      },
      {
        cart_item_id: blLine,
        title,
        variant_label: 'Colour: Black / Size: L',
        quantity: 1,
        unit_price: npr(139900),
        line_total: npr(139900),
      },
      {
        cart_item_id: plLine,
        title,
        variant_label: '',
        quantity: 1,
        unit_price: npr(50000),
        line_total: npr(50000),
      },
    ])
    // Only black M (at its new price; a changed price still counts) and the plain watch are counted.
    assert.deepEqual(data.shops[0].items_subtotal, npr(279800 + 50000))
    assert.deepEqual(data.shops[0].total, npr(279800 + 50000 + 10000))
    assert.deepEqual(data.grand_total, npr(339800))
    assert.deepEqual(
      data.problems.map((problem: { field: string; code: string }) => [
        problem.field,
        problem.code,
      ]),
      [
        ['shops.0.lines.0', 'price_changed'],
        ['shops.0.lines.0', 'insufficient_stock'],
        ['shops.0.lines.1', 'unavailable'],
        ['shops.0.lines.2', 'out_of_stock'],
      ]
    )
    for (const problem of data.problems) {
      assert.sameMembers(Object.keys(problem), ['field', 'code', 'message'])
      assert.isAbove(problem.message.length, 0)
    }
    assert.include(data.problems[0].message, 'Colour: Black / Size: M')
    // COD itself is not in question.
    assert.deepEqual(data.payment_methods, [{ method: 'cod', available: true }])
  })

  test('T-CHK-013 a group with no buyable line is not priced: null fee, total and estimate, no delivery problem, and nothing in the grand total', async ({
    assert,
  }) => {
    const { bl } = await tee()
    const { client } = await customer()
    await db.from('inventory_items').where('variant_id', bl).update({ on_hand: 5 })
    await addLine(client, bl, 2)
    await db.from('inventory_items').where('variant_id', bl).update({ on_hand: 0 })
    const kathmandu = await savedAddress(client)
    const lalitpur = await savedAddress(client, LALITPUR)

    // Covered or not, the group is the same: its line problem is the whole explanation.
    for (const addressId of [kathmandu, lalitpur]) {
      const response = await quote(client, signedBody(addressId))
      assert.equal(response.status, 200, response.text)
      const data = response.body.data
      const shop = data.shops[0]
      assert.deepEqual(shop.items_subtotal, npr(0))
      assert.isNull(shop.shipping_fee)
      assert.isNull(shop.total)
      assert.isNull(shop.delivery_estimate_days)
      assert.deepEqual(shop.lines[0].line_total, npr(279800))
      assert.deepEqual(data.grand_total, npr(0))
      assert.deepEqual(
        data.problems.map((problem: { field: string; code: string }) => [
          problem.field,
          problem.code,
        ]),
        [['shops.0.lines.0', 'out_of_stock']]
      )
    }
  })
})

test.group('T-CHK-013 the delivery fee of the quote', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    resetDeliveryFeeCache()
    return () => {
      courier.restore()
      resetDeliveryFeeCache()
    }
  })
  group.each.teardown(forgetMade)

  const quotes = () => courier.calls.filter((entry) => entry.method === 'quoteRate')

  // The shop books on its own NCM account, picks up in Kathmandu and has a branch there and in Kaski.
  async function bookingShop(w: World) {
    const { shopId } = w.shop
    const accountId = await insertNcmAccount(shopId)
    await db.table('shop_logistics_settings').insert({
      shop_id: shopId,
      fulfillment_mode: 'vendor',
      default_account_id: accountId,
      default_account_owner_type: 'shop',
      is_enabled: true,
    })
    await insertEncryptedPickupAddress(shopId)
    await db.table('logistics_branches').insert([
      { provider_code: 'ncm', name: `QUOTE ORIGIN ${next()}`, district_code: '306' },
      { provider_code: 'ncm', name: `QUOTE DESTINATION ${next()}`, district_code: '405' },
    ])
    return accountId
  }

  test('T-CHK-013 the fee is the courier rate with the zone estimate, for a signed-in user and a guest, from one provider call', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    const accountId = await bookingShop(w)
    courier.script.rates = [{ ok: true, value: { chargeMinor: 18000 } }]
    const { client } = await customer()
    await addLine(client, bm, 1)
    const addressId = await savedAddress(client, POKHARA)

    const signedIn = await quote(client, signedBody(addressId))
    assert.equal(signedIn.status, 200, signedIn.text)
    const shop = signedIn.body.data.shops[0]
    // The courier's charge is the fee, the zone's 2 to 5 days the estimate (zone rate 15050 is not used).
    assert.deepEqual(shop.shipping_fee, npr(18000))
    assert.deepEqual(shop.delivery_estimate_days, { min: 2, max: 5 })
    assert.deepEqual(shop.total, npr(129900 + 18000))
    assert.deepEqual(signedIn.body.data.grand_total, npr(129900 + 18000))
    assert.lengthOf(quotes(), 1)
    assert.equal(quotes()[0].accountId, accountId)
    assert.equal((quotes()[0].args as { serviceCode: string }).serviceCode, 'Door2Door')

    // A guest's quote for the same route prices it the same way, from the rate kept in memory.
    const visitorClient = await visitor()
    await addLine(visitorClient, bm, 1)
    const asGuest = await quote(
      visitorClient,
      guestBody({ address: { ...POKHARA, ward_no: 3, area_tole: 'Lakeside' } })
    )
    assert.equal(asGuest.status, 200, asGuest.text)
    assert.deepEqual(asGuest.body.data.shops[0].shipping_fee, npr(18000))
    assert.deepEqual(asGuest.body.data.shops[0].delivery_estimate_days, { min: 2, max: 5 })
    assert.lengthOf(quotes(), 1)
  })

  test('T-CHK-021 the quote prices from the account’s pickup branch to the branch covering the address’s area, for a saved address and a guest', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    await bookingShop(w)
    const pickup = `QUOTE PICKUP ${next()}`
    const lakeside = `QUOTE LAKE ${next()}`
    await db.table('logistics_branches').insert([
      // Assigned to the account: the pickup, though another Kathmandu branch comes first by name.
      { provider_code: 'ncm', name: pickup, district_code: '306' },
      {
        provider_code: 'ncm',
        name: lakeside,
        district_code: '405',
        covered_areas: 'Baidam, Gauri Ghat',
      },
    ])
    courier.script.assigned = [pickup]
    const route = (from: number) => {
      const args = quotes()[from].args as {
        originBranchName: string
        destinationBranchName: string
      }
      return [args.originBranchName, args.destinationBranchName]
    }

    const { client } = await customer()
    await addLine(client, bm, 1)
    const addressId = await savedAddress(client, { ...POKHARA, area_tole: 'Baidam, lake road' })
    const signedIn = await quote(client, signedBody(addressId))
    assert.equal(signedIn.status, 200, signedIn.text)
    assert.deepEqual(route(0), [pickup, lakeside])

    resetDeliveryFeeCache()
    const visitorClient = await visitor()
    await addLine(visitorClient, bm, 1)
    const asGuest = await quote(
      visitorClient,
      guestBody({ address: { ...POKHARA, ward_no: 3, area_tole: 'Gauri Ghat' } })
    )
    assert.equal(asGuest.status, 200, asGuest.text)
    assert.deepEqual(route(1), [pickup, lakeside])
  })

  test('T-CHK-013 a courier quote that fails is priced at the zone rate, in the same 200', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    await bookingShop(w)
    courier.script.rates = [
      { ok: false, error: { code: 'timeout', httpStatus: null, fields: [], retryable: false } },
    ]
    const client = await visitor()
    await addLine(client, bm, 1)

    const response = await quote(
      client,
      guestBody({ address: { ...POKHARA, ward_no: 3, area_tole: 'Lakeside' } })
    )
    assert.equal(response.status, 200, response.text)
    const shop = response.body.data.shops[0]
    assert.deepEqual(shop.shipping_fee, npr(15050))
    assert.deepEqual(shop.total, npr(129900 + 15050))
    assert.deepEqual(shop.delivery_estimate_days, { min: 2, max: 5 })
    assert.deepEqual(response.body.data.problems, [])
    assert.lengthOf(quotes(), 1)
  })

  test('T-CHK-013 a shop whose lines are all sold out is not priced and the courier is not asked for it; the grand total is the total of the shop that can be bought', async ({
    assert,
  }) => {
    const first = await tee()
    const second = await world()
    const plain = await publishedPlain(second, { priceMinor: 350000, onHand: 5 })
    const pl = plain.variants.get('PL')!
    // The second shop could be quoted by the courier, which is what must not happen.
    await bookingShop(second)
    courier.script.rates = [{ ok: true, value: { chargeMinor: 18000 } }]
    const { client } = await customer()
    const firstLine = await addLine(client, first.bm, 1)
    const secondLine = await addLine(client, pl, 1)
    await orderLines([firstLine, secondLine])
    await db.from('inventory_items').where('variant_id', pl).update({ on_hand: 0 })
    const addressId = await savedAddress(client, POKHARA)

    const response = await quote(client, signedBody(addressId))
    assert.equal(response.status, 200, response.text)
    const data = response.body.data
    // The first shop has no courier account: its zone rate for Kaski.
    assert.deepEqual(data.shops[0].shipping_fee, npr(15050))
    assert.deepEqual(data.shops[0].total, npr(129900 + 15050))
    const soldOut = data.shops[1]
    assert.deepEqual(soldOut.shop, { slug: second.shop.slug, name: second.shop.name })
    assert.deepEqual(soldOut.items_subtotal, npr(0))
    assert.deepEqual(soldOut.lines[0].line_total, npr(350000))
    assert.isNull(soldOut.shipping_fee)
    assert.isNull(soldOut.total)
    assert.isNull(soldOut.delivery_estimate_days)
    assert.deepEqual(data.grand_total, npr(129900 + 15050))
    // Its line problem is the only one: no delivery problem for a shop that was never asked.
    assert.deepEqual(
      data.problems.map((problem: { field: string; code: string }) => [
        problem.field,
        problem.code,
      ]),
      [['shops.1.lines.0', 'out_of_stock']]
    )
    assert.lengthOf(quotes(), 0)
  })
})

test.group('T-CHK-013 when COD is unavailable', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    return () => resetDeliveryFeeCache()
  })
  group.each.teardown(forgetMade)

  // A signed-in user with black M once in the cart (129900 + 10000 to Kathmandu = 139900).
  async function buyer() {
    const fixture = await tee()
    const { user, client } = await customer()
    await addLine(client, fixture.bm, 1)
    const addressId = await savedAddress(client)
    return { ...fixture, user, client, addressId }
  }

  const codOf = (response: { body: { data: { payment_methods: unknown } } }) =>
    response.body.data.payment_methods

  test('T-CHK-013 COD is available at exactly the order cap and not one paisa above it', async ({
    assert,
  }) => {
    const { client, addressId } = await buyer()
    await setSetting('cod_max_order_value_minor', 139900)
    const atCap = await quote(client, signedBody(addressId))
    assert.equal(atCap.status, 200, atCap.text)
    assert.deepEqual(atCap.body.data.grand_total, npr(139900))
    assert.deepEqual(codOf(atCap), [{ method: 'cod', available: true }])
    assert.deepEqual(atCap.body.data.problems, [])

    await setSetting('cod_max_order_value_minor', 139899)
    const over = await quote(client, signedBody(addressId))
    assert.equal(over.status, 200, over.text)
    assert.deepEqual(codOf(over), [{ method: 'cod', available: false }])
    assert.deepEqual(over.body.data.problems, [
      {
        field: 'payment_method',
        code: 'cod_limit_exceeded',
        message: `Cash on delivery is available up to ${formatNPR(139899)}`,
      },
    ])
    // The quote itself is untouched: only the method is unavailable.
    assert.deepEqual(over.body.data.grand_total, npr(139900))
  })

  test('T-CHK-013 the open COD orders of the account count until the limit: completed, cancelled, other methods and other accounts do not', async ({
    assert,
  }) => {
    const { w, user, client, addressId } = await buyer()
    // Every order goes to another number, so the phone's count stays at zero.
    const placed = (plan: Partial<PhoneOrder> = {}) =>
      orderOfPhone(w.shop.shopId, {
        shopOrder: 'awaiting_acceptance',
        hash: phoneHash(9),
        customerUserId: user.id,
        ...plan,
      })
    await placed()
    await placed({ shopOrder: 'accepted', order: 'in_progress' })
    await placed({ shopOrder: 'completed', order: 'completed' })
    await placed({ shopOrder: 'cancelled', order: 'cancelled' })
    await placed({ method: 'esewa' })
    const stranger = await customer()
    for (let n = 0; n < 3; n++) await placed({ customerUserId: stranger.user.id })

    const two = await quote(client, signedBody(addressId))
    assert.equal(two.status, 200, two.text)
    assert.deepEqual(codOf(two), [{ method: 'cod', available: true }])
    assert.deepEqual(two.body.data.problems, [])

    // The limit is the setting: with 2 allowed, 2 open orders are enough.
    await setSetting('cod_max_open_orders_per_customer', 2)
    const atTwo = await quote(client, signedBody(addressId))
    assert.deepEqual(codOf(atTwo), [{ method: 'cod', available: false }])
    assert.deepEqual(atTwo.body.data.problems, [
      {
        field: 'payment_method',
        code: 'cod_limit_exceeded',
        message: OPEN_ORDERS_MESSAGE,
      },
    ])
    await setSetting('cod_max_open_orders_per_customer', 3)
    assert.deepEqual(codOf(await quote(client, signedBody(addressId))), [
      { method: 'cod', available: true },
    ])

    // A third: shipped, and not delivered yet.
    await placed({ shopOrder: 'accepted', parcel: 'shipped', order: 'in_progress' })
    const three = await quote(client, signedBody(addressId))
    assert.equal(three.status, 200, three.text)
    assert.deepEqual(codOf(three), [{ method: 'cod', available: false }])
    assert.deepEqual(three.body.data.problems, [
      {
        field: 'payment_method',
        code: 'cod_limit_exceeded',
        message: OPEN_ORDERS_MESSAGE,
      },
    ])
  })

  type ShopOrderState = 'awaiting_acceptance' | 'accepted' | 'cancelled' | 'completed' | 'rejected'
  type ParcelState =
    | 'shipped'
    | 'delivery_failed'
    | 'returning'
    | 'delivered'
    | 'returned_to_origin'
  type CashState = 'awaiting_collection' | 'collected' | 'not_collected'
  // One shop order of an order, and its manual parcel when it has one.
  type ShopPart = {
    shopId: string
    shopOrder: ShopOrderState
    parcel?: ParcelState
    // Its COD payment, where a case is about the cash.
    cash?: CashState
  }
  type OrderPlan = {
    order?: string
    method?: string
    hash?: Buffer
    // An order of a signed-in user (it still carries the phone hash), else a guest's.
    customerUserId?: string
  }
  type PhoneOrder = OrderPlan & Omit<ShopPart, 'shopId'>

  // The columns each shop order status ties to it (`shop_orders_*_check`, docs/04a §11.2).
  function shopOrderState(state: ShopOrderState): Record<string, unknown> {
    switch (state) {
      case 'awaiting_acceptance':
        return {}
      case 'accepted':
        return { status: 'accepted', accepted_at: db.raw('now()') }
      case 'cancelled':
        return {
          status: 'cancelled',
          cancel_reason: 'customer_cancelled',
          cancelled_at: db.raw('now()'),
        }
      case 'rejected':
        return {
          status: 'rejected',
          rejection_reason: 'out_of_stock',
          rejected_at: db.raw('now()'),
        }
      case 'completed':
        return {
          status: 'completed',
          accepted_at: db.raw('now()'),
          completed_at: db.raw('now()'),
        }
    }
  }

  // An order with a shop order for each part, `-1`, `-2`, and a manual parcel where a part has one (docs/04a §11).
  async function orderOfShops(parts: ShopPart[], plan: OrderPlan = {}) {
    const values = {
      status: plan.order ?? 'placed',
      payment_method: plan.method ?? 'cod',
      contact_phone_hash: plan.hash ?? phoneHashOfGuest(),
    }
    const order = plan.customerUserId
      ? await insertOrder({ ...values, customer_user_id: plan.customerUserId })
      : await insertGuestOrder(values)
    for (const [index, part] of parts.entries()) {
      const [shopOrder] = await db
        .table('shop_orders')
        .insert(
          shopOrderValues(
            order.id,
            part.shopId,
            `${order.number}-${index + 1}`,
            shopOrderState(part.shopOrder)
          )
        )
        .returning('id')
      if (part.cash) {
        const paid = part.cash === 'collected'
        await db.table('payments').insert({
          order_id: order.id,
          shop_order_id: shopOrder.id,
          method: 'cod',
          status: part.cash,
          amount_minor: 110000,
          captured_minor: paid ? 110000 : 0,
          captured_at: paid ? db.raw('now()') : null,
        })
      }
      if (part.parcel) {
        await db.table('shipments').insert({
          shop_order_id: shopOrder.id,
          shop_id: part.shopId,
          status: part.parcel,
          shipped_at: db.raw(`now() - interval '1 day'`),
          courier_name: 'Own delivery',
          attempt_count: 1,
          ...(part.parcel === 'delivered'
            ? {
                delivered_at: db.raw('now()'),
                return_window_ends_at: db.raw(`now() + interval '7 days'`),
              }
            : {}),
        })
      }
    }
    return order
  }

  // The usual order: one shop order.
  const orderOfPhone = (shopId: string, plan: PhoneOrder) =>
    orderOfShops(
      [{ shopId, shopOrder: plan.shopOrder, parcel: plan.parcel, cash: plan.cash }],
      plan
    )

  test('T-CHK-013 the open COD orders of the recipient phone count while a shop order awaits acceptance or is accepted and has no delivered or returned parcel', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    const { shopId } = w.shop
    const client = await visitor()
    await addLine(client, bm, 1)
    const body = guestBody()

    // None of these counts: a delivered parcel (the return window is open), a parcel returned to
    // origin, a cancelled and a completed shop order, a completed order, another phone, another method.
    await orderOfPhone(shopId, { shopOrder: 'accepted', parcel: 'delivered', order: 'in_progress' })
    await orderOfPhone(shopId, {
      shopOrder: 'accepted',
      parcel: 'returned_to_origin',
      order: 'in_progress',
    })
    await orderOfPhone(shopId, { shopOrder: 'cancelled', order: 'in_progress' })
    await orderOfPhone(shopId, { shopOrder: 'completed', order: 'in_progress' })
    await orderOfPhone(shopId, { shopOrder: 'accepted', order: 'completed' })
    await orderOfPhone(shopId, { shopOrder: 'awaiting_acceptance', hash: phoneHash(9) })
    await orderOfPhone(shopId, { shopOrder: 'awaiting_acceptance', method: 'esewa' })
    // These count: one awaiting acceptance, one accepted.
    await orderOfPhone(shopId, { shopOrder: 'awaiting_acceptance' })
    await orderOfPhone(shopId, { shopOrder: 'accepted', order: 'in_progress' })

    const two = await quote(client, body)
    assert.equal(two.status, 200, two.text)
    assert.deepEqual(codOf(two), [{ method: 'cod', available: true }])
    assert.deepEqual(two.body.data.problems, [])

    // A third: accepted and shipped, but not delivered.
    await orderOfPhone(shopId, { shopOrder: 'accepted', parcel: 'shipped', order: 'in_progress' })
    const three = await quote(client, body)
    assert.equal(three.status, 200, three.text)
    assert.deepEqual(codOf(three), [{ method: 'cod', available: false }])
    assert.deepEqual(three.body.data.problems, [
      {
        field: 'payment_method',
        code: 'cod_limit_exceeded',
        message: OPEN_ORDERS_MESSAGE,
      },
    ])

    // Another number is not affected by them.
    const other = await quote(
      client,
      guestBody({ guest: { name: 'Hari Thapa', phone: '9851234567' } })
    )
    assert.deepEqual(codOf(other), [{ method: 'cod', available: true }])
  })

  test('T-CHK-013 a signed-in user is counted by the phone of the address as well, with the open orders of guests of that number', async ({
    assert,
  }) => {
    const { w, client, addressId } = await buyer()
    for (let n = 0; n < 3; n++) {
      await orderOfPhone(w.shop.shopId, { shopOrder: 'awaiting_acceptance' })
    }
    const response = await quote(client, signedBody(addressId))
    assert.equal(response.status, 200, response.text)
    assert.deepEqual(codOf(response), [{ method: 'cod', available: false }])
    assert.equal(response.body.data.problems[0].message, OPEN_ORDERS_MESSAGE)

    // A saved address with another recipient phone is another count.
    const elsewhere = await savedAddress(client, { recipient_phone: '9861234567' })
    const other = await quote(client, signedBody(elsewhere))
    assert.deepEqual(codOf(other), [{ method: 'cod', available: true }])
  })

  test('T-CHK-013 a rejected shop order does not count for the phone, and a returning or delivery_failed parcel still does', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    const { shopId } = w.shop
    const client = await visitor()
    await addLine(client, bm, 1)

    // Two rejected shop orders add nothing; one failed delivery and one parcel on its way back are still open.
    await orderOfPhone(shopId, { shopOrder: 'rejected', order: 'in_progress' })
    await orderOfPhone(shopId, { shopOrder: 'rejected', order: 'in_progress' })
    await orderOfPhone(shopId, {
      shopOrder: 'accepted',
      parcel: 'delivery_failed',
      order: 'in_progress',
    })
    await orderOfPhone(shopId, { shopOrder: 'accepted', parcel: 'returning', order: 'in_progress' })
    const two = await quote(client, guestBody())
    assert.equal(two.status, 200, two.text)
    assert.deepEqual(codOf(two), [{ method: 'cod', available: true }])

    await orderOfPhone(shopId, { shopOrder: 'accepted', parcel: 'returning', order: 'in_progress' })
    const three = await quote(client, guestBody())
    assert.deepEqual(codOf(three), [{ method: 'cod', available: false }])
    assert.equal(three.body.data.problems[0].message, OPEN_ORDERS_MESSAGE)
  })

  test('T-CHK-013 an order with one delivered and one waiting shop order still counts for the phone', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    const firstShop = w.shop.shopId
    const secondShop = await insertShop()
    const client = await visitor()
    await addLine(client, bm, 1)
    // One open order is enough to stop COD.
    await setSetting('cod_max_open_orders_per_customer', 1)

    // Both shop orders delivered: the order is done, whatever its status says.
    await orderOfShops(
      [
        { shopId: firstShop, shopOrder: 'accepted', parcel: 'delivered' },
        { shopId: secondShop, shopOrder: 'accepted', parcel: 'delivered' },
      ],
      { order: 'in_progress' }
    )
    const done = await quote(client, guestBody())
    assert.equal(done.status, 200, done.text)
    assert.deepEqual(codOf(done), [{ method: 'cod', available: true }])

    // One delivered and one awaiting acceptance: the second shop order keeps it open.
    await orderOfShops(
      [
        { shopId: firstShop, shopOrder: 'accepted', parcel: 'delivered' },
        { shopId: secondShop, shopOrder: 'awaiting_acceptance' },
      ],
      { order: 'in_progress' }
    )
    const open = await quote(client, guestBody())
    assert.deepEqual(codOf(open), [{ method: 'cod', available: false }])
  })

  test('T-CHK-013 a delivered order stops counting for the account, whether or not its cash is recorded, until the shop records it as not collected', async ({
    assert,
  }) => {
    const { w, bm, user, client, addressId } = await buyer()
    // Three orders of this account for the address phone, each accepted and delivered, the return window open.
    const orderIds: string[] = []
    for (const cash of ['collected', 'awaiting_collection', 'awaiting_collection'] as const) {
      const { id } = await orderOfPhone(w.shop.shopId, {
        shopOrder: 'accepted',
        parcel: 'delivered',
        cash,
        order: 'in_progress',
        customerUserId: user.id,
      })
      orderIds.push(id)
    }
    const received = await quote(client, signedBody(addressId))
    assert.equal(received.status, 200, received.text)
    assert.deepEqual(codOf(received), [{ method: 'cod', available: true }])
    assert.deepEqual(received.body.data.problems, [])
    // Not one of them counts: with a single open order allowed, COD is still there.
    await setSetting('cod_max_open_orders_per_customer', 1)
    assert.deepEqual(codOf(await quote(client, signedBody(addressId))), [
      { method: 'cod', available: true },
    ])
    await setSetting('cod_max_open_orders_per_customer', 3)

    // Two were not paid for: they count again, and one parcel on its way is the third.
    await db
      .from('payments')
      .whereIn('order_id', orderIds)
      .where('status', 'awaiting_collection')
      .update({ status: 'not_collected' })
    assert.deepEqual(codOf(await quote(client, signedBody(addressId))), [
      { method: 'cod', available: true },
    ])
    await orderOfPhone(w.shop.shopId, {
      shopOrder: 'accepted',
      parcel: 'shipped',
      cash: 'awaiting_collection',
      order: 'in_progress',
      customerUserId: user.id,
    })
    const unpaid = await quote(client, signedBody(addressId))
    assert.equal(unpaid.status, 200, unpaid.text)
    assert.deepEqual(codOf(unpaid), [{ method: 'cod', available: false }])
    assert.equal(unpaid.body.data.problems[0].message, OPEN_ORDERS_MESSAGE)

    // The same phone on another account, or typed by a guest, is not stopped: by the phone rule
    // the delivered ones are done, so only the parcel on its way counts.
    const other = await customer()
    await addLine(other.client, bm, 1)
    const otherAddress = await savedAddress(other.client)
    const free = await quote(other.client, signedBody(otherAddress))
    assert.equal(free.status, 200, free.text)
    assert.deepEqual(codOf(free), [{ method: 'cod', available: true }])
    const visitorClient = await visitor()
    await addLine(visitorClient, bm, 1)
    const asGuest = await quote(visitorClient, guestBody())
    assert.deepEqual(codOf(asGuest), [{ method: 'cod', available: true }])
  })

  test('T-CHK-013 an unpaid delivery that ended does not count: its shop order is cancelled or completed', async ({
    assert,
  }) => {
    const { w, user, client, addressId } = await buyer()
    await setSetting('cod_max_open_orders_per_customer', 1)
    const ended = { order: 'in_progress', customerUserId: user.id, cash: 'not_collected' } as const
    // Refused at the door and back at the shop, in an order whose status has not caught up.
    await orderOfPhone(w.shop.shopId, {
      ...ended,
      shopOrder: 'cancelled',
      parcel: 'returned_to_origin',
    })
    await orderOfPhone(w.shop.shopId, { ...ended, shopOrder: 'completed', parcel: 'delivered' })
    assert.deepEqual(codOf(await quote(client, signedBody(addressId))), [
      { method: 'cod', available: true },
    ])
    await orderOfPhone(w.shop.shopId, { ...ended, shopOrder: 'accepted', parcel: 'delivered' })
    assert.deepEqual(codOf(await quote(client, signedBody(addressId))), [
      { method: 'cod', available: false },
    ])
  })
})

test.group('T-CHK-013 a cart that cannot be quoted', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetCheckoutStatusCache()
    return () => resetCheckoutStatusCache()
  })
  group.each.teardown(forgetMade)

  test('T-CHK-013 a signed-in user without a cart, and one whose cart was emptied, get 409 CART_CHANGED', async ({
    assert,
  }) => {
    const { bm } = await tee()
    const { user, client } = await customer()
    const addressId = await savedAddress(client)

    const none = await quote(client, signedBody(addressId))
    assert.equal(none.status, 409, none.text)
    assert.equal(none.body.code, 'CART_CHANGED')
    assert.notProperty(none.body, 'data')

    const lineId = await addLine(client, bm, 1)
    const removed = await call(client, 'DELETE', `${ITEMS}/${lineId}`)
    assert.equal(removed.status, 200, removed.text)
    const cart = await cartOfUser(user.id)
    const empty = await quote(client, signedBody(addressId))
    assert.equal(empty.status, 409, empty.text)
    assert.equal(empty.body.code, 'CART_CHANGED')
    assert.deepEqual(await cartOfUser(user.id), cart)
  })

  test('T-CHK-013 a guest without a cookie gets 409 CART_CHANGED with no read and no point; a made-up token takes cart_guest_ip, gets 409 and loses the cookie', async ({
    assert,
  }) => {
    const client = await visitor()
    const network = clientNetwork(client.ip)
    const rows = await limiterRows()
    const carts = await countOf('carts')

    // No cookie, and a value that is not a well-formed token, are the same: no cart.
    for (const headers of [{}, cookieHeader(client, 'garbage'), cookieHeader(client, '')]) {
      const none = await quote(client, guestBody(), headers)
      assert.equal(none.status, 409, none.text)
      assert.equal(none.body.code, 'CART_CHANGED')
    }
    assert.equal(await limiterRows(), rows, 'no key was made or moved')
    assert.isNull(await consumed('cart_guest_ip', network))

    const madeUp = newGuestToken()
    const hex = hashOf(madeUp).toString('hex')
    tokenKeys.push(hex)
    const stale = await quote(client, guestBody(), cookieHeader(client, madeUp))
    assert.equal(stale.status, 409, stale.text)
    assert.equal(stale.body.code, 'CART_CHANGED')
    assert.equal(await consumed('cart_guest_ip', network), 1)
    assert.isNull(await consumed('cart_guest', hex))
    assert.isTrue(clearsCartCookie(stale), stale.headers.getSetCookie().join(' | '))
    assert.equal(await countOf('carts'), carts)
  })

  test('T-CHK-013 a signed-in user quotes their own cart and ignores a guest cookie they still hold', async ({
    assert,
  }) => {
    const { bm } = await tee()
    const holder = await visitor()
    await addLine(holder, bm, 1)
    const token = tokenOf(holder)
    const { user, client } = await customer()
    const addressId = await savedAddress(client)
    const apiPoints = (await consumed('api_user', user.id)) ?? 0

    // The user's cart is empty; the guest cart of the cookie is not theirs to price.
    const response = await quote(client, signedBody(addressId), cookieHeader(client, token))
    assert.equal(response.status, 409, response.text)
    assert.equal(response.body.code, 'CART_CHANGED')
    // The user takes `api_user` and no guest point, and the guest cart is not read.
    assert.equal(await consumed('api_user', user.id), apiPoints + 1)
    assert.isNull(await consumed('cart_guest', hashOf(token).toString('hex')))
    assert.isNull(await consumed('cart_guest_ip', clientNetwork(client.ip)))
  })

  test('T-CHK-013 the kill switch is 503 PROVIDER_UNAVAILABLE with the banner text, no Retry-After, before any other work, and the cart is untouched', async ({
    assert,
  }) => {
    const { bm } = await tee()
    const { user, client } = await customer()
    await addLine(client, bm, 1)
    const addressId = await savedAddress(client)
    const cart = await cartOfUser(user.id)
    const visitorClient = await visitor()
    await addLine(visitorClient, bm, 1)
    const hex = hexOf(visitorClient)
    const token = tokenOf(visitorClient)
    const guestCart = await cartOfToken(token)

    await setSetting('checkout_enabled', false)
    await setSetting('maintenance_banner', 'Back at noon. Your cart is kept.')
    resetCheckoutStatusCache()

    const response = await quote(client, signedBody(addressId))
    assert.equal(response.status, 503, response.text)
    assert.equal(response.body.code, 'PROVIDER_UNAVAILABLE')
    assert.equal(response.body.detail, 'Back at noon. Your cart is kept.')
    assert.isNull(response.headers.get('retry-after'))
    assert.notProperty(response.body, 'retry_after_seconds')
    assert.notProperty(response.body, 'data')
    assert.deepEqual(await cartOfUser(user.id), cart)

    // Before the members, the cart and the guest's limits: a guest is neither charged nor answered 409.
    const rows = await limiterRows()
    const asGuest = await quote(visitorClient, guestBody())
    assert.equal(asGuest.status, 503, asGuest.text)
    assert.equal(asGuest.body.detail, 'Back at noon. Your cart is kept.')
    const noCookie = await quote(await visitor(), { nonsense: true })
    assert.equal(noCookie.status, 503, noCookie.text)
    assert.equal(await consumed('cart_guest', hex), null)
    assert.equal(await limiterRows(), rows)
    assert.deepEqual(await cartOfToken(token), guestCart)

    // An empty banner gives the problem catalog's own detail; switched on again, the quote works.
    await setSetting('maintenance_banner', '')
    const plain = await quote(client, signedBody(addressId))
    assert.equal(plain.status, 503, plain.text)
    assert.equal(plain.body.detail, 'Provider unavailable.')
    await setSetting('checkout_enabled', true)
    const open = await quote(client, signedBody(addressId))
    assert.equal(open.status, 200, open.text)
  })
})

test.group('T-CHK-013 what the quote refuses', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-CHK-013 a payment method other than cod is 422 on payment_method, signed in or not, and a missing one is required', async ({
    assert,
  }) => {
    const { client } = await customer()
    const addressId = await savedAddress(client)
    const guestClient = await visitor()
    for (const method of ['esewa', 'khalti', 'card', 'COD']) {
      const signedIn = await quote(client, signedBody(addressId, { payment_method: method }))
      assert.equal(signedIn.status, 422, signedIn.text)
      assert.equal(signedIn.body.code, 'VALIDATION_FAILED')
      assert.deepEqual(fields(signedIn.body), [['payment_method', 'enum']])
      const asGuest = await quote(guestClient, guestBody({ payment_method: method }))
      assert.equal(asGuest.status, 422, asGuest.text)
      assert.deepEqual(fields(asGuest.body), [['payment_method', 'enum']])
    }
    const missing = await quote(client, { address_id: addressId })
    assert.equal(missing.status, 422, missing.text)
    assert.deepEqual(fields(missing.body), [['payment_method', 'required']])
  })

  test('T-SEC-003 a client price, total or shop_id, the guest members of a signed-in user and address_id of a guest are 422 unknown_field and nothing is read', async ({
    assert,
  }) => {
    const { bm } = await tee()
    const { user, client } = await customer()
    await addLine(client, bm, 1)
    const addressId = await savedAddress(client)
    const cart = await cartOfUser(user.id)
    const sorted = (body: { errors?: { field: string; code: string }[] }) => fields(body).sort()

    const priced = await quote(
      client,
      signedBody(addressId, {
        unit_price: 1,
        shop_id: randomUUID(),
        grand_total: 1,
        shipping_fee: 0,
      })
    )
    assert.equal(priced.status, 422, priced.text)
    assert.equal(priced.body.code, 'VALIDATION_FAILED')
    assert.deepEqual(sorted(priced.body), [
      ['grand_total', 'unknown_field'],
      ['shipping_fee', 'unknown_field'],
      ['shop_id', 'unknown_field'],
      ['unit_price', 'unknown_field'],
    ])
    assert.notProperty(priced.body, 'data')

    // A signed-in user cannot use the guest members, whatever else the body has.
    const guestMembers = await quote(client, { ...guestBody(), address_id: addressId })
    assert.equal(guestMembers.status, 422, guestMembers.text)
    assert.deepEqual(sorted(guestMembers.body), [
      ['address', 'unknown_field'],
      ['guest', 'unknown_field'],
    ])

    const visitorClient = await visitor()
    await addLine(visitorClient, bm, 1)
    const asGuest = await quote(visitorClient, { ...guestBody(), address_id: addressId })
    assert.equal(asGuest.status, 422, asGuest.text)
    assert.deepEqual(sorted(asGuest.body), [['address_id', 'unknown_field']])
    const nested = await quote(
      visitorClient,
      guestBody({
        guest: { name: 'Sita', phone: PHONE, shop_id: randomUUID() },
        address: { ...KATHMANDU, ward_no: 5, area_tole: 'Thamel', postal_code: '44600' },
        price: 1,
      })
    )
    assert.equal(nested.status, 422, nested.text)
    assert.deepEqual(sorted(nested.body), [['price', 'unknown_field']])
    const nestedOnly = await quote(
      visitorClient,
      guestBody({
        guest: { name: 'Sita', phone: PHONE, shop_id: randomUUID() },
        address: { ...KATHMANDU, ward_no: 5, area_tole: 'Thamel', postal_code: '44600' },
      })
    )
    assert.equal(nestedOnly.status, 422, nestedOnly.text)
    assert.deepEqual(sorted(nestedOnly.body), [['guest.shop_id', 'unknown_field']])
    assert.deepEqual(await cartOfUser(user.id), cart)

    // A query parameter is refused too.
    const query = await call(
      client,
      'POST',
      `${QUOTE}?shop_id=${randomUUID()}`,
      signedBody(addressId)
    )
    assert.equal(query.status, 400, query.text)
    assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')
  })

  test('T-CHK-013 a guest with a bad name, phone, email, code or area is 422 on the member with the codes of the address book', async ({
    assert,
  }) => {
    const client = await visitor()
    const refusal = async (overrides: Record<string, unknown>) => {
      const response = await quote(client, guestBody(overrides))
      assert.equal(response.status, 422, response.text)
      assert.equal(response.body.code, 'VALIDATION_FAILED')
      return fields(response.body)
    }
    const goodAddress = { ...KATHMANDU, ward_no: 5, area_tole: 'Thamel' }

    for (const phone of ['0123456789', '9141234567', '01-4123456', '98412345']) {
      assert.deepEqual(await refusal({ guest: { name: 'Sita', phone } }), [
        ['guest.phone', 'nepal_mobile'],
      ])
    }
    assert.deepEqual(await refusal({ guest: { name: 'Sita' } }), [['guest.phone', 'required']])
    assert.deepEqual(await refusal({ guest: { phone: PHONE } }), [['guest.name', 'required']])
    assert.deepEqual(await refusal({ guest: { name: 'S'.repeat(101), phone: PHONE } }), [
      ['guest.name', 'max_length'],
    ])
    assert.deepEqual(
      await refusal({ guest: { name: 'Sita', phone: PHONE, email: 'not an email' } }),
      [['guest.email', 'email']]
    )
    assert.deepEqual(
      await refusal({ guest: { name: 'Sita', phone: PHONE, email: 'sita@anonymized.invalid' } }),
      [['guest.email', 'reserved_domain']]
    )
    assert.deepEqual(await refusal({ guest: undefined }), [['guest', 'required']])
    assert.deepEqual(await refusal({ address: undefined }), [['address', 'required']])
    assert.deepEqual(await refusal({ address: { ...goodAddress, province_code: '9' } }), [
      ['address.province_code', 'regex'],
    ])
    assert.deepEqual(await refusal({ address: { ...goodAddress, ward_no: 0 } }), [
      ['address.ward_no', 'range'],
    ])
    assert.deepEqual(await refusal({ address: { ...goodAddress, ward_no: '5' } }), [
      ['address.ward_no', 'number'],
    ])
    assert.deepEqual(await refusal({ address: { ...KATHMANDU, ward_no: 5 } }), [
      ['address.area_tole', 'required'],
    ])
  })

  test('T-CHK-013 a guest address whose codes are not one active chain, or whose ward is out of range, is 422 with the codes of the address book', async ({
    assert,
  }) => {
    const { bm } = await tee()
    const client = await visitor()
    await addLine(client, bm, 1)
    const refusal = async (address: Record<string, unknown>) => {
      const response = await quote(client, guestBody({ address }))
      assert.equal(response.status, 422, response.text)
      assert.equal(response.body.code, 'VALIDATION_FAILED')
      return fields(response.body)
    }
    const base = { ...KATHMANDU, ward_no: 5, area_tole: 'Thamel' }

    // Lalitpur's district code on Kathmandu's local level; another province; a local level that does not exist.
    assert.deepEqual(await refusal({ ...base, district_code: '308' }), [
      ['address.local_level_code', 'location_mismatch'],
    ])
    assert.deepEqual(await refusal({ ...base, province_code: '4' }), [
      ['address.local_level_code', 'location_mismatch'],
    ])
    assert.deepEqual(await refusal({ ...base, local_level_code: '39999' }), [
      ['address.local_level_code', 'location_mismatch'],
    ])
    // Kathmandu Metropolitan City has 32 wards.
    assert.deepEqual(await refusal({ ...base, ward_no: 33 }), [
      ['address.ward_no', 'ward_out_of_range'],
    ])
    const last = await quote(client, guestBody({ address: { ...base, ward_no: 32 } }))
    assert.equal(last.status, 200, last.text)
  })

  test('T-CHK-013 a pending_verification user is 403 EMAIL_NOT_VERIFIED and cannot get round it with the guest members', async ({
    assert,
  }) => {
    const { bm } = await tee()
    const { user, client } = await customer('pending_verification')
    await addLine(client, bm, 1)
    const addressId = await savedAddress(client)
    const cart = await cartOfUser(user.id)

    const response = await quote(client, signedBody(addressId))
    assert.equal(response.status, 403, response.text)
    assert.equal(response.body.code, 'EMAIL_NOT_VERIFIED')
    assert.notProperty(response.body, 'data')

    // Sending the guest members instead is 422, with or without a guest cookie holding a cart.
    const members = await quote(client, guestBody())
    assert.equal(members.status, 422, members.text)
    assert.equal(members.body.code, 'VALIDATION_FAILED')
    assert.deepEqual(fields(members.body).sort(), [
      ['address', 'unknown_field'],
      ['guest', 'unknown_field'],
    ])
    const holder = await visitor()
    await addLine(holder, bm, 1)
    const withCookie = await quote(client, guestBody(), cookieHeader(client, tokenOf(holder)))
    assert.equal(withCookie.status, 422, withCookie.text)
    assert.deepEqual(await cartOfUser(user.id), cart)

    // Once the account is verified the same body is a quote.
    await db
      .from('users')
      .where('id', user.id)
      .update({ status: 'active', email_verified_at: db.raw('now()') })
    const verified = await quote(client, signedBody(addressId))
    assert.equal(verified.status, 200, verified.text)
  })

  test('T-SEC-006 the address_id of another user, an archived address and an unknown one are 404 with one body, whatever the cart holds', async ({
    assert,
  }) => {
    const { bm } = await tee()
    const owner = await customer()
    const foreign = await savedAddress(owner.client)
    const { user, client } = await customer()
    await addLine(client, bm, 1)
    const own = await savedAddress(client)
    const archived = await savedAddress(client, { ...POKHARA, ward_no: 3, area_tole: 'Lakeside' })
    const removed = await call(client, 'DELETE', `${ADDRESSES}/${archived}`)
    assert.equal(removed.status, 204, removed.text)
    const cart = await cartOfUser(user.id)

    const missing = await quote(client, signedBody(randomUUID()))
    assert.equal(missing.status, 404, missing.text)
    assert.equal(missing.body.code, 'NOT_FOUND')
    for (const addressId of [foreign, archived]) {
      const response = await quote(client, signedBody(addressId))
      assert.equal(response.status, 404, response.text)
      assert.deepEqual(withoutRequestId(response.body), withoutRequestId(missing.body))
      assert.notInclude(response.text, 'amount_minor')
    }
    // Another user without a cart sees the same refusal, not a 409.
    const bare = await customer()
    const bareForeign = await quote(bare.client, signedBody(foreign))
    assert.equal(bareForeign.status, 404, bareForeign.text)
    assert.deepEqual(withoutRequestId(bareForeign.body), withoutRequestId(missing.body))
    assert.deepEqual(await cartOfUser(user.id), cart)

    // The own address still quotes, and a non-UUID is a validation error, not a lookup.
    assert.equal(await statusOf(quote(client, signedBody(own))), 200)
    const malformed = await quote(client, signedBody('not-a-uuid'))
    assert.equal(malformed.status, 422, malformed.text)
    assert.deepEqual(fields(malformed.body), [['address_id', 'uuid']])
  })

  test('T-SEC-013 an unsafe quoteCheckout call without X-XSRF-TOKEN is 403 FORBIDDEN and reads nothing', async ({
    assert,
  }) => {
    const { bm } = await tee()
    const client = await visitor()
    await addLine(client, bm, 1)
    const hex = hexOf(client)
    const points = await consumed('cart_guest', hex)
    const response = await quote(client, guestBody(), { 'X-XSRF-TOKEN': '' })
    assert.equal(response.status, 403, response.text)
    assert.equal(response.body.code, 'FORBIDDEN')
    assert.equal(await consumed('cart_guest', hex), points)
  })
})

test.group('T-CHK-013 the limits of the quote', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-CHK-013 a guest whose cookie names a cart takes cart_guest on its token for each quote, and nothing on the network or api_user', async ({
    assert,
  }) => {
    const { bm } = await tee()
    const client = await visitor()
    const network = clientNetwork(client.ip)
    await addLine(client, bm, 1)
    const hex = hexOf(client)
    // The first add had no cart for its token: the network's one point.
    assert.equal(await consumed('cart_guest_ip', network), 1)
    assert.isNull(await consumed('cart_guest', hex))

    assert.equal(await statusOf(quote(client, guestBody())), 200)
    assert.equal(await consumed('cart_guest', hex), 1)
    // A refused call takes its point too.
    const refused = await quote(client, guestBody({ payment_method: 'esewa' }))
    assert.equal(refused.status, 422)
    assert.equal(await consumed('cart_guest', hex), 2)
    assert.equal(await consumed('cart_guest_ip', network), 1)
  })

  test('T-CHK-013 past cart_guest the quote is 429 and reads nothing', async ({ assert }) => {
    const { bm } = await tee()
    const client = await visitor()
    await addLine(client, bm, 1)
    const token = tokenOf(client)
    const hex = hexOf(client)
    const cart = await cartOfToken(token)
    await rateLimiter('cart_guest').set(rateLimitKey('cart_guest', hex), 299, '1 minute')
    assert.equal(await statusOf(quote(client, guestBody())), 200, 'the 300th call passes')

    const response = await quote(client, guestBody())
    assert.equal(response.status, 429, response.text)
    assert.equal(response.body.code, 'RATE_LIMITED')
    assert.isNotNull(response.headers.get('retry-after'))
    assert.notProperty(response.body, 'data')
    assert.deepEqual(await cartOfToken(token), cart)
  })
})
