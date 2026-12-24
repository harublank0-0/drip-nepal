import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { OPEN_ORDERS_MESSAGE } from '#modules/checkout/domain/quote'
import { reserveStock } from '#modules/inventory/actions/reserve_for_order'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { decryptField } from '#modules/platform/crypto/field_decrypter'
import { rateLimitKey, rateLimiter, type RateLimitName } from '#modules/platform/rate_limits'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { withTx } from '#modules/platform/tx'
import { formatNPR } from '#shared/format/money'
import { jobsFor, world, type World } from '#tests/support/catalog'
import {
  ADDRESSES,
  LALITPUR,
  PHONE_E164,
  PLACE,
  POKHARA,
  QUOTE,
  addLine,
  call,
  cartOfUser,
  customer,
  forgetMade,
  giveAccountPhone,
  npr,
  orderLines,
  placeBody,
  recipientPhoneHash,
  savedAddress,
  setSetting,
  tee,
  visitor,
} from '#tests/support/checkout'
import {
  fakeCourier,
  insertEncryptedPickupAddress,
  insertNcmAccount,
  type FakeCourier,
} from '#tests/support/courier'
import { key } from '#tests/support/courier_http'
import { forgetKeys } from '#tests/support/identity'
import { queued, useJobBoss } from '#tests/support/jobs'
import { insertGuestOrder, insertOrder, next, shopOrderValues } from '#tests/support/schema_rows'
import { setShopStatus } from '#tests/support/shops'
import { act, publishedPlain } from '#tests/support/storefront_products'

/*
 * `placeOrder` for a signed-in customer over HTTP (docs/05 §4; 06 §13.4, §14.4;
 * 01 FR-CHK-003 to FR-CHK-005, FR-CHK-007; 02 AC-J05-01 to AC-J05-07, AC-J05-14,
 * AC-J05-16; 00 A-60; R1-S part 4f-i). Products are made through the real draft,
 * variants, gallery and publish operations (`tee`: black M with 2 to sell at
 * 129900, black L with none, white M with 15 at 129900); customers are signed in
 * with the test sign-in route, hold a mobile number, and save their addresses
 * through `createAddress`. The standard cart is black M twice and white M once at
 * the valley's zone rate (10000): 389700 of items, 399700 to pay, cart version 3.
 * The races of the same operation are in tests/concurrency/checkout/place_order.spec.ts.
 *
 * - T-CHK-014 (new), the signed-in placement: the 201 body of 06 §14.4 and
 *   `Location`; the rows of AC-J05-01 (one `placed` order, a `awaiting_acceptance`
 *   shop order with `acceptance_due_at` exactly `placed_at` plus 48 h, its items
 *   with their snapshots and commission, a COD payment and allocation, `committed`
 *   reservations and `reserve` movements, the stock, the `converted` cart, two
 *   events, one audit row, one `catalog.refresh_listing` job a product, and the
 *   email jobs of part 4f-iii: one `notifications.dispatch` for `order.placed` and
 *   one for `shop_order.placed` per shop order, with IDs only); the snapshot of the
 *   address (every encrypted member decrypts with the AAD of the order, and the
 *   phone's blind index); the fee, its source and estimate from the courier's rate
 *   and from the zone's; the commission rate of the shop and of the platform, and
 *   the SLA setting; the note and the validation of the body; no phone on the
 *   account is 422 on `phone`.
 * - T-CHK-001, T-ORD-102: the placed amounts are the quote's, shop by shop; the
 *   order is the sum of its shop orders, and each is its items plus its fee.
 * - T-CHK-002: a price raised or lowered after the quote is 409 `PRICE_CHANGED` with
 *   the fresh quote; nothing is stored and a resend with the new total succeeds.
 * - T-CHK-003: a stale `cart_version`, a cart already converted and an empty one
 *   are 409 `CART_CHANGED`; an unpublished product, an archived variant and a
 *   suspended shop are `CART_CHANGED` with an item each.
 * - T-CHK-005: the idempotency key (a replay, a different body, no key).
 * - T-CHK-006: a district the shop does not cover is 422 `DELIVERY_NOT_AVAILABLE`.
 * - T-CHK-007: the COD cap and the open-order limits of the account and of the phone.
 * - T-SEC-003, T-SEC-006, T-CHK-014: unknown members, another user's or an archived
 *   address, an unverified account. Also a request with no user taking the guest path
 *   (the guest's placement is tests/functional/checkout/guest_place_order.spec.ts),
 *   the limit of AC-J05-16 and the kill switch of AC-J05-14.
 *
 * The limiter store commits on its own connection, so each test deletes the keys
 * it made (docs/10 §3.3). A functional test's `now()` is one instant, so the tests
 * that depend on the order of lines set distinct `created_at` values.
 */

const TOTAL = 399700
const TITLE = 'Organic cotton crew tee'

type Client = Awaited<ReturnType<typeof customer>>['client']

const place = (client: Client, body: unknown, options: { key?: string; requestId?: string } = {}) =>
  call(client, 'POST', PLACE, body, {
    'Idempotency-Key': options.key ?? key(),
    ...(options.requestId ? { 'X-Request-Id': options.requestId } : {}),
  })

const quoteOf = (client: Client, addressId: string) =>
  call(client, 'POST', QUOTE, { address_id: addressId, payment_method: 'cod' })

// How many points a limiter key has taken, or null when it has none.
const consumed = async (name: RateLimitName, ...parts: string[]) => {
  const state = await rateLimiter(name).get(rateLimitKey(name, ...parts))
  return state ? state.consumed : null
}

// The standard customer: black M twice and white M once of the tee shop, one saved address in Kathmandu.
async function scenario(options: { phone?: boolean } = {}) {
  const t = await tee()
  const { user, client } = await customer({ phone: options.phone })
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  await orderLines([bmLine, wmLine])
  const addressId = await savedAddress(client)
  const cart = await cartOfUser(user.id)
  return { ...t, user, client, bmLine, wmLine, addressId, cart }
}
type Scenario = Awaited<ReturnType<typeof scenario>>

// The tee shop's two lines and a line of a second shop (a plain watch at 350000), in that cart order.
async function twoShops() {
  const first = await tee()
  const second = await world()
  const plain = await publishedPlain(second, { priceMinor: 350000, onHand: 5 })
  const { user, client } = await customer()
  const bmLine = await addLine(client, first.bm, 2)
  const wmLine = await addLine(client, first.wm, 1)
  const plLine = await addLine(client, plain.variants.get('PL')!, 1)
  await orderLines([bmLine, wmLine, plLine])
  const addressId = await savedAddress(client)
  const cart = await cartOfUser(user.id)
  return { first, second, plain, user, client, bmLine, wmLine, plLine, addressId, cart }
}

const orderByNumber = (number: string) => db.from('orders').where('number', number).firstOrFail()

// After a refusal nothing was stored: no order, no key, the cart and the stock as they were.
async function assertUntouched(assert: Assert, s: Scenario) {
  const orders = await db.from('orders').where('customer_user_id', s.user.id)
  assert.lengthOf(orders, 0)
  const keys = await db
    .from('idempotency_keys')
    .where({ actor_scope: s.user.id, operation: 'placeOrder' })
  assert.lengthOf(keys, 0)
  assert.deepEqual(await cartOfUser(s.user.id), s.cart)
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

const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([name]) => name !== 'request_id'))

test.group('T-CHK-014 the signed-in placement', (group) => {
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

  test('T-CHK-014 a signed-in customer places a COD order: the 201 of 06 §14.4 and every row of AC-J05-01', async ({
    assert,
  }) => {
    const s = await scenario()
    // The owner's shop is bootstrapped at 0% (A-62); no rate of its own makes it the platform's 10%.
    await db.from('shops').where('id', s.w.shop.shopId).update({ commission_rate_bp: null })
    const refreshBefore = await jobsFor(s.made.productId)
    const requestId = `req-${randomUUID()}`
    const idempotencyKey = key()
    const note = 'Please call before delivery'

    const response = await place(
      s.client,
      placeBody(s.addressId, TOTAL, s.cart.version, { customer_note: note }),
      { key: idempotencyKey, requestId }
    )
    assert.equal(response.status, 201, response.text)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.isNull(response.headers.get('idempotency-replayed'))
    assert.sameMembers(Object.keys(response.body), ['data'])
    const data = response.body.data
    assert.sameMembers(Object.keys(data), [
      'number',
      'status',
      'payment_method',
      'placed_at',
      'grand_total',
      'shop_orders',
      'payment_id',
      'next_action',
    ])
    assert.match(data.number, /^DN-[0-9A-HJKMNP-TV-Z]{7}$/)
    assert.equal(response.headers.get('location'), `/api/v1/me/orders/${data.number}`)

    // The order, as 06 §14.4 shows it and as AC-J05-01 stores it.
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
      customer_user_id: s.user.id,
      status: 'placed',
      payment_method: 'cod',
      currency: 'NPR',
      items_subtotal_minor: 389700,
      shipping_total_minor: 10000,
      discount_total_minor: 0,
      grand_total_minor: TOTAL,
      shipping_district_code: '306',
      customer_email_snapshot: s.user.email,
      customer_note: note,
      request_id: requestId,
      verification_status: 'pending',
    })
    const keyRow = await db
      .from('idempotency_keys')
      .where({ actor_scope: s.user.id, operation: 'placeOrder', key: idempotencyKey })
      .firstOrFail()
    assert.equal(order.idempotency_key_id, keyRow.id)
    assert.equal(keyRow.response_status, 201)
    assert.deepEqual(keyRow.response_body, response.body)
    const ttl = await db.rawQuery(
      `SELECT expires_at - created_at = interval '72 hours' AS exact
         FROM idempotency_keys WHERE id = ?`,
      [keyRow.id]
    )
    assert.isTrue(ttl.rows[0].exact)

    // One shop order, awaiting acceptance for 48 hours from the placement, priced as the quote prices it.
    const shopOrders = await db.from('shop_orders').where('order_id', order.id)
    assert.lengthOf(shopOrders, 1)
    const shopOrder = shopOrders[0]
    assert.deepInclude(shopOrder, {
      shop_id: s.w.shop.shopId,
      number: `${data.number}-1`,
      status: 'awaiting_acceptance',
      items_subtotal_minor: 389700,
      shipping_fee_minor: 10000,
      discount_minor: 0,
      total_minor: TOTAL,
      commission_total_minor: 38970,
      shipping_fee_source: 'zone_rate',
      delivery_zone_code_snapshot: 'ktm_valley',
      est_min_days_snapshot: 0,
      est_max_days_snapshot: 1,
      shop_name_snapshot: s.w.shop.name,
      version: 1,
    })
    assert.isNull(shopOrder.accepted_at)
    const sla = await db.rawQuery(
      `SELECT so.acceptance_due_at = o.placed_at + interval '48 hours' AS exact
         FROM shop_orders so JOIN orders o ON o.id = so.order_id WHERE o.id = ?`,
      [order.id]
    )
    assert.isTrue(sla.rows[0].exact)

    // The items, with the snapshots of 04a §11.3 and the commission at the platform's 10%.
    const items = await db
      .from('order_items')
      .where('order_id', order.id)
      .orderBy('quantity', 'desc')
    assert.lengthOf(items, 2)
    const [bmItem, wmItem] = items
    assert.deepInclude(bmItem, {
      shop_order_id: shopOrder.id,
      shop_id: s.w.shop.shopId,
      product_id: s.made.productId,
      variant_id: s.bm,
      product_title_snapshot: TITLE,
      variant_label_snapshot: 'Colour: Black / Size: M',
      category_path_snapshot: 'Clothing > Tops > T-Shirts',
      brand_name_snapshot: null,
      image_url_snapshot: null,
      unit_price_minor: 129900,
      compare_at_price_minor_snapshot: 159900,
      quantity: 2,
      line_subtotal_minor: 259800,
      discount_minor: 0,
      tax_minor: 0,
      tax_rate_bp: null,
      tax_inclusive: true,
      line_total_minor: 259800,
      commission_rate_bp: 1000,
      commission_minor: 25980,
    })
    assert.match(bmItem.sku_snapshot, /^BM-/)
    assert.deepInclude(wmItem, {
      variant_id: s.wm,
      variant_label_snapshot: 'Colour: White / Size: M',
      compare_at_price_minor_snapshot: null,
      quantity: 1,
      line_subtotal_minor: 129900,
      line_total_minor: 129900,
      commission_rate_bp: 1000,
      commission_minor: 12990,
    })

    // The stock: the 2 and the 1 reserved, on top of the 1 already reserved of black M.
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
    for (const reservation of reservations) {
      assert.equal(reservation.status, 'committed')
      assert.isNull(reservation.expires_at)
      assert.equal(reservation.shop_id, s.w.shop.shopId)
      const item = items.find((entry) => entry.id === reservation.order_item_id)!
      assert.equal(reservation.variant_id, item.variant_id)
      assert.equal(reservation.quantity, item.quantity)
    }
    const movements = await db.from('inventory_movements').whereIn(
      'reference_id',
      reservations.map((reservation) => reservation.id as string)
    )
    assert.lengthOf(movements, 2)
    for (const movement of movements) {
      const reservation = reservations.find((entry) => entry.id === movement.reference_id)!
      assert.deepInclude(movement, {
        kind: 'reserve',
        on_hand_delta: 0,
        reserved_delta: reservation.quantity,
        reason_code: 'checkout',
        reference_type: 'inventory_reservation',
        actor_user_id: s.user.id,
        request_id: requestId,
        variant_id: reservation.variant_id,
        shop_id: s.w.shop.shopId,
      })
    }

    // One COD payment for the shop order, awaiting collection of its total, with its one allocation.
    const payments = await db.from('payments').where('order_id', order.id)
    assert.lengthOf(payments, 1)
    assert.deepInclude(payments[0], {
      shop_order_id: shopOrder.id,
      method: 'cod',
      status: 'awaiting_collection',
      amount_minor: TOTAL,
      captured_minor: 0,
    })
    const allocations = await db.from('payment_allocations').where('order_id', order.id)
    assert.lengthOf(allocations, 1)
    assert.deepInclude(allocations[0], {
      payment_id: payments[0].id,
      shop_order_id: shopOrder.id,
      amount_minor: TOTAL,
    })

    // Two events and one audit row, naming the customer and the request.
    const events = await db.from('order_events').where('order_id', order.id).orderBy('type')
    assert.lengthOf(events, 2)
    assert.deepInclude(events[0], {
      type: 'order.placed',
      visibility: 'customer',
      shop_order_id: null,
      actor_type: 'customer',
      actor_user_id: s.user.id,
    })
    assert.deepEqual(events[0].data, { from: null, to: 'placed' })
    assert.deepInclude(events[1], {
      type: 'shop_order.placed',
      visibility: 'shop',
      shop_order_id: shopOrder.id,
      actor_type: 'customer',
      actor_user_id: s.user.id,
    })
    assert.deepEqual(events[1].data, { from: null, to: 'awaiting_acceptance' })
    const audits = await db
      .from('audit_logs')
      .where({ action: 'order.place', subject_id: order.id })
    assert.lengthOf(audits, 1)
    assert.deepInclude(audits[0], {
      actor_type: 'customer',
      actor_user_id: s.user.id,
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
    })

    // The cart is converted and keeps its version; one listing refresh for the product.
    assert.deepEqual(await cartOfUser(s.user.id), { ...s.cart, status: 'converted' })
    const refreshAfter = await jobsFor(s.made.productId)
    assert.equal(refreshAfter.length, refreshBefore.length + 1)
    // The emails: one `order.placed` job and one `shop_order.placed` job for the shop order, which
    // carry IDs only and the request that placed the order (05 §4.3 step 9, §4.7; docs/07 §3.8).
    const dispatchJobs = await queued<Record<string, unknown>>('notifications.dispatch')
    const dispatched = dispatchJobs
      .map((job) => job.data)
      .filter((job) => job.order_id === order.id || job.shop_order_id === shopOrder.id)
    assert.sameDeepMembers(dispatched, [
      { event: 'order.placed', order_id: order.id, request_id: requestId, causation_id: null },
      {
        event: 'shop_order.placed',
        shop_order_id: shopOrder.id,
        request_id: requestId,
        causation_id: null,
      },
    ])
    // R1-S ships no acceptance timeout (OD-19): no acceptance job either, though the queue names exist in 03 §9.
    for (const queue of ['orders.acceptance_timeout', 'orders.acceptance_reminder']) {
      const jobs = await db.from('pgboss.job').where('name', queue).count('* as count').first()
      assert.equal(Number(jobs?.count ?? 0), 0, queue)
    }
  })

  test("T-CHK-020 a saved address's pin goes to the order, re-encrypted for it", async ({
    assert,
  }) => {
    const s = await scenario()
    const location = { latitude: 27.715412, longitude: 85.312178, accuracy_m: 14 }
    const addressId = await savedAddress(s.client, { location })
    const saved = await db.from('user_addresses').where('id', addressId).firstOrFail()
    const response = await place(s.client, placeBody(addressId, TOTAL, s.cart.version))
    assert.equal(response.status, 201, response.text)
    const order = await orderByNumber(response.body.data.number)
    const sealed = order.shipping_address.location_pin_enc
    assert.notEqual(sealed, saved.location_pin_enc)
    assert.deepEqual(
      JSON.parse(decryptField(sealed, 'orders.shipping_address.location_pin_enc')),
      location
    )
  })

  test("T-CHK-014 the order keeps the shop's return terms and each product's warranty as they were when it was placed", async ({
    assert,
  }) => {
    const s = await scenario()
    const terms = 'Return within 7 days.\nTags on, not washed.'
    const warranty = 'Stitching: 30 days'
    await db.from('shops').where('id', s.w.shop.shopId).update({ return_policy_text: terms })
    await db.from('products').where('id', s.made.productId).update({ warranty_text: warranty })

    const response = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version))
    assert.equal(response.status, 201, response.text)
    const order = await orderByNumber(response.body.data.number)
    const kept = async () => {
      const shopOrders = await db.from('shop_orders').where('order_id', order.id)
      const items = await db.from('order_items').where('order_id', order.id)
      return {
        returns: shopOrders.map((row) => row.return_policy_snapshot),
        warranties: items.map((row) => row.warranty_snapshot),
      }
    }
    assert.deepEqual(await kept(), { returns: [terms], warranties: [warranty, warranty] })

    // What the shop writes later is for later orders.
    await db.from('shops').where('id', s.w.shop.shopId).update({ return_policy_text: 'No returns' })
    await db.from('products').where('id', s.made.productId).update({ warranty_text: 'No warranty' })
    assert.deepEqual(await kept(), { returns: [terms], warranties: [warranty, warranty] })
  })

  test("T-CHK-014 the order's address is a snapshot: every encrypted member decrypts with the AAD of the order, the places are named, and the recipient phone's blind index is on the order", async ({
    assert,
  }) => {
    const s = await scenario()
    const landmark = 'Near the Garden of Dreams'
    const addressId = await savedAddress(s.client, { ward_no: 7, street_landmark: landmark })
    const saved = await db.from('user_addresses').where('id', addressId).firstOrFail()
    const response = await place(s.client, placeBody(addressId, TOTAL, s.cart.version))
    assert.equal(response.status, 201, response.text)
    const order = await orderByNumber(response.body.data.number)
    const snapshot = order.shipping_address

    assert.equal(snapshot.schema, 1)
    assert.equal(snapshot.source_address_id, addressId)
    const sealed = (member: string) =>
      decryptField(snapshot[member], `orders.shipping_address.${member}`)
    assert.equal(sealed('recipient_name_enc'), 'Sita Shrestha')
    assert.equal(sealed('recipient_phone_enc'), PHONE_E164)
    assert.equal(sealed('area_tole_enc'), 'Thamel')
    assert.equal(sealed('street_landmark_enc'), landmark)
    // Re-encrypted, not copied: the saved address's ciphertext is another value for another context.
    assert.notEqual(snapshot.recipient_name_enc, saved.recipient_name_enc)
    assert.throws(() =>
      decryptField(snapshot.recipient_name_enc, 'user_addresses.recipient_name_enc')
    )
    assert.throws(() =>
      decryptField(saved.recipient_name_enc, 'orders.shipping_address.recipient_name_enc')
    )
    const printed = JSON.stringify(snapshot)
    for (const plain of ['Sita Shrestha', '9841234567', 'Thamel', landmark]) {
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
      ward_no: 7,
      postal_code: '3060807',
    })
    assert.equal(order.shipping_district_code, snapshot.district_code)
    assert.isTrue(Buffer.from(order.contact_phone_hash).equals(recipientPhoneHash()))
    // The saved address keeps its ciphertext: the order never touches it.
    const after = await db.from('user_addresses').where('id', addressId).firstOrFail()
    assert.equal(after.recipient_name_enc, saved.recipient_name_enc)
  })

  test('T-CHK-014 a landmark the customer left out stays JSON null in the snapshot', async ({
    assert,
  }) => {
    const s = await scenario()
    const response = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version))
    assert.equal(response.status, 201, response.text)
    const order = await orderByNumber(response.body.data.number)
    assert.property(order.shipping_address, 'street_landmark_enc')
    assert.isNull(order.shipping_address.street_landmark_enc)
  })

  test("T-CHK-014 the commission rate is the shop's own, else the platform's, and the acceptance window is the setting, each read when the order is placed", async ({
    assert,
  }) => {
    const { first, second, plain, client, addressId, cart } = await twoShops()
    // The tee shop has its own rate and the watch shop none (both are bootstrapped at 0%, A-62);
    // the platform's default is 20% and the window 24 hours.
    await db.from('shops').where('id', first.w.shop.shopId).update({ commission_rate_bp: 1500 })
    await db.from('shops').where('id', second.shop.shopId).update({ commission_rate_bp: null })
    await setSetting('default_commission_rate_bp', 2000)
    await setSetting('vendor_acceptance_sla_hours', 24)
    const response = await place(client, placeBody(addressId, 759700, cart.version))
    assert.equal(response.status, 201, response.text)
    const order = await orderByNumber(response.body.data.number)
    const items = await db.from('order_items').where('order_id', order.id)
    const rateOf = (variantId: string) => items.find((item) => item.variant_id === variantId)!
    assert.deepInclude(rateOf(first.bm), { commission_rate_bp: 1500, commission_minor: 38970 })
    assert.deepInclude(rateOf(first.wm), { commission_rate_bp: 1500, commission_minor: 19485 })
    assert.deepInclude(rateOf(plain.variants.get('PL')!), {
      commission_rate_bp: 2000,
      commission_minor: 70000,
    })
    const shopOrders = await db.from('shop_orders').where('order_id', order.id).orderBy('number')
    assert.deepEqual(
      shopOrders.map((shopOrder) => shopOrder.commission_total_minor),
      [38970 + 19485, 70000]
    )
    const acceptance = await db.rawQuery(
      `SELECT bool_and(so.acceptance_due_at = o.placed_at + interval '24 hours') AS exact
         FROM shop_orders so JOIN orders o ON o.id = so.order_id WHERE o.id = ?`,
      [order.id]
    )
    assert.isTrue(acceptance.rows[0].exact)
  })

  test('T-CHK-014 the note is trimmed and kept, a blank one is none, 500 characters pass and 501 do not; every member of the body is checked', async ({
    assert,
  }) => {
    const s = await scenario()
    const rejected: [Record<string, unknown>, string][] = [
      [{ payment_method: 'esewa' }, 'payment_method'],
      [{ address_id: 'not-a-uuid' }, 'address_id'],
      [{ expected_grand_total_minor: 399700.5 }, 'expected_grand_total_minor'],
      [{ expected_grand_total_minor: '399700' }, 'expected_grand_total_minor'],
      [{ expected_grand_total_minor: -1 }, 'expected_grand_total_minor'],
      [{ cart_version: 0 }, 'cart_version'],
      [{ cart_version: 2.5 }, 'cart_version'],
      [{ customer_note: 'x'.repeat(501) }, 'customer_note'],
    ]
    for (const [override, member] of rejected) {
      const response = await place(
        s.client,
        placeBody(s.addressId, TOTAL, s.cart.version, override)
      )
      // More than ten calls follow: give the points back, as the limit is not what this test is about.
      await forgetKeys('place_order', s.user.id)
      assert.equal(response.status, 422, JSON.stringify(override))
      assert.equal(response.body.code, 'VALIDATION_FAILED')
      assert.include(
        response.body.errors.map((item: { field: string }) => item.field),
        member
      )
    }
    for (const missing of [
      'address_id',
      'payment_method',
      'expected_grand_total_minor',
      'cart_version',
    ]) {
      const body = Object.fromEntries(
        Object.entries(placeBody(s.addressId, TOTAL, s.cart.version)).filter(
          ([name]) => name !== missing
        )
      )
      const response = await place(s.client, body)
      await forgetKeys('place_order', s.user.id)
      assert.equal(response.status, 422, missing)
      assert.include(
        response.body.errors.map((item: { field: string }) => item.field),
        missing
      )
    }
    await assertUntouched(assert, s)

    const long = 'x'.repeat(500)
    const placed = await place(
      s.client,
      placeBody(s.addressId, TOTAL, s.cart.version, { customer_note: `  ${long}  ` })
    )
    assert.equal(placed.status, 201, placed.text)
    const order = await orderByNumber(placed.body.data.number)
    assert.equal(order.customer_note, long)

    const other = await scenario()
    const blank = await place(
      other.client,
      placeBody(other.addressId, TOTAL, other.cart.version, { customer_note: '   ' })
    )
    assert.equal(blank.status, 201, blank.text)
    const blankOrder = await orderByNumber(blank.body.data.number)
    assert.isNull(blankOrder.customer_note)
  })

  test('T-CHK-014 an account without a mobile number is 422 on phone, and nothing is stored', async ({
    assert,
  }) => {
    const s = await scenario({ phone: false })
    const response = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version))
    assert.equal(response.status, 422, response.text)
    assert.equal(response.body.code, 'VALIDATION_FAILED')
    assert.deepEqual(response.body.errors, [
      {
        field: 'phone',
        code: 'required',
        message: 'Add a mobile number to your account to check out.',
      },
    ])
    await assertUntouched(assert, s)
  })

  test("T-CHK-014 a request with no signed-in user takes the guest path, where a signed-in customer's body is 422 unknown_field on address_id", async ({
    assert,
  }) => {
    const client = await visitor()
    const response = await call(client, 'POST', PLACE, placeBody(randomUUID(), TOTAL, 3), {
      'Idempotency-Key': key(),
    })
    assert.equal(response.status, 422, response.text)
    assert.equal(response.body.code, 'VALIDATION_FAILED')
    assert.deepEqual(response.body.errors, [
      { field: 'address_id', code: 'unknown_field', message: 'This field is not accepted.' },
    ])
  })

  test('T-CHK-014 the place_order limit is 10 a minute per user, an idempotent replay takes a point too, and the 11th call is 429 [AC-J05-16]', async ({
    assert,
  }) => {
    const s = await scenario()
    const idempotencyKey = key()
    const body = placeBody(s.addressId, TOTAL, s.cart.version)
    const first = await place(s.client, body, { key: idempotencyKey })
    assert.equal(first.status, 201, first.text)
    assert.equal(await consumed('place_order', s.user.id), 1)
    const replay = await place(s.client, body, { key: idempotencyKey })
    assert.equal(replay.status, 201, replay.text)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    assert.equal(await consumed('place_order', s.user.id), 2)
    for (let n = 2; n < 10; n++) {
      const again = await place(s.client, body, { key: idempotencyKey })
      assert.equal(again.status, 201, again.text)
    }
    assert.equal(await consumed('place_order', s.user.id), 10)

    const eleventh = await place(s.client, body, { key: idempotencyKey })
    assert.equal(eleventh.status, 429, eleventh.text)
    assert.equal(eleventh.body.code, 'RATE_LIMITED')
    assert.isNotNull(eleventh.headers.get('retry-after'))
    const orders = await db.from('orders').where('customer_user_id', s.user.id)
    assert.lengthOf(orders, 1)
  })

  test('T-CHK-014 with the kill switch on, placeOrder is 503 with the banner as detail, no order, no point taken and the cart unchanged [AC-J05-14]', async ({
    assert,
  }) => {
    const s = await scenario()
    await setSetting('checkout_enabled', false)
    await setSetting('maintenance_banner', 'We are back at 6 pm.')
    resetCheckoutStatusCache()
    const response = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version))
    assert.equal(response.status, 503, response.text)
    assert.equal(response.body.code, 'PROVIDER_UNAVAILABLE')
    assert.equal(response.body.detail, 'We are back at 6 pm.')
    assert.isNull(response.headers.get('retry-after'))
    assert.isNull(await consumed('place_order', s.user.id))
    await assertUntouched(assert, s)

    // Switched on again, the same cart places.
    await setSetting('checkout_enabled', true)
    resetCheckoutStatusCache()
    const placed = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version))
    assert.equal(placed.status, 201, placed.text)
  })
})

test.group(
  'T-CHK-001 T-ORD-102 the placed amounts are the quote and the sum of their parts',
  (group) => {
    group.setup(async () => {
      await useJobBoss()
    })
    group.each.setup(() => {
      resetDeliveryFeeCache()
      return () => resetDeliveryFeeCache()
    })
    group.each.teardown(forgetMade)

    test('T-CHK-001 a line sold out before the quote, which the quote leaves out of its total, is 409 OUT_OF_STOCK with that line, not PRICE_CHANGED', async ({
      assert,
    }) => {
      const s = await scenario()
      // White M sells out (all its units reserved elsewhere) before the customer asks for the quote.
      await db
        .from('inventory_items')
        .where('variant_id', s.wm)
        .update({ reserved: db.raw('on_hand') })
      const quoted = await quoteOf(s.client, s.addressId)
      assert.equal(quoted.status, 200, quoted.text)
      const quote = quoted.body.data
      // Black M twice and the fee: the sold-out line is left out of the total.
      assert.equal(quote.grand_total.amount_minor, 269800)

      const response = await place(
        s.client,
        placeBody(s.addressId, quote.grand_total.amount_minor, quote.cart_version)
      )
      assert.equal(response.status, 409, response.text)
      assert.deepEqual(withoutRequestId(response.body), {
        type: 'https://dripnepal.com/problems/out-of-stock',
        title: 'Out of stock',
        status: 409,
        code: 'OUT_OF_STOCK',
        detail: '1 item is no longer available in the quantity you chose.',
        errors: [
          {
            field: 'lines.1',
            code: 'insufficient_stock',
            message: `${TITLE}, Colour: White / Size: M is sold out.`,
            cart_item_id: s.wmLine,
            available: 0,
          },
        ],
      })
      assert.lengthOf(await db.from('orders').where('customer_user_id', s.user.id), 0)
      assert.lengthOf(
        await db
          .from('idempotency_keys')
          .where({ actor_scope: s.user.id, operation: 'placeOrder' }),
        0
      )
    })

    test("T-CHK-001 the amounts of a two-shop order are the quote's for the same cart and address, shop by shop, line by line", async ({
      assert,
    }) => {
      const s = await twoShops()
      const quoted = await quoteOf(s.client, s.addressId)
      assert.equal(quoted.status, 200, quoted.text)
      const quote = quoted.body.data
      assert.equal(quote.grand_total.amount_minor, 759700)

      const response = await place(
        s.client,
        placeBody(s.addressId, quote.grand_total.amount_minor, quote.cart_version)
      )
      assert.equal(response.status, 201, response.text)
      const data = response.body.data
      assert.deepEqual(data.grand_total, quote.grand_total)
      const order = await orderByNumber(data.number)
      assert.equal(order.grand_total_minor, quote.grand_total.amount_minor)

      // The shop orders are the quote's groups, in its order: the tee shop `-1`, the second shop `-2`.
      assert.deepEqual(
        data.shop_orders.map((shopOrder: { number: string }) => shopOrder.number),
        [`${data.number}-1`, `${data.number}-2`]
      )
      const shopOrders = await db.from('shop_orders').where('order_id', order.id).orderBy('number')
      assert.lengthOf(shopOrders, 2)
      for (const [index, entry] of quote.shops.entries()) {
        const shopOrder = shopOrders[index]
        assert.equal(data.shop_orders[index].shop.slug, entry.shop.slug)
        assert.deepEqual(data.shop_orders[index].total, entry.total)
        assert.deepEqual(data.shop_orders[index].cod_amount_due, entry.total)
        assert.equal(shopOrder.items_subtotal_minor, entry.items_subtotal.amount_minor)
        assert.equal(shopOrder.shipping_fee_minor, entry.shipping_fee.amount_minor)
        assert.equal(shopOrder.total_minor, entry.total.amount_minor)
        assert.deepEqual(
          { min: shopOrder.est_min_days_snapshot, max: shopOrder.est_max_days_snapshot },
          entry.delivery_estimate_days
        )
        const items = await db.from('order_items').where('shop_order_id', shopOrder.id)
        assert.sameDeepMembers(
          items.map((item) => [
            item.variant_label_snapshot,
            item.quantity,
            item.unit_price_minor,
            item.line_total_minor,
          ]),
          entry.lines.map(
            (line: {
              variant_label: string
              quantity: number
              unit_price: { amount_minor: number }
              line_total: { amount_minor: number }
            }) => [
              line.variant_label,
              line.quantity,
              line.unit_price.amount_minor,
              line.line_total.amount_minor,
            ]
          )
        )
      }
      const reservations = await db.from('inventory_reservations').where('order_id', order.id)
      assert.lengthOf(reservations, 3)
      const payments = await db.from('payments').where('order_id', order.id).orderBy('amount_minor')
      assert.deepEqual(
        payments.map((payment) => payment.amount_minor),
        [360000, 399700]
      )
    })

    test("T-ORD-102 the order's total is the sum of its shop orders and each shop order is its items plus its fee", async ({
      assert,
    }) => {
      const s = await twoShops()
      const response = await place(s.client, placeBody(s.addressId, 759700, s.cart.version))
      assert.equal(response.status, 201, response.text)
      const order = await orderByNumber(response.body.data.number)
      const shopOrders = await db.from('shop_orders').where('order_id', order.id)
      const items = await db.from('order_items').where('order_id', order.id)
      const sum = (rows: Record<string, unknown>[], column: string) =>
        rows.reduce((total, row) => total + (row[column] as number), 0)

      assert.equal(order.grand_total_minor, sum(shopOrders, 'total_minor'))
      assert.equal(order.items_subtotal_minor, sum(shopOrders, 'items_subtotal_minor'))
      assert.equal(order.shipping_total_minor, sum(shopOrders, 'shipping_fee_minor'))
      assert.equal(
        order.grand_total_minor,
        order.items_subtotal_minor + order.shipping_total_minor - order.discount_total_minor
      )
      for (const shopOrder of shopOrders) {
        const own = items.filter((item) => item.shop_order_id === shopOrder.id)
        assert.equal(
          shopOrder.total_minor,
          sum(own, 'line_total_minor') + shopOrder.shipping_fee_minor
        )
        assert.equal(shopOrder.items_subtotal_minor, sum(own, 'line_subtotal_minor'))
        assert.equal(shopOrder.commission_total_minor, sum(own, 'commission_minor'))
      }
      for (const item of items) {
        assert.equal(item.line_subtotal_minor, item.unit_price_minor * item.quantity)
      }
      // The COD payments add up to the order, one for each shop order.
      const payments = await db.from('payments').where('order_id', order.id)
      assert.equal(sum(payments, 'amount_minor'), order.grand_total_minor)
    })
  }
)

test.group('T-CHK-002 a price that changed since the quote', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    return () => resetDeliveryFeeCache()
  })
  group.each.teardown(forgetMade)

  const setPrice = (variantId: string, priceMinor: number) =>
    db.from('product_variants').where('id', variantId).update({ price_minor: priceMinor })

  for (const [label, price, newTotal] of [
    ['raised', 139900, 2 * 139900 + 129900 + 10000],
    ['lowered', 119900, 2 * 119900 + 129900 + 10000],
  ] as const) {
    test(`T-CHK-002 a price ${label} after the quote is 409 PRICE_CHANGED with the new quote, nothing is stored, and a resend with the new total and a new key places the order`, async ({
      assert,
    }) => {
      const s = await scenario()
      await setPrice(s.bm, price)
      const stale = key()
      const response = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version), {
        key: stale,
      })
      assert.equal(response.status, 409, response.text)
      assert.equal(response.body.code, 'PRICE_CHANGED')
      assert.equal(
        response.body.detail,
        'Prices changed since you reviewed your order. Please check the new total.'
      )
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
      await assertUntouched(assert, s)

      // The same key is free again, since nothing was stored for it.
      const resent = await place(
        s.client,
        placeBody(s.addressId, response.body.quote.grand_total.amount_minor, s.cart.version),
        { key: key() }
      )
      assert.equal(resent.status, 201, resent.text)
      assert.deepEqual(resent.body.data.grand_total, npr(newTotal))
      const order = await orderByNumber(resent.body.data.number)
      assert.equal(order.grand_total_minor, newTotal)
      const item = await db
        .from('order_items')
        .where({ order_id: order.id, variant_id: s.bm })
        .firstOrFail()
      assert.equal(item.unit_price_minor, price)
    })
  }

  test('T-CHK-002 a price change that the cart already shows as a notice is PRICE_CHANGED, not CART_CHANGED, and the same key places the order once the new total is sent', async ({
    assert,
  }) => {
    const s = await scenario()
    await setPrice(s.wm, 134900)
    const reviewed = await quoteOf(s.client, s.addressId)
    assert.equal(reviewed.status, 200, reviewed.text)
    assert.include(
      reviewed.body.data.problems.map((problem: { code: string }) => problem.code),
      'price_changed'
    )
    const sameKey = key()
    const refused = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version), {
      key: sameKey,
    })
    assert.equal(refused.status, 409, refused.text)
    assert.equal(refused.body.code, 'PRICE_CHANGED')
    const total = reviewed.body.data.grand_total.amount_minor
    assert.equal(total, TOTAL + 5000)
    const placed = await place(s.client, placeBody(s.addressId, total, s.cart.version), {
      key: sameKey,
    })
    assert.equal(placed.status, 201, placed.text)
    assert.isNull(placed.headers.get('idempotency-replayed'))
  })
})

test.group('T-CHK-003 a cart that changed', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    return () => resetDeliveryFeeCache()
  })
  group.each.teardown(forgetMade)

  test('T-CHK-003 a cart_version other than the cart is 409 CART_CHANGED, and a cart that changed after the quote places with the version and total it now has', async ({
    assert,
  }) => {
    const s = await scenario()
    const stale = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version - 1))
    assert.equal(stale.status, 409, stale.text)
    assert.equal(stale.body.code, 'CART_CHANGED')
    assert.isUndefined(stale.body.errors)
    await assertUntouched(assert, s)

    // One more white M after the quote: version 4, 129900 more.
    await addLine(s.client, s.wm, 1)
    const changed = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version))
    assert.equal(changed.status, 409, changed.text)
    assert.equal(changed.body.code, 'CART_CHANGED')
    const now = await cartOfUser(s.user.id)
    assert.equal(now.version, 4)
    const orders = await db.from('orders').where('customer_user_id', s.user.id)
    assert.lengthOf(orders, 0)

    const placed = await place(s.client, placeBody(s.addressId, TOTAL + 129900, now.version))
    assert.equal(placed.status, 201, placed.text)
    const order = await orderByNumber(placed.body.data.number)
    const item = await db
      .from('order_items')
      .where({ order_id: order.id, variant_id: s.wm })
      .firstOrFail()
    assert.equal(item.quantity, 2)
  })

  test('T-CHK-003 a cart that is already converted is 409 CART_CHANGED for a second submission under another key, which places no second order', async ({
    assert,
  }) => {
    const s = await scenario()
    const body = placeBody(s.addressId, TOTAL, s.cart.version)
    const first = await place(s.client, body)
    assert.equal(first.status, 201, first.text)
    const second = await place(s.client, body)
    assert.equal(second.status, 409, second.text)
    assert.equal(second.body.code, 'CART_CHANGED')
    assert.equal(second.body.detail, 'Your cart is empty or has changed. Check it and try again.')
    const orders = await db.from('orders').where('customer_user_id', s.user.id)
    assert.lengthOf(orders, 1)
    const reservations = await db.from('inventory_reservations').where('order_id', orders[0].id)
    assert.lengthOf(reservations, 2)
    // The refused call stored no key of its own: one key row, the first call's.
    const keys = await db
      .from('idempotency_keys')
      .where({ actor_scope: s.user.id, operation: 'placeOrder' })
    assert.lengthOf(keys, 1)
  })

  test('T-CHK-003 a customer with no cart, and one whose cart has no lines, is 409 CART_CHANGED', async ({
    assert,
  }) => {
    const s = await scenario()
    const { user, client } = await customer()
    const addressId = await savedAddress(client)
    const none = await place(client, placeBody(addressId, TOTAL, 1))
    assert.equal(none.status, 409, none.text)
    assert.equal(none.body.code, 'CART_CHANGED')
    const orders = await db.from('orders').where('customer_user_id', user.id)
    assert.lengthOf(orders, 0)

    // A cart whose only line was removed.
    const line = await addLine(client, s.wm, 1)
    const removed = await call(client, 'DELETE', `/api/v1/cart/items/${line}`)
    assert.equal(removed.status, 200, removed.text)
    const cart = await cartOfUser(user.id)
    const empty = await place(client, placeBody(addressId, 0, cart.version))
    assert.equal(empty.status, 409, empty.text)
    assert.equal(empty.body.code, 'CART_CHANGED')
    assert.lengthOf(await db.from('orders').where('customer_user_id', user.id), 0)
  })

  test('T-CHK-003 an archived variant, an unpublished product and a suspended shop are CART_CHANGED with an item for each line, on lines.N with the cart item', async ({
    assert,
  }) => {
    const first = await tee()
    const second = await world()
    const third = await world()
    const watch = await publishedPlain(second, { priceMinor: 350000, onHand: 5 })
    const cap = await publishedPlain(third, { priceMinor: 90000, onHand: 5 })
    const { user, client } = await customer()
    const teeLine = await addLine(client, first.bm, 1)
    const watchLine = await addLine(client, watch.variants.get('PL')!, 1)
    const capLine = await addLine(client, cap.variants.get('PL')!, 1)
    await orderLines([teeLine, watchLine, capLine])
    const addressId = await savedAddress(client)
    const cart = await cartOfUser(user.id)
    await db.from('product_variants').where('id', first.bm).update({ status: 'archived' })
    const unpublished = await act(second, watch.productId, 'unpublish')
    assert.equal(unpublished.status, 200, unpublished.text)
    await setShopStatus(third.shop.shopId, 'suspended', 'fulfill_existing')

    const response = await place(client, placeBody(addressId, 1000, cart.version))
    assert.equal(response.status, 409, response.text)
    assert.equal(response.body.code, 'CART_CHANGED')
    assert.deepEqual(response.body.errors, [
      {
        field: 'lines.0',
        code: 'variant_unavailable',
        message: `${TITLE} is no longer available.`,
        cart_item_id: teeLine,
      },
      {
        field: 'lines.1',
        code: 'product_unavailable',
        message: `${TITLE} is no longer available.`,
        cart_item_id: watchLine,
      },
      {
        field: 'lines.2',
        code: 'shop_unavailable',
        message: `${TITLE} is no longer available.`,
        cart_item_id: capLine,
      },
    ])
    assert.lengthOf(await db.from('orders').where('customer_user_id', user.id), 0)
    assert.lengthOf(
      await db.from('idempotency_keys').where({ actor_scope: user.id, operation: 'placeOrder' }),
      0
    )
    assert.deepEqual(await cartOfUser(user.id), cart)
    const stock = await db.from('inventory_items').where('variant_id', first.bm).firstOrFail()
    assert.equal(stock.reserved, 1)
  })
})

test.group('T-INV-003 the conditional stock update of step 8', (group) => {
  group.each.teardown(forgetMade)

  test('T-INV-003 reserveStock reserves a line only while its shop has the units, and stops at the first line it cannot', async ({
    assert,
  }) => {
    // Black M: 3 on hand, 1 reserved, so 2 to sell; white M: 15 to sell.
    const { w, bm, wm } = await tee()
    const shopId = w.shop.shopId
    const reserve = (lines: { shopId: string; variantId: string; quantity: number }[]) =>
      withTx((trx) => reserveStock(trx, lines))

    assert.deepEqual(await reserve([{ shopId, variantId: bm, quantity: 3 }]), {
      ok: false,
      variantId: bm,
    })
    // Another shop's ID never reaches the row (the tenant guard of 05 §4.5).
    const other = await world()
    assert.deepEqual(await reserve([{ shopId: other.shop.shopId, variantId: wm, quantity: 1 }]), {
      ok: false,
      variantId: wm,
    })
    // Two lines, the short one first in variant order though second in the input: the update stops
    // there and never reaches the other line, whose stock stays as it was.
    const available: Record<string, number> = { [bm]: 2, [wm]: 15 }
    const [first, second] = [bm, wm].sort()
    assert.deepEqual(
      await reserve([
        { shopId, variantId: second, quantity: 1 },
        { shopId, variantId: first, quantity: available[first] + 1 },
      ]),
      { ok: false, variantId: first }
    )
    assert.deepEqual(
      await reserve([
        { shopId, variantId: wm, quantity: 1 },
        { shopId, variantId: bm, quantity: 2 },
      ]),
      { ok: true }
    )
    const stock = await db
      .from('inventory_items')
      .whereIn('variant_id', [bm, wm])
      .select('variant_id', 'on_hand', 'reserved')
    assert.deepEqual(
      Object.fromEntries(stock.map((row) => [row.variant_id, [row.on_hand, row.reserved]])),
      { [bm]: [3, 3], [wm]: [15, 1] }
    )
  })
})

test.group('T-CHK-005 the idempotency key of placeOrder', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    return () => resetDeliveryFeeCache()
  })
  group.each.teardown(forgetMade)

  test('T-CHK-005 the same key and body after a success answer the same 201 with Idempotency-Replayed, though the cart is converted by now, and change nothing', async ({
    assert,
  }) => {
    const s = await scenario()
    const idempotencyKey = key()
    const body = placeBody(s.addressId, TOTAL, s.cart.version)
    const first = await place(s.client, body, { key: idempotencyKey })
    assert.equal(first.status, 201, first.text)
    const replay = await place(s.client, body, { key: idempotencyKey })
    assert.equal(replay.status, 201, replay.text)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    assert.deepEqual(replay.body, first.body)
    assert.equal(replay.headers.get('location'), first.headers.get('location'))
    assert.equal(replay.headers.get('location'), `/api/v1/me/orders/${first.body.data.number}`)

    const orders = await db.from('orders').where('customer_user_id', s.user.id)
    assert.lengthOf(orders, 1)
    const stock = await db.from('inventory_items').where('variant_id', s.bm).firstOrFail()
    assert.equal(stock.reserved, 3)

    // An omitted, null or blank note is the request that was sent with null.
    for (const variant of [
      { ...body, customer_note: '   ' },
      Object.fromEntries(Object.entries(body).filter(([name]) => name !== 'customer_note')),
    ]) {
      const again = await place(s.client, variant, { key: idempotencyKey })
      assert.equal(again.status, 201, again.text)
      assert.equal(again.headers.get('idempotency-replayed'), 'true')
      assert.deepEqual(again.body, first.body)
    }
    assert.lengthOf(await db.from('orders').where('customer_user_id', s.user.id), 1)
  })

  test("T-CHK-005 a retry after the order's address was archived and the account's phone removed still answers the stored 201", async ({
    assert,
  }) => {
    const s = await scenario()
    const idempotencyKey = key()
    const body = placeBody(s.addressId, TOTAL, s.cart.version)
    const first = await place(s.client, body, { key: idempotencyKey })
    assert.equal(first.status, 201, first.text)
    await db
      .from('user_addresses')
      .where('id', s.addressId)
      .update({ archived_at: db.raw('now()'), is_default: false })
    await db
      .from('users')
      .where('id', s.user.id)
      .update({ phone_enc: null, phone_hash: null, phone_last4: null })

    const replay = await place(s.client, body, { key: idempotencyKey })
    assert.equal(replay.status, 201, replay.text)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    assert.deepEqual(replay.body, first.body)
    // A new key is a new request: the account without a phone is refused first, then the archived
    // address (T-SEC-006), and nothing is placed.
    const fresh = await place(s.client, body)
    assert.equal(fresh.status, 422, fresh.text)
    assert.equal(fresh.body.errors[0].field, 'phone')
    await giveAccountPhone(s.user.id)
    const archived = await place(s.client, body)
    assert.equal(archived.status, 404, archived.text)
    assert.lengthOf(await db.from('orders').where('customer_user_id', s.user.id), 1)
  })

  test('T-CHK-005 the same key with another body after a success is 422 IDEMPOTENCY_KEY_REUSED and changes nothing', async ({
    assert,
  }) => {
    const s = await scenario()
    const idempotencyKey = key()
    const first = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version), {
      key: idempotencyKey,
    })
    assert.equal(first.status, 201, first.text)
    const reused = await place(
      s.client,
      placeBody(s.addressId, TOTAL, s.cart.version, { customer_note: 'Leave it with the guard' }),
      { key: idempotencyKey }
    )
    assert.equal(reused.status, 422, reused.text)
    assert.equal(reused.body.code, 'IDEMPOTENCY_KEY_REUSED')
    assert.lengthOf(await db.from('orders').where('customer_user_id', s.user.id), 1)
  })

  test('T-CHK-005 a request without an Idempotency-Key, or with a malformed one, is 400 IDEMPOTENCY_KEY_REQUIRED and places nothing', async ({
    assert,
  }) => {
    const s = await scenario()
    const body = placeBody(s.addressId, TOTAL, s.cart.version)
    const missing = await call(s.client, 'POST', PLACE, body)
    assert.equal(missing.status, 400, missing.text)
    assert.equal(missing.body.code, 'IDEMPOTENCY_KEY_REQUIRED')
    for (const bad of ['short', 'has spaces in the key 1234567890', 'x'.repeat(65)]) {
      const response = await place(s.client, body, { key: bad })
      assert.equal(response.status, 400, bad)
      assert.equal(response.body.code, 'IDEMPOTENCY_KEY_REQUIRED')
    }
    await assertUntouched(assert, s)
  })
})

test.group('T-CHK-006 a shop that does not deliver to the district', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    return () => resetDeliveryFeeCache()
  })
  group.each.teardown(forgetMade)

  test('T-CHK-006 a district the shop does not cover is 422 DELIVERY_NOT_AVAILABLE with an item for each of its lines, and nothing is stored', async ({
    assert,
  }) => {
    const first = await tee()
    const second = await world()
    const watch = await publishedPlain(second, { priceMinor: 350000, onHand: 5 })
    const other = await publishedPlain(second, { priceMinor: 90000, onHand: 5 })
    // The tee shop also covers Lalitpur (the valley zone); the second shop covers Kathmandu and Kaski only.
    await db
      .table('shop_delivery_coverage')
      .insert({ shop_id: first.w.shop.shopId, district_code: '308' })
    const { user, client } = await customer()
    const teeLine = await addLine(client, first.bm, 1)
    const watchLine = await addLine(client, watch.variants.get('PL')!, 1)
    const otherLine = await addLine(client, other.variants.get('PL')!, 2)
    await orderLines([teeLine, watchLine, otherLine])
    const addressId = await savedAddress(client, LALITPUR)
    const cart = await cartOfUser(user.id)

    const response = await place(client, placeBody(addressId, 139900, cart.version))
    assert.equal(response.status, 422, response.text)
    assert.equal(response.body.code, 'DELIVERY_NOT_AVAILABLE')
    assert.equal(response.body.detail, 'Some items cannot be delivered to this address.')
    const message = `${second.shop.name} does not deliver to Lalitpur.`
    assert.deepEqual(response.body.errors, [
      {
        field: 'lines.1',
        code: 'delivery_not_available',
        message,
        cart_item_id: watchLine,
      },
      {
        field: 'lines.2',
        code: 'delivery_not_available',
        message,
        cart_item_id: otherLine,
      },
    ])
    assert.lengthOf(await db.from('orders').where('customer_user_id', user.id), 0)
    assert.lengthOf(
      await db.from('idempotency_keys').where({ actor_scope: user.id, operation: 'placeOrder' }),
      0
    )
    assert.deepEqual(await cartOfUser(user.id), cart)
    const stock = await db.from('inventory_items').where('variant_id', first.bm).firstOrFail()
    assert.equal(stock.reserved, 1)
  })

  test('T-CHK-006 a covered district whose zone has no rate is refused the same way', async ({
    assert,
  }) => {
    const first = await tee()
    await db
      .from('shop_shipping_rates')
      .where({ shop_id: first.w.shop.shopId, zone_code: 'ktm_valley' })
      .delete()
    const { user, client } = await customer()
    const line = await addLine(client, first.bm, 1)
    const addressId = await savedAddress(client)
    const cart = await cartOfUser(user.id)
    const response = await place(client, placeBody(addressId, 129900, cart.version))
    assert.equal(response.status, 422, response.text)
    assert.equal(response.body.code, 'DELIVERY_NOT_AVAILABLE')
    assert.deepEqual(response.body.errors, [
      {
        field: 'lines.0',
        code: 'delivery_not_available',
        message: `${first.w.shop.name} does not deliver to Kathmandu.`,
        cart_item_id: line,
      },
    ])
    assert.lengthOf(await db.from('orders').where('customer_user_id', user.id), 0)
  })
})

test.group('T-CHK-007 the COD limits at placement', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    return () => resetDeliveryFeeCache()
  })
  group.each.teardown(forgetMade)

  // An open COD order of `phoneHash` with a shop order awaiting acceptance, which the phone's count needs.
  async function openOrderOfPhone(shopId: string, hash: Buffer) {
    const order = await insertGuestOrder({ contact_phone_hash: hash })
    await db.table('shop_orders').insert(shopOrderValues(order.id, shopId, `${order.number}-1`))
  }

  test('T-CHK-007 a grand total above cod_max_order_value_minor is 422 COD_LIMIT_EXCEEDED, exactly the cap places, and a changed setting applies to the next placement', async ({
    assert,
  }) => {
    const s = await scenario()
    await setSetting('cod_max_order_value_minor', TOTAL - 1)
    const body = placeBody(s.addressId, TOTAL, s.cart.version)
    const refused = await place(s.client, body)
    assert.equal(refused.status, 422, refused.text)
    assert.equal(refused.body.code, 'COD_LIMIT_EXCEEDED')
    assert.equal(refused.body.detail, `Cash on delivery is available up to ${formatNPR(TOTAL - 1)}`)
    await assertUntouched(assert, s)

    await setSetting('cod_max_order_value_minor', TOTAL)
    const placed = await place(s.client, body)
    assert.equal(placed.status, 201, placed.text)
  })

  test('T-CHK-007 three open COD orders on the account are 422, and one that is delivered frees the place', async ({
    assert,
  }) => {
    const s = await scenario()
    const ids: string[] = []
    for (let n = 0; n < 3; n++) {
      const inserted = await insertOrder({ customer_user_id: s.user.id })
      const [shopOrder] = await db
        .table('shop_orders')
        .insert(
          shopOrderValues(inserted.id, s.w.shop.shopId, `${inserted.number}-1`, {
            status: 'accepted',
            accepted_at: db.raw('now()'),
          })
        )
        .returning('id')
      ids.push(shopOrder.id)
    }
    const body = placeBody(s.addressId, TOTAL, s.cart.version)
    const refused = await place(s.client, body)
    assert.equal(refused.status, 422, refused.text)
    assert.equal(refused.body.code, 'COD_LIMIT_EXCEEDED')
    assert.equal(refused.body.detail, OPEN_ORDERS_MESSAGE)
    // Only the three that were there: nothing was written, and no unit was reserved.
    const open = await db.from('orders').where({ customer_user_id: s.user.id, status: 'placed' })
    assert.lengthOf(open, 3)
    assert.lengthOf(await db.from('inventory_reservations').where('variant_id', s.bm), 0)
    assert.deepEqual(await cartOfUser(s.user.id), s.cart)

    await db.table('shipments').insert({
      shop_order_id: ids[0],
      shop_id: s.w.shop.shopId,
      status: 'delivered',
      courier_name: 'Own delivery',
      attempt_count: 1,
      shipped_at: db.raw(`now() - interval '1 day'`),
      delivered_at: db.raw('now()'),
      return_window_ends_at: db.raw(`now() + interval '7 days'`),
    })
    const placed = await place(s.client, body)
    assert.equal(placed.status, 201, placed.text)
  })

  test('T-CHK-007 three open COD orders on the recipient phone, guests included, are 422; another phone is not counted', async ({
    assert,
  }) => {
    const s = await scenario()
    for (let n = 0; n < 3; n++) await openOrderOfPhone(s.w.shop.shopId, recipientPhoneHash())
    const body = placeBody(s.addressId, TOTAL, s.cart.version)
    const refused = await place(s.client, body)
    assert.equal(refused.status, 422, refused.text)
    assert.equal(refused.body.code, 'COD_LIMIT_EXCEEDED')
    assert.equal(refused.body.detail, OPEN_ORDERS_MESSAGE)
    await assertUntouched(assert, s)

    // An address with another recipient phone is another count.
    const elsewhere = await savedAddress(s.client, { recipient_phone: '9861234567' })
    const placed = await place(s.client, placeBody(elsewhere, TOTAL, s.cart.version))
    assert.equal(placed.status, 201, placed.text)
    const order = await orderByNumber(placed.body.data.number)
    assert.isFalse(Buffer.from(order.contact_phone_hash).equals(recipientPhoneHash()))
  })

  test('T-CHK-007 the open-order limit is read when the order is placed: a lower setting refuses the next one', async ({
    assert,
  }) => {
    const s = await scenario()
    await openOrderOfPhone(s.w.shop.shopId, recipientPhoneHash())
    await setSetting('cod_max_open_orders_per_customer', 1)
    const refused = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version))
    assert.equal(refused.status, 422, refused.text)
    assert.equal(refused.body.code, 'COD_LIMIT_EXCEEDED')
    await setSetting('cod_max_open_orders_per_customer', 2)
    const placed = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version))
    assert.equal(placed.status, 201, placed.text)
  })
})

test.group('T-SEC-003 T-SEC-006 T-CHK-014 who may place which order', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    return () => resetDeliveryFeeCache()
  })
  group.each.teardown(forgetMade)

  for (const member of ['shop_id', 'unit_price_minor', 'commission_rate_bp', 'grand_total_minor']) {
    test(`T-SEC-003 ${member} in the body is 422 unknown_field and places nothing`, async ({
      assert,
    }) => {
      const s = await scenario()
      const response = await place(
        s.client,
        placeBody(s.addressId, TOTAL, s.cart.version, {
          [member]: member === 'shop_id' ? s.w.shop.shopId : 1,
        })
      )
      assert.equal(response.status, 422, response.text)
      assert.equal(response.body.code, 'VALIDATION_FAILED')
      assert.deepEqual(response.body.errors, [
        { field: member, code: 'unknown_field', message: 'This field is not accepted.' },
      ])
      await assertUntouched(assert, s)
    })
  }

  test('T-SEC-003 a query parameter is 400, whatever the body', async ({ assert }) => {
    const s = await scenario()
    const response = await call(
      s.client,
      'POST',
      `${PLACE}?shop_id=${s.w.shop.shopId}`,
      placeBody(s.addressId, TOTAL, s.cart.version),
      { 'Idempotency-Key': key() }
    )
    assert.equal(response.status, 400, response.text)
    assert.equal(response.body.code, 'INVALID_QUERY_PARAMETER')
    await assertUntouched(assert, s)
  })

  test("T-SEC-006 another customer's address and the caller's own archived address are 404 with the body of an unknown one, and no order", async ({
    assert,
  }) => {
    const s = await scenario()
    const owner = await customer()
    const foreign = await savedAddress(owner.client)
    const archived = await savedAddress(s.client, { ...POKHARA, ward_no: 3, area_tole: 'Lakeside' })
    const removed = await call(s.client, 'DELETE', `${ADDRESSES}/${archived}`)
    assert.equal(removed.status, 204, removed.text)

    const missing = await place(s.client, placeBody(randomUUID(), TOTAL, s.cart.version))
    assert.equal(missing.status, 404, missing.text)
    assert.equal(missing.body.code, 'NOT_FOUND')
    for (const addressId of [foreign, archived]) {
      const response = await place(s.client, placeBody(addressId, TOTAL, s.cart.version))
      assert.equal(response.status, 404, response.text)
      assert.deepEqual(withoutRequestId(response.body), withoutRequestId(missing.body))
    }
    await assertUntouched(assert, s)
    assert.lengthOf(await db.from('orders').where('customer_user_id', owner.user.id), 0)
  })

  test('T-CHK-014 a pending_verification user is 403 EMAIL_NOT_VERIFIED and places nothing', async ({
    assert,
  }) => {
    const s = await scenario()
    const pending = await customer({ state: 'pending_verification' })
    const addressId = await savedAddress(pending.client)
    const response = await place(pending.client, placeBody(addressId, TOTAL, s.cart.version))
    assert.equal(response.status, 403, response.text)
    assert.equal(response.body.code, 'EMAIL_NOT_VERIFIED')
    assert.lengthOf(await db.from('orders').where('customer_user_id', pending.user.id), 0)
    assert.lengthOf(
      await db
        .from('idempotency_keys')
        .where({ actor_scope: pending.user.id, operation: 'placeOrder' }),
      0
    )
  })
})

test.group('T-CHK-014 the delivery fee of the order', (group) => {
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
      { provider_code: 'ncm', name: `PLACE ORIGIN ${next()}`, district_code: '306' },
      { provider_code: 'ncm', name: `PLACE DESTINATION ${next()}`, district_code: '405' },
    ])
    return accountId
  }

  test('T-CHK-021 the order is priced between the same branches as its quote, chosen by the saved address’s area', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    await bookingShop(w)
    const pickup = `PLACE PICKUP ${next()}`
    const lakeside = `PLACE LAKE ${next()}`
    await db.table('logistics_branches').insert([
      { provider_code: 'ncm', name: pickup, district_code: '306' },
      { provider_code: 'ncm', name: lakeside, district_code: '405', covered_areas: 'Baidam' },
    ])
    courier.script.assigned = [pickup]
    courier.script.rates = [{ ok: true, value: { chargeMinor: 18000 } }]
    const { client } = await customer()
    await addLine(client, bm, 1)
    const addressId = await savedAddress(client, { ...POKHARA, area_tole: 'Baidam, lake road' })

    const quoted = await quoteOf(client, addressId)
    assert.equal(quoted.status, 200, quoted.text)
    const response = await place(
      client,
      placeBody(addressId, 129900 + 18000, quoted.body.data.cart_version)
    )
    assert.equal(response.status, 201, response.text)
    // One provider call for both: a placement that chose other branches would have asked again.
    const asked = courier.calls.filter((entry) => entry.method === 'quoteRate')
    assert.lengthOf(asked, 1)
    assert.deepInclude(asked[0].args as object, {
      originBranchName: pickup,
      destinationBranchName: lakeside,
    })
  })

  test('T-CHK-014 the fee is the courier rate with the zone estimate when the courier quotes, and the order says so; the quote and the placement share one provider call', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    await bookingShop(w)
    courier.script.rates = [{ ok: true, value: { chargeMinor: 18000 } }]
    const { user, client } = await customer()
    await addLine(client, bm, 1)
    const addressId = await savedAddress(client, POKHARA)
    const cart = await cartOfUser(user.id)

    const quoted = await quoteOf(client, addressId)
    assert.equal(quoted.status, 200, quoted.text)
    assert.deepEqual(quoted.body.data.grand_total, npr(129900 + 18000))
    const response = await place(
      client,
      placeBody(addressId, 129900 + 18000, quoted.body.data.cart_version)
    )
    assert.equal(response.status, 201, response.text)
    assert.deepEqual(response.body.data.grand_total, npr(129900 + 18000))
    const order = await orderByNumber(response.body.data.number)
    const shopOrder = await db.from('shop_orders').where('order_id', order.id).firstOrFail()
    // The courier's charge is the fee, the zone's 2 to 5 days the estimate.
    assert.deepInclude(shopOrder, {
      shipping_fee_minor: 18000,
      shipping_fee_source: 'courier_rate',
      delivery_zone_code_snapshot: 'outside_valley',
      est_min_days_snapshot: 2,
      est_max_days_snapshot: 5,
      total_minor: 129900 + 18000,
    })
    assert.equal(order.shipping_district_code, '405')
    assert.equal(cart.version, 2)
    assert.lengthOf(quotes(), 1)
    assert.equal((quotes()[0].args as { serviceCode: string }).serviceCode, 'Door2Door')
  })

  test('T-CHK-014 a courier quote that fails is priced at the zone rate, and the order says zone_rate', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    await bookingShop(w)
    courier.script.rates = [
      { ok: false, error: { code: 'timeout', httpStatus: null, fields: [], retryable: false } },
    ]
    const { user, client } = await customer()
    await addLine(client, bm, 1)
    const addressId = await savedAddress(client, POKHARA)
    const cart = await cartOfUser(user.id)
    const response = await place(client, placeBody(addressId, 129900 + 15050, cart.version))
    assert.equal(response.status, 201, response.text)
    const order = await orderByNumber(response.body.data.number)
    const shopOrder = await db.from('shop_orders').where('order_id', order.id).firstOrFail()
    assert.deepInclude(shopOrder, {
      shipping_fee_minor: 15050,
      shipping_fee_source: 'zone_rate',
      delivery_zone_code_snapshot: 'outside_valley',
      est_min_days_snapshot: 2,
      est_max_days_snapshot: 5,
    })
    assert.lengthOf(quotes(), 1)
  })

  test('T-CHK-003 a stale cart_version is refused before the courier is asked, and so is a cart that is already converted', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    await bookingShop(w)
    courier.script.rates = [{ ok: true, value: { chargeMinor: 18000 } }]
    const { user, client } = await customer()
    await addLine(client, bm, 1)
    const addressId = await savedAddress(client, POKHARA)
    const cart = await cartOfUser(user.id)

    const stale = await place(client, placeBody(addressId, 129900 + 18000, cart.version + 1))
    assert.equal(stale.status, 409, stale.text)
    assert.equal(stale.body.code, 'CART_CHANGED')
    assert.lengthOf(quotes(), 0)

    const placed = await place(client, placeBody(addressId, 129900 + 18000, cart.version))
    assert.equal(placed.status, 201, placed.text)
    assert.lengthOf(quotes(), 1)
    const again = await place(client, placeBody(addressId, 129900 + 18000, cart.version))
    assert.equal(again.status, 409, again.text)
    assert.lengthOf(quotes(), 1)
    assert.lengthOf(await db.from('orders').where('customer_user_id', user.id), 1)
  })

  test('T-CHK-014 a refused account, a foreign address and a line already short ask no courier, and the short line is OUT_OF_STOCK before the delivery check', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    await bookingShop(w)
    courier.script.rates = [{ ok: true, value: { chargeMinor: 18000 } }]

    // An account without a mobile number: 422.
    const phoneless = await customer({ phone: false })
    await addLine(phoneless.client, bm, 1)
    const phonelessAddress = await savedAddress(phoneless.client, POKHARA)
    const phonelessCart = await cartOfUser(phoneless.user.id)
    const refused = await place(
      phoneless.client,
      placeBody(phonelessAddress, 129900 + 18000, phonelessCart.version)
    )
    assert.equal(refused.status, 422, refused.text)

    // Another customer's address: 404.
    const { user, client } = await customer()
    const lineId = await addLine(client, bm, 2)
    const cart = await cartOfUser(user.id)
    const foreign = await place(
      client,
      placeBody(phonelessAddress, 2 * 129900 + 18000, cart.version)
    )
    assert.equal(foreign.status, 404, foreign.text)

    // Black M had 2 to sell; one more is reserved elsewhere, so the line of 2 is short.
    await db.from('inventory_items').where('variant_id', bm).increment('reserved', 1)
    // To Pokhara the courier would price the fee; the cart already shows the line short, so it is not asked.
    const pokharaAddress = await savedAddress(client, POKHARA)
    const pokhara = await place(client, placeBody(pokharaAddress, 2 * 129900 + 18000, cart.version))
    assert.equal(pokhara.status, 409, pokhara.text)
    assert.equal(pokhara.body.code, 'OUT_OF_STOCK')
    assert.lengthOf(quotes(), 0)
    // The shop has no rate for the valley either, yet the stock refusal comes first.
    await db
      .from('shop_shipping_rates')
      .where({ shop_id: w.shop.shopId, zone_code: 'ktm_valley' })
      .delete()
    const addressId = await savedAddress(client)
    const short = await place(client, placeBody(addressId, 2 * 129900 + 10000, cart.version))
    assert.equal(short.status, 409, short.text)
    assert.equal(short.body.code, 'OUT_OF_STOCK')
    assert.deepEqual(short.body.errors, [
      {
        field: 'lines.0',
        code: 'insufficient_stock',
        message: `Only 1 left of ${TITLE}, Colour: Black / Size: M.`,
        cart_item_id: lineId,
        available: 1,
      },
    ])
    assert.lengthOf(quotes(), 0)
    assert.lengthOf(
      await db.from('orders').whereIn('customer_user_id', [user.id, phoneless.user.id]),
      0
    )
  })

  test('T-CHK-002 a courier rate that moved since the quote is PRICE_CHANGED with the new fee in the quote', async ({
    assert,
  }) => {
    const { w, bm } = await tee()
    await bookingShop(w)
    courier.script.rates = [{ ok: true, value: { chargeMinor: 18000 } }]
    const { user, client } = await customer()
    await addLine(client, bm, 1)
    const addressId = await savedAddress(client, POKHARA)
    const cart = await cartOfUser(user.id)
    // The customer reviewed 129900 + 15050 (the zone rate), and the courier now quotes 18000.
    const response = await place(client, placeBody(addressId, 129900 + 15050, cart.version))
    assert.equal(response.status, 409, response.text)
    assert.equal(response.body.code, 'PRICE_CHANGED')
    assert.deepEqual(response.body.quote.grand_total, npr(129900 + 18000))
    assert.lengthOf(await db.from('orders').where('customer_user_id', user.id), 0)
  })
})
