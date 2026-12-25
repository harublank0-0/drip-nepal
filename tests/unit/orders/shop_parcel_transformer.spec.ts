import { test } from '@japa/runner'
import type { ShopParcel } from '#modules/orders/queries'
import { shopParcelJson } from '#transformers/seller/shop_parcel_transformer'

/*
 * T-ORD-120 (the transformer part; docs/06 §13.5; workspace part V4a): what a row of the delivery
 * queue may never say, whatever the database holds. The rest of a row is checked over the operation in
 * tests/functional/orders/shop_parcels.spec.ts.
 */
const parcel = (overrides: Partial<ShopParcel> = {}): ShopParcel => ({
  number: 'DN-4K7Q2M9-1',
  orderNumber: 'DN-4K7Q2M9',
  orderStatus: 'accepted',
  status: 'shipped',
  itemCount: 1,
  leadItem: { title: 'Dhaka Topi', variantLabel: 'M', photo: null },
  courierName: 'Aramex',
  trackingNumber: 'AX-1',
  trackingUrl: 'https://courier.example/track/AX-1',
  cancelRequestedAt: null,
  lastEvent: { event: 'shipped', actorType: 'shop_member' },
  updatedAt: new Date('2026-12-24T06:00:00.000Z'),
  lateCheck: {
    status: 'accepted',
    shipmentStatus: 'shipped',
    enteredAwaitingAcceptanceAt: new Date('2026-12-23T06:00:00.000Z'),
    estMaxDays: 3,
  },
  payment: { method: 'cod', status: 'awaiting_collection', amountMinor: 110000 },
  recipient: { recipientNameEnc: null, district: 'Kathmandu', recipientPhoneLast4: '4567' },
  ...overrides,
})

test.group('T-ORD-120 a row of the delivery queue', () => {
  test('T-ORD-120 a tracking link is kept only when it starts with https: {label}')
    .with([
      { label: 'https', url: 'https://courier.example/track/AX-1', kept: true },
      { label: 'http', url: 'http://courier.example/track/AX-1', kept: false },
      { label: 'javascript', url: 'javascript:alert(1)', kept: false },
      { label: 'none', url: null, kept: false },
    ])
    .run(({ assert }, { url, kept }) => {
      assert.equal(shopParcelJson(parcel({ trackingUrl: url })).tracking_url, kept ? url : null)
    })

  test('T-ORD-120 the last step says which side recorded it, and a parcel with none says so', ({
    assert,
  }) => {
    const by = (actorType: 'shop_member' | 'provider' | 'platform_staff') =>
      shopParcelJson(parcel({ lastEvent: { event: 'shipped', actorType } })).last_event?.by
    assert.deepEqual(
      [by('shop_member'), by('provider'), by('platform_staff')],
      ['shop', 'courier', 'dripnepal']
    )
    assert.isNull(shopParcelJson(parcel({ lastEvent: null })).last_event)
  })

  test('T-ORD-120 the estimate ends three days after the order was placed, and is late from then', ({
    assert,
  }) => {
    const said = (now: string) => {
      const { deliver_by: by, late } = shopParcelJson(parcel(), {}, new Date(now))
      return [by, late]
    }
    const by = '2026-12-26T06:00:00.000Z'
    assert.deepEqual(said('2026-12-26T05:59:59.999Z'), [by, false])
    assert.deepEqual(said(by), [by, true])
  })
})
