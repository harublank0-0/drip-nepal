import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { addCartItem } from '#modules/cart/actions/add_cart_item'
import {
  GUEST_CART_COOKIE,
  guestActorScope,
  guestTokenHash,
  newGuestToken,
} from '#modules/cart/queries'
import {
  placeOrder,
  type PlaceOrderGuestCommand,
  type PlaceOrderUserCommand,
} from '#modules/checkout/actions/place_order'
import type { PlacedOrder } from '#modules/checkout/domain/placement'
import { phoneBlindIndex } from '#modules/platform/crypto/blind_index'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { requestFingerprint, type IdempotencyScope } from '#modules/platform/idempotency'
import { clientNetwork, rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'
import {
  PLACE,
  addLine,
  cartCookies,
  cartOfToken,
  guestPlaceBody,
  setSetting,
} from '#tests/support/checkout'
import { world, type World } from '#tests/support/catalog'
import { commitWhileWaiting, purgeOwnerShop } from '#tests/support/concurrency'
import { key, send, signIn } from '#tests/support/courier_http'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { forgetKeys, guest, randomIPv4 } from '#tests/support/identity'
import { queued, useJobBoss } from '#tests/support/jobs'
import { captureLogs, type LogLine } from '#tests/support/logs'
import { publishedPlain, publishedTee, type Made } from '#tests/support/storefront_products'

/*
 * `placeOrder` where real commits matter (docs/10 §3.3; docs/05 §4.3 to §4.6,
 * §4.9; R1-S parts 4f-i and 4f-ii). The action is called directly for the races and every
 * call commits on its own pool connection, so the cart lock, the conditional
 * stock update, the idempotency key and the advisory lock of the recipient phone
 * are what keep the calls apart. A customer is a committed user with a mobile
 * number, one saved address in Kathmandu and a cart filled through
 * `addCartItem`; the shop and its products are made through the real draft,
 * variants, gallery and publish operations (`publishedTee`, `publishedPlain`), and
 * it delivers to Kathmandu at 10000.
 *
 * - T-INV-003: 20 customers with the last unit in their carts place at once, 100
 *   times (05 §4.9): exactly one order each time, the others 409 `OUT_OF_STOCK`
 *   with `available` 0, and `reserved` never above `on_hand`.
 * - T-CHK-004: the same key and body sent 5 times at once place one order and
 *   every answer is the 201 of the first, none 409 `IDEMPOTENCY_IN_PROGRESS`;
 *   and the same for a guest, whose key is scoped by the cart cookie (04a §15.2).
 * - T-CHK-016: with `guest_orders_per_network_hour` at 3, six guests of one client
 *   network place at once over HTTP (the cap lives in the controller): exactly
 *   three orders and three 429, and the key counts the three placed ones.
 * - T-CHK-009: two customers whose carts hold variants X and Y added in
 *   opposite order place at once, 200 times: no 500, no deadlock (not even the
 *   one `withTx` retries), and the stock and its journal as many reservations as
 *   there were placements; then the second case of 05 §4.4, different variants of
 *   the same two products P and Q in opposite order, whose listing jobs are sent
 *   in opposite order.
 * - T-CHK-008: a placement that fails after its jobs were sent, forced by a
 *   trigger that refuses the cart's conversion, is 500 `INTERNAL` and leaves no
 *   order, no job (neither the listing refresh nor the `notifications.dispatch` jobs
 *   of the order emails, R1-S part 4f-iii, told from other tests' by the request's
 *   own ID), no key, no reservation and the cart and the stock as they were; the
 *   same request goes through once the trigger is gone, and then its jobs stay.
 * - T-CHK-022: a guest's order waits for the lock on its cart while another request makes
 *   the same browser a cart in a store; the 201 keeps the cookie, which that cart needs.
 *
 * A customer's orders are marked completed after each round, so the COD limits
 * of the account and of the phone (05 §4.3 step 7) do not decide a round. After
 * each test the customers' rows, then the shop with its catalog and stock, are
 * deleted as the migrator (`purgeOwnerShop`).
 */

const PREFIX = 'conc-order-'
// 05 §4.9: the last-unit race is run 100 times; T-CHK-009 runs 200 times (05 §4.4).
const RACE_RUNS = 100
const RACE_BUYERS = 20
const LOCK_ORDER_RUNS = 200
const DUPLICATES = 5
const PHONE_BUYERS = 5
const PHONE_RUNS = 20
// T-CHK-016: the cap of placed guest orders per client network and hour, and the guests who race for it.
const CAP = 3
const CROWD = 6

type Buyer = { userId: string; email: string; addressId: string }

let shop: World | null = null
let tees: [Made, Made] | null = null
let plain: Made | null = null
const buyers: Buyer[] = []
let sequence = 0

// The shop of every test of this file, made once: two tees (variants BM, BL, WM each) and a plain watch.
async function buildShop() {
  const made = await world()
  shop = made
  const first = await publishedTee(made)
  const second = await publishedTee(made)
  tees = [first, second]
  plain = await publishedPlain(made, { priceMinor: 129900, onHand: 1 })
  // Plenty of stock for the lock-order races; they count what they reserve.
  await setStock([...first.variants.values(), ...second.variants.values()], 1000)
}

const theTees = () => tees!
const thePlain = () => plain!

const setStock = (variantIds: string[], onHand: number) =>
  db
    .from('inventory_items')
    .whereIn('variant_id', variantIds)
    .update({ on_hand: onHand, reserved: 0 })

async function stockOf(variantId: string) {
  const row = await db.from('inventory_items').where('variant_id', variantId).firstOrFail()
  return { onHand: row.on_hand as number, reserved: row.reserved as number }
}

// The units the journal says were reserved for these variants.
async function journaledReserve(variantIds: string[]) {
  const row = await db
    .from('inventory_movements')
    .where('kind', 'reserve')
    .whereIn('variant_id', variantIds)
    .sum('reserved_delta as reserved')
    .first()
  return Number(row?.reserved ?? 0)
}

/*
 * A committed customer: an active user with a mobile number of their own, and a saved address whose
 * recipient phone is that number, or `recipientE164` when given (several customers sending to one phone).
 */
async function newBuyer(label: string, recipientE164?: string): Promise<Buyer> {
  sequence += 1
  const e164 = `+97798000${String(10000 + sequence).padStart(5, '0')}`
  const recipient = recipientE164 ?? e164
  const [user] = await db
    .table('users')
    .insert({
      email: `${PREFIX}${label}-${randomUUID()}@example.com`,
      full_name: 'Sita Shrestha',
      password_hash: 'x',
      status: 'active',
      email_verified_at: db.raw('now()'),
      phone_enc: encryptField(e164, 'users.phone_enc'),
      phone_hash: phoneBlindIndex(e164),
      phone_last4: e164.slice(-4),
    })
    .returning(['id', 'email'])
  const [address] = await db
    .table('user_addresses')
    .insert({
      user_id: user.id,
      label: 'Home',
      recipient_name_enc: encryptField('Sita Shrestha', 'user_addresses.recipient_name_enc'),
      recipient_phone_enc: encryptField(recipient, 'user_addresses.recipient_phone_enc'),
      recipient_phone_last4: recipient.slice(-4),
      province_code: '3',
      district_code: '306',
      local_level_code: '30608',
      ward_no: 5,
      area_tole_enc: encryptField('Thamel', 'user_addresses.area_tole_enc'),
      is_default: true,
    })
    .returning('id')
  const buyer = {
    userId: user.id as string,
    email: user.email as string,
    addressId: address.id as string,
  }
  buyers.push(buyer)
  return buyer
}

// The customer's active cart, made with one unit of each variant in this order if they have none; its version.
async function stockedCart(buyer: Buyer, variantIds: string[]) {
  const owner = { kind: 'user', userId: buyer.userId } as const
  const existing = await db.from('carts').where({ user_id: buyer.userId, status: 'active' }).first()
  if (!existing) {
    for (const variantId of variantIds) await addCartItem(owner, { variantId, quantity: 1 })
  }
  const cart = await db
    .from('carts')
    .where({ user_id: buyer.userId, status: 'active' })
    .firstOrFail()
  return cart.version as number
}

// What the quote would say: the variants' prices and the valley's fee of 10000, for one shop.
async function totalOf(variantIds: string[]) {
  const rows = await db.from('product_variants').whereIn('id', variantIds).select('price_minor')
  return rows.reduce((sum, row) => sum + (row.price_minor as number), 0) + 10000
}

function commandFor(buyer: Buyer, total: number, version: number): PlaceOrderUserCommand {
  return {
    kind: 'user',
    shopId: null,
    userId: buyer.userId,
    account: { status: 'active', emailVerified: true, hasPhone: true, email: buyer.email },
    addressId: buyer.addressId,
    paymentMethod: 'cod',
    expectedGrandTotalMinor: total,
    cartVersion: version,
    customerNote: null,
  }
}

function scopeFor(
  buyer: Buyer,
  idempotencyKey: string,
  command: PlaceOrderUserCommand
): IdempotencyScope {
  return {
    actorScope: buyer.userId,
    operation: 'placeOrder',
    key: idempotencyKey,
    fingerprint: requestFingerprint({
      method: 'POST',
      route: '/api/v1/checkout/orders',
      params: {},
      body: {
        address_id: command.addressId,
        payment_method: command.paymentMethod,
        expected_grand_total_minor: command.expectedGrandTotalMinor,
        cart_version: command.cartVersion,
        customer_note: null,
      },
    }),
    ttlHours: 72,
  }
}

// One call of the action as the controller makes it: a key of its own unless one is given.
function place(buyer: Buyer, total: number, version: number, scope?: IdempotencyScope) {
  const command = commandFor(buyer, total, version)
  return placeOrder(command, {
    requestId: null,
    ipHash: null,
    idempotency: scope ?? scopeFor(buyer, randomUUID(), command),
    present: (placed: PlacedOrder) => ({ data: placed }),
  })
}

// The rejection reasons of settled calls, for a failure message.
const reasons = (results: PromiseSettledResult<unknown>[]) =>
  results
    .flatMap((result) => (result.status === 'rejected' ? [String(result.reason)] : []))
    .join('; ')

function problemOf(reason: unknown) {
  return reason instanceof DomainError
    ? { code: reason.problemCode, errors: reason.options.errors ?? [] }
    : null
}

// The lines `withTx` logs when it retries a deadlock: none may exist.
const deadlocks = (lines: LogLine[]) =>
  lines.filter((line) => line.fields.event === 'db.deadlock_retry')

// The orders of the customers stop counting against the COD limits: a customer may win again.
const completeOrders = (ids: string[]) =>
  db
    .from('orders')
    .whereIn('customer_user_id', ids)
    .where('status', 'placed')
    .update({ status: 'completed' })

const idsOf = (list: Buyer[]) => list.map((buyer) => buyer.userId)

/*
 * The `notifications.dispatch` jobs the placements of these orders sent: committed, with no worker
 * to take them, they would stay queued for the email tests that expect an empty queue (T-NOT-001).
 */
async function dropEmailJobs(trx: TransactionClientContract, orderRows: { id: string }[]) {
  const orderIds = orderRows.map((row) => row.id)
  if (orderIds.length === 0) return
  const shopOrders: { id: string }[] = await trx
    .from('shop_orders')
    .whereIn('order_id', orderIds)
    .select('id')
  await trx.rawQuery(
    `DELETE FROM pgboss.job WHERE name = 'notifications.dispatch'
       AND (data->>'order_id' = ANY(?::text[]) OR data->>'shop_order_id' = ANY(?::text[]))`,
    [orderIds, shopOrders.map((row) => row.id)]
  )
}

// Deletes the customers' rows, in the order the keys allow, as the migrator with the retention exemption.
async function purgeBuyers() {
  if (buyers.length === 0) return
  const ids = idsOf(buyers.splice(0))
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.rawQuery(`SET LOCAL dripnepal.retention_purge = 'on'`)
    const orders = () => trx.from('orders').whereIn('customer_user_id', ids).select('id')
    await dropEmailJobs(trx, await orders())
    await trx.from('payment_allocations').whereIn('order_id', orders()).delete()
    await trx.from('payments').whereIn('order_id', orders()).delete()
    await trx.from('inventory_reservations').whereIn('order_id', orders()).delete()
    await trx.from('inventory_movements').whereIn('actor_user_id', ids).delete()
    await trx.from('order_events').whereIn('order_id', orders()).delete()
    await trx.from('order_items').whereIn('order_id', orders()).delete()
    await trx.from('shop_orders').whereIn('order_id', orders()).delete()
    await trx.from('orders').whereIn('customer_user_id', ids).delete()
    await trx.from('audit_logs').whereIn('actor_user_id', ids).delete()
    await trx.from('idempotency_keys').whereIn('actor_scope', ids).delete()
    await trx.from('carts').whereIn('user_id', ids).delete()
    await trx.from('user_addresses').whereIn('user_id', ids).delete()
    await trx.from('sessions').whereIn('user_id', ids).delete()
    await trx.from('users').whereIn('id', ids).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  for (const id of ids) await forgetKeys('place_order', id)
}

type GuestBuyer = { token: string; hash: Buffer; phone: string }

const guestBuyers: GuestBuyer[] = []

// A guest with a token (a new one unless given) and a Nepal mobile number of their own.
function newGuestBuyer(token = newGuestToken()): GuestBuyer {
  sequence += 1
  const buyer = {
    token,
    hash: guestTokenHash(token) as Buffer,
    phone: `+977982${String(1000000 + sequence).slice(-7)}`,
  }
  guestBuyers.push(buyer)
  return buyer
}

// The guest's cart with one unit of `variantId`, made as `addCartItem` makes it; its version.
async function guestCart(buyer: GuestBuyer, variantId: string) {
  await addCartItem({ kind: 'guest', tokenHash: buyer.hash }, { variantId, quantity: 1 })
  const cart = await cartOfToken(buyer.token)
  return cart.version
}

const CONTACT_PLACE = {
  provinceCode: '3',
  districtCode: '306',
  localLevelCode: '30608',
  wardNo: 5,
  areaTole: 'Thamel',
  streetLandmark: null,
}

function guestCommand(buyer: GuestBuyer, total: number, version: number): PlaceOrderGuestCommand {
  return {
    kind: 'guest',
    shopId: null,
    tokenHash: buyer.hash,
    contact: { name: 'Sita Shrestha', phoneE164: buyer.phone, email: null },
    place: CONTACT_PLACE,
    paymentMethod: 'cod',
    expectedGrandTotalMinor: total,
    cartVersion: version,
    customerNote: null,
  }
}

// The key of a guest's request, scoped by the cart token as the controller scopes it.
function guestScopeFor(buyer: GuestBuyer, idempotencyKey: string): IdempotencyScope {
  return {
    actorScope: guestActorScope(buyer.hash),
    operation: 'placeOrder',
    key: idempotencyKey,
    fingerprint: requestFingerprint({
      method: 'POST',
      route: '/api/v1/checkout/orders',
      params: {},
      body: { guest: buyer.phone },
    }),
    ttlHours: 72,
  }
}

const ordersOfGuests = (list: GuestBuyer[]) =>
  db
    .from('orders')
    .whereNull('customer_user_id')
    .whereIn(
      'contact_phone_hash',
      list.map((buyer) => phoneBlindIndex(buyer.phone))
    )

// Deletes the guests' rows, in the order the keys allow, as the migrator with the retention exemption.
async function purgeGuests() {
  if (guestBuyers.length === 0) return
  const list = guestBuyers.splice(0)
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.rawQuery(`SET LOCAL dripnepal.retention_purge = 'on'`)
    const hashes = list.map((buyer) => phoneBlindIndex(buyer.phone))
    const orders = () =>
      trx.from('orders').whereNull('customer_user_id').whereIn('contact_phone_hash', hashes)
    const orderIds = () => orders().select('id')
    await dropEmailJobs(trx, await orderIds())
    const reservationIds = () =>
      trx.from('inventory_reservations').whereIn('order_id', orderIds()).select(trx.raw('id::text'))
    await trx
      .from('audit_logs')
      .where('action', 'order.place')
      .whereIn('subject_id', orders().select(trx.raw('id::text')))
      .delete()
    await trx.from('inventory_movements').whereIn('reference_id', reservationIds()).delete()
    await trx.from('payment_allocations').whereIn('order_id', orderIds()).delete()
    await trx.from('payments').whereIn('order_id', orderIds()).delete()
    await trx.from('inventory_reservations').whereIn('order_id', orderIds()).delete()
    await trx.from('order_events').whereIn('order_id', orderIds()).delete()
    await trx.from('order_items').whereIn('order_id', orderIds()).delete()
    await trx.from('shop_orders').whereIn('order_id', orderIds()).delete()
    await orders().delete()
    await trx
      .from('idempotency_keys')
      .whereIn(
        'actor_scope',
        list.map((buyer) => guestActorScope(buyer.hash))
      )
      .delete()
    await trx
      .from('carts')
      .whereIn(
        'guest_token_hash',
        list.map((buyer) => buyer.hash)
      )
      .delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  for (const buyer of list) {
    await forgetKeys('cart_add', buyer.hash.toString('hex'))
    await forgetKeys('cart_guest', buyer.hash.toString('hex'))
  }
}

// The shop, its delivery settings and everything it holds.
async function purgeShop() {
  if (!shop) return
  const made = shop
  shop = null
  tees = null
  plain = null
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('shop_delivery_coverage').where('shop_id', made.shop.shopId).delete()
    await trx.from('shop_shipping_rates').where('shop_id', made.shop.shopId).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(made.shop)
}

test.group(
  'T-INV-003 T-CHK-004 T-CHK-007 T-CHK-008 T-CHK-009 T-CHK-016 T-CHK-022 placeOrder against other placements',
  (group) => {
    group.setup(async () => {
      await useJobBoss()
      await buildShop()
      return purgeShop
    })
    group.each.teardown(purgeBuyers)
    group.each.teardown(purgeGuests)

    test(`T-INV-003 ${RACE_BUYERS} customers place the last unit at once, ${RACE_RUNS} times: one order each time, the others 409 OUT_OF_STOCK with available 0, and reserved never above on_hand`, async ({
      assert,
    }) => {
      const variantId = thePlain().variants.get('PL')!
      const total = await totalOf([variantId])
      const crowd = await Promise.all(
        Array.from({ length: RACE_BUYERS }, (_, n) => newBuyer(`race-${n}`))
      )
      const ids = idsOf(crowd)
      const logs = await captureLogs(async () => {
        for (let run = 0; run < RACE_RUNS; run++) {
          await setStock([variantId], 1)
          const versions = await Promise.all(crowd.map((buyer) => stockedCart(buyer, [variantId])))
          const results = await Promise.allSettled(
            crowd.map((buyer, index) => place(buyer, total, versions[index]))
          )
          const won = results.filter((result) => result.status === 'fulfilled')
          assert.lengthOf(won, 1, `run ${run}: ${reasons(results)}`)
          for (const result of results) {
            if (result.status === 'fulfilled') {
              assert.equal(result.value.status, 201)
              continue
            }
            const problem = problemOf(result.reason)
            assert.isNotNull(problem, `run ${run}: ${String(result.reason)}`)
            assert.equal(problem!.code, 'OUT_OF_STOCK', `run ${run}`)
            assert.deepInclude(problem!.errors[0], {
              field: 'lines.0',
              code: 'insufficient_stock',
              available: 0,
            })
          }
          const stock = await stockOf(variantId)
          assert.equal(stock.reserved, 1, `run ${run}: reserved`)
          assert.isAtMost(stock.reserved, stock.onHand, `run ${run}: reserved above on_hand`)
          const placed = await db
            .from('orders')
            .whereIn('customer_user_id', ids)
            .where('status', 'placed')
          assert.lengthOf(placed, 1, `run ${run}: orders`)
          await completeOrders(ids)
        }
      })
      assert.lengthOf(deadlocks(logs), 0)
    }).timeout(600_000)

    test(`T-CHK-004 the same key and body sent ${DUPLICATES} times at once place one order, and every answer is the 201 of the first`, async ({
      assert,
    }) => {
      const variantId = thePlain().variants.get('PL')!
      await setStock([variantId], 5)
      const buyer = await newBuyer('duplicates')
      const version = await stockedCart(buyer, [variantId])
      const total = await totalOf([variantId])
      const command = commandFor(buyer, total, version)
      const scope = scopeFor(buyer, randomUUID(), command)

      const results = await Promise.allSettled(
        Array.from({ length: DUPLICATES }, () => place(buyer, total, version, scope))
      )
      assert.equal(reasons(results), '')
      const answers = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      )
      assert.lengthOf(answers, DUPLICATES)
      assert.deepEqual(
        answers.map((answer) => answer.status),
        Array.from({ length: DUPLICATES }, () => 201)
      )
      const numbers = new Set(answers.map((answer) => answer.body.data.number))
      assert.equal(numbers.size, 1)
      // One request did the work; the others were answered from the key it stored.
      assert.equal(answers.filter((answer) => !answer.replayed).length, 1)

      const orders = await db.from('orders').where('customer_user_id', buyer.userId)
      assert.lengthOf(orders, 1)
      assert.equal(orders[0].number, [...numbers][0])
      assert.deepEqual(await stockOf(variantId), { onHand: 5, reserved: 1 })
      const reservations = await db.from('inventory_reservations').where('order_id', orders[0].id)
      assert.lengthOf(reservations, 1)
      const keys = await db
        .from('idempotency_keys')
        .where({ actor_scope: buyer.userId, operation: 'placeOrder' })
      assert.lengthOf(keys, 1)
    })

    test(`T-CHK-004 the same key, body and cart cookie of a guest sent ${DUPLICATES} times at once place one order, and every answer is the 201 of the first`, async ({
      assert,
    }) => {
      const variantId = thePlain().variants.get('PL')!
      await setStock([variantId], 5)
      const buyer = newGuestBuyer()
      const version = await guestCart(buyer, variantId)
      const total = await totalOf([variantId])
      const scope = guestScopeFor(buyer, randomUUID())
      const placeAsGuest = () =>
        placeOrder(guestCommand(buyer, total, version), {
          requestId: null,
          ipHash: null,
          idempotency: scope,
          present: (placed: PlacedOrder) => ({ data: placed }),
        })

      const results = await Promise.allSettled(Array.from({ length: DUPLICATES }, placeAsGuest))
      assert.equal(reasons(results), '')
      const answers = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : []
      )
      assert.lengthOf(answers, DUPLICATES)
      assert.deepEqual(
        answers.map((answer) => answer.status),
        Array.from({ length: DUPLICATES }, () => 201)
      )
      const numbers = new Set(answers.map((answer) => answer.body.data.number))
      assert.equal(numbers.size, 1)
      assert.equal(answers.filter((answer) => !answer.replayed).length, 1)

      const orders = await ordersOfGuests([buyer])
      assert.lengthOf(orders, 1)
      assert.equal(orders[0].number, [...numbers][0])
      assert.deepEqual(await stockOf(variantId), { onHand: 5, reserved: 1 })
      const reservations = await db.from('inventory_reservations').where('order_id', orders[0].id)
      assert.lengthOf(reservations, 1)
      const keys = await db
        .from('idempotency_keys')
        .where({ actor_scope: guestActorScope(buyer.hash), operation: 'placeOrder' })
      assert.lengthOf(keys, 1)
    })

    test(`T-CHK-016 with guest_orders_per_network_hour at ${CAP}, ${CROWD} guests of one client network place at once: exactly ${CAP} orders and ${CROWD - CAP} answers 429, and the key counts the ${CAP} placed`, async ({
      assert,
    }) => {
      const variantId = thePlain().variants.get('PL')!
      await setStock([variantId], 20)
      const total = await totalOf([variantId])
      const ip = randomIPv4()
      const net = clientNetwork(ip)
      // Six browsers, each with a session, a cart cookie and a cart of one unit, on one client network.
      const crowd = await Promise.all(
        Array.from({ length: CROWD }, async () => {
          const client = await guest(ip)
          await addLine(client, variantId, 1)
          // The token the cart cookie holds; the teardown deletes the rows of it, placed or not.
          const buyer = newGuestBuyer(client.browser.cookie(GUEST_CART_COOKIE))
          const cart = await cartOfToken(buyer.token)
          return { client, buyer, version: cart.version }
        })
      )
      await setSetting('guest_orders_per_network_hour', CAP)
      try {
        const answers = await Promise.all(
          crowd.map(({ client, buyer, version }) =>
            send(
              client.browser,
              'POST',
              PLACE,
              guestPlaceBody(total, version, {
                guest: {
                  name: 'Sita Shrestha',
                  phone: buyer.phone.slice('+977'.length),
                  age_confirmed: true,
                },
              }),
              { 'Idempotency-Key': key(), 'X-Forwarded-For': ip }
            )
          )
        )
        const statuses = answers.map((answer) => answer.status).sort()
        assert.deepEqual(
          statuses,
          [
            ...Array.from({ length: CAP }, () => 201),
            ...Array.from({ length: CROWD - CAP }, () => 429),
          ],
          answers.map((answer) => answer.text).join('; ')
        )
        for (const answer of answers.filter((entry) => entry.status === 429)) {
          assert.equal(answer.body.code, 'RATE_LIMITED')
        }
        const orders = await ordersOfGuests(crowd.map(({ buyer }) => buyer))
        assert.lengthOf(orders, CAP)
        // Every refused attempt gave its point back, so the key stands at the placed orders.
        const state = await rateLimiter('guest_orders').get(rateLimitKey('guest_orders', net))
        assert.equal(state?.consumed, CAP)
        const stock = await stockOf(variantId)
        assert.equal(stock.reserved, CAP)
      } finally {
        await setSetting('guest_orders_per_network_hour', 30)
        await forgetKeys('guest_orders', net)
        await forgetKeys('place_order_guest', net)
        await forgetKeys('cart_guest_ip', net)
      }
    })

    test('T-CHK-022 a guest order keeps the cookie when another tab makes a cart in a store while the order is placed', async ({
      assert,
    }) => {
      const variantId = thePlain().variants.get('PL')!
      await setStock([variantId], 20)
      const total = await totalOf([variantId])
      const ip = randomIPv4()
      const net = clientNetwork(ip)
      const client = await guest(ip)
      await addLine(client, variantId, 1)
      const buyer = newGuestBuyer(client.browser.cookie(GUEST_CART_COOKIE))
      const cart = await cartOfToken(buyer.token)
      const storeId = shop!.shop.shopId
      try {
        const placed = await commitWhileWaiting(await db.transaction(), {
          // The order's admission has read one cart, its own, before it waits for that cart's lock.
          write: async (other) => {
            await other.rawQuery('SELECT id FROM carts WHERE id = ? FOR UPDATE', [cart.id])
            await other.rawQuery(
              `INSERT INTO carts (guest_token_hash, shop_id, expires_at)
               VALUES (?, ?, now() + interval '30 days')`,
              [buyer.hash, storeId]
            )
          },
          request: () =>
            send(
              client.browser,
              'POST',
              PLACE,
              guestPlaceBody(total, cart.version, {
                guest: {
                  name: 'Sita Shrestha',
                  phone: buyer.phone.slice('+977'.length),
                  age_confirmed: true,
                },
              }),
              { 'Idempotency-Key': key(), 'X-Forwarded-For': ip }
            ),
          relation: 'carts',
        })
        assert.equal(placed.status, 201, placed.text)
        const left = await db
          .from('carts')
          .where({ guest_token_hash: buyer.hash, status: 'active' })
          .select('shop_id')
        assert.deepEqual(left, [{ shop_id: storeId }])
        assert.lengthOf(cartCookies(placed), 0, 'the cookie still names the cart in the store')
      } finally {
        await forgetKeys('guest_orders', net)
        await forgetKeys('place_order_guest', net)
        await forgetKeys('cart_guest_ip', net)
      }
    })

    const LOCK_ORDER_CASES: {
      label: string
      // The variants of the first and the second customer's carts, in the order each adds them.
      carts: () => [string[], string[]]
    }[] = [
      {
        label: 'X and Y added in opposite order',
        carts: () => {
          const [p, q] = theTees()
          const x = p.variants.get('BM')!
          const y = q.variants.get('BM')!
          return [
            [x, y],
            [y, x],
          ]
        },
      },
      {
        label: 'different variants of the same two products P and Q, in opposite product order',
        carts: () => {
          const [p, q] = theTees()
          return [
            [p.variants.get('BM')!, q.variants.get('BM')!],
            [q.variants.get('WM')!, p.variants.get('WM')!],
          ]
        },
      },
    ]

    for (const { label, carts } of LOCK_ORDER_CASES) {
      test(`T-CHK-009 two customers with ${label} place at once, ${LOCK_ORDER_RUNS} times: both orders every time, no deadlock, and the stock is what was reserved`, async ({
        assert,
      }) => {
        const [first, second] = carts()
        const involved = [...new Set([...first, ...second])]
        await setStock(involved, 1000)
        const journalBefore = await journaledReserve(involved)
        const one = await newBuyer('first')
        const two = await newBuyer('second')
        const totals = [await totalOf(first), await totalOf(second)]
        const logs = await captureLogs(async () => {
          for (let run = 0; run < LOCK_ORDER_RUNS; run++) {
            const versions = [await stockedCart(one, first), await stockedCart(two, second)]
            const results = await Promise.allSettled([
              place(one, totals[0], versions[0]),
              place(two, totals[1], versions[1]),
            ])
            assert.equal(reasons(results), '', `run ${run}`)
            await completeOrders(idsOf([one, two]))
          }
        })
        assert.lengthOf(deadlocks(logs), 0)

        // Each customer reserved their two variants once a run, and the journal says the same.
        const reserved = await Promise.all(involved.map(async (variantId) => stockOf(variantId)))
        const units = reserved.reduce((sum, stock) => sum + stock.reserved, 0)
        assert.equal(units, LOCK_ORDER_RUNS * 4)
        const journaled = await journaledReserve(involved)
        assert.equal(journaled - journalBefore, LOCK_ORDER_RUNS * 4)
      }).timeout(600_000)
    }

    test(`T-CHK-007 ${PHONE_BUYERS} customers whose addresses share one recipient phone place at once while that phone has one open COD order left, ${PHONE_RUNS} times: one order each time, the others 422 COD_LIMIT_EXCEEDED`, async ({
      assert,
    }) => {
      const variantId = theTees()[0].variants.get('BM')!
      const shared = '+9779812345670'
      const senders = await Promise.all(
        Array.from({ length: PHONE_BUYERS }, (_, n) => newBuyer(`phone-${n}`, shared))
      )
      // One open COD order allowed per phone (and per account): the advisory lock on the phone
      // (05 §4.4 level 2) must let exactly one of them through each time.
      await setSetting('cod_max_open_orders_per_customer', 1)
      try {
        for (let run = 0; run < PHONE_RUNS; run++) {
          const versions = await Promise.all(
            senders.map((buyer) => stockedCart(buyer, [variantId]))
          )
          const total = await totalOf([variantId])
          const results = await Promise.allSettled(
            senders.map((buyer, n) => place(buyer, total, versions[n]))
          )
          const won = results.filter((result) => result.status === 'fulfilled')
          assert.lengthOf(won, 1, `run ${run}: ${reasons(results)}`)
          for (const result of results) {
            if (result.status === 'rejected') {
              assert.equal(
                problemOf(result.reason)?.code,
                'COD_LIMIT_EXCEEDED',
                String(result.reason)
              )
            }
          }
          await completeOrders(idsOf(senders))
        }
      } finally {
        await setSetting('cod_max_open_orders_per_customer', 3)
      }
    }).timeout(600_000)

    test('T-CHK-008 a placement that fails after its jobs were sent rolls them back with the order: 500, no order, no job, no key, no reservation, and the retry goes through', async ({
      assert,
    }) => {
      const variantId = thePlain().variants.get('PL')!
      const productId = thePlain().productId
      await setStock([variantId], 5)
      const buyer = await newBuyer('rollback')
      const version = await stockedCart(buyer, [variantId])
      const total = await totalOf([variantId])
      const browser = await signIn(buyer.userId)
      const idempotencyKey = key()
      // The request's own ID is in every job it sends, which tells this test's jobs from any other's.
      const requestId = `req-${randomUUID()}`
      const body = {
        address_id: buyer.addressId,
        payment_method: 'cod',
        expected_grand_total_minor: total,
        cart_version: version,
        customer_note: null,
      }
      const sendOrder = () =>
        send(browser, 'POST', PLACE, body, {
          'Idempotency-Key': idempotencyKey,
          'X-Forwarded-For': randomIPv4(),
          'X-Request-Id': requestId,
        })
      const refreshJobs = async () => {
        const jobs = await queued<{ product_id: string }>('catalog.refresh_listing')
        return jobs.filter((job) => job.data.product_id === productId).length
      }
      // The email jobs of part 4f-iii that this test's request sent: `order.placed`, and
      // `shop_order.placed` for each shop order.
      const emailJobs = async () => {
        const jobs = await queued<Record<string, unknown>>('notifications.dispatch')
        return jobs
          .map((job) => job.data)
          .filter(
            (job) =>
              ['order.placed', 'shop_order.placed'].includes(String(job.event)) &&
              job.request_id === requestId
          )
      }
      const before = await refreshJobs()
      assert.lengthOf(await emailJobs(), 0)

      // A trigger that refuses the cart's conversion, the last statement of the transaction: everything
      // before it, the job sends included, is already done when it fails.
      const migrator = db.connection(MIGRATOR_CONNECTION)
      await migrator.rawQuery(`
      CREATE FUNCTION t_chk_008_refuse_convert() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'converted' THEN
          RAISE EXCEPTION 'T-CHK-008 forced failure after the jobs were sent';
        END IF;
        RETURN NEW;
      END $$
    `)
      await migrator.rawQuery(`
      CREATE TRIGGER t_chk_008_refuse_convert BEFORE UPDATE OF status ON carts
        FOR EACH ROW EXECUTE FUNCTION t_chk_008_refuse_convert()
    `)
      try {
        const failed = await sendOrder()
        assert.equal(failed.status, 500, failed.text)
        assert.equal(failed.body.code, 'INTERNAL')
        assert.notInclude(failed.text, 'T-CHK-008')
        assert.lengthOf(await db.from('orders').where('customer_user_id', buyer.userId), 0)
        assert.equal(await refreshJobs(), before)
        assert.lengthOf(await emailJobs(), 0)
        assert.lengthOf(
          await db
            .from('idempotency_keys')
            .where({ actor_scope: buyer.userId, operation: 'placeOrder' }),
          0
        )
        assert.lengthOf(await db.from('inventory_reservations').where('variant_id', variantId), 0)
        assert.deepEqual(await stockOf(variantId), { onHand: 5, reserved: 0 })
        const cart = await db.from('carts').where({ user_id: buyer.userId }).firstOrFail()
        assert.equal(cart.status, 'active')
        assert.equal(cart.version, version)
      } finally {
        await migrator.rawQuery(`DROP TRIGGER IF EXISTS t_chk_008_refuse_convert ON carts`)
        await migrator.rawQuery(`DROP FUNCTION IF EXISTS t_chk_008_refuse_convert()`)
      }

      // Without the trigger the same request, with the same key, places the order and its job stays.
      const retried = await sendOrder()
      assert.equal(retried.status, 201, retried.text)
      const orders = await db.from('orders').where('customer_user_id', buyer.userId)
      assert.lengthOf(orders, 1)
      assert.equal(await refreshJobs(), before + 1)
      // The shop's one shop order: one email job for the customer and one for the shop.
      const shopOrders = await db.from('shop_orders').where('order_id', orders[0].id)
      assert.lengthOf(shopOrders, 1)
      assert.sameDeepMembers(await emailJobs(), [
        {
          event: 'order.placed',
          order_id: orders[0].id,
          request_id: requestId,
          causation_id: null,
        },
        {
          event: 'shop_order.placed',
          shop_order_id: shopOrders[0].id,
          request_id: requestId,
          causation_id: null,
        },
      ])
      assert.deepEqual(await stockOf(variantId), { onHand: 5, reserved: 1 })
    })
  }
)
