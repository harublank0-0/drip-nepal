import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import {
  forgetMade,
  insertAccountOrder,
  placedAccountOrder,
  placedGuestOrder,
} from '#tests/support/checkout'
import { key, send, signIn } from '#tests/support/courier_http'
import { queued, useJobBoss } from '#tests/support/jobs'
import { insertUser } from '#tests/support/schema_rows'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * `recordPhoneConfirmation` (proposed) over the JSON API (`POST /api/v1/seller/shops/
 * {shopSlug}/orders/{shopOrderNumber}/phone-confirmation`; 06 §13.5, §7; 05 §6.3;
 * 01 §4.7, FR-ORD-009; R1-S part 6b-ii): the shop records that the customer of a guest
 * order confirmed it on the phone. The guest order is the real `placeOrder`'s
 * (`placedGuestOrder`), the account order `placedAccountOrder`'s. The booking guard it
 * lifts is tested with the dispatch rule, T-ORD-011 in courier_flow.spec.ts.
 *
 * - T-ORD-018: the order `verified` by `phone_call` with its time, from a shop order
 *   that awaits acceptance or is accepted, the shop order unchanged, one audit row
 *   `order.verify`, no event and no job; the answer is `ShopOrderOutcome` with the
 *   verification, never a recipient; the key is required; the same key replays,
 *   another key is 409; an order staff marked `review_required` or `failed`, an account
 *   order and a shop order that has ended are 409 and unchanged; a body member is 422,
 *   a query parameter 400; `getShopOrder` says whether the order needs the confirmation.
 * - T-SEC-001, T-SEC-030, T-SEC-031: another shop's order and an unknown number answer
 *   one 404 body, a non-member gets 404, a shop order that never reached
 *   `awaiting_acceptance` is 404; a manager and an `order_fulfiller` may confirm, a
 *   `viewer` and a `catalog_editor` get 403; a shop that is not `active` is 403
 *   `SHOP_NOT_ACTIVE`, a `fulfill_existing` shop may confirm.
 *
 * Each test's shop is its own, signed in as its owner. The limiter store commits on its
 * own connection, so each test deletes the keys its guests made (`forgetMade`).
 */

const base = (slug: string, number: string) => `/api/v1/seller/shops/${slug}/orders/${number}`
const confirmPath = (slug: string, number: string) => `${base(slug, number)}/phone-confirmation`
const acceptPath = (slug: string, number: string) => `${base(slug, number)}/accept`
const rejectPath = (slug: string, number: string) => `${base(slug, number)}/reject`

const withKey = () => ({ 'Idempotency-Key': key() })

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

type Placed = Awaited<ReturnType<typeof placedGuestOrder>>
type Order = Placed & { shopOrderNumber: string; slug: string }

// The guest order of the tee shop, as `placeOrder` left it, with its shop order's number.
async function placed(): Promise<Order> {
  const order = await placedGuestOrder()
  return { ...order, shopOrderNumber: `${order.number}-1`, slug: order.w.shop.slug }
}

async function rowsOf(order: { number: string; shopOrderNumber: string }) {
  const parent = await db.from('orders').where('number', order.number).firstOrFail()
  const shopOrder = await db
    .from('shop_orders')
    .where('number', order.shopOrderNumber)
    .firstOrFail()
  const events = await db.from('order_events').where('order_id', parent.id).orderBy('id')
  return { parent, shopOrder, events }
}

const auditOf = (orderId: string) =>
  db.from('audit_logs').where({ subject_id: orderId, action: 'order.verify' })

// Staff's own check, as `adminRecordOrderVerification` leaves it (04a §11.1).
async function markByStaff(number: string, status: 'review_required' | 'failed') {
  await db
    .from('orders')
    .where('number', number)
    .update({ verification_status: status, verification_method: 'manual' })
}

async function dispatchJobs() {
  const jobs = await queued('notifications.dispatch')
  return jobs.length
}

function useChecks(group: { setup: (fn: () => Promise<void>) => void }) {
  group.setup(async () => {
    await useJobBoss()
  })
}

test.group('T-ORD-018 recordPhoneConfirmation', (group) => {
  useChecks(group)
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    return () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test('T-ORD-018 confirming a guest order that awaits acceptance records verified by phone_call, one audit row, and nothing else', async ({
    assert,
  }) => {
    const order = await placed()
    const before = await rowsOf(order)
    assert.equal(before.parent.verification_status, 'pending')
    const jobsBefore = await dispatchJobs()

    const response = await send(
      order.w.owner,
      'POST',
      confirmPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(response.status, 200, response.text)
    const after = await rowsOf(order)
    assert.equal(after.parent.verification_status, 'verified')
    assert.equal(after.parent.verification_method, 'phone_call')
    assert.isNotNull(after.parent.verified_at)
    assert.isNull(after.parent.verification_notes)
    assert.deepEqual(response.body, {
      data: {
        number: order.shopOrderNumber,
        order_number: order.number,
        status: 'awaiting_acceptance',
        accepted_at: null,
        rejected_at: null,
        rejection_reason: null,
        payment: { method: 'cod', status: 'awaiting_collection' },
        shipment_status: null,
        verification: {
          status: 'verified',
          method: 'phone_call',
          verified_at: new Date(after.parent.verified_at).toISOString(),
        },
      },
    })

    // The shop order, its events and the parent's status are untouched.
    assert.equal(after.shopOrder.status, 'awaiting_acceptance')
    assert.equal(after.shopOrder.version, before.shopOrder.version)
    assert.equal(after.parent.status, before.parent.status)
    assert.lengthOf(after.events, before.events.length)
    assert.equal(await dispatchJobs(), jobsBefore)

    const audits = await auditOf(after.parent.id)
    assert.lengthOf(audits, 1)
    assert.equal(audits[0].subject_type, 'order')
    assert.equal(audits[0].actor_type, 'shop_member')
    assert.equal(audits[0].actor_user_id, order.w.shop.ownerId)
    assert.equal(audits[0].actor_role, `shop:${order.w.shop.shopId}:owner`)
    assert.equal(audits[0].shop_id, order.w.shop.shopId)
    assert.deepEqual(audits[0].changes, {
      verification_status: { from: 'pending', to: 'verified' },
      verification_method: 'phone_call',
      shop_order_number: order.shopOrderNumber,
    })
    // The answer holds nothing of the recipient (06 §7.5: it is stored with the key).
    assert.notMatch(response.text, /Sita|9841|Thamel|@/)
  })

  test('T-ORD-018 an accepted guest order can be confirmed, and stays accepted', async ({
    assert,
  }) => {
    const order = await placed()
    const accepted = await send(
      order.w.owner,
      'POST',
      acceptPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(accepted.status, 200, accepted.text)
    const response = await send(
      order.w.owner,
      'POST',
      confirmPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.status, 'accepted')
    assert.equal(response.body.data.shipment_status, 'pending')
    assert.equal(response.body.data.verification.status, 'verified')
    const after = await rowsOf(order)
    assert.equal(after.shopOrder.status, 'accepted')
    assert.equal(after.parent.verification_status, 'verified')
  })

  test('T-ORD-018 the key is required, and without it nothing changes', async ({ assert }) => {
    const order = await placed()
    const response = await send(
      order.w.owner,
      'POST',
      confirmPath(order.slug, order.shopOrderNumber)
    )
    assert.equal(response.status, 400)
    assert.equal(response.body.code, 'IDEMPOTENCY_KEY_REQUIRED')
    const after = await rowsOf(order)
    assert.equal(after.parent.verification_status, 'pending')
    assert.lengthOf(await auditOf(after.parent.id), 0)
  })

  test('T-ORD-018 the same key replays the stored answer, another key gets 409 with the verification status', async ({
    assert,
  }) => {
    const order = await placed()
    const path = confirmPath(order.slug, order.shopOrderNumber)
    const headers = withKey()
    const first = await send(order.w.owner, 'POST', path, undefined, headers)
    assert.equal(first.status, 200, first.text)

    const replay = await send(order.w.owner, 'POST', path, undefined, headers)
    assert.equal(replay.status, 200)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    assert.deepEqual(replay.body, first.body)

    const again = await send(order.w.owner, 'POST', path, undefined, withKey())
    assert.equal(again.status, 409)
    assert.equal(again.body.code, 'INVALID_STATE_TRANSITION')
    assert.equal(again.body.current_status, 'verified')
    assert.match(again.body.detail, /already confirmed/)

    const after = await rowsOf(order)
    assert.lengthOf(await auditOf(after.parent.id), 1, 'recorded once')
  })

  test('T-ORD-018 an order staff marked {status} answers 409 and stays as staff left it')
    .with([{ status: 'review_required' as const }, { status: 'failed' as const }])
    .run(async ({ assert }, { status }) => {
      const order = await placed()
      await markByStaff(order.number, status)
      const response = await send(
        order.w.owner,
        'POST',
        confirmPath(order.slug, order.shopOrderNumber),
        undefined,
        withKey()
      )
      assert.equal(response.status, 409)
      assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
      assert.equal(response.body.current_status, status)
      assert.match(response.body.detail, /waiting for the platform/)
      const after = await rowsOf(order)
      assert.equal(after.parent.verification_status, status)
      assert.equal(after.parent.verification_method, 'manual')
      assert.lengthOf(await auditOf(after.parent.id), 0)
    })

  test('T-ORD-018 an account order needs no phone confirmation: 409, and it stays pending', async ({
    assert,
  }) => {
    const account = await placedAccountOrder()
    const shopOrderNumber = `${account.number}-1`
    const response = await send(
      account.w.owner,
      'POST',
      confirmPath(account.w.shop.slug, shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(response.status, 409)
    assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
    assert.equal(response.body.current_status, 'pending')
    assert.match(response.body.detail, /placed from an account/)
    const after = await rowsOf({ number: account.number, shopOrderNumber })
    assert.equal(after.parent.verification_status, 'pending')
    assert.lengthOf(await auditOf(after.parent.id), 0)
  })

  test('T-ORD-018 a rejected shop order answers 409 with its status, and the order stays pending', async ({
    assert,
  }) => {
    const order = await placed()
    const rejected = await send(
      order.w.owner,
      'POST',
      rejectPath(order.slug, order.shopOrderNumber),
      { scope: 'all', reason: 'out_of_stock' },
      withKey()
    )
    assert.equal(rejected.status, 200, rejected.text)
    const response = await send(
      order.w.owner,
      'POST',
      confirmPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(response.status, 409)
    assert.equal(response.body.code, 'INVALID_STATE_TRANSITION')
    assert.equal(response.body.current_status, 'rejected')
    assert.match(response.body.detail, /no longer open/)
    const after = await rowsOf(order)
    assert.equal(after.parent.verification_status, 'pending')
  })

  test('T-ORD-018 a body member is 422 unknown_field and a query parameter 400, before anything is written', async ({
    assert,
  }) => {
    const order = await placed()
    const path = confirmPath(order.slug, order.shopOrderNumber)
    const body = await send(order.w.owner, 'POST', path, { notes: 'called' }, withKey())
    assert.equal(body.status, 422)
    assert.equal(body.body.errors[0].code, 'unknown_field')
    const query = await send(order.w.owner, 'POST', `${path}?force=1`, undefined, withKey())
    assert.equal(query.status, 400)
    assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')
    const after = await rowsOf(order)
    assert.equal(after.parent.verification_status, 'pending')
  })

  test('T-ORD-018 getShopOrder says a guest order needs the confirmation and shows it once recorded; an account order needs none', async ({
    assert,
  }) => {
    const order = await placed()
    const path = base(order.slug, order.shopOrderNumber)
    const before = await send(order.w.owner, 'GET', path)
    assert.equal(before.status, 200, before.text)
    assert.deepEqual(before.body.data.verification, {
      status: 'pending',
      method: null,
      verified_at: null,
      phone_confirmation_required: true,
    })
    const confirmed = await send(
      order.w.owner,
      'POST',
      confirmPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(confirmed.status, 200, confirmed.text)
    const after = await send(order.w.owner, 'GET', path)
    assert.deepEqual(after.body.data.verification, {
      status: 'verified',
      method: 'phone_call',
      verified_at: confirmed.body.data.verification.verified_at,
      phone_confirmation_required: true,
    })

    const account = await placedAccountOrder()
    const accountRead = await send(
      account.w.owner,
      'GET',
      base(account.w.shop.slug, `${account.number}-1`)
    )
    assert.equal(accountRead.status, 200, accountRead.text)
    assert.isFalse(accountRead.body.data.verification.phone_confirmation_required)
  })
})

test.group('T-SEC-001 T-SEC-030 T-SEC-031 who may record a phone confirmation', (group) => {
  useChecks(group)
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    return () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test('T-SEC-030 a {role} may record a phone confirmation')
    .with([{ role: 'manager' }, { role: 'order_fulfiller' }])
    .run(async ({ assert }, { role }) => {
      const order = await placed()
      const member = await signIn(await addMember(order.w.shop.shopId, role))
      const response = await send(
        member,
        'POST',
        confirmPath(order.slug, order.shopOrderNumber),
        undefined,
        withKey()
      )
      assert.equal(response.status, 200, response.text)
      const after = await rowsOf(order)
      assert.equal(after.parent.verification_status, 'verified')
      const audits = await auditOf(after.parent.id)
      assert.equal(audits[0].actor_role, `shop:${order.w.shop.shopId}:${role}`)
    })

  test('T-SEC-030 a {role} gets 403 FORBIDDEN, and nothing changes')
    .with([{ role: 'viewer' }, { role: 'catalog_editor' }])
    .run(async ({ assert }, { role }) => {
      const order = await placed()
      const member = await signIn(await addMember(order.w.shop.shopId, role))
      const response = await send(
        member,
        'POST',
        confirmPath(order.slug, order.shopOrderNumber),
        undefined,
        withKey()
      )
      assert.equal(response.status, 403)
      assert.equal(response.body.code, 'FORBIDDEN')
      const after = await rowsOf(order)
      assert.equal(after.parent.verification_status, 'pending')
    })

  test("T-SEC-001 another shop's order, an unknown number and a non-member all answer 404 with one body, and the order is untouched", async ({
    assert,
  }) => {
    const order = await placed()
    const other = await createOwnerShop()
    const stranger = await signIn(other.ownerId)
    const unknown = await send(
      stranger,
      'POST',
      confirmPath(other.slug, `${order.number}-9`),
      undefined,
      withKey()
    )
    assert.equal(unknown.status, 404)
    const foreign = await send(
      stranger,
      'POST',
      confirmPath(other.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(foreign.status, 404)
    assert.equal(foreign.body.code, 'NOT_FOUND')
    assert.deepEqual(withoutRequestId(foreign.body), withoutRequestId(unknown.body))
    // The other shop's owner, under this shop's slug: not a member, so the slug is unknown too.
    const notMember = await send(
      stranger,
      'POST',
      confirmPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(notMember.status, 404)
    const after = await rowsOf(order)
    assert.equal(after.parent.verification_status, 'pending')
  })

  test('T-SEC-001 a shop order that never reached awaiting_acceptance is 404 (07 §5.2 rule 0)', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await signIn(shop.ownerId)
    const order = await insertAccountOrder(await insertUser(), [shop.shopId], {
      placedAt: new Date(),
    })
    const shopOrder = order.shopOrders[0]
    await db
      .from('shop_orders')
      .where('id', shopOrder.id)
      .update({ status: 'awaiting_payment', acceptance_due_at: null })
    const response = await send(
      owner,
      'POST',
      confirmPath(shop.slug, shopOrder.number),
      undefined,
      withKey()
    )
    assert.equal(response.status, 404)
    assert.equal(response.body.code, 'NOT_FOUND')
  })

  test('T-SEC-031 a shop that is {status} refuses with 403 SHOP_NOT_ACTIVE')
    .with([
      { status: 'suspended' as const, mode: 'frozen' as const },
      { status: 'pending_review' as const, mode: null },
      { status: 'closed' as const, mode: null },
    ])
    .run(async ({ assert }, { status, mode }) => {
      const order = await placed()
      await setShopStatus(order.w.shop.shopId, status, mode)
      const response = await send(
        order.w.owner,
        'POST',
        confirmPath(order.slug, order.shopOrderNumber),
        undefined,
        withKey()
      )
      assert.equal(response.status, 403, status)
      assert.equal(response.body.code, 'SHOP_NOT_ACTIVE')
      const after = await rowsOf(order)
      assert.equal(after.parent.verification_status, 'pending')
    })

  test('T-SEC-031 a shop suspended in fulfill_existing mode may still confirm the orders it has', async ({
    assert,
  }) => {
    const order = await placed()
    await setShopStatus(order.w.shop.shopId, 'suspended', 'fulfill_existing')
    const response = await send(
      order.w.owner,
      'POST',
      confirmPath(order.slug, order.shopOrderNumber),
      undefined,
      withKey()
    )
    assert.equal(response.status, 200, response.text)
  })
})
