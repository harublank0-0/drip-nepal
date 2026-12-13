import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { GUEST_CART_COOKIE, guestActorScope, newGuestToken } from '#modules/cart/queries'
import { OPEN_ORDERS_MESSAGE } from '#modules/checkout/domain/quote'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { phoneBlindIndex } from '#modules/platform/crypto/blind_index'
import { decryptField } from '#modules/platform/crypto/field_decrypter'
import { currentLegalVersions } from '#modules/platform/legal_documents'
import {
  clientNetwork,
  rateLimitKey,
  rateLimiter,
  type RateLimitName,
} from '#modules/platform/rate_limits'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { jobsFor } from '#tests/support/catalog'
import {
  KATHMANDU,
  PHONE,
  PHONE_E164,
  PLACE,
  addLine,
  call,
  cartCookies,
  cartOfToken,
  clearsCartCookie,
  customer,
  forgetMade,
  guestPlaceBody,
  npr,
  orderLines,
  recipientPhoneHash,
  savedAddress,
  setSetting,
  tee,
  tokenOf,
  visitor,
  withCartCookie,
  type Tee,
} from '#tests/support/checkout'
import { key } from '#tests/support/courier_http'
import { randomIPv4, type Guest } from '#tests/support/identity'
import { queued, useJobBoss } from '#tests/support/jobs'
import {
  accepted,
  insertGuestOrder,
  insertOrder,
  refused,
  shopOrderValues,
} from '#tests/support/schema_rows'

/*
 * `placeOrder` for a guest over HTTP (docs/05 §4.1, §4.3, §4.6; 06 §7.1, §9.1,
 * §13.4, §14.4; 01 FR-CHK-003, FR-CHK-007, §4.7; 02 AC-J05-01, AC-J05-14; 00
 * A-60; 07 §5.3; 04a §11.1, §11.4, §15.2; R1-S part 4f-ii). Products are made
 * through the real draft, variants, gallery and publish operations (`tee`: black
 * M with 2 to sell at 129900, black L with none, white M with 15 at 129900);
 * guests are browsers with a session, an XSRF cookie and a cart cookie, each on a
 * client network of its own unless a test says otherwise. The standard cart is
 * black M twice and white M once at the valley's zone rate (10000): 389700 of
 * items, 399700 to pay, cart version 3. The small cart is white M once: 139900 to
 * pay, version 2. The signed-in placement is tests/functional/checkout/place_order.spec.ts
 * and the races are in tests/concurrency/checkout/place_order.spec.ts.
 *
 * - T-CHK-015 (new), the guest placement: the 201 of 06 §14.4 with no `Location`
 *   and the cart cookie expired; the rows (an order with no account, the email
 *   the guest gave or none, the blind index of their phone, the snapshot of the
 *   address sealed for the order, events and movements with no user, the audit row
 *   with `guest`, `age_confirmed` and the legal document versions, the key scoped
 *   by the cart cookie, and the two email jobs of part 4f-iii, with IDs only); a
 *   replay with the cookie; the 18+ confirmation; no cookie, a converted cart and a
 *   made-up token (409 `CART_CHANGED`); a bad place; a price that moved; the
 *   per-phone COD limit with signed-in and guest orders counted together; the kill
 *   switch; and, on the database, the CHECKs that let a guest's key scope and
 *   `customer` event without a user in.
 * - T-CHK-016 (new), the guest limits of 06 §9.1: `place_order_guest`, and
 *   `guest_orders` (the cap on placed orders, given back by a refusal or a
 *   replay).
 * - T-SEC-003: a price, a total, `shop_id` or `address_id` from a guest, and the
 *   guest members from a signed-in user, are 422 `unknown_field`.
 *
 * The limiter store commits on its own connection, so each test deletes the keys
 * it made (docs/10 §3.3). A functional test's `now()` is one instant, so the tests
 * that depend on the order of lines set distinct `created_at` values.
 */

const TOTAL = 399700
const SMALL = 139900
const LANDMARK = 'Near the Garden of Dreams'
const UNKNOWN = 'This field is not accepted.'

const place = (
  client: Guest,
  body: unknown,
  options: { key?: string; requestId?: string; token?: string } = {}
) =>
  call(client, 'POST', PLACE, body, {
    'Idempotency-Key': options.key ?? key(),
    ...(options.requestId ? { 'X-Request-Id': options.requestId } : {}),
    ...(options.token ? withCartCookie(client, options.token) : {}),
  })

// How many points a limiter key has taken, or null when it has none.
const consumed = async (name: RateLimitName, ...parts: string[]) => {
  const state = await rateLimiter(name).get(rateLimitKey(name, ...parts))
  return state ? state.consumed : null
}

const orderByNumber = (number: string) => db.from('orders').where('number', number).firstOrFail()

// Ten-digit Nepal mobile numbers of their own, for the guests of a test that place several orders.
const phoneOf = (n: number) => `98100000${String(n).padStart(2, '0')}`
const hashOfPhone = (n: number) => phoneBlindIndex(`+977${phoneOf(n)}`)

// The guest as a body carries them; `overrides` replaces members of it.
const contact = (overrides: Record<string, unknown> = {}) => ({
  name: 'Sita Shrestha',
  phone: PHONE,
  email: 'sita@example.com',
  age_confirmed: true,
  ...overrides,
})

const fieldsOf = (response: { body: { errors: { field: string; code: string }[] } }) =>
  response.body.errors.map((item) => [item.field, item.code]).sort()

// The standard guest: black M twice and white M once of a tee shop, in that cart order.
async function scenario() {
  const t = await tee()
  const client = await visitor()
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  await orderLines([bmLine, wmLine])
  const { token, hash } = tokenOf(client)
  const cart = await cartOfToken(token)
  return { ...t, client, token, hash, bmLine, wmLine, cart }
}
type Scenario = Awaited<ReturnType<typeof scenario>>

// A guest holding white M once of an existing tee shop, on `client` when one is given.
async function smallCart(t: Tee, client?: Guest) {
  const visitorClient = client ?? (await visitor())
  const line = await addLine(visitorClient, t.wm, 1)
  const { token, hash } = tokenOf(visitorClient)
  const cart = await cartOfToken(token)
  return { client: visitorClient, line, token, hash, cart }
}

const network = (client: Guest) => clientNetwork(client.ip)

// A refusal that comes before the key stores no key, whatever it left.
async function assertNoKey(assert: Assert, hash: Buffer) {
  const keys = await db
    .from('idempotency_keys')
    .where({ actor_scope: guestActorScope(hash), operation: 'placeOrder' })
  assert.lengthOf(keys, 0)
}

// After a refusal nothing was stored: no key, the cart and the stock as they were, no reservation.
async function assertUntouched(assert: Assert, s: Scenario) {
  await assertNoKey(assert, s.hash)
  assert.deepEqual(await cartOfToken(s.token), s.cart)
  const stock = await db
    .from('inventory_items')
    .whereIn('variant_id', [s.bm, s.wm])
    .select('variant_id', 'reserved')
  assert.deepEqual(Object.fromEntries(stock.map((row) => [row.variant_id, row.reserved])), {
    [s.bm]: 1,
    [s.wm]: 0,
  })
  const reservations = await db.from('inventory_reservations').whereIn('variant_id', [s.bm, s.wm])
  assert.lengthOf(reservations, 0)
}

test.group('T-CHK-015 the guest placement', (group) => {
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

  test('T-CHK-015 a guest places a COD order: the 201 of 06 §14.4 with no Location and the cart cookie expired, and every row of an order with no account', async ({
    assert,
  }) => {
    const s = await scenario()
    const refreshBefore = await jobsFor(s.made.productId)
    const requestId = `req-${randomUUID()}`
    const idempotencyKey = key()
    const note = 'Please call before delivery'

    const response = await place(
      s.client,
      guestPlaceBody(TOTAL, s.cart.version, { customer_note: note }),
      {
        key: idempotencyKey,
        requestId,
      }
    )
    assert.equal(response.status, 201, response.text)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.isNull(response.headers.get('idempotency-replayed'))
    // `getMyOrder` needs a session, so a guest's 201 points nowhere.
    assert.isNull(response.headers.get('location'))
    // The cart the cookie named is converted: the cookie is expired, once, and the browser dropped it.
    assert.isTrue(clearsCartCookie(response), JSON.stringify(cartCookies(response)))
    assert.isUndefined(s.client.browser.cookie(GUEST_CART_COOKIE))
    assert.sameMembers(Object.keys(response.body), ['data'])
    const data = response.body.data
    assert.match(data.number, /^DN-[0-9A-HJKMNP-TV-Z]{7}$/)

    // The order, as 06 §14.4 shows it and as AC-J05-01 stores it, with no account.
    const order = await orderByNumber(data.number)
    assert.deepEqual(data, {
      number: data.number,
      status: 'placed',
      payment_method: 'cod',
      placed_at: new Date(order.placed_at).toISOString(),
      grand_total: npr(TOTAL),
      shop_orders: [
        {
          number: `${data.number}-1`,
          shop: { slug: s.w.shop.slug, name: s.w.shop.name },
          status: 'awaiting_acceptance',
          total: npr(TOTAL),
          cod_amount_due: npr(TOTAL),
        },
      ],
      payment_id: null,
      next_action: { type: 'show_confirmation', url: `/checkout/complete/${data.number}` },
    })
    assert.deepInclude(order, {
      customer_user_id: null,
      status: 'placed',
      payment_method: 'cod',
      currency: 'NPR',
      items_subtotal_minor: 389700,
      shipping_total_minor: 10000,
      discount_total_minor: 0,
      grand_total_minor: TOTAL,
      shipping_district_code: '306',
      customer_email_snapshot: 'sita@example.com',
      customer_note: note,
      request_id: requestId,
      verification_status: 'pending',
    })
    assert.isTrue(Buffer.from(order.contact_phone_hash).equals(recipientPhoneHash()))

    // The key is scoped by the cart cookie: `guest:` and a hash that is not the cart's own.
    const keyRow = await db
      .from('idempotency_keys')
      .where({ operation: 'placeOrder', key: idempotencyKey })
      .firstOrFail()
    assert.equal(keyRow.actor_scope, guestActorScope(s.hash))
    assert.match(keyRow.actor_scope, /^guest:[0-9a-f]{64}$/)
    assert.notInclude(keyRow.actor_scope, s.hash.toString('hex'))
    assert.equal(order.idempotency_key_id, keyRow.id)
    assert.equal(keyRow.response_status, 201)
    assert.deepEqual(keyRow.response_body, response.body)
    const ttl = await db.rawQuery(
      `SELECT expires_at - created_at = interval '72 hours' AS exact
         FROM idempotency_keys WHERE id = ?`,
      [keyRow.id]
    )
    assert.isTrue(ttl.rows[0].exact)

    // The order is the quote's: one shop order awaiting acceptance, two items, one COD payment.
    const shopOrders = await db.from('shop_orders').where('order_id', order.id)
    assert.lengthOf(shopOrders, 1)
    assert.deepInclude(shopOrders[0], {
      shop_id: s.w.shop.shopId,
      number: `${data.number}-1`,
      status: 'awaiting_acceptance',
      items_subtotal_minor: 389700,
      shipping_fee_minor: 10000,
      total_minor: TOTAL,
      shipping_fee_source: 'zone_rate',
    })
    assert.lengthOf(await db.from('order_items').where('order_id', order.id), 2)
    const payments = await db.from('payments').where('order_id', order.id)
    assert.lengthOf(payments, 1)
    assert.deepInclude(payments[0], {
      method: 'cod',
      status: 'awaiting_collection',
      amount_minor: TOTAL,
    })

    // The stock, the reservations and their movements, which have no actor.
    const stock = await db
      .from('inventory_items')
      .whereIn('variant_id', [s.bm, s.wm])
      .select('variant_id', 'on_hand', 'reserved')
    assert.deepEqual(
      Object.fromEntries(stock.map((row) => [row.variant_id, [row.on_hand, row.reserved]])),
      { [s.bm]: [3, 3], [s.wm]: [15, 1] }
    )
    const reservations = await db.from('inventory_reservations').where('order_id', order.id)
    assert.lengthOf(reservations, 2)
    const movements = await db.from('inventory_movements').whereIn(
      'reference_id',
      reservations.map((reservation) => reservation.id as string)
    )
    assert.lengthOf(movements, 2)
    for (const movement of movements) {
      assert.deepInclude(movement, {
        kind: 'reserve',
        reason_code: 'checkout',
        reference_type: 'inventory_reservation',
        actor_user_id: null,
        request_id: requestId,
      })
    }

    // The two events are by the customer and name no user (04a §11.4).
    const events = await db.from('order_events').where('order_id', order.id).orderBy('type')
    assert.lengthOf(events, 2)
    assert.deepInclude(events[0], {
      type: 'order.placed',
      visibility: 'customer',
      actor_type: 'customer',
      actor_user_id: null,
    })
    assert.deepInclude(events[1], {
      type: 'shop_order.placed',
      visibility: 'shop',
      actor_type: 'customer',
      actor_user_id: null,
    })

    // One audit row: no actor id, the hashed address, and what the guest confirmed (07 §5.3).
    const audits = await db
      .from('audit_logs')
      .where({ action: 'order.place', subject_id: order.id })
    assert.lengthOf(audits, 1)
    assert.deepInclude(audits[0], {
      actor_type: 'customer',
      actor_user_id: null,
      subject_type: 'order',
      shop_id: null,
      request_id: requestId,
    })
    assert.isNotNull(audits[0].ip_hash)
    assert.deepEqual(audits[0].changes, {
      status: 'placed',
      payment_method: 'cod',
      grand_total_minor: TOTAL,
      shop_order_numbers: [`${data.number}-1`],
      guest: true,
      age_confirmed: true,
      legal_document_versions: currentLegalVersions(),
    })

    // The cart is converted; one listing refresh for the product.
    assert.deepEqual(await cartOfToken(s.token), { ...s.cart, status: 'converted' })
    const refreshAfter = await jobsFor(s.made.productId)
    assert.equal(refreshAfter.length, refreshBefore.length + 1)
    // The emails (part 4f-iii): one `order.placed` job and one `shop_order.placed` job for the shop
    // order, with IDs only: the guest's email is read from the order when the email is sent.
    const dispatchJobs = await queued<Record<string, unknown>>('notifications.dispatch')
    const dispatched = dispatchJobs
      .map((job) => job.data)
      .filter((job) => job.order_id === order.id || job.shop_order_id === shopOrders[0].id)
    assert.sameDeepMembers(dispatched, [
      { event: 'order.placed', order_id: order.id, request_id: requestId, causation_id: null },
      {
        event: 'shop_order.placed',
        shop_order_id: shopOrders[0].id,
        request_id: requestId,
        causation_id: null,
      },
    ])

    // What the call took: the cart's admission on the token, the guest's limit and one placed order.
    assert.equal(await consumed('cart_guest', s.hash.toString('hex')), 1)
    assert.equal(await consumed('place_order_guest', network(s.client)), 1)
    assert.equal(await consumed('guest_orders', network(s.client)), 1)
  })

  test("T-CHK-015 the order's address is a snapshot of the request: every encrypted member decrypts with the AAD of the order, the places are named, source_address_id is null, and nothing is in the clear", async ({
    assert,
  }) => {
    const s = await scenario()
    const response = await place(s.client, guestPlaceBody(TOTAL, s.cart.version))
    assert.equal(response.status, 201, response.text)
    const order = await orderByNumber(response.body.data.number)
    const snapshot = order.shipping_address

    assert.equal(snapshot.schema, 1)
    assert.isNull(snapshot.source_address_id)
    const sealed = (member: string) =>
      decryptField(snapshot[member], `orders.shipping_address.${member}`)
    assert.equal(sealed('recipient_name_enc'), 'Sita Shrestha')
    assert.equal(sealed('recipient_phone_enc'), PHONE_E164)
    assert.equal(sealed('area_tole_enc'), 'Thamel')
    assert.equal(sealed('street_landmark_enc'), LANDMARK)
    // Sealed for the order only: the AAD of a saved address does not open it.
    assert.throws(() =>
      decryptField(snapshot.recipient_name_enc, 'user_addresses.recipient_name_enc')
    )
    const printed = JSON.stringify(snapshot)
    for (const plain of ['Sita Shrestha', PHONE, 'Thamel', LANDMARK]) {
      assert.notInclude(printed, plain)
    }

    const province = await db.from('provinces').where('code', '3').firstOrFail()
    const district = await db.from('districts').where('code', '306').firstOrFail()
    const localLevel = await db.from('local_levels').where('code', '30608').firstOrFail()
    assert.deepInclude(snapshot, {
      recipient_phone_last4: '4567',
      province_code: '3',
      province_name_en: province.name_en,
      province_name_ne: province.name_ne,
      district_code: '306',
      district_name_en: district.name_en,
      district_name_ne: district.name_ne,
      local_level_code: '30608',
      local_level_name_en: localLevel.name_en,
      ward_no: 5,
      // The generated column's expression: the local level's code and the ward as two digits.
      postal_code: '3060805',
    })
    assert.equal(order.shipping_district_code, snapshot.district_code)
  })

  test('T-CHK-015 the email is optional: left out, blank or null it is no email, a typed one is trimmed and lower-cased, and a landmark left out stays JSON null', async ({
    assert,
  }) => {
    const t = await tee()
    const cases: [Record<string, unknown>, string | null][] = [
      [{ email: undefined }, null],
      [{ email: '   ' }, null],
      [{ email: null }, null],
      [{ email: ' SITA@Example.COM ' }, 'sita@example.com'],
    ]
    for (const [n, [member, email]] of cases.entries()) {
      const g = await smallCart(t)
      const address = { ...KATHMANDU, ward_no: 5, area_tole: 'Thamel' }
      const response = await place(
        g.client,
        guestPlaceBody(SMALL, g.cart.version, {
          guest: contact({ ...member, phone: phoneOf(n) }),
          address,
        })
      )
      assert.equal(response.status, 201, response.text)
      const order = await orderByNumber(response.body.data.number)
      assert.strictEqual(order.customer_email_snapshot, email, JSON.stringify(member))
      assert.isTrue(Buffer.from(order.contact_phone_hash).equals(hashOfPhone(n)))
      assert.property(order.shipping_address, 'street_landmark_enc')
      assert.isNull(order.shipping_address.street_landmark_enc)
    }
  })

  test('T-CHK-015 the same key and body with the same cookie answer the same 201 with Idempotency-Replayed, though the cart is converted, and place no second order and take no cap point; another body under the key is 422', async ({
    assert,
  }) => {
    const s = await scenario()
    const idempotencyKey = key()
    const body = guestPlaceBody(TOTAL, s.cart.version, {
      guest: contact({ email: undefined }),
      address: { ...KATHMANDU, ward_no: 5, area_tole: 'Thamel' },
    })
    const first = await place(s.client, body, { key: idempotencyKey })
    assert.equal(first.status, 201, first.text)
    assert.isUndefined(s.client.browser.cookie(GUEST_CART_COOKIE))

    // The browser dropped the cookie with the 201; a retry whose response was lost still sends it.
    // An omitted email and landmark are the same request as a blank and a null one (06 §7.2).
    const same = guestPlaceBody(TOTAL, s.cart.version, {
      guest: contact({ email: '' }),
      address: { ...KATHMANDU, ward_no: 5, area_tole: 'Thamel', street_landmark: null },
    })
    const replay = await place(s.client, same, { key: idempotencyKey, token: s.token })
    assert.equal(replay.status, 201, replay.text)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    assert.isNull(replay.headers.get('location'))
    assert.deepEqual(replay.body, first.body)
    assert.isTrue(clearsCartCookie(replay))

    const orders = await db
      .from('orders')
      .where('contact_phone_hash', recipientPhoneHash())
      .whereNull('customer_user_id')
    assert.lengthOf(orders, 1)
    // The replay took the guest's limit but took no cap point: one placed order, two calls.
    assert.equal(await consumed('place_order_guest', network(s.client)), 2)
    assert.equal(await consumed('guest_orders', network(s.client)), 1)

    const other = await place(
      s.client,
      guestPlaceBody(TOTAL, s.cart.version, { customer_note: 'another body' }),
      { key: idempotencyKey, token: s.token }
    )
    assert.equal(other.status, 422, other.text)
    assert.equal(other.body.code, 'IDEMPOTENCY_KEY_REUSED')
    assert.equal(await consumed('guest_orders', network(s.client)), 1)
  })

  test('T-CHK-015 a replay keeps the cart cookie when the guest has started a new cart with it since the lost answer', async ({
    assert,
  }) => {
    const s = await scenario()
    const idempotencyKey = key()
    const body = guestPlaceBody(TOTAL, s.cart.version)
    const first = await place(s.client, body, { key: idempotencyKey })
    assert.equal(first.status, 201, first.text)

    // The 201 was lost, so the browser still holds the old token, and it adds an item: a new cart
    // under that token.
    const added = await call(
      s.client,
      'POST',
      '/api/v1/cart/items',
      { variant_id: s.wm, quantity: 1 },
      withCartCookie(s.client, s.token)
    )
    assert.equal(added.status, 200, added.text)
    const activeCart = () =>
      db.from('carts').where({ guest_token_hash: s.hash, status: 'active' }).select('id')
    const fresh = await activeCart()
    assert.lengthOf(fresh, 1)
    assert.notEqual(fresh[0].id, s.cart.id)

    const replay = await place(s.client, body, { key: idempotencyKey, token: s.token })
    assert.equal(replay.status, 201, replay.text)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    assert.deepEqual(replay.body, first.body)
    // The new cart keeps its cookie and stays active.
    assert.lengthOf(
      cartCookies(replay).filter((cookie) => /Expires=Thu, 01 Jan 1970/i.test(cookie)),
      0
    )
    assert.deepEqual(await activeCart(), fresh)
  })

  test('T-CHK-015 guest.age_confirmed must be the JSON true: false is 422 accepted, a missing one required, and a string or number a refusal on the member; nothing is stored', async ({
    assert,
  }) => {
    const s = await scenario()
    const refusal = async (guestMember: Record<string, unknown>) => {
      const response = await place(
        s.client,
        guestPlaceBody(TOTAL, s.cart.version, { guest: guestMember })
      )
      assert.equal(response.status, 422, response.text)
      assert.equal(response.body.code, 'VALIDATION_FAILED')
      return fieldsOf(response)
    }
    assert.deepEqual(await refusal(contact({ age_confirmed: false })), [
      ['guest.age_confirmed', 'accepted'],
    ])
    assert.deepEqual(await refusal(contact({ age_confirmed: undefined })), [
      ['guest.age_confirmed', 'required'],
    ])
    for (const unticked of ['yes', 'on', 1, null]) {
      const fields = await refusal(contact({ age_confirmed: unticked }))
      assert.deepEqual(
        fields.map(([field]) => field),
        ['guest.age_confirmed'],
        String(unticked)
      )
    }
    await assertUntouched(assert, s)
    assert.isNull(await consumed('guest_orders', network(s.client)))
  })

  test('T-CHK-015 a guest with no cart cookie is 409 CART_CHANGED after the key and the members and takes no cart point; a made-up token takes cart_guest_ip, is 409 too and keeps the cookie', async ({
    assert,
  }) => {
    const client = await visitor()
    const net = network(client)
    const body = guestPlaceBody(SMALL, 2)

    // The key's 400 comes before the 409, as it does for every caller.
    const noKey = await call(client, 'POST', PLACE, body)
    assert.equal(noKey.status, 400, noKey.text)
    assert.equal(noKey.body.code, 'IDEMPOTENCY_KEY_REQUIRED')
    // So do the members and the validator: 422 first.
    const bad = await place(client, { ...body, guest: contact({ age_confirmed: false }) })
    assert.equal(bad.status, 422, bad.text)

    const none = await place(client, body)
    assert.equal(none.status, 409, none.text)
    assert.equal(none.body.code, 'CART_CHANGED')
    assert.lengthOf(cartCookies(none), 0)
    assert.isNull(await consumed('cart_guest_ip', net))
    assert.isNull(await consumed('guest_orders', net))

    const madeUp = newGuestToken()
    const stale = await place(client, body, { token: madeUp })
    assert.equal(stale.status, 409, stale.text)
    assert.equal(stale.body.code, 'CART_CHANGED')
    // A refusal keeps the cookie: a guest's key is scoped by it (the next cart read drops a made-up one).
    assert.lengthOf(cartCookies(stale), 0)
    assert.equal(await consumed('cart_guest_ip', net), 1)
    // The cap's point was taken for the call and given back.
    assert.equal((await consumed('guest_orders', net)) ?? 0, 0)
    assert.lengthOf(await db.from('idempotency_keys').where('operation', 'placeOrder'), 0)
  })

  test('T-CHK-015 a cookie whose cart is already converted is 409 CART_CHANGED for a second submission under another key, which places no second order and keeps the cookie, so the first key still answers its 201', async ({
    assert,
  }) => {
    const s = await scenario()
    const firstKey = key()
    const first = await place(s.client, guestPlaceBody(TOTAL, s.cart.version), { key: firstKey })
    assert.equal(first.status, 201, first.text)

    const again = await place(s.client, guestPlaceBody(TOTAL, s.cart.version), { token: s.token })
    assert.equal(again.status, 409, again.text)
    assert.equal(again.body.code, 'CART_CHANGED')
    assert.lengthOf(cartCookies(again), 0)
    // The browser kept the cookie through the refusal, so the retry of the lost answer still works.
    const recovered = await place(s.client, guestPlaceBody(TOTAL, s.cart.version), {
      key: firstKey,
      token: s.token,
    })
    assert.equal(recovered.status, 201, recovered.text)
    assert.equal(recovered.headers.get('idempotency-replayed'), 'true')
    assert.deepEqual(recovered.body, first.body)
    assert.isTrue(clearsCartCookie(recovered))
    const orders = await db
      .from('orders')
      .where('contact_phone_hash', recipientPhoneHash())
      .whereNull('customer_user_id')
    assert.lengthOf(orders, 1)
    assert.equal(await consumed('guest_orders', network(s.client)), 1)
  })

  test('T-CHK-015 a stale cart_version is 409 CART_CHANGED with the cart untouched', async ({
    assert,
  }) => {
    const s = await scenario()
    const response = await place(s.client, guestPlaceBody(TOTAL, s.cart.version - 1))
    assert.equal(response.status, 409, response.text)
    assert.equal(response.body.code, 'CART_CHANGED')
    await assertUntouched(assert, s)
  })

  test('T-CHK-015 a place that is not one active chain, or a ward the local level lacks, is 422 on address.*, before the key, and nothing is stored', async ({
    assert,
  }) => {
    const s = await scenario()
    const refusal = async (address: Record<string, unknown>) => {
      const response = await place(s.client, guestPlaceBody(TOTAL, s.cart.version, { address }))
      assert.equal(response.status, 422, response.text)
      return fieldsOf(response)
    }
    const base = { ...KATHMANDU, ward_no: 5, area_tole: 'Thamel' }
    assert.deepEqual(await refusal({ ...base, local_level_code: '40504' }), [
      ['address.local_level_code', 'location_mismatch'],
    ])
    assert.deepEqual(await refusal({ ...base, district_code: '308' }), [
      ['address.local_level_code', 'location_mismatch'],
    ])
    // Kathmandu Metropolitan City has 32 wards.
    assert.deepEqual(await refusal({ ...base, ward_no: 33 }), [
      ['address.ward_no', 'ward_out_of_range'],
    ])
    await assertUntouched(assert, s)
    assert.equal((await consumed('guest_orders', network(s.client))) ?? 0, 0)
  })

  test('T-CHK-015 a price that changed since the quote is 409 PRICE_CHANGED with the guest quote, nothing is stored, the cookie stays, and a resend with the new total places the order', async ({
    assert,
  }) => {
    const s = await scenario()
    await db.from('product_variants').where('id', s.bm).update({ price_minor: 139900 })
    const newTotal = 2 * 139900 + 129900 + 10000
    const response = await place(s.client, guestPlaceBody(TOTAL, s.cart.version))
    assert.equal(response.status, 409, response.text)
    assert.equal(response.body.code, 'PRICE_CHANGED')
    assert.sameMembers(Object.keys(response.body.quote), [
      'cart_version',
      'payment_methods',
      'shops',
      'grand_total',
      'problems',
    ])
    assert.deepEqual(response.body.quote.grand_total, npr(newTotal))
    assert.equal(response.body.quote.cart_version, s.cart.version)
    assert.equal(response.body.quote.shops[0].shop.slug, s.w.shop.slug)
    assert.lengthOf(cartCookies(response), 0)
    assert.equal(s.client.browser.cookie(GUEST_CART_COOKIE), s.token)
    await assertUntouched(assert, s)
    assert.equal((await consumed('guest_orders', network(s.client))) ?? 0, 0)

    const resent = await place(s.client, guestPlaceBody(newTotal, s.cart.version))
    assert.equal(resent.status, 201, resent.text)
    assert.deepEqual(resent.body.data.grand_total, npr(newTotal))
  })

  test('T-CHK-015 three open COD orders on the guest phone, signed-in and guest orders together, are 422 COD_LIMIT_EXCEEDED, and another phone is not counted', async ({
    assert,
  }) => {
    const s = await scenario()
    const hash = recipientPhoneHash()
    // An open COD order of the phone with a shop order awaiting acceptance, which the phone's count needs.
    const openOrder = async (signedIn: boolean) => {
      const order = signedIn
        ? await insertOrder({ contact_phone_hash: hash })
        : await insertGuestOrder({ contact_phone_hash: hash })
      await db
        .table('shop_orders')
        .insert(shopOrderValues(order.id, s.w.shop.shopId, `${order.number}-1`))
    }
    await openOrder(true)
    await openOrder(false)
    await openOrder(false)

    const refusedOrder = await place(s.client, guestPlaceBody(TOTAL, s.cart.version))
    assert.equal(refusedOrder.status, 422, refusedOrder.text)
    assert.equal(refusedOrder.body.code, 'COD_LIMIT_EXCEEDED')
    assert.equal(refusedOrder.body.detail, OPEN_ORDERS_MESSAGE)
    await assertUntouched(assert, s)
    assert.equal((await consumed('guest_orders', network(s.client))) ?? 0, 0)

    const elsewhere = await place(
      s.client,
      guestPlaceBody(TOTAL, s.cart.version, { guest: contact({ phone: '9861234567' }) })
    )
    assert.equal(elsewhere.status, 201, elsewhere.text)
    const order = await orderByNumber(elsewhere.body.data.number)
    assert.isFalse(Buffer.from(order.contact_phone_hash).equals(hash))
  })

  test('T-CHK-015 with the kill switch on, a guest placeOrder is 503 with the banner as detail, no point taken and the cart unchanged [AC-J05-14]', async ({
    assert,
  }) => {
    const s = await scenario()
    await setSetting('checkout_enabled', false)
    await setSetting('maintenance_banner', 'We are back at 6 pm.')
    resetCheckoutStatusCache()
    const response = await place(s.client, guestPlaceBody(TOTAL, s.cart.version))
    assert.equal(response.status, 503, response.text)
    assert.equal(response.body.code, 'PROVIDER_UNAVAILABLE')
    assert.equal(response.body.detail, 'We are back at 6 pm.')
    assert.isNull(response.headers.get('retry-after'))
    assert.isNull(await consumed('place_order_guest', network(s.client)))
    assert.isNull(await consumed('cart_guest', s.hash.toString('hex')))
    assert.isNull(await consumed('guest_orders', network(s.client)))
    await assertUntouched(assert, s)

    // Switched on again, the same cart places.
    await setSetting('checkout_enabled', true)
    resetCheckoutStatusCache()
    const placed = await place(s.client, guestPlaceBody(TOTAL, s.cart.version))
    assert.equal(placed.status, 201, placed.text)
  })
})

test.group('T-CHK-016 the limits of a guest placeOrder', (group) => {
  group.setup(async () => {
    await useJobBoss()
    // A limiter first built inside a test would keep that test's transaction (tests/bootstrap.ts):
    // build the ones the cap tests use, whose `requests` is the setting's, here.
    rateLimiter('guest_orders', { requests: 2 })
    rateLimiter('guest_orders', { requests: 3 })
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

  test('T-CHK-016 place_order_guest is 10 a minute per client network, charged on every guest call before the members, so the 11th is 429 whatever it sends; another network is not affected [06 §9.1]', async ({
    assert,
  }) => {
    const client = await visitor()
    const body = guestPlaceBody(SMALL, 2)
    for (let n = 0; n < 10; n++) {
      // No cookie: 409 after the members and the key, so the call is cheap and takes only this point.
      const response = await place(client, body)
      assert.equal(response.status, 409, response.text)
    }
    assert.equal(await consumed('place_order_guest', network(client)), 10)

    const eleventh = await place(client, {})
    assert.equal(eleventh.status, 429, eleventh.text)
    assert.equal(eleventh.body.code, 'RATE_LIMITED')
    assert.isNotNull(eleventh.headers.get('retry-after'))

    const other = await visitor()
    const free = await place(other, body)
    assert.equal(free.status, 409, free.text)
    assert.equal(await consumed('place_order_guest', network(other)), 1)
  })

  test('T-CHK-016 guest_orders caps the orders one network places in an hour at the setting: the next placement is 429 with its cart untouched; a refused placement gives its point back and a replay takes none, even at a spent cap; another network is not affected; a raised setting applies at once [A-60]', async ({
    assert,
  }) => {
    await setSetting('guest_orders_per_network_hour', 2)
    const t = await tee()
    const ip = randomIPv4()
    const net = clientNetwork(ip)
    const a = await smallCart(t, await visitor(ip))
    const b = await smallCart(t, await visitor(ip))
    const c = await smallCart(t, await visitor(ip))
    const order = (g: { cart: { version: number } }, n: number, total = SMALL) =>
      guestPlaceBody(total, g.cart.version, { guest: contact({ phone: phoneOf(n) }) })

    const keyA = key()
    const first = await place(a.client, order(a, 1), { key: keyA })
    assert.equal(first.status, 201, first.text)
    assert.equal(await consumed('guest_orders', net), 1)

    // A replay takes no point: the same key and body answer the stored 201 and keep one placed order.
    const replayed = await place(a.client, order(a, 1), { key: keyA, token: a.token })
    assert.equal(replayed.status, 201, replayed.text)
    assert.equal(replayed.headers.get('idempotency-replayed'), 'true')
    assert.equal(await consumed('guest_orders', net), 1)

    // So does a refusal: a stale total is PRICE_CHANGED, and the next call has room.
    const stale = await place(b.client, order(b, 2, SMALL + 1))
    assert.equal(stale.status, 409, stale.text)
    assert.equal(stale.body.code, 'PRICE_CHANGED')
    assert.equal(await consumed('guest_orders', net), 1)
    const second = await place(b.client, order(b, 2))
    assert.equal(second.status, 201, second.text)
    assert.equal(await consumed('guest_orders', net), 2)

    // The cap is spent: the third guest of the network is refused, the cart is theirs still, and the
    // refused attempt keeps no point, so the key counts the two placed orders.
    const third = await place(c.client, order(c, 3))
    assert.equal(third.status, 429, third.text)
    assert.equal(third.body.code, 'RATE_LIMITED')
    assert.isNotNull(third.headers.get('retry-after'))
    assert.deepEqual(await cartOfToken(c.token), c.cart)
    await assertNoKey(assert, c.hash)
    assert.equal(await consumed('guest_orders', net), 2)

    // A replay of an order placed when the cap is spent still answers its stored 201 and takes no
    // point: its key holds an answer (06 §9.1).
    const late = await place(a.client, order(a, 1), { key: keyA, token: a.token })
    assert.equal(late.status, 201, late.text)
    assert.equal(late.headers.get('idempotency-replayed'), 'true')
    assert.equal(await consumed('guest_orders', net), 2)

    // Another network has its own count.
    const d = await smallCart(t)
    const elsewhere = await place(d.client, order(d, 4))
    assert.equal(elsewhere.status, 201, elsewhere.text)
    assert.equal(await consumed('guest_orders', network(d.client)), 1)
    assert.equal(await consumed('guest_orders', net), 2)

    // The setting is read on each call: raised to 3, the third guest of the network places.
    await setSetting('guest_orders_per_network_hour', 3)
    const placed = await place(c.client, order(c, 3))
    assert.equal(placed.status, 201, placed.text)
    assert.equal(await consumed('guest_orders', net), 3)
    const orders = await db
      .from('orders')
      .whereNull('customer_user_id')
      .whereIn(
        'contact_phone_hash',
        [1, 2, 3, 4].map((n) => hashOfPhone(n))
      )
    assert.lengthOf(orders, 4)
  })
})

test.group('T-SEC-003 a guest placeOrder takes its own members only', (group) => {
  group.each.setup(() => {
    resetCheckoutStatusCache()
    return () => resetCheckoutStatusCache()
  })
  group.each.teardown(forgetMade)

  test('T-SEC-003 a price, total, shop_id or commission rate, address_id, and an unknown member of guest or address are 422 unknown_field, and nothing is read', async ({
    assert,
  }) => {
    const client = await visitor()
    const refusal = async (body: Record<string, unknown>) => {
      const response = await place(client, body)
      assert.equal(response.status, 422, response.text)
      assert.equal(response.body.code, 'VALIDATION_FAILED')
      return response.body.errors.map((item: { field: string; code: string; message: string }) => [
        item.field,
        item.code,
        item.message,
      ])
    }
    const body = guestPlaceBody(SMALL, 2)
    for (const [member, value] of [
      ['shop_id', randomUUID()],
      ['unit_price_minor', 1],
      ['grand_total_minor', 1],
      ['commission_rate_bp', 0],
      ['address_id', randomUUID()],
    ] as const) {
      assert.deepEqual(await refusal({ ...body, [member]: value }), [
        [member, 'unknown_field', UNKNOWN],
      ])
    }
    assert.deepEqual(await refusal({ ...body, guest: contact({ shop_id: randomUUID() }) }), [
      ['guest.shop_id', 'unknown_field', UNKNOWN],
    ])
    assert.deepEqual(
      await refusal({
        ...body,
        address: { ...KATHMANDU, ward_no: 5, area_tole: 'Thamel', unit_price_minor: 1 },
      }),
      [['address.unit_price_minor', 'unknown_field', UNKNOWN]]
    )
    // A query parameter is 400, whatever the body.
    const query = await call(client, 'POST', `${PLACE}?shop_id=${randomUUID()}`, body, {
      'Idempotency-Key': key(),
    })
    assert.equal(query.status, 400, query.text)
    assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')
    assert.lengthOf(await db.from('idempotency_keys').where('operation', 'placeOrder'), 0)
  })

  test('T-SEC-003 a signed-in user sending guest and address is 422 unknown_field, so the guest path cannot get round the verified email check', async ({
    assert,
  }) => {
    const { client } = await customer({ state: 'pending_verification' })
    const addressId = await savedAddress(client)
    const body = {
      ...guestPlaceBody(SMALL, 2),
      address_id: addressId,
    }
    const response = await place(client, body)
    assert.equal(response.status, 422, response.text)
    assert.equal(response.body.code, 'VALIDATION_FAILED')
    assert.deepEqual(fieldsOf(response), [
      ['address', 'unknown_field'],
      ['guest', 'unknown_field'],
    ])
    assert.lengthOf(await db.from('idempotency_keys').where('operation', 'placeOrder'), 0)
  })
})

test.group('T-CHK-015 the CHECKs that let a guest in', () => {
  const insertKey = (actorScope: string) => (trx: TransactionClientContract) =>
    trx.table('idempotency_keys').insert({
      actor_scope: actorScope,
      operation: 'placeOrder',
      key: key(),
      fingerprint: Buffer.alloc(32),
      response_status: 201,
      response_body: JSON.stringify({}),
      expires_at: db.raw(`now() + interval '1 hour'`),
    })

  test('T-CHK-015 idempotency_keys accepts guest: and 64 lowercase hex characters, and still a user ID, a provider and system', async ({
    assert,
  }) => {
    for (const scope of [
      `guest:${'0123456789abcdef'.repeat(4)}`,
      randomUUID(),
      'provider:esewa',
      'system',
    ]) {
      await accepted(assert, insertKey(scope), scope)
    }
  })

  test('T-CHK-015 idempotency_keys refuses a guest scope of 63 or 65 characters, uppercase hex, no hex, another prefix and a suffix', async ({
    assert,
  }) => {
    const hex = '0123456789abcdef'.repeat(4)
    for (const scope of [
      `guest:${hex.slice(1)}`,
      `guest:${hex}0`,
      `guest:${hex.toUpperCase()}`,
      'guest:',
      `guests:${hex}`,
      `guest:${hex}x`,
      `x guest:${hex}`,
    ]) {
      await refused(
        assert,
        insertKey(scope),
        { code: '23514', constraint: 'idempotency_keys_actor_scope_check' },
        scope
      )
    }
  })

  test('T-CHK-015 order_events accepts a customer event with no user, which is a guest’s, and each actor with the user it needs', async ({
    assert,
  }) => {
    const order = await insertOrder()
    const event =
      (actorType: string, actorUserId: string | null) => (trx: TransactionClientContract) =>
        trx.table('order_events').insert({
          order_id: order.id,
          type: 'order.placed',
          visibility: 'customer',
          actor_type: actorType,
          actor_user_id: actorUserId,
        })
    await accepted(assert, event('customer', null), 'a customer without a user')
    await accepted(assert, event('customer', order.customerUserId), 'a customer with a user')
    await accepted(assert, event('shop_member', order.customerUserId), 'a shop member with a user')
    await accepted(assert, event('platform_staff', order.customerUserId), 'staff with a user')
    await accepted(assert, event('system', null), 'the system without a user')
    await accepted(assert, event('provider', null), 'a provider without a user')
  })

  test('T-CHK-015 order_events refuses a shop member or staff event with no user, and a system or provider event with one', async ({
    assert,
  }) => {
    const order = await insertOrder()
    const event =
      (actorType: string, actorUserId: string | null) => (trx: TransactionClientContract) =>
        trx.table('order_events').insert({
          order_id: order.id,
          type: 'order.placed',
          visibility: 'customer',
          actor_type: actorType,
          actor_user_id: actorUserId,
        })
    const check = { code: '23514', constraint: 'order_events_actor_check' }
    await refused(assert, event('shop_member', null), check, 'a shop member without a user')
    await refused(assert, event('platform_staff', null), check, 'staff without a user')
    await refused(assert, event('system', order.customerUserId), check, 'the system with a user')
    await refused(assert, event('provider', order.customerUserId), check, 'a provider with a user')
  })
})

// A pin in Thamel, as the browser's "Use my current location" sends it.
const PIN = { latitude: 27.715412, longitude: 85.312178, accuracy_m: 14 }

test.group("T-CHK-020 the delivery pin of a guest's order", (group) => {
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

  const pinnedAddress = (location: unknown) => ({
    ...KATHMANDU,
    ward_no: 5,
    area_tole: 'Thamel',
    street_landmark: LANDMARK,
    location,
  })

  test("T-CHK-020 the order's snapshot keeps the pin encrypted under the order's own context", async ({
    assert,
  }) => {
    const s = await scenario()
    const response = await place(
      s.client,
      guestPlaceBody(TOTAL, s.cart.version, { address: pinnedAddress(PIN) })
    )
    assert.equal(response.status, 201, response.text)
    const order = await orderByNumber(response.body.data.number)
    const sealed = order.shipping_address.location_pin_enc
    assert.deepEqual(
      JSON.parse(decryptField(sealed, 'orders.shipping_address.location_pin_enc')),
      PIN
    )
    assert.notInclude(JSON.stringify(order.shipping_address), '27.71')
  })

  test('T-CHK-020 an order without a pin has none, and a pin with an unknown member or outside Nepal is 422 with nothing placed', async ({
    assert,
  }) => {
    const s = await scenario()
    const refusals: [unknown, string][] = [
      [{ ...PIN, altitude: 1400 }, 'address.location.altitude'],
      [{ ...PIN, latitude: 19.07 }, 'address.location.latitude'],
    ]
    for (const [location, field] of refusals) {
      const response = await place(
        s.client,
        guestPlaceBody(TOTAL, s.cart.version, { address: pinnedAddress(location) })
      )
      assert.equal(response.status, 422, response.text)
      assert.include(
        fieldsOf(response).map(([name]) => name),
        field
      )
    }
    await assertUntouched(assert, s)

    const response = await place(s.client, guestPlaceBody(TOTAL, s.cart.version))
    assert.equal(response.status, 201, response.text)
    const order = await orderByNumber(response.body.data.number)
    assert.isNull(order.shipping_address.location_pin_enc)
  })

  test('T-CHK-020 a retry that leaves out a null pin is the same order, not a reused key', async ({
    assert,
  }) => {
    const s = await scenario()
    const again = key()
    const first = await place(
      s.client,
      guestPlaceBody(TOTAL, s.cart.version, { address: pinnedAddress(null) }),
      { key: again }
    )
    assert.equal(first.status, 201, first.text)
    const unpinned: Record<string, unknown> = { ...pinnedAddress(null) }
    delete unpinned.location
    const retry = await place(
      s.client,
      guestPlaceBody(TOTAL, s.cart.version, { address: unpinned }),
      { key: again, token: s.token }
    )
    assert.equal(retry.status, 201, retry.text)
    assert.equal(retry.body.data.number, first.body.data.number)
  })
})
