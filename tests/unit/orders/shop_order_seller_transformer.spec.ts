import { test } from '@japa/runner'
import { ACTOR_TYPES } from '#modules/audit/domain/actor_type'
import { ORDER_EVENT_SOURCE_OF, type OrderEventActorType } from '#shared/orders/event_source'
import type { Logger } from '@adonisjs/core/logger'
import type { SellerShipment, SellerShopOrder, ShopOrderListItem } from '#modules/orders/queries'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import {
  recipientMaskedJson,
  shopOrderListItemJson,
  shopOrderSellerJson,
} from '#transformers/seller/shop_order_seller_transformer'

/*
 * T-ORD-016 and T-SEC-033 (the transformer part): the shop's own shop orders as
 * `listShopOrders` and `getShopOrder` answer them (06 §13.5, §3.6; 07 §5.2, §5.5;
 * R1-S part 6a). Every member is listed, so no ID, account, email or commission
 * follows into an answer; the masked form is the name's initial (at most 8 UTF-16
 * code units), the district and the phone's last four digits, with a redacted
 * member null and a name that does not decrypt null and logged without its value;
 * the recipient and the customer's note are opened only for a member who may see
 * contact inside the window, else null, the recipient with the AAD of its place in
 * the order's snapshot; a list row never has `recipient`; a tracking link is kept
 * only when it starts with `https://`; `late` follows 05 §6.1 for the time given,
 * with the list's shipment test (T-ORD-010 has the boundaries). The answers over the
 * database are tests/functional/orders/shop_orders.spec.ts; the window's boundaries
 * tests/unit/orders/contact_window.spec.ts.
 */

const NOW = new Date('2026-12-03T06:00:00.000Z')
const NUMBER = 'DN-4K7Q2M9-1'
const PLACED = new Date('2026-12-02T06:00:01.250Z')
const DUE = new Date('2026-12-04T06:00:01.250Z')
const DAY = 24 * 60 * 60 * 1000
const member = (name: string) => `orders.shipping_address.${name}`

const shipment = (overrides: Partial<SellerShipment> = {}): SellerShipment => ({
  status: 'shipped',
  courierName: 'Nepal Can Move',
  trackingNumber: 'NCM123456',
  trackingUrl: 'https://courier.example/track/NCM123456',
  shippedAt: new Date('2026-12-02T09:12:00.000Z'),
  deliveredAt: null,
  cancelRequestedBy: null,
  cancellationRecordable: false,
  attemptCount: 1,
  merchantReference: 'DN-4K7Q2M9-1-S1',
  cancelRequestedAt: null,
  bookingFailure: null,
  ...overrides,
})

const shopOrder = (overrides: Partial<SellerShopOrder> = {}): SellerShopOrder => ({
  number: 'DN-4K7Q2M9-1',
  orderNumber: 'DN-4K7Q2M9',
  status: 'awaiting_acceptance',
  placedAt: PLACED,
  acceptanceDueAt: DUE,
  estMinDays: 1,
  estMaxDays: 3,
  enteredAwaitingAcceptanceAt: PLACED,
  hasDeliveredShipment: false,
  completedAt: null,
  cancelledAt: null,
  rejectedAt: null,
  shippingFeeMinor: 10000,
  totalMinor: 269800,
  customerNote: 'Please call before delivery.',
  verificationStatus: 'pending',
  verificationMethod: null,
  verifiedAt: null,
  phoneConfirmationRequired: true,
  items: [
    {
      id: '01938a00-0000-7000-8000-0000000000a1',
      title: 'Crew tee',
      variantLabel: 'Colour: Black / Size: M',
      sku: 'TS-BLK-M',
      quantity: 2,
      rejectedQuantity: 0,
      shippedQuantity: null,
      unitPriceMinor: 129900,
      lineTotalMinor: 259800,
      photo: { src: 'https://media.example/tee.jpg', srcset: '' },
    },
  ],
  shipment: null,
  payment: { method: 'cod', status: 'awaiting_collection', amountMinor: 269800 },
  events: [{ type: 'shop_order.placed', at: PLACED, actorType: 'customer' }],
  address: {
    recipientNameEnc: encryptField('Sita Shrestha', member('recipient_name_enc')),
    recipientPhoneEnc: encryptField('+9779841234567', member('recipient_phone_enc')),
    recipientPhoneLast4: '4567',
    province: 'Bagmati',
    district: 'Kathmandu',
    localLevel: 'Kathmandu Metropolitan City',
    wardNo: 5,
    areaToleEnc: encryptField('Thamel', member('area_tole_enc')),
    streetLandmarkEnc: encryptField('Near the Garden of Dreams', member('street_landmark_enc')),
    locationPinEnc: null,
  },
  ...overrides,
})

const listItem = (overrides: Partial<ShopOrderListItem> = {}): ShopOrderListItem => ({
  number: 'DN-4K7Q2M9-1',
  orderNumber: 'DN-4K7Q2M9',
  status: 'awaiting_acceptance',
  placedAt: PLACED,
  acceptanceDueAt: DUE,
  late: false,
  itemCount: 2,
  leadItem: { title: 'Crew tee', variantLabel: 'Colour: Black / Size: M', photo: null },
  totalMinor: 269800,
  payment: { method: 'cod', status: 'awaiting_collection', amountMinor: 269800 },
  shipmentStatus: null,
  recipient: {
    recipientNameEnc: encryptField('Sita Shrestha', member('recipient_name_enc')),
    district: 'Kathmandu',
    recipientPhoneLast4: '4567',
  },
  ...overrides,
})

const MASKED = { name_initial: 'S', district: 'Kathmandu', phone_last4: '4567' }

// A logger that keeps what is warned, to check that a warning holds no value.
function recordingLogger() {
  const warnings: { fields: Record<string, unknown>; message: string }[] = []
  const logger = {
    warn: (fields: Record<string, unknown>, message: string) => warnings.push({ fields, message }),
  } as unknown as Logger
  return { logger, warnings }
}

test.group('T-ORD-016 the seller order transformer', () => {
  test('T-ORD-016 a list row lists its members, the masked recipient and never recipient [T-SEC-033]', ({
    assert,
  }) => {
    const json = shopOrderListItemJson(listItem({ shipmentStatus: 'pending', late: true }))
    assert.deepEqual(json, {
      number: 'DN-4K7Q2M9-1',
      order_number: 'DN-4K7Q2M9',
      status: 'awaiting_acceptance',
      placed_at: '2026-12-02T06:00:01.250Z',
      acceptance_due_at: '2026-12-04T06:00:01.250Z',
      late: true,
      item_count: 2,
      lead_item: { title: 'Crew tee', variant_label: 'Colour: Black / Size: M', photo: null },
      total: { amount_minor: 269800, currency: 'NPR' },
      not_supplied: null,
      payment: { method: 'cod', status: 'awaiting_collection' },
      shipment_status: 'pending',
      recipient_masked: MASKED,
    })
    assert.notProperty(json, 'recipient')
  })

  test('T-ORD-016 the timeline tells a step the courier reported from one the shop recorded', ({
    assert,
  }) => {
    assert.sameMembers(Object.keys(ORDER_EVENT_SOURCE_OF), [...ACTOR_TYPES])
    const by = (actorType: OrderEventActorType) =>
      shopOrderSellerJson(
        shopOrder({ events: [{ type: 'shipment.delivered', at: PLACED, actorType }] }),
        { mayViewContact: false },
        NOW
      ).timeline[0].by
    assert.equal(by('provider'), 'courier')
    assert.equal(by('shop_member'), 'shop')
    assert.equal(by('customer'), 'customer')
    assert.equal(by('platform_staff'), 'dripnepal')
    assert.equal(by('system'), 'dripnepal')
  })

  test('T-ORD-016 the detail lists its members, member by member, for a member who may see contact', ({
    assert,
  }) => {
    const json = shopOrderSellerJson(shopOrder(), { mayViewContact: true }, NOW)
    assert.deepEqual(json, {
      number: 'DN-4K7Q2M9-1',
      order_number: 'DN-4K7Q2M9',
      status: 'awaiting_acceptance',
      placed_at: '2026-12-02T06:00:01.250Z',
      acceptance_due_at: '2026-12-04T06:00:01.250Z',
      late: false,
      est_min_days: 1,
      est_max_days: 3,
      deliver_by: '2026-12-05T06:00:01.250Z',
      items: [
        {
          id: '01938a00-0000-7000-8000-0000000000a1',
          title: 'Crew tee',
          variant_label: 'Colour: Black / Size: M',
          sku: 'TS-BLK-M',
          quantity: 2,
          rejected_quantity: 0,
          shipped_quantity: null,
          unit_price: { amount_minor: 129900, currency: 'NPR' },
          line_total: { amount_minor: 259800, currency: 'NPR' },
          photo: { src: 'https://media.example/tee.jpg', srcset: '' },
        },
      ],
      shipping_fee: { amount_minor: 10000, currency: 'NPR' },
      total: { amount_minor: 269800, currency: 'NPR' },
      customer_note: 'Please call before delivery.',
      payment: {
        method: 'cod',
        status: 'awaiting_collection',
        amount_due: { amount_minor: 269800, currency: 'NPR' },
      },
      shipment: null,
      timeline: [{ type: 'shop_order.placed', at: '2026-12-02T06:00:01.250Z', by: 'customer' }],
      verification: {
        status: 'pending',
        method: null,
        verified_at: null,
        phone_confirmation_required: true,
      },
      recipient: {
        name: 'Sita Shrestha',
        phone: '+9779841234567',
        address: {
          province: 'Bagmati',
          district: 'Kathmandu',
          local_level: 'Kathmandu Metropolitan City',
          ward_no: 5,
          area_tole: 'Thamel',
          street_landmark: 'Near the Garden of Dreams',
          location: null,
        },
      },
      recipient_masked: MASKED,
    })
  })

  test('T-SEC-033 a member who may not see contact gets recipient and customer_note null, and the masked form', ({
    assert,
  }) => {
    const json = shopOrderSellerJson(shopOrder(), { mayViewContact: false }, NOW)
    assert.isNull(json.recipient)
    assert.isNull(json.customer_note)
    assert.deepEqual(json.recipient_masked, MASKED)
    const text = JSON.stringify(json)
    for (const hidden of [
      'Sita Shrestha',
      '+9779841234567',
      'Thamel',
      'Garden of Dreams',
      'Please call before delivery.',
    ]) {
      assert.notInclude(text, hidden)
    }
  })

  test('T-SEC-033 a shop order completed 30 days and a minute ago is masked; 29 days ago it is not', ({
    assert,
  }) => {
    const completed = (daysAgo: number) =>
      shopOrder({
        status: 'completed',
        completedAt: new Date(NOW.getTime() - daysAgo * DAY),
        hasDeliveredShipment: true,
        shipment: shipment({
          status: 'delivered',
          deliveredAt: new Date(NOW.getTime() - 40 * DAY),
        }),
      })
    const within = shopOrderSellerJson(completed(29), { mayViewContact: true }, NOW)
    assert.isNotNull(within.recipient)
    assert.equal(within.customer_note, 'Please call before delivery.')
    const later = new Date(NOW.getTime() + 60 * 1000)
    const after = shopOrderSellerJson(completed(30), { mayViewContact: true }, later)
    assert.isNull(after.recipient)
    assert.isNull(after.customer_note)
  })

  test('T-SEC-033 the masked form: the first character of the name, upper case; a redacted member is null', ({
    assert,
  }) => {
    const source = (name: string | null, last4: string | null) => ({
      recipientNameEnc: name === null ? null : encryptField(name, member('recipient_name_enc')),
      district: 'Lalitpur',
      recipientPhoneLast4: last4,
    })
    assert.deepEqual(recipientMaskedJson(source('  gita Tamang', '0001'), NUMBER), {
      name_initial: 'G',
      district: 'Lalitpur',
      phone_last4: '0001',
    })
    // A Devanagari name keeps its first letter with its vowel sign.
    assert.equal(recipientMaskedJson(source('सीता', '0001'), NUMBER).name_initial, 'सी')
    assert.deepEqual(recipientMaskedJson(source(null, null), NUMBER), {
      name_initial: null,
      district: 'Lalitpur',
      phone_last4: null,
    })
  })

  test('T-SEC-033 the initial is cut to 8 UTF-16 code units, whole code points only', ({
    assert,
  }) => {
    const initialOf = (name: string) =>
      recipientMaskedJson(
        {
          recipientNameEnc: encryptField(name, member('recipient_name_enc')),
          district: 'Lalitpur',
          recipientPhoneLast4: null,
        },
        NUMBER
      ).name_initial
    // One grapheme of 21 code units: a letter and twenty combining acute accents.
    const accents = initialOf(`a${'\u0301'.repeat(20)}bc`)
    assert.equal(accents, `A${'\u0301'.repeat(7)}`)
    assert.lengthOf(accents!, 8)
    // Combining marks of two code units each: the cut never splits a surrogate pair.
    const astral = initialOf(`a${'\u{1D167}'.repeat(5)}b`)
    assert.equal(astral, `A${'\u{1D167}'.repeat(3)}`)
    assert.lengthOf(astral!, 7)
  })

  test('T-SEC-033 a name that does not decrypt gives a null initial and a warning with the number and the error class only; the unmasked recipient still throws', ({
    assert,
  }) => {
    const { logger, warnings } = recordingLogger()
    // Sealed for another member of the snapshot, so its AAD does not match.
    const misplaced = encryptField('Sita Shrestha', member('recipient_phone_enc'))
    const row = shopOrderListItemJson(
      listItem({
        recipient: {
          recipientNameEnc: misplaced,
          district: 'Kathmandu',
          recipientPhoneLast4: '4567',
        },
      }),
      { logger }
    )
    assert.deepEqual(row.recipient_masked, {
      name_initial: null,
      district: 'Kathmandu',
      phone_last4: '4567',
    })
    assert.lengthOf(warnings, 1)
    assert.deepEqual(warnings[0].fields, {
      event: 'orders.recipient_name_undecryptable',
      shop_order_number: NUMBER,
      reason: 'field orders.shipping_address.recipient_name_enc does not decrypt',
    })
    const logged = JSON.stringify(warnings)
    assert.notInclude(logged, misplaced)
    assert.notInclude(logged, 'Sita')

    // The detail's masked form follows the same rule; its unmasked recipient does not.
    const broken = shopOrder({ address: { ...shopOrder().address, recipientNameEnc: misplaced } })
    const masked = shopOrderSellerJson(broken, { mayViewContact: false }, NOW, { logger })
    assert.isNull(masked.recipient)
    assert.isNull(masked.recipient_masked.name_initial)
    assert.throws(() => shopOrderSellerJson(broken, { mayViewContact: true }, NOW, { logger }))
  })

  test('T-ORD-016 the shipment: its members, attempts, and a tracking link only when it is https', ({
    assert,
  }) => {
    const json = shopOrderSellerJson(
      shopOrder({ status: 'accepted', shipment: shipment() }),
      { mayViewContact: true },
      NOW
    )
    assert.deepEqual(json.shipment, {
      status: 'shipped',
      courier_name: 'Nepal Can Move',
      tracking_number: 'NCM123456',
      tracking_url: 'https://courier.example/track/NCM123456',
      attempt_count: 1,
      shipped_at: '2026-12-02T09:12:00.000Z',
      delivered_at: null,
      courier_reference: 'DN4K7Q2M91S1',
      cancel_requested_at: null,
      cancel_requested_by: null,
      cancellation_recordable: false,
      booking_failure: null,
    })
    const plain = shopOrderSellerJson(
      shopOrder({
        status: 'accepted',
        shipment: shipment({ trackingUrl: 'http://courier.example/track/1' }),
      }),
      { mayViewContact: true },
      NOW
    )
    assert.isNull(plain.shipment!.tracking_url)
  })

  test("T-ORD-016 late follows 05 §6.1 for the time given, with the list's shipment test [T-ORD-010]", ({
    assert,
  }) => {
    const order = shopOrder({ estMaxDays: 1 })
    assert.isFalse(shopOrderSellerJson(order, { mayViewContact: true }, PLACED).late)
    const dayLater = new Date(PLACED.getTime() + DAY)
    assert.isTrue(shopOrderSellerJson(order, { mayViewContact: true }, dayLater).late)
    const delivered = shopOrder({
      status: 'accepted',
      estMaxDays: 1,
      hasDeliveredShipment: true,
      shipment: shipment({ status: 'delivered', deliveredAt: dayLater }),
    })
    assert.isFalse(shopOrderSellerJson(delivered, { mayViewContact: true }, dayLater).late)
    // Any delivered shipment counts, as in `LATE_SQL`, whatever the live shipment shows.
    const deliveredEarlier = shopOrder({
      status: 'accepted',
      estMaxDays: 1,
      hasDeliveredShipment: true,
      shipment: shipment({ status: 'shipped' }),
    })
    assert.isFalse(shopOrderSellerJson(deliveredEarlier, { mayViewContact: true }, dayLater).late)
  })
})
