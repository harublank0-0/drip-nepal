import { listedTotalMinor } from '#shared/ui/listed_total'
import { test } from '@japa/runner'
import type {
  CustomerOrder,
  CustomerShopOrder,
  MyOrder,
  TrackedShipment,
} from '#modules/orders/queries'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import {
  customerOrderJson,
  maskedPhone,
  myOrderJson,
  shopsActiveJson,
} from '#transformers/orders/customer_order_transformer'

/*
 * T-ORD-015 (the transformer part): the account's orders as `listMyOrders` and
 * `getMyOrder` answer them (06 §13.4, §14.5; R1-S part 5c). Every member is
 * listed, so no ID, account or commission follows into an answer; the recipient's
 * name, area and landmark are opened with the AAD of their place in the order's
 * snapshot, and a member the retention redaction nulled prints empty; the phone is
 * masked from its last four digits; a tracking link is kept only when it starts
 * with `https://`; `late` follows 05 §6.1 for the time given (T-ORD-010 has the
 * boundaries); `can_cancel` is false in R1-S. The answers over the database are
 * tests/functional/orders/my_orders.spec.ts.
 */

const NOW = new Date('2026-12-03T06:00:00.000Z')
const PLACED = new Date('2026-11-30T06:00:01.250Z')
const member = (name: string) => `orders.shipping_address.${name}`

const shipment = (overrides: Partial<TrackedShipment> = {}): TrackedShipment => ({
  status: 'shipped',
  courierName: 'Nepal Can Move',
  trackingNumber: 'NCM123456',
  trackingUrl: 'https://courier.example/track/NCM123456',
  shippedAt: new Date('2026-12-01T09:12:00.000Z'),
  deliveredAt: null,
  cancelRequestedBy: null,
  ...overrides,
})

const shopOrder = (overrides: Partial<CustomerShopOrder> = {}): CustomerShopOrder => ({
  number: 'DN-4K7Q2M9-1',
  status: 'accepted',
  shopSlug: 'thulo-pasal',
  shopName: 'Thulo Pasal',
  shopStatus: 'active',
  social: { whatsapp: null, instagram: null, tiktok: null, facebook: null },
  totalMinor: 399700,
  shippingFeeMinor: 10000,
  estMinDays: 2,
  estMaxDays: 5,
  acceptanceDueAt: new Date('2026-12-02T06:00:01.250Z'),
  enteredAwaitingAcceptanceAt: PLACED,
  items: [
    {
      title: 'Crew tee',
      variantLabel: 'Colour: Black / Size: M',
      quantity: 2,
      rejectedQuantity: 1,
      unitPriceMinor: 129900,
      image: null,
    },
  ],
  shipment: null,
  payment: { method: 'cod', status: 'awaiting_collection', amountMinor: 269800 },
  events: [{ type: 'order.placed', at: PLACED }],
  ...overrides,
})

const order = (overrides: Partial<CustomerOrder> = {}): CustomerOrder => ({
  number: 'DN-4K7Q2M9',
  status: 'in_progress',
  placedAt: PLACED,
  paymentMethod: 'cod',
  grandTotalMinor: 269800,
  address: {
    recipientNameEnc: encryptField('Sita Shrestha', member('recipient_name_enc')),
    recipientPhoneLast4: '4567',
    province: 'Bagmati',
    district: 'Kathmandu',
    localLevel: 'Kathmandu Metropolitan City',
    wardNo: 10,
    areaToleEnc: encryptField('Thamel', member('area_tole_enc')),
    streetLandmarkEnc: encryptField('Near the Garden of Dreams', member('street_landmark_enc')),
  },
  shopOrders: [shopOrder()],
  ...overrides,
})

test.group('T-ORD-015 the account order as the answer gets it', () => {
  test('T-ORD-015 every member is listed: nothing else of the order, a shop order, a line or a shipment follows', ({
    assert,
  }) => {
    const json = customerOrderJson(
      order({ shopOrders: [shopOrder({ shipment: shipment() })] }),
      NOW
    )
    assert.sameMembers(Object.keys(json), [
      'number',
      'status',
      'placed_at',
      'payment_method',
      'shipping_address',
      'grand_total',
      'shop_orders',
    ])
    assert.sameMembers(Object.keys(json.shipping_address), [
      'recipient_name',
      'recipient_phone_masked',
      'province',
      'district',
      'local_level',
      'ward_no',
      'area_tole',
      'street_landmark',
    ])
    const [first] = json.shop_orders
    assert.sameMembers(Object.keys(first), [
      'number',
      'shop',
      'shop_social',
      'status',
      'late',
      'items',
      'shipment',
      'payment',
      'timeline',
      'can_cancel',
      'cancellation',
      'not_supplied',
      'shipping_fee',
      'est_min_days',
      'est_max_days',
      'confirm_by',
    ])
    assert.sameMembers(Object.keys(first.shop), ['slug', 'name'])
    assert.sameMembers(Object.keys(first.items[0]), [
      'title',
      'variant_label',
      'quantity',
      'rejected_quantity',
      'unit_price',
      'image',
    ])
    assert.sameMembers(Object.keys(first.shipment!), [
      'status',
      'courier_name',
      'tracking_number',
      'tracking_url',
      'shipped_at',
      'delivered_at',
    ])
    assert.sameMembers(Object.keys(first.payment), ['method', 'status', 'amount_due'])
    assert.sameMembers(Object.keys(first.timeline[0]), ['type', 'at'])
  })

  test('T-ORD-015 the address is opened for its owner, with the phone masked', ({ assert }) => {
    const json = customerOrderJson(order(), NOW)
    assert.deepEqual(json.shipping_address, {
      recipient_name: 'Sita Shrestha',
      recipient_phone_masked: '******4567',
      province: 'Bagmati',
      district: 'Kathmandu',
      local_level: 'Kathmandu Metropolitan City',
      ward_no: 10,
      area_tole: 'Thamel',
      street_landmark: 'Near the Garden of Dreams',
    })
  })

  test('T-ORD-015 a member the retention redaction nulled prints as an empty name or area and a null landmark', ({
    assert,
  }) => {
    const redacted = order()
    const json = customerOrderJson(
      {
        ...redacted,
        address: {
          ...redacted.address,
          recipientNameEnc: null,
          areaToleEnc: null,
          streetLandmarkEnc: null,
        },
      },
      NOW
    )
    assert.equal(json.shipping_address.recipient_name, '')
    assert.equal(json.shipping_address.area_tole, '')
    assert.isNull(json.shipping_address.street_landmark)
  })

  test('T-ORD-015 the promise of the checkout: the fee, the estimate, and the deadline while the shop has not answered and it is ahead', ({
    assert,
  }) => {
    const promise = (overrides: Partial<CustomerShopOrder>, now: Date) => {
      const json = customerOrderJson(order({ shopOrders: [shopOrder(overrides)] }), now)
      const [first] = json.shop_orders
      return {
        shipping_fee: first.shipping_fee,
        est_min_days: first.est_min_days,
        est_max_days: first.est_max_days,
        confirm_by: first.confirm_by,
      }
    }
    const due = '2026-12-02T06:00:01.250Z'
    const before = new Date('2026-12-01T06:00:00.000Z')
    assert.deepEqual(promise({ status: 'awaiting_acceptance' }, before), {
      shipping_fee: { amount_minor: 10000, currency: 'NPR' },
      est_min_days: 2,
      est_max_days: 5,
      confirm_by: due,
    })
    assert.isNull(promise({ status: 'awaiting_acceptance' }, new Date(due)).confirm_by)
    assert.isNull(promise({ status: 'accepted' }, before).confirm_by)
  })

  test('T-ORD-015 the phone mask is six stars and the last four digits', ({ assert }) => {
    assert.equal(maskedPhone('4321'), '******4321')
    assert.match(maskedPhone('0001'), /^\*{6}[0-9]{4}$/)
  })

  test('T-ORD-015 amounts are integer paisa in NPR, times RFC 3339 UTC, and can_cancel is false', ({
    assert,
  }) => {
    const json = customerOrderJson(
      order({ shopOrders: [shopOrder({ shipment: shipment() })] }),
      NOW
    )
    const [first] = json.shop_orders
    assert.deepEqual(json.grand_total, { amount_minor: 269800, currency: 'NPR' })
    assert.equal(json.placed_at, '2026-11-30T06:00:01.250Z')
    assert.deepEqual(first.shop, { slug: 'thulo-pasal', name: 'Thulo Pasal' })
    assert.deepEqual(first.items[0], {
      title: 'Crew tee',
      variant_label: 'Colour: Black / Size: M',
      quantity: 2,
      rejected_quantity: 1,
      unit_price: { amount_minor: 129900, currency: 'NPR' },
      image: null,
    })
    assert.deepEqual(first.payment, {
      method: 'cod',
      status: 'awaiting_collection',
      amount_due: { amount_minor: 269800, currency: 'NPR' },
    })
    assert.deepEqual(first.shipment, {
      status: 'shipped',
      courier_name: 'Nepal Can Move',
      tracking_number: 'NCM123456',
      tracking_url: 'https://courier.example/track/NCM123456',
      shipped_at: '2026-12-01T09:12:00.000Z',
      delivered_at: null,
    })
    assert.deepEqual(first.timeline, [{ type: 'order.placed', at: '2026-11-30T06:00:01.250Z' }])
    assert.isFalse(first.can_cancel)
  })

  test('T-ORD-015 the shipment keeps its own status: {status}')
    .with([{ status: 'booking_requested' }, { status: 'packed' }, { status: 'delivered' }])
    .run(({ assert }, { status }) => {
      const json = customerOrderJson(
        order({ shopOrders: [shopOrder({ shipment: shipment({ status }) })] }),
        NOW
      )
      assert.equal(json.shop_orders[0].shipment!.status, status)
    })

  test('T-ORD-015 a tracking link is kept only when it starts with https://: {label}')
    .with([
      { label: 'https', url: 'https://courier.example/track/1', kept: true },
      { label: 'http', url: 'http://courier.example/track/1', kept: false },
      { label: 'javascript', url: 'javascript:alert(1)', kept: false },
      { label: 'none', url: null, kept: false },
    ])
    .run(({ assert }, { url, kept }) => {
      const json = customerOrderJson(
        order({ shopOrders: [shopOrder({ shipment: shipment({ trackingUrl: url }) })] }),
        NOW
      )
      assert.equal(json.shop_orders[0].shipment!.tracking_url, kept ? url : null)
    })

  test('T-ORD-015 late follows 05 §6.1 for the time given [T-ORD-010]', ({ assert }) => {
    const threeDays = order({ shopOrders: [shopOrder({ estMaxDays: 3 })] })
    // Placed 2026-11-30T06:00:01.250Z with a 3-day promise: due 2026-12-03T06:00:01.250Z.
    assert.isFalse(customerOrderJson(threeDays, NOW).shop_orders[0].late)
    assert.isTrue(
      customerOrderJson(threeDays, new Date('2026-12-03T06:00:01.250Z')).shop_orders[0].late
    )
    const delivered = order({
      shopOrders: [shopOrder({ estMaxDays: 0, shipment: shipment({ status: 'delivered' }) })],
    })
    assert.isFalse(customerOrderJson(delivered, NOW).shop_orders[0].late)
  })
})

test.group(
  'T-ORD-015 whether each shop takes chats, which the order page carries for its Chat button',
  () => {
    // What a customer may not learn (docs/07 §4.4): none of these words may reach the page.
    const WORDS = /suspended|closed|pending_review|rejected/

    test('T-ORD-015 each package’s shop is a boolean by the shop’s slug, true only for an active shop (T-UI-072)', ({
      assert,
    }) => {
      const mixed = order({
        shopOrders: [
          shopOrder({ number: 'DN-4K7Q2M9-1', shopSlug: 'thulo-pasal', shopStatus: 'active' }),
          shopOrder({ number: 'DN-4K7Q2M9-2', shopSlug: 'sano-pasal', shopStatus: 'suspended' }),
        ],
      })
      assert.deepEqual(shopsActiveJson(mixed), { 'thulo-pasal': true, 'sano-pasal': false })

      // Every other status is the same `false`, and the answer never says which it was.
      for (const status of ['pending_review', 'rejected', 'suspended', 'closed']) {
        const other = order({ shopOrders: [shopOrder({ shopStatus: status })] })
        const answer = shopsActiveJson(other)
        assert.deepEqual(answer, { 'thulo-pasal': false }, status)
        assert.notMatch(JSON.stringify(answer), WORDS, status)
      }
      assert.notMatch(JSON.stringify(shopsActiveJson(mixed)), WORDS)
    })

    test('T-ORD-015 the order itself carries no status of the shop: `getMyOrder` answers `ShopSummary`', ({
      assert,
    }) => {
      const suspended = order({ shopOrders: [shopOrder({ shopStatus: 'suspended' })] })
      const json = customerOrderJson(suspended, NOW)
      for (const packaged of json.shop_orders) {
        assert.sameMembers(Object.keys(packaged.shop), ['slug', 'name'])
      }
      // (`rejected_quantity` is a line's member, so only the words of a shop's status are checked.)
      assert.notMatch(JSON.stringify(json), /suspended|closed|pending_review/)
    })
  }
)

test.group('T-ORD-015 the account order list item', () => {
  test('T-ORD-015 an item has the number, time, status, total, package count and each package number and status, nothing else', ({
    assert,
  }) => {
    const item: MyOrder = {
      number: 'DN-4K7Q2M9',
      placedAt: PLACED,
      status: 'placed',
      grandTotalMinor: 634800,
      shopOrders: [
        {
          number: 'DN-4K7Q2M9-1',
          status: 'accepted',
          totalMinor: 400000,
          cod: { amountMinor: 400000 },
        },
        {
          number: 'DN-4K7Q2M9-2',
          status: 'awaiting_acceptance',
          totalMinor: 234800,
          cod: { amountMinor: 234800 },
        },
      ],
    }
    assert.deepEqual(myOrderJson(item), {
      number: 'DN-4K7Q2M9',
      placed_at: '2026-11-30T06:00:01.250Z',
      status: 'placed',
      grand_total: { amount_minor: 634800, currency: 'NPR' },
      not_supplied: null,
      shop_order_count: 2,
      shop_orders: [
        { number: 'DN-4K7Q2M9-1', status: 'accepted' },
        { number: 'DN-4K7Q2M9-2', status: 'awaiting_acceptance' },
      ],
    })
  })
  test('T-ORD-003 T-ORD-015 an item says what the shops could not supply, and a package that ended takes nothing off', ({
    assert,
  }) => {
    const parcel = (number: string, status: 'accepted' | 'cancelled', cash: number) => ({
      number,
      status,
      totalMinor: 100000,
      cod: { amountMinor: cash },
    })
    const json = myOrderJson({
      number: 'DN-4K7Q2M9',
      placedAt: PLACED,
      status: 'in_progress',
      grandTotalMinor: 300000,
      shopOrders: [
        parcel('DN-4K7Q2M9-1', 'accepted', 70000),
        parcel('DN-4K7Q2M9-2', 'accepted', 95000),
        parcel('DN-4K7Q2M9-3', 'cancelled', 60000),
      ],
    })
    // The total stays as placed: the checkout finds a lost order by it (08 §11.4).
    assert.equal(json.grand_total.amount_minor, 300000)
    assert.deepEqual(json.not_supplied, { amount_minor: 35000, currency: 'NPR' })
    assert.equal(listedTotalMinor(json.grand_total, json.not_supplied), 265000)
  })
})
