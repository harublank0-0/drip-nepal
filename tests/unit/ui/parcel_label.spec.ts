import { test } from '@japa/runner'
import { parcelLabel, type LabelledOrder } from '#shared/ui/parcel_label'

/*
 * T-UI-112: the label a shop prints for a parcel (01 AC-FR-FUL-001-5): when there is one, and what
 * it counts. That `recipient` is null for a `viewer` and outside the window is T-SEC-033.
 */
const order = (over: Partial<LabelledOrder> = {}): LabelledOrder => ({
  number: 'DN-4K7Q2M9-1',
  status: 'accepted',
  items: [
    { quantity: 2, rejected_quantity: 1 },
    { quantity: 1, rejected_quantity: 0 },
  ],
  payment: { status: 'awaiting_collection', amount_due: { amount_minor: 269800 } },
  shipment: { status: 'pending', courier_name: null, tracking_number: null },
  recipient: {
    name: 'Example Buyer',
    phone: '+9779800000000',
    address: {
      province: 'Bagmati',
      district: 'Kathmandu',
      local_level: 'Kathmandu Metropolitan City',
      ward_no: 10,
      area_tole: 'Example Tole',
      street_landmark: null,
    },
  },
  ...over,
})
const shipment = (status: string) => ({
  status,
  courier_name: 'Nepal Can Move',
  tracking_number: '1001',
})

test.group('T-UI-112 the label of a parcel', () => {
  test('T-UI-112 it holds the cash to collect, the units that are sent and the courier once it is known', ({
    assert,
  }) => {
    assert.include(parcelLabel(order()), {
      number: 'DN-4K7Q2M9-1',
      cashMinor: 269800,
      units: 2,
      courierName: null,
      trackingNumber: null,
    })
    assert.include(parcelLabel(order({ shipment: shipment('booked') })), {
      courierName: 'Nepal Can Move',
      trackingNumber: '1001',
    })
    const paid = order({ payment: { status: 'captured', amount_due: { amount_minor: 269800 } } })
    assert.isNull(parcelLabel(paid)!.cashMinor, 'a paid parcel asks for no cash')
  })

  test('T-UI-112 there is one only while an accepted order is with the shop', ({ assert }) => {
    for (const status of ['pending', 'packed', 'booked']) {
      assert.isNotNull(parcelLabel(order({ shipment: shipment(status) })), status)
    }
    for (const status of ['booking_requested', 'shipped', 'delivered', 'returned_to_origin']) {
      assert.isNull(parcelLabel(order({ shipment: shipment(status) })), status)
    }
    assert.isNull(parcelLabel(order({ shipment: null })))
    // A rejected order keeps its shipment's last state (05 §6.3).
    for (const status of ['awaiting_acceptance', 'rejected', 'cancelled', 'completed']) {
      assert.isNull(parcelLabel(order({ status })), status)
    }
  })

  test('T-UI-112 there is none for a reader who may not see the recipient', ({ assert }) => {
    assert.isNull(parcelLabel(order({ recipient: null })))
  })
})
