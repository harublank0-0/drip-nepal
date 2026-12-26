import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { addCartItem } from '#modules/cart/actions/add_cart_item'
import { placeOrder, PriceChanged } from '#modules/checkout/actions/place_order'
import { acceptShopOrder } from '#modules/orders/actions/accept_shop_order'
import { bookCourierShipment } from '#modules/orders/actions/book_courier_shipment'
import { cancelShopOrderByCustomer } from '#modules/orders/actions/cancel_shop_order'
import { recordCodCollection } from '#modules/orders/actions/record_cod_collection'
import {
  recordFulfillmentEvent,
  type FulfillmentEventCommand,
} from '#modules/orders/actions/record_fulfillment_event'
import { rejectShopOrder } from '#modules/orders/actions/reject_shop_order'
import { autoComplete } from '#modules/orders/jobs/auto_complete'
import { bookCourierShipmentJob } from '#modules/orders/jobs/book_courier_shipment'
import { processCourierEventJob } from '#modules/orders/jobs/process_courier_event'
import type { Actor } from '#modules/platform/actor'
import { phoneBlindIndex } from '#modules/platform/crypto/blind_index'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { world, type World } from '#tests/support/catalog'
import {
  ensureBranches,
  fakeCourier,
  insertEncryptedPickupAddress,
  insertNcmAccount,
  NO_RETURN,
  reading,
  type FakeCourier,
} from '#tests/support/courier'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { FIRST_TRY, useJobBoss } from '#tests/support/jobs'
import { publishedTee } from '#tests/support/storefront_products'

/*
 * T-PAY-012: money and units neither appear, disappear nor count twice, whatever happens to an order
 * and in whatever order (docs/05 §3 to §6; scripts/integrity/money_and_stock.sql has the rules).
 *
 * Customers place orders of one or two shops through the real `placeOrder`, all at once for the same
 * few variants. Then, round after round, every shop order gets two or three steps at the same moment,
 * drawn at random: accept, reject some or all, the customer's cancellation, pack, ship, book a courier
 * and its answer, the courier's updates, delivery, a failed try, the way back, the cash, and completion. Most
 * are refused, since an order can only go one way; a refusal must be a `DomainError` and change nothing.
 * After each round every rule holds for both shops. One shop ships its parcels itself, the other
 * books them with a scripted courier. A few orders of each shop walk a fixed way beside the crowd
 * (`ROUTES`), so every run has orders that were delivered and paid, sent back, rejected and cancelled.
 *
 * The draws come from a seed, printed when a run fails; `MONEY_SEED=<n>` repeats them. Each order and
 * step has a generator of its own, so what the machine runs first does not change a draw; which of
 * two calls wins is still the machine's.
 *
 * The second test breaks each rule on purpose, in a transaction that is rolled back, so a rule that
 * could not see its fault would fail here.
 */

const SEED = Number(process.env.MONEY_SEED ?? Date.now() % 1_000_000)
const ORDERS = 30
const ROUNDS = 14

// mulberry32: a small generator with a seed.
function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type Chance = () => number
const draw = random(SEED)
const ownChance = (): Chance => random(Math.floor(draw() * 4294967296))
const below = (limit: number, chance: Chance) => Math.floor(chance() * limit)
const pick = <T>(from: readonly T[], chance: Chance) => from[below(from.length, chance)]

type Shop = { w: World; variants: string[]; courier: Courier | null }
type Courier = { accountId: string; addressId: string; origin: string; destination: string }
type Buyer = { userId: string; email: string; addressId: string }
type ShopOrder = {
  id: string
  number: string
  orderNumber: string
  shop: Shop
  buyer: Buyer
  items: { id: string; quantity: number }[]
}

let sequence = 0

async function shopWithStock(withCourier: boolean): Promise<Shop> {
  const w = await world()
  const made = [await publishedTee(w), await publishedTee(w)]
  const variants = made.flatMap((product) => [...product.variants.values()])
  const { shopId, ownerId } = w.shop
  for (const [index, variantId] of variants.entries()) {
    // Odd prices, and stock that the crowd outruns for some of the sizes.
    await db
      .from('product_variants')
      .where('id', variantId)
      .update({ price_minor: 99901 + index * 7, compare_at_price_minor: null })
    const onHand = 4 + index * 5
    await db
      .from('inventory_items')
      .where('variant_id', variantId)
      .update({ on_hand: onHand, reserved: 0 })
    // The helpers set the stock without its journal; one row makes the journal say the same.
    const [{ at }] = await db
      .from('inventory_movements')
      .where('variant_id', variantId)
      .select(db.raw('COALESCE(SUM(on_hand_delta), 0)::int AS at'))
    await db.table('inventory_movements').insert({
      variant_id: variantId,
      shop_id: shopId,
      kind: 'stocktake',
      on_hand_delta: onHand - at,
      reserved_delta: 0,
      reason_code: 'stocktake',
      reference_type: 'request',
      reference_id: randomUUID(),
      actor_user_id: ownerId,
    })
  }
  if (!withCourier) return { w, variants, courier: null }
  const accountId = await insertNcmAccount(shopId)
  await db.table('shop_logistics_settings').insert({
    shop_id: shopId,
    fulfillment_mode: 'vendor',
    default_account_id: accountId,
    default_account_owner_type: 'shop',
  })
  const addressId = await insertEncryptedPickupAddress(shopId)
  const { origin, destination } = await ensureBranches()
  return { w, variants, courier: { accountId, addressId, origin, destination } }
}

async function newBuyer(): Promise<Buyer> {
  sequence += 1
  const phone = `+97798${String(10_000_000 + (SEED % 1_000_000) * 40 + sequence).slice(-8)}`
  const [user] = await db
    .table('users')
    .insert({
      email: `money-${randomUUID()}@example.com`,
      full_name: 'Sita Shrestha',
      password_hash: 'x',
      status: 'active',
      email_verified_at: db.raw('now()'),
      phone_enc: encryptField(phone, 'users.phone_enc'),
      phone_hash: phoneBlindIndex(phone),
      phone_last4: phone.slice(-4),
    })
    .returning(['id', 'email'])
  const [address] = await db
    .table('user_addresses')
    .insert({
      user_id: user.id,
      label: 'Home',
      recipient_name_enc: encryptField('Sita Shrestha', 'user_addresses.recipient_name_enc'),
      recipient_phone_enc: encryptField(phone, 'user_addresses.recipient_phone_enc'),
      recipient_phone_last4: phone.slice(-4),
      province_code: '3',
      district_code: '306',
      local_level_code: '30608',
      ward_no: 5,
      area_tole_enc: encryptField('Thamel', 'user_addresses.area_tole_enc'),
      is_default: true,
    })
    .returning('id')
  return { userId: user.id, email: user.email, addressId: address.id }
}

// A cart of one to four lines of one or both shops, placed for what its prices add up to; the number, or null
// when it lost the race for the stock.
async function placeOne(
  shops: Shop[],
  chance: Chance
): Promise<{ number: string; buyer: Buyer } | null> {
  const buyer = await newBuyer()
  const from = chance() < 0.5 ? shops : [pick(shops, chance)]
  const wanted = new Map<string, number>()
  for (const shop of from) {
    for (let line = 0; line <= below(2, chance); line++) {
      wanted.set(pick(shop.variants, chance), 1 + below(3, chance))
    }
  }
  for (const [variantId, quantity] of wanted) {
    try {
      await addCartItem({ kind: 'user', userId: buyer.userId }, { variantId, quantity })
    } catch (error) {
      if (!(error instanceof DomainError)) throw error
    }
  }
  const lines = await db
    .from('cart_items as ci')
    .join('carts as c', 'c.id', 'ci.cart_id')
    .join('product_variants as v', 'v.id', 'ci.variant_id')
    .where('c.user_id', buyer.userId)
    .select('v.price_minor', 'ci.quantity', 'v.shop_id', 'c.version')
  if (lines.length === 0) return null
  const goods = lines.reduce((sum, line) => sum + Number(line.price_minor) * line.quantity, 0)
  const total = goods + 10_000 * new Set(lines.map((line) => line.shop_id)).size
  const place = (expected: number) =>
    placeOrder(
      {
        kind: 'user',
        shopId: null,
        userId: buyer.userId,
        account: { status: 'active', emailVerified: true, hasPhone: true, email: buyer.email },
        addressId: buyer.addressId,
        paymentMethod: 'cod',
        expectedGrandTotalMinor: expected,
        cartVersion: lines[0].version,
        customerNote: null,
      },
      {
        requestId: null,
        ipHash: null,
        idempotency: {
          actorScope: buyer.userId,
          operation: 'placeOrder',
          key: randomUUID(),
          fingerprint: Buffer.alloc(32),
        },
        present: (order) => ({ number: order.number }),
      }
    )
  let placed: Awaited<ReturnType<typeof place>>
  try {
    placed = await place(total)
  } catch (error) {
    // The second shop's fee is its courier's rate: agree to the new total, as the page asks.
    if (!(error instanceof PriceChanged)) throw error
    placed = await place(error.quote.grandTotalMinor)
  }
  return { number: placed.body.number, buyer }
}

const vendor = (shop: Shop): Actor => ({
  type: 'shop_member',
  userId: shop.w.shop.ownerId,
  role: `shop:${shop.w.shop.shopId}:owner`,
  requestId: null,
})

const NO_STEP_DETAILS = {
  courierName: null,
  trackingNumber: null,
  trackingUrl: null,
  failureReason: null,
  note: null,
  items: null,
}

// A step that found nothing to do says so; it is not counted as one that ran.
const NOTHING_TO_DO = Symbol('nothing to do')
type Step = (order: ShopOrder, courier: FakeCourier, chance: Chance) => Promise<unknown>
const reached = new Map<string, number>()

const fulfil =
  (event: FulfillmentEventCommand['event'], extra: Partial<FulfillmentEventCommand> = {}): Step =>
  (order) =>
    recordFulfillmentEvent(
      {
        shopId: order.shop.w.shop.shopId,
        shopOrderNumber: order.number,
        event,
        ...NO_STEP_DETAILS,
        ...extra,
      },
      { actor: vendor(order.shop), idempotency: null, present: () => null }
    )

const rejectUnits =
  (some: boolean): Step =>
  (order, _courier, chance) => {
    const line = pick(order.items, chance)
    return rejectShopOrder(
      {
        shopId: order.shop.w.shop.shopId,
        shopOrderNumber: order.number,
        items: some ? [{ orderItemId: line.id, quantity: 1 }] : null,
        reason: 'out_of_stock',
        note: null,
      },
      { actor: vendor(order.shop), idempotency: null, present: () => null }
    )
  }

// The cash, for the amount that is due now: the shop types what its page shows.
const cash =
  (outcome: 'collected' | 'not_collected'): Step =>
  async (order) => {
    const due = await db.from('payments').where('shop_order_id', order.id).firstOrFail()
    return recordCodCollection(
      {
        shopId: order.shop.w.shop.shopId,
        shopOrderNumber: order.number,
        outcome,
        amountMinor: outcome === 'collected' ? Number(due.amount_minor) : null,
        note: null,
      },
      { actor: vendor(order.shop), idempotency: null, present: () => null }
    )
  }

const liveParcel = (order: ShopOrder) =>
  db.from('shipments').where('shop_order_id', order.id).whereNot('status', 'cancelled').first()

const LABELS = ['Pickup Complete', 'Sent for Delivery', 'Delivered', 'Order Marked Return']

// Named steps, so a failure says what ran; a name listed twice is drawn twice as often.
const EARLY: Record<string, Step> = {
  'accept': (order) =>
    acceptShopOrder(
      { shopId: order.shop.w.shop.shopId, shopOrderNumber: order.number },
      { actor: vendor(order.shop), idempotency: null, present: () => null }
    ),
  'reject some': rejectUnits(true),
  'reject all': (order, courier, chance) =>
    (chance() < 0.3 ? rejectUnits(false) : EARLY.accept)(order, courier, chance),
  'cancel': (order, courier, chance) =>
    chance() < 0.4
      ? cancelShopOrderByCustomer(
          {
            orderNumber: order.orderNumber,
            shopOrderNumber: order.number,
            customerUserId: order.buyer.userId,
            reason: 'changed_mind',
          },
          { requestId: null, idempotency: null }
        )
      : EARLY.accept(order, courier, chance),
}

const BY_SHOP: Record<string, Step> = {
  'pack': fulfil('packed'),
  'ship': fulfil('shipped', { courierName: 'Sajilo Courier', trackingNumber: 'SJ-1' }),
  'ship again': fulfil('shipped', { courierName: 'Sajilo Courier', trackingNumber: 'SJ-1' }),
  'deliver': fulfil('delivered'),
  'fail': fulfil('delivery_failed', { failureReason: 'other' }),
  'try again': fulfil('reattempt'),
}

const BY_COURIER: Record<string, Step> = {
  'book': (order) =>
    bookCourierShipment(
      {
        shopId: order.shop.w.shop.shopId,
        shopOrderNumber: order.number,
        accountId: order.shop.courier!.accountId,
        pickupAddressId: order.shop.courier!.addressId,
        serviceCode: 'Door2Door',
        originBranchId: order.shop.courier!.origin,
        destinationBranchId: order.shop.courier!.destination,
      },
      { actor: vendor(order.shop), idempotency: null, present: () => null }
    ),
  'courier answers': async (order) => {
    const parcel = await liveParcel(order)
    if (!parcel) return NOTHING_TO_DO
    // Also for a booked parcel, as a job that runs twice; that one must change nothing.
    await bookCourierShipmentJob({ shipment_id: parcel.id, shop_id: parcel.shop_id }, FIRST_TRY)
    return parcel.external_shipment_id ? NOTHING_TO_DO : undefined
  },
  'courier update': async (order, courier, chance) => {
    const parcel = await liveParcel(order)
    if (!parcel?.external_shipment_id) return NOTHING_TO_DO
    const id = parcel.external_shipment_id as string
    // One more label than the courier gave before, in its order; a quarter of the parcels go back.
    const known = courier.script.history.get(id) ?? []
    const next =
      known.length < 2
        ? LABELS[known.length]
        : known.length === 2
          ? LABELS[2 + +(chance() < 0.25)]
          : null
    if (next) courier.script.history.set(id, [...known, reading(id, next, 60 - known.length)])
    courier.script.detail.set(id, { ...NO_RETURN, externalShipmentId: id })
    await processCourierEventJob(
      { shipment_id: parcel.id, shop_id: parcel.shop_id, courier_event_id: null },
      { ...FIRST_TRY, retryCount: 5, retryLimit: 5 }
    )
  },
}

const LATE: Record<string, Step> = {
  'collect': cash('collected'),
  'no cash': (order, courier, chance) =>
    (chance() < 0.3 ? cash('not_collected') : LATE.collect)(order, courier, chance),
  'send back': fulfil('returning'),
  'back at the shop': async (order, courier, chance) => {
    const parcel = await liveParcel(order)
    if (parcel?.status !== 'returning') return NOTHING_TO_DO
    const carried = await db.from('shipment_items').where('shipment_id', parcel.id)
    return fulfil('returned_to_origin', {
      note: 'One came back torn',
      items: carried.map((line) => ({
        orderItemId: line.order_item_id,
        restockQuantity: below(line.quantity + 1, chance),
      })),
    })(order, courier, chance)
  },
}

type Route = { end: string; draws: number; steps: string[] }
// The fixed ways, one step a round. `draws` stands in for every draw: 0 takes the rare branch (reject,
// cancel), 0.99 the usual one. `end` is the shop order's status and its cash at the end.
const ROUTES: { bySelf: Route[]; byCourier: Route[] } = {
  bySelf: [
    {
      end: 'completed collected',
      draws: 0.99,
      steps: ['accept', 'pack', 'ship', 'deliver', 'collect'],
    },
    {
      end: 'completed collected',
      draws: 0.99,
      steps: ['accept', 'pack', 'ship', 'fail', 'try again', 'deliver', 'collect'],
    },
    {
      end: 'cancelled not_collected',
      draws: 0.99,
      steps: ['accept', 'pack', 'ship', 'fail', 'send back', 'back at the shop'],
    },
    { end: 'rejected cancelled', draws: 0, steps: ['reject all'] },
    { end: 'cancelled cancelled', draws: 0, steps: ['cancel'] },
  ],
  byCourier: [
    {
      end: 'completed collected',
      draws: 0.99,
      steps: [
        'accept',
        'book',
        'courier answers',
        'courier update',
        'courier update',
        'courier update',
        'collect',
      ],
    },
  ],
}

type Drawn = { name: string; order: ShopOrder; step: Step; chance: Chance }

function stepsFor(order: ShopOrder, round: number, route: Route | undefined): Drawn[] {
  const middle = order.shop.courier ? BY_COURIER : BY_SHOP
  if (route) {
    const name = route.steps[round]
    if (!name) return []
    const step = { ...EARLY, ...middle, ...LATE }[name]
    return [{ name, order, step, chance: () => route.draws }]
  }
  const pools = round < 2 ? [EARLY] : round < 5 ? [EARLY, middle, middle] : [middle, middle, LATE]
  return Array.from({ length: 2 + below(2, draw) }, () => {
    const [name, step] = pick(Object.entries(pick(pools, draw)), draw)
    return { name, order, step, chance: ownChance() }
  })
}

type Client = TransactionClientContract | typeof db
let rules = ''

// The rules that are broken for these shops, with how many rows break each.
async function broken(client: Client, shops: Shop[]) {
  const run = async (trx: TransactionClientContract) => {
    await trx.rawQuery(`SELECT set_config('dripnepal.shop_ids', ?, true)`, [
      shops.map((shop) => shop.w.shop.shopId).join(','),
    ])
    const { rows } = await trx.rawQuery(rules)
    return (rows as { rule: string; broken: number }[]).filter((row) => row.broken > 0)
  }
  return 'isTransaction' in client && client.isTransaction
    ? run(client as TransactionClientContract)
    : db.transaction(run)
}

test.group('T-PAY-012 money and units after any life of an order', (group) => {
  let shops: Shop[]
  let courier: FakeCourier

  group.setup(async () => {
    await useJobBoss()
    rules = await readFile(app.makePath('scripts/integrity/money_and_stock.sql'), 'utf8')
    shops = [await shopWithStock(false), await shopWithStock(true)]
    courier = fakeCourier()
    return async () => {
      courier.restore()
      // No worker takes these, and the email tests expect an empty queue (T-NOT-001).
      await db.rawQuery(
        `DELETE FROM pgboss.job WHERE data->>'shop_id' = ANY(?::text[])
            OR data->>'shop_order_id' IN (SELECT id::text FROM shop_orders WHERE shop_id = ANY(?::uuid[]))
            OR data->>'order_id' IN (SELECT order_id::text FROM shop_orders WHERE shop_id = ANY(?::uuid[]))`,
        Array.from({ length: 3 }, () => shops.map((shop) => shop.w.shop.shopId))
      )
    }
  })

  test(`T-PAY-012 ${ORDERS} orders placed at once, then ${ROUNDS} rounds of steps at the same moment: every rule holds after each`, async ({
    assert,
  }) => {
    const context = `MONEY_SEED=${SEED}`
    assert.deepEqual(await broken(db, shops), [], `${context} before`)

    const placed: { number: string; buyer: Buyer; route?: Route }[] = []
    // Before the crowd, so the stock is there: the last size, which has the most.
    for (const shop of shops) {
      for (const route of shop.courier ? ROUTES.byCourier : ROUTES.bySelf) {
        placed.push({ ...(await placeOne([shop], () => 0.99))!, route })
      }
    }
    const walking = placed.length
    for (const result of await Promise.allSettled(
      Array.from({ length: ORDERS }, () => placeOne(shops, ownChance()))
    )) {
      if (result.status === 'fulfilled') {
        if (result.value) placed.push(result.value)
      } else if (!(result.reason instanceof DomainError)) throw result.reason
    }
    assert.isAbove(placed.length - walking, 5, `${context}: orders placed`)
    assert.deepEqual(await broken(db, shops), [], `${context} after the orders`)

    const orders: ShopOrder[] = []
    const routes = new Map<string, Route>()
    for (const { number, buyer, route } of placed) {
      const rows = await db
        .from('shop_orders as so')
        .join('orders as o', 'o.id', 'so.order_id')
        .where('o.number', number)
        .select('so.id', 'so.number', 'so.shop_id')
      for (const row of rows) {
        if (route) routes.set(row.id, route)
        orders.push({
          id: row.id,
          number: row.number,
          orderNumber: number,
          buyer,
          shop: shops.find((shop) => shop.w.shop.shopId === row.shop_id)!,
          items: await db
            .from('order_items')
            .where('shop_order_id', row.id)
            .select('id', 'quantity'),
        })
      }
    }

    for (let round = 0; round < ROUNDS; round++) {
      const steps = orders.flatMap((order) => stepsFor(order, round, routes.get(order.id)))
      const results = await Promise.allSettled(
        steps.map(({ order, step, chance }) => step(order, courier, chance))
      )
      for (const [index, result] of results.entries()) {
        const { name, order } = steps[index]
        if (result.status === 'fulfilled') {
          if (result.value !== NOTHING_TO_DO) reached.set(name, (reached.get(name) ?? 0) + 1)
        } else if (!(result.reason instanceof DomainError) || routes.has(order.id)) {
          throw new Error(`${context} round ${round} ${order.number} ${name}`, {
            cause: result.reason,
          })
        }
      }
      if (round >= ROUNDS - 3) {
        await db
          .from('shipments')
          .whereIn(
            'shop_order_id',
            orders.map((order) => order.id)
          )
          .where('status', 'delivered')
          .where('return_window_ends_at', '>', db.raw('now()'))
          .update({
            shipped_at: db.raw(`shipped_at - interval '30 days'`),
            delivered_at: db.raw(`delivered_at - interval '30 days'`),
            return_window_ends_at: db.raw(`return_window_ends_at - interval '30 days'`),
          })
        await autoComplete(null)
      }
      assert.deepEqual(await broken(db, shops), [], `${context} after round ${round}`)
    }

    // The orders of the fixed ways came to their ends, so the rules were held against each of them.
    for (const [id, route] of routes) {
      const end = await db
        .from('shop_orders as so')
        .join('payments as p', 'p.shop_order_id', 'so.id')
        .where('so.id', id)
        .select('so.status', 'p.status as cash')
        .firstOrFail()
      assert.equal(`${end.status} ${end.cash}`, route.end, `${context}: ${route.steps.join(', ')}`)
    }
    assert.isAtLeast(reached.size, 14, `${context}: ${JSON.stringify([...reached])}`)
  }).timeout(300_000)

  test('T-PAY-012 each rule sees its own fault', async ({ assert }) => {
    const inShops = `shop_id IN (${shops.map((shop) => `'${shop.w.shop.shopId}'`).join(',')})`
    const mine = `shop_order_id IN (SELECT id FROM shop_orders WHERE ${inShops})`
    // Each fault: what the rule's text starts with, and one row made wrong, as no CHECK can see.
    const faults: [string, string][] = [
      [
        'money: an order is the sum',
        `UPDATE orders SET shipping_total_minor = shipping_total_minor + 1, grand_total_minor = grand_total_minor + 1
          WHERE id = (SELECT order_id FROM shop_orders WHERE ${inShops} LIMIT 1)`,
      ],
      [
        'money: a shop order is the sum',
        `UPDATE shop_orders SET commission_total_minor = commission_total_minor + 1
          WHERE id = (SELECT id FROM shop_orders WHERE ${inShops} LIMIT 1)`,
      ],
      [
        'money: a cash-on-delivery shop order has one payment',
        `WITH gone AS (SELECT id FROM payments WHERE ${mine} LIMIT 1),
              shares AS (DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM gone) RETURNING 1)
         DELETE FROM payments WHERE id IN (SELECT id FROM gone) AND (SELECT count(*) FROM shares) >= 0`,
      ],
      [
        'money: the cash to pay',
        `UPDATE payments SET amount_minor = amount_minor - 1
          WHERE id = (SELECT id FROM payments WHERE ${mine} AND status = 'cancelled'
                        AND shop_order_id IN (SELECT id FROM shop_orders WHERE status = 'cancelled') LIMIT 1)`,
      ],
      [
        'money: a payment is allocated',
        `UPDATE payment_allocations SET captured_minor = 0
          WHERE payment_id = (SELECT id FROM payments WHERE ${mine} AND status = 'collected' LIMIT 1)`,
      ],
      [
        'money: no cash is due or taken',
        `UPDATE payments SET status = 'awaiting_collection'
          WHERE id = (SELECT id FROM payments WHERE ${mine} AND status = 'cancelled' LIMIT 1)`,
      ],
      [
        'money: cash is taken only',
        `UPDATE shipments SET status = 'returning', delivered_at = NULL, return_window_ends_at = NULL
          WHERE id = (SELECT s.id FROM shipments s JOIN payments p USING (shop_order_id)
                       WHERE s.${inShops} AND s.status = 'delivered' AND p.status = 'collected' LIMIT 1)`,
      ],
      [
        'money: the courier was told',
        `UPDATE shipments SET cod_amount_minor = cod_amount_minor + 100
          WHERE id = (SELECT id FROM shipments WHERE ${inShops} AND status <> 'cancelled'
                         AND cod_amount_minor IS NOT NULL LIMIT 1)`,
      ],
      [
        'stock: the journal',
        `UPDATE inventory_items SET on_hand = on_hand + 1
          WHERE variant_id = (SELECT variant_id FROM inventory_items WHERE ${inShops} LIMIT 1)`,
      ],
      [
        'stock: a line holds the units',
        `UPDATE inventory_reservations SET status = 'committed', resolved_at = NULL
          WHERE id = (SELECT id FROM inventory_reservations WHERE ${inShops} AND status = 'consumed' LIMIT 1)`,
      ],
      [
        'stock: a parcel carries',
        `UPDATE shipment_items SET quantity = quantity + 1
          WHERE (shipment_id, order_item_id) = (
            SELECT si.shipment_id, si.order_item_id FROM shipment_items si
              JOIN shipments s ON s.id = si.shipment_id WHERE s.${inShops} AND s.status = 'delivered' LIMIT 1)`,
      ],
    ]
    for (const [rule, fault] of faults) {
      const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
      try {
        await trx.rawQuery(`SET LOCAL lock_timeout = '5s'`)
        await trx.rawQuery(`SET LOCAL dripnepal.retention_purge = 'on'`)
        // The guards stop the app from making such rows; without them, the fault stands alone.
        for (const table of ['orders', 'shop_orders', 'payments', 'shipments', 'shipment_items']) {
          await trx.rawQuery(`ALTER TABLE ${table} DISABLE TRIGGER USER`)
        }
        const changed = await trx.rawQuery(fault)
        assert.equal(changed.rowCount, 1, `${rule}: a row to break`)
        const seen = await broken(trx, shops)
        assert.isTrue(
          seen.some((row) => row.rule.startsWith(rule)),
          `${rule}: ${JSON.stringify(seen)}`
        )
      } finally {
        await trx.rollback()
      }
    }
    assert.deepEqual(await broken(db, shops), [])
  }).timeout(60_000)
})
