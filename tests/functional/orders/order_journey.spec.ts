import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { NcmCourierProvider } from '#modules/logistics/providers/ncm'
import { swapCourierProvider } from '#modules/logistics/providers/registry'
import { bookCourierShipmentJob } from '#modules/orders/jobs/book_courier_shipment'
import { pollCourierStatuses } from '#modules/orders/jobs/courier_schedules'
import { processCourierEventJob } from '#modules/orders/jobs/process_courier_event'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { forgetMade, PHONE, PLACED_TOTAL, placedGuestOrder } from '#tests/support/checkout'
import {
  ensureBranches,
  insertEncryptedPickupAddress,
  insertNcmAccount,
  NCM_TOKEN,
} from '#tests/support/courier'
import { key, send } from '#tests/support/courier_http'
import { FIRST_TRY, queued, useJobBoss } from '#tests/support/jobs'

/*
 * T-FUL-116: one guest's order from the checkout to the customer's door, each step the real one:
 * the operations over HTTP, the jobs with the payloads the queue holds, and the NCM adapter. Only
 * NCM is a stand-in, which answers as its document says and refuses what it says it refuses. The
 * other courier tests start from rows of their own and a scripted adapter, so what one step leaves
 * and the next one takes (such as the form of a phone number) is tested here.
 */
type Sent = { method: string; path: string; token: string | null; body: Record<string, string> }

function fakeNcm() {
  const sent: Sent[] = []
  // The label NCM gives the parcel, newest last, each a minute after the one before.
  const labels: string[] = []
  const answer = (status: number, body: unknown) => Response.json(body, { status })
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {}
    const headers = new Headers(init?.headers)
    sent.push({
      method: init?.method ?? 'GET',
      path: `${url.pathname}${url.search}`,
      token: headers.get('Authorization'),
      body,
    })
    switch (url.pathname) {
      case '/api/v1/order/create':
        return /^9[678]\d{8}$/.test(body.phone)
          ? answer(200, { Message: 'Order Successfully Created', orderid: 1001 })
          : answer(400, { Error: { phone: 'Invalid Phone Number' } })
      case '/api/v1/orders/statuses':
        return answer(200, { result: { 1001: labels.at(-1) }, errors: [] })
      case '/api/v1/order/status':
        return answer(
          200,
          labels.map((status, index) => ({
            orderid: 1001,
            status,
            added_time: new Date(Date.now() - (labels.length - index) * 60_000).toISOString(),
          }))
        )
      case '/api/v1/order':
        return answer(200, {
          orderid: 1001,
          cod_charge: '3997.00',
          delivery_charge: '150.00',
          last_delivery_status: labels.at(-1),
          payment_status: 'Pending',
        })
      default:
        return answer(404, { detail: 'Not found.' })
    }
  }) as typeof globalThis.fetch
  const ncm = new NcmCourierProvider({
    baseUrls: { sandbox: 'https://ncm.example.test', production: null },
    fetch,
  })
  return { sent, labels, restore: swapCourierProvider('ncm', ncm) }
}

test.group('T-FUL-116 an order from the checkout to the door', (group) => {
  let ncm: ReturnType<typeof fakeNcm>
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    ncm = fakeNcm()
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    return () => {
      ncm.restore()
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test('T-FUL-116 a guest orders, the shop confirms, accepts and books, and the courier delivers', async ({
    assert,
  }) => {
    const order = await placedGuestOrder()
    const { shop, owner } = order.w
    const path = `/api/v1/seller/shops/${shop.slug}/orders/${order.number}-1`
    const act = async (step: string, body?: unknown) => {
      const response = await send(owner, 'POST', `${path}/${step}`, body, {
        'Idempotency-Key': key(),
      })
      assert.equal(response.status, 200, `${step}: ${response.text}`)
      return response.body.data
    }
    const accountId = await insertNcmAccount(shop.shopId)
    const pickupAddressId = await insertEncryptedPickupAddress(shop.shopId, false)
    const branches = await ensureBranches()
    const chosen = await send(
      owner,
      'PUT',
      `/api/v1/seller/shops/${shop.slug}/logistics`,
      { fulfillment_mode: 'vendor', default_account_id: accountId },
      { 'If-Match': '"0"' }
    )
    assert.equal(chosen.status, 200, chosen.text)
    const stock = () =>
      db
        .from('inventory_items')
        .whereIn('variant_id', [order.bm, order.wm])
        .orderBy('on_hand')
        .select('on_hand', 'reserved')

    await act('phone-confirmation')
    await act('accept')
    await act('courier-booking', {
      account_id: accountId,
      pickup_address_id: pickupAddressId,
      service_code: 'Door2Door',
      origin_branch_id: branches.origin,
      destination_branch_id: branches.destination,
    })
    const [booking] = await queued<Parameters<typeof bookCourierShipmentJob>[0]>(
      'orders.book_courier_shipment'
    )
    await bookCourierShipmentJob(booking.data, FIRST_TRY)

    // What NCM was asked to do: ten digits, and the cash of the whole order.
    const created = ncm.sent.find((call) => call.path === '/api/v1/order/create')!
    assert.equal(created.token, `Token ${NCM_TOKEN}`)
    assert.include(created.body, {
      name: 'Sita Shrestha',
      phone: PHONE,
      phone2: '',
      cod_charge: (PLACED_TOTAL / 100).toFixed(2),
      fbranch: 'TINKUNE',
      branch: 'POKHARA',
      vref_id: `${order.number}-1-S1`.replaceAll('-', ''),
      address: 'Thamel, Near the Garden of Dreams, Ward 5, Kathmandu Metropolitan City, Kathmandu',
    })
    const page = async () => {
      const response = await send(owner, 'GET', path)
      return response.body.data
    }
    const booked = await page()
    assert.equal(booked.shipment.status, 'booked')
    assert.deepEqual(await stock(), [
      { on_hand: 3, reserved: 3 },
      { on_hand: 15, reserved: 1 },
    ])

    // No callback comes: the poll sees the label and sends the job that reads the history.
    ncm.labels.push('Pickup Order Created', 'Pickup Complete', 'Sent for Delivery', 'Delivered')
    await pollCourierStatuses(FIRST_TRY)
    const [reading] = await queued<Parameters<typeof processCourierEventJob>[0]>(
      'orders.process_courier_event'
    )
    assert.equal(await processCourierEventJob(reading.data, FIRST_TRY), 'replayed')

    const delivered = await page()
    assert.equal(delivered.shipment.status, 'delivered')
    assert.deepEqual(await stock(), [
      { on_hand: 1, reserved: 1 },
      { on_hand: 14, reserved: 0 },
    ])
    // The customer paid the courier; the shop has not recorded the cash yet.
    assert.equal(delivered.payment.status, 'awaiting_collection')
  })
})
