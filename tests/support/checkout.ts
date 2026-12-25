import db from '@adonisjs/lucid/services/db'
import { UserFactory } from '#database/factories/user_factory'
import { GUEST_CART_COOKIE, guestTokenHash } from '#modules/cart/queries'
import { phoneBlindIndex } from '#modules/platform/crypto/blind_index'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { clientNetwork } from '#modules/platform/rate_limits'
import { world, type World } from '#tests/support/catalog'
import { key, send, signIn } from '#tests/support/courier_http'
import { forgetKeys, guest, randomIPv4, type Guest } from '#tests/support/identity'
import {
  insertCodPayment,
  insertLocation,
  insertOrderLine,
  orderValues,
  shopOrderValues,
} from '#tests/support/schema_rows'
import { publishedTee, type Made } from '#tests/support/storefront_products'

/*
 * Helpers of the `placeOrder` tests (docs/05 §4; 06 §13.4, §14.4; R1-S part 4f),
 * for the functional and the concurrency suites: customers who are signed in with
 * the test sign-in route, hold a mobile number and keep their addresses through
 * `createAddress`; carts filled through `addCartItem`; the tee shop of
 * tests/support/storefront_products.ts, which covers Kathmandu (306) and Kaski
 * (405) at a zone rate of 10000 for the valley and 15050 outside it.
 *
 * Guests are browsers with a session, an XSRF cookie and a cart cookie, each on a
 * client network of its own (`visitor`); a guest's `placeOrder` body is
 * `guestPlaceBody` (R1-S part 4f-ii).
 *
 * The limiter store commits on its own connection, so each test deletes the keys
 * its customers and guests made (`forgetMade`, docs/10 §3.3).
 */

export const PLACE = '/api/v1/checkout/orders'
export const QUOTE = '/api/v1/checkout/quote'
export const ADDRESSES = '/api/v1/me/addresses'
export const ITEMS = '/api/v1/cart/items'

export const npr = (amountMinor: number) => ({ amount_minor: amountMinor, currency: 'NPR' })

export const KATHMANDU = { province_code: '3', district_code: '306', local_level_code: '30608' }
export const LALITPUR = { province_code: '3', district_code: '308', local_level_code: '30802' }
export const POKHARA = { province_code: '4', district_code: '405', local_level_code: '40504' }

// The recipient of the saved addresses: a Nepal mobile number, and as it is stored (E.164).
export const PHONE = '9841234567'
export const PHONE_E164 = '+9779841234567'
// The blind index of that number, which needs the key of the run.
export const recipientPhoneHash = () => phoneBlindIndex(PHONE_E164)

const customers: string[] = []
const networks: string[] = []
// The hex of the cart token hashes of the guests, the keys of their cart limits.
const tokens: string[] = []

// Deletes the limiter keys the customers, guests and networks made since the last call (an order
// lookup's per-number key is the lookup test's own: `tests/functional/orders/order_lookup.spec.ts`).
export async function forgetMade() {
  for (const network of networks.splice(0)) {
    await forgetKeys('cart_guest_ip', network)
    await forgetKeys('chat_guest_ip', network)
    await forgetKeys('chat_code_ip', network)
    await forgetKeys('chat_start_guest_ip', network)
    await forgetKeys('place_order_guest', network)
    await forgetKeys('guest_orders', network)
    await forgetKeys('order_lookup', network)
  }
  for (const hex of tokens.splice(0)) {
    await forgetKeys('cart_add', hex)
    await forgetKeys('cart_guest', hex)
  }
  for (const id of customers.splice(0)) {
    await forgetKeys('api_user', id)
    await forgetKeys('cart_add', id)
    await forgetKeys('place_order', id)
  }
}

// Gives an account the mobile number `placeOrder` asks for, sealed as `updateMe` seals it.
export async function giveAccountPhone(userId: string) {
  const e164 = '+9779812345678'
  await db
    .from('users')
    .where('id', userId)
    .update({
      phone_enc: encryptField(e164, 'users.phone_enc'),
      phone_hash: phoneBlindIndex(e164),
      phone_last4: e164.slice(-4),
    })
}

type CustomerOptions = { state?: 'pending_verification'; phone?: boolean }

// A signed-in user, active with a mobile number unless `options` say otherwise.
export async function customer(options: CustomerOptions = {}) {
  const user = options.state
    ? await UserFactory.apply(options.state).create()
    : await UserFactory.create()
  await user.refresh()
  customers.push(user.id)
  if (options.phone ?? true) await giveAccountPhone(user.id)
  const ip = randomIPv4()
  networks.push(clientNetwork(ip))
  const client: Guest = { browser: await signIn(user.id), ip }
  return { user, client }
}

export function call(
  client: Guest,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {}
) {
  return send(client.browser, method, path, body, { 'X-Forwarded-For': client.ip, ...headers })
}

type Line = { id: string; variant_id: string }

// Adds `variantId` to the customer's cart and answers the ID of its line.
export async function addLine(client: Guest, variantId: string, quantity = 1) {
  const response = await call(client, 'POST', ITEMS, { variant_id: variantId, quantity })
  if (response.status !== 200) throw new Error(`addCartItem answered ${response.status}`)
  const items: Line[] = response.body.data.shops.flatMap((shop: { items: Line[] }) => shop.items)
  return items.find((item) => item.variant_id === variantId)!.id
}

// Distinct creation times in the order of `lineIds`, so the order of lines is not left to chance.
export async function orderLines(lineIds: string[]) {
  for (const [index, id] of lineIds.entries()) {
    await db
      .from('cart_items')
      .where('id', id)
      .update({ created_at: new Date(Date.UTC(2026, 10, 1, 0, index)) })
  }
}

export function addressBody(overrides: Record<string, unknown> = {}) {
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

// A saved address of a signed-in customer, made through `createAddress`.
export async function savedAddress(client: Guest, overrides: Record<string, unknown> = {}) {
  const response = await call(client, 'POST', ADDRESSES, addressBody(overrides))
  if (response.status !== 201) throw new Error(`createAddress answered ${response.status}`)
  return response.body.data.id as string
}

// The cart of a user, as the database has it.
export async function cartOfUser(userId: string) {
  const cart = await db
    .from('carts')
    .where({ user_id: userId })
    .orderBy('created_at', 'desc')
    .first()
  return { id: cart.id as string, version: cart.version as number, status: cart.status as string }
}

export const setSetting = (name: string, value: unknown) =>
  db.rawQuery(
    `INSERT INTO platform_settings (key, value) VALUES (?, ?::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [name, JSON.stringify(value)]
  )

export type Tee = { w: World; made: Made; bm: string; bl: string; wm: string }

/*
 * A shop with the published tee: black M (3 on hand, 1 reserved, so 2 to sell at
 * 129900, compare-at 159900), black L (none) and white M (15 at 129900).
 */
export async function tee(): Promise<Tee> {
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

// A `placeOrder` body for the cart as the quote of `addressId` prices it.
export function placeBody(
  addressId: string,
  total: number,
  cartVersion: number,
  overrides: Record<string, unknown> = {}
) {
  return {
    address_id: addressId,
    payment_method: 'cod',
    expected_grand_total_minor: total,
    cart_version: cartVersion,
    customer_note: null,
    ...overrides,
  }
}

// A guest on a client network of their own, or on `ip` (several guests of one network).
export async function visitor(ip = randomIPv4()): Promise<Guest> {
  networks.push(clientNetwork(ip))
  return guest(ip)
}

// The cart token the guest's browser holds, and its hash; `forgetMade` deletes the limiter keys it made.
export function tokenOf(client: Guest) {
  const token = client.browser.cookie(GUEST_CART_COOKIE)
  if (!token) throw new Error('the guest holds no cart cookie')
  const hash = guestTokenHash(token) as Buffer
  tokens.push(hash.toString('hex'))
  return { token, hash }
}

// The `Cookie` header of a browser that still sends `token`, which a response has made the test browser drop.
export const withCartCookie = (client: Guest, token: string) => ({
  Cookie: [
    `dripnepal_session=${client.browser.cookie('dripnepal_session')}`,
    `XSRF-TOKEN=${client.browser.cookie('XSRF-TOKEN')}`,
    `${GUEST_CART_COOKIE}=${token}`,
  ].join('; '),
})

// The `Set-Cookie` lines of a response that name the cart cookie.
export const cartCookies = (response: { headers: Headers }) =>
  response.headers.getSetCookie().filter((cookie) => cookie.startsWith(`${GUEST_CART_COOKIE}=`))

// Whether the response expires the cart cookie, once.
export function clearsCartCookie(response: { headers: Headers }) {
  const cookies = cartCookies(response)
  return (
    cookies.length === 1 &&
    cookies[0].startsWith(`${GUEST_CART_COOKIE}=;`) &&
    /Expires=Thu, 01 Jan 1970/i.test(cookies[0])
  )
}

// The guest's cart, as the database has it, found by the token.
export async function cartOfToken(token: string) {
  const cart = await db
    .from('carts')
    .where('guest_token_hash', guestTokenHash(token) as Buffer)
    .orderBy('created_at', 'desc')
    .firstOrFail()
  return { id: cart.id as string, version: cart.version as number, status: cart.status as string }
}

// A guest's `placeOrder` body for the cart as the guest's quote prices it (docs/06 §13.4).
export function guestPlaceBody(
  total: number,
  cartVersion: number,
  overrides: Record<string, unknown> = {}
) {
  return {
    guest: { name: 'Sita Shrestha', phone: PHONE, email: 'sita@example.com', age_confirmed: true },
    address: {
      ...KATHMANDU,
      ward_no: 5,
      area_tole: 'Thamel',
      street_landmark: 'Near the Garden of Dreams',
    },
    payment_method: 'cod',
    expected_grand_total_minor: total,
    cart_version: cartVersion,
    customer_note: null,
    ...overrides,
  }
}

// What the standard cart below costs to pay: black M twice and white M once at the valley's zone rate.
export const PLACED_TOTAL = 399700

/*
 * A guest order placed through the real `placeOrder` (the order-lookup and tracking-page
 * tests, R1-S part 5a): the standard cart of the tee shop, under a cart cookie, from a
 * browser on a client network of its own, which keeps the session that placed it. The
 * guest is `guestPlaceBody`'s (a name, `PHONE`, an email, the Thamel address); `overrides`
 * replaces members of the body.
 */
export async function placedGuestOrder(overrides: Record<string, unknown> = {}) {
  const t = await tee()
  const client = await visitor()
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  await orderLines([bmLine, wmLine])
  const { token } = tokenOf(client)
  const cart = await cartOfToken(token)
  const response = await call(
    client,
    'POST',
    PLACE,
    guestPlaceBody(PLACED_TOTAL, cart.version, overrides),
    { 'Idempotency-Key': key() }
  )
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return { ...t, client, number: response.body.data.number as string }
}

// The same cart placed by a signed-in customer with one saved address (recipient phone `PHONE`).
export async function placedAccountOrder() {
  const t = await tee()
  const { user, client } = await customer()
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  await orderLines([bmLine, wmLine])
  const addressId = await savedAddress(client)
  const cart = await cartOfUser(user.id)
  const response = await call(
    client,
    'POST',
    PLACE,
    placeBody(addressId, PLACED_TOTAL, cart.version),
    { 'Idempotency-Key': key() }
  )
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return { ...t, user, client, number: response.body.data.number as string }
}

// What `insertAccountOrder` seals in the order's address snapshot (the account order tests, R1-S part 5c).
export const SNAPSHOT_RECIPIENT = {
  name: 'Gita Tamang',
  area: 'Baneshwor',
  landmark: 'Opposite the temple',
  last4: '4567',
}

/*
 * An account order inserted row by row, as `placeOrder` would leave it (the account
 * order tests, R1-S part 5c), when the test needs what `placeOrder` cannot give: an
 * explicit `placed_at` (the `orders_guard` trigger forbids changing it later), many
 * orders for one customer, or several shop orders. The address snapshot is sealed
 * with the run's key and the AAD of each member (04a §11.1), so `getMyOrder` opens
 * it: `SNAPSHOT_RECIPIENT` in Kathmandu, ward 10, with a landmark. Each shop order
 * (one per shop of `shopIds`, numbered `-1`, `-2`, … in that order) awaits
 * acceptance with a promise of `estMaxDays` (default 3), one line of two units at
 * Rs 500 and its COD payment of Rs 1,000 and the fee (tests/support/schema_rows.ts). It is
 * created at `placedAt`, as `placeOrder` creates it in the placing transaction, so
 * the seller's newest-first list orders it by placement (R1-S part 6a; the
 * `shop_orders_guard` trigger forbids changing `created_at` later), and its
 * deadline is `acceptanceDueAt`, by default 48 hours after `placedAt` (A-07).
 */
export async function insertAccountOrder(
  userId: string,
  shopIds: readonly string[],
  options: {
    placedAt: Date
    estMaxDays?: number
    acceptanceDueAt?: Date
    // The photo kept with each line (`image_url_snapshot`).
    imageUrl?: string
    // The order's number, for a test that searches by it; the next free one otherwise.
    number?: string
    // The delivery fee of each shop order (default Rs 100), which moves its total.
    shippingMinor?: number
    // How the order is paid (default `cod`; `orders_guard` forbids changing it later). The payment
    // row stays the COD one, so only a test that reads nothing of the payment sends another.
    paymentMethod?: 'cod' | 'esewa'
    // Where it was bought (null, not recorded, by default); `orders_guard` forbids changing it later.
    purchaseChannel?: 'storefront' | 'marketplace' | null
  }
) {
  const shipping = options.shippingMinor ?? 10000
  await insertLocation()
  const seal = (value: string, member: string) =>
    encryptField(value, `orders.shipping_address.${member}`)
  const snapshot = {
    schema: 1,
    source_address_id: null,
    recipient_name_enc: seal(SNAPSHOT_RECIPIENT.name, 'recipient_name_enc'),
    recipient_phone_enc: seal(`+977981234${SNAPSHOT_RECIPIENT.last4}`, 'recipient_phone_enc'),
    recipient_phone_last4: SNAPSHOT_RECIPIENT.last4,
    province_code: '3',
    province_name_en: 'Bagmati',
    province_name_ne: 'बागमती',
    district_code: '306',
    district_name_en: 'Kathmandu',
    district_name_ne: 'काठमाडौँ',
    local_level_code: '30608',
    local_level_name_en: 'Kathmandu Metropolitan City',
    ward_no: 10,
    postal_code: '3060810',
    area_tole_enc: seal(SNAPSHOT_RECIPIENT.area, 'area_tole_enc'),
    street_landmark_enc: seal(SNAPSHOT_RECIPIENT.landmark, 'street_landmark_enc'),
  }
  const [order] = await db
    .table('orders')
    .insert(
      orderValues(userId, {
        placed_at: options.placedAt,
        shipping_address: JSON.stringify(snapshot),
        items_subtotal_minor: 100000 * shopIds.length,
        shipping_total_minor: shipping * shopIds.length,
        grand_total_minor: (100000 + shipping) * shopIds.length,
        ...(options.number === undefined ? {} : { number: options.number }),
        ...(options.paymentMethod === undefined ? {} : { payment_method: options.paymentMethod }),
        ...(options.purchaseChannel === undefined
          ? {}
          : { purchase_channel: options.purchaseChannel }),
      })
    )
    .returning(['id', 'number'])
  const shopOrders: { id: string; number: string }[] = []
  for (const [index, shopId] of shopIds.entries()) {
    const number = `${order.number}-${index + 1}`
    const [row] = await db
      .table('shop_orders')
      .insert(
        shopOrderValues(order.id, shopId, number, {
          est_min_days_snapshot: 0,
          est_max_days_snapshot: options.estMaxDays ?? 3,
          shipping_fee_minor: shipping,
          total_minor: 100000 + shipping,
          created_at: options.placedAt,
          acceptance_due_at:
            options.acceptanceDueAt ?? new Date(options.placedAt.getTime() + 48 * 3_600_000),
        })
      )
      .returning('id')
    const ref = {
      id: row.id as string,
      orderId: order.id as string,
      shopId,
      number,
      customerUserId: userId,
    }
    await insertOrderLine(ref, { image_url_snapshot: options.imageUrl ?? null })
    await insertCodPayment(ref, false, 100000 + shipping)
    shopOrders.push({ id: ref.id, number })
  }
  return { id: order.id as string, number: order.number as string, shopOrders }
}
