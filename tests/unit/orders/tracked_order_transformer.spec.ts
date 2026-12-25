import { test } from '@japa/runner'
import type { TrackedOrder, TrackedShipment, TrackedShopOrder } from '#modules/orders/queries'
import { shopsActiveJson } from '#transformers/orders/customer_order_transformer'
import { trackedOrderJson } from '#transformers/orders/tracked_order_transformer'

/*
 * T-ORD-013 (the transformer part): the tracking page's `order` prop (docs/08 §2.2;
 * 02 J-07 steps 1 and 2, AC-J07-06; 01 §4.7; R1-S part 5a). Every member is
 * listed, so nothing else follows into the page; a shipment is reduced to the
 * stage the customer is told; a tracking link is kept only when it starts with
 * `https://`; and a shop order follows the order-complete page's rules for
 * `cancelled`, the cash to pay and the confirm-by time. The page over the
 * database is in tests/functional/orders/track_page.spec.ts.
 */

const NOW = new Date('2026-12-01T06:00:00.000Z')
const AHEAD = new Date('2026-12-01T08:00:00.000Z')
const BEHIND = new Date('2026-12-01T04:00:00.000Z')

const shipment = (overrides: Partial<TrackedShipment> = {}): TrackedShipment => ({
  status: 'shipped',
  courierName: 'Nepal Can Move',
  trackingNumber: 'NCM123456',
  trackingUrl: 'https://courier.example/track/NCM123456',
  shippedAt: new Date('2026-11-30T09:12:00.000Z'),
  deliveredAt: null,
  cancelRequestedBy: null,
  ...overrides,
})

const shopOrder = (overrides: Partial<TrackedShopOrder> = {}): TrackedShopOrder => ({
  id: '0192f0f0-0000-7000-8000-000000000001',
  number: 'DN-4K7Q2M9-1',
  shopName: 'Thulo Pasal',
  shippingFeeMinor: 10000,
  totalMinor: 399700,
  estMinDays: 0,
  estMaxDays: 1,
  lines: [
    {
      title: 'Crew tee',
      variantLabel: 'Black / M',
      quantity: 2,
      rejectedQuantity: 0,
      lineTotalMinor: 259800,
    },
    {
      title: 'Crew tee',
      variantLabel: '',
      quantity: 1,
      rejectedQuantity: 0,
      lineTotalMinor: 129900,
    },
  ],
  status: 'accepted',
  acceptanceDueAt: null,
  shipment: null,
  cod: { status: 'awaiting_collection', amountMinor: 399700 },
  shopSlug: 'thulo-pasal',
  shopStatus: 'active',
  ...overrides,
})

const order = (overrides: Partial<TrackedOrder> = {}): TrackedOrder => ({
  number: 'DN-4K7Q2M9',
  placedAt: new Date('2026-11-30T06:00:01.250Z'),
  paymentMethod: 'cod',
  hasEmail: true,
  storeSlug: null,
  districtName: 'Kathmandu',
  grandTotalMinor: 399700,
  shopOrders: [shopOrder()],
  events: [],
  ...overrides,
})

const first = (json: ReturnType<typeof trackedOrderJson>) => json.shop_orders[0]

test.group('T-ORD-013 the tracked order as the page gets it', () => {
  test('T-ORD-013 every member is listed: nothing else of the order, a shop order, a shipment or an event follows into the page', ({
    assert,
  }) => {
    const json = trackedOrderJson(
      order({
        shopOrders: [shopOrder({ shipment: shipment() })],
        events: [
          { type: 'order.placed', at: new Date('2026-11-30T06:00:01.250Z'), shopOrderNumber: null },
        ],
      }),
      NOW
    )
    assert.sameMembers(Object.keys(json), [
      'number',
      'placed_at',
      'payment_method',
      'grand_total',
      'district_name',
      'has_email',
      'shop_orders',
      'events',
    ])
    assert.sameMembers(Object.keys(first(json)), [
      'number',
      'shop_name',
      'shop_slug',
      'shop_social',
      'lines',
      'not_supplied',
      'shipping_fee',
      'total',
      'cancelled',
      'cod_amount',
      'est_min_days',
      'est_max_days',
      'confirm_by',
      'status',
      'shipment',
      'can_cancel',
      'cancellation',
    ])
    assert.sameMembers(Object.keys(first(json).shipment!), [
      'stage',
      'courier_name',
      'tracking_number',
      'tracking_url',
      'shipped_at',
      'delivered_at',
    ])
    assert.sameMembers(Object.keys(json.events[0]), ['type', 'at', 'shop_order_number'])
    assert.sameMembers(Object.keys(first(json).lines[0]), [
      'title',
      'variant_label',
      'quantity',
      'rejected_quantity',
      'line_total',
      'image',
    ])
  })

  test('T-ORD-013 amounts are integer paisa in NPR and times are RFC 3339 UTC', ({ assert }) => {
    const json = trackedOrderJson(
      order({
        shopOrders: [
          shopOrder({
            shipment: shipment({
              status: 'delivered',
              deliveredAt: new Date('2026-12-01T05:00:00.000Z'),
            }),
          }),
        ],
        events: [
          {
            type: 'shop_order.accepted',
            at: new Date('2026-11-30T07:00:00.000Z'),
            shopOrderNumber: 'DN-4K7Q2M9-1',
          },
        ],
      }),
      NOW
    )
    assert.deepEqual(json.grand_total, { amount_minor: 399700, currency: 'NPR' })
    assert.equal(json.placed_at, '2026-11-30T06:00:01.250Z')
    assert.deepEqual(first(json).lines[0].line_total, { amount_minor: 259800, currency: 'NPR' })
    assert.deepEqual(first(json).shipping_fee, { amount_minor: 10000, currency: 'NPR' })
    assert.deepEqual(first(json).total, { amount_minor: 399700, currency: 'NPR' })
    assert.equal(first(json).shipment!.shipped_at, '2026-11-30T09:12:00.000Z')
    assert.equal(first(json).shipment!.delivered_at, '2026-12-01T05:00:00.000Z')
    assert.deepEqual(json.events, [
      {
        type: 'shop_order.accepted',
        at: '2026-11-30T07:00:00.000Z',
        shop_order_number: 'DN-4K7Q2M9-1',
      },
    ])
  })

  test('T-ORD-013 a tracking link is kept only when it starts with https://: {label}')
    .with([
      { label: 'https', url: 'https://courier.example/track/1', kept: true },
      { label: 'http', url: 'http://courier.example/track/1', kept: false },
      { label: 'javascript', url: 'javascript:alert(1)', kept: false },
      { label: 'a data URL', url: 'data:text/html,<p>x</p>', kept: false },
      { label: 'a protocol-relative URL', url: '//courier.example/track/1', kept: false },
      { label: 'upper-case scheme', url: 'HTTPS://courier.example/track/1', kept: false },
      { label: 'none', url: null, kept: false },
    ])
    .run(({ assert }, { url, kept }) => {
      const json = trackedOrderJson(
        order({ shopOrders: [shopOrder({ shipment: shipment({ trackingUrl: url }) })] }),
        NOW
      )
      assert.equal(first(json).shipment!.tracking_url, kept ? url : null)
    })

  test('T-ORD-013 a shop order with no live shipment has shipment null', ({ assert }) => {
    assert.isNull(first(trackedOrderJson(order(), NOW)).shipment)
  })

  test(
    'T-ORD-013 the shipment shows the stage the customer is told, never the status of the row: {status}'
  )
    .with([
      { status: 'pending', stage: 'preparing' },
      { status: 'packed', stage: 'preparing' },
      { status: 'booking_requested', stage: 'preparing' },
      { status: 'booked', stage: 'preparing' },
      { status: 'booking_failed', stage: 'preparing' },
      { status: 'needs_reconciliation', stage: 'preparing' },
      { status: 'shipped', stage: 'shipped' },
      { status: 'out_for_delivery', stage: 'out_for_delivery' },
      { status: 'delivered', stage: 'delivered' },
      { status: 'delivery_failed', stage: 'delivery_failed' },
      { status: 'returning', stage: 'returning' },
      { status: 'returned_to_origin', stage: 'returned_to_origin' },
    ])
    .run(({ assert }, { status, stage }) => {
      const json = trackedOrderJson(
        order({ shopOrders: [shopOrder({ shipment: shipment({ status }) })] }),
        NOW
      )
      assert.equal(first(json).shipment!.stage, stage)
      assert.notProperty(first(json).shipment!, 'status')
    })

  test('T-ORD-013 the status of a shop order is its own', ({ assert }) => {
    for (const status of ['awaiting_acceptance', 'accepted', 'cancelled', 'rejected'] as const) {
      const json = trackedOrderJson(order({ shopOrders: [shopOrder({ status })] }), NOW)
      assert.equal(first(json).status, status)
    }
  })

  test('T-ORD-013 the confirm-by time shows only while the shop has not answered and it is ahead', ({
    assert,
  }) => {
    const waiting = (acceptanceDueAt: Date | null) =>
      first(
        trackedOrderJson(
          order({ shopOrders: [shopOrder({ status: 'awaiting_acceptance', acceptanceDueAt })] }),
          NOW
        )
      )
    assert.equal(waiting(AHEAD).confirm_by, AHEAD.toISOString())
    assert.isNull(waiting(BEHIND).confirm_by)
    assert.isNull(waiting(null).confirm_by)
    // A shop that answered no longer has a deadline, even a stored one that is still ahead.
    assert.isNull(
      first(
        trackedOrderJson(
          order({ shopOrders: [shopOrder({ status: 'accepted', acceptanceDueAt: AHEAD })] }),
          NOW
        )
      ).confirm_by
    )
  })

  test('T-ORD-013 a cancelled or rejected package shows no cash to pay and says it is cancelled; any other does the cash on delivery', ({
    assert,
  }) => {
    for (const status of ['cancelled', 'rejected'] as const) {
      const ended = first(trackedOrderJson(order({ shopOrders: [shopOrder({ status })] }), NOW))
      assert.isTrue(ended.cancelled, status)
      assert.isNull(ended.cod_amount, status)
    }
    for (const status of ['awaiting_acceptance', 'accepted'] as const) {
      const open = first(trackedOrderJson(order({ shopOrders: [shopOrder({ status })] }), NOW))
      assert.isFalse(open.cancelled, status)
      assert.deepEqual(open.cod_amount, { amount_minor: 399700, currency: 'NPR' }, status)
    }
    const gateway = first(
      trackedOrderJson(
        order({ paymentMethod: 'esewa', shopOrders: [shopOrder({ cod: null })] }),
        NOW
      )
    )
    assert.isNull(gateway.cod_amount)
  })

  test('T-ORD-013 T-ORD-003 the cash is the COD payment, which a rejection of some items lowered, and the line says how many', ({
    assert,
  }) => {
    const cod = { status: 'awaiting_collection', amountMinor: 269800 }
    const lines = [{ ...shopOrder().lines[0], rejectedQuantity: 1 }]
    const parcel = first(trackedOrderJson(order({ shopOrders: [shopOrder({ cod, lines })] })))
    assert.equal(parcel.cod_amount?.amount_minor, 269800)
    assert.equal(parcel.total.amount_minor, 399700)
    assert.equal(parcel.not_supplied?.amount_minor, 129900)
    // Paid: no cash to ask for, and the page still knows what came off.
    const paid = first(
      trackedOrderJson(
        order({ shopOrders: [shopOrder({ cod: { ...cod, status: 'collected' }, lines })] })
      )
    )
    assert.isNull(paid.cod_amount)
    assert.equal(paid.not_supplied?.amount_minor, 129900)
    assert.include(parcel.lines[0], { quantity: 2, rejected_quantity: 1 })
  })

  test('T-ORD-013 a package asks for its cash until the parcel is handed over, turned back or paid for, though the shop records the cash later', ({
    assert,
  }) => {
    const asks = (status: string, codStatus = 'awaiting_collection') =>
      first(
        trackedOrderJson(
          order({
            shopOrders: [
              shopOrder({
                cod: { status: codStatus, amountMinor: 399700 },
                shipment: shipment({ status }),
              }),
            ],
          }),
          NOW
        )
      ).cod_amount !== null
    for (const status of ['booked', 'shipped', 'out_for_delivery', 'delivery_failed']) {
      assert.isTrue(asks(status), status)
      // Cash the shop recorded before the delivery (05 §6.3).
      assert.isFalse(asks(status, 'collected'), `${status}, collected`)
    }
    for (const status of ['delivered', 'returning', 'returned_to_origin']) {
      assert.isFalse(asks(status), status)
    }
  })

  test('T-ORD-013 the timeline keeps the order it was read in, and a shop order event names its package', ({
    assert,
  }) => {
    const json = trackedOrderJson(
      order({
        events: [
          { type: 'order.placed', at: new Date('2026-11-30T06:00:01.250Z'), shopOrderNumber: null },
          {
            type: 'shipment.shipped',
            at: new Date('2026-11-30T09:12:00.000Z'),
            shopOrderNumber: 'DN-4K7Q2M9-1',
          },
        ],
      }),
      NOW
    )
    assert.deepEqual(
      json.events.map((event) => [event.type, event.shop_order_number]),
      [
        ['order.placed', null],
        ['shipment.shipped', 'DN-4K7Q2M9-1'],
      ]
    )
  })
})

test.group('T-ORD-013 whether the shops take chats, beside the order (chat part C3)', () => {
  test('T-ORD-013 each package says its shop’s slug, and the page’s shops_active is true for an active shop and false for every other status, by slug, with no status in either', ({
    assert,
  }) => {
    const statuses = ['active', 'suspended', 'closed', 'pending_review', 'rejected']
    const tracked = order({
      shopOrders: statuses.map((shopStatus, index) =>
        shopOrder({ number: `DN-4K7Q2M9-${index + 1}`, shopSlug: `shop-${shopStatus}`, shopStatus })
      ),
    })
    const json = trackedOrderJson(tracked, NOW)
    assert.deepEqual(
      json.shop_orders.map((entry) => entry.shop_slug),
      statuses.map((status) => `shop-${status}`)
    )
    const active = shopsActiveJson(tracked)
    assert.deepEqual(active, {
      'shop-active': true,
      'shop-suspended': false,
      'shop-closed': false,
      'shop-pending_review': false,
      'shop-rejected': false,
    })
    // A customer may not learn which of the other statuses a shop has (07 §4.4): only the slug carries the word here.
    for (const value of Object.values(active)) assert.isBoolean(value)
    const text = JSON.stringify(json).replaceAll(
      /shop-(active|suspended|closed|pending_review|rejected)/g,
      ''
    )
    // A line's `rejected_quantity` counts units, not a shop's status.
    assert.notMatch(
      text.replaceAll('"rejected_quantity"', ''),
      /suspended|closed|pending_review|rejected|shopStatus|shop_status/
    )
  })
})
