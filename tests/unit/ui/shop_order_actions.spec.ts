import { test } from '@japa/runner'
import { SHIPMENT_STATUSES } from '#modules/orders/domain/shipment_status'
import { SHOP_ORDER_REJECTION_REASONS } from '#modules/orders/domain/shop_order_rejection_reason'
import { SHOP_ORDER_STATUSES } from '#modules/orders/domain/shop_order_status'
import { ORDER_VERIFICATION_STATUSES } from '#modules/orders/domain/order_verification_status'
import {
  REJECTION_REASONS,
  offersPhoneConfirmation,
  rejectionBody,
  shopOrderActions,
  shownShipmentStatus,
  type ShopOrderAction,
} from '#shared/ui/shop_order_actions'

/*
 * T-ORD-017 (docs/10 §6; R1-S part 6b-i): the actions the seller's order page and list
 * offer, table-driven over every shop order status and shipment status
 * (05 §6.1: accept and reject from `awaiting_acceptance`; a late rejection from
 * `accepted` while the live shipment is `pending` or `packed`; 02 J-12
 * steps 4 and 5, AC-J12-03, AC-J12-14), and the body of a whole rejection. The
 * page only offers: the server decides.
 */
const SHIPMENTS = [null, ...SHIPMENT_STATUSES]

test.group('T-ORD-017 the actions an order offers', () => {
  test('T-ORD-017 a role that may not process orders is offered nothing: {status}')
    .with(SHOP_ORDER_STATUSES.map((status) => ({ status })))
    .run(({ assert }, { status }) => {
      for (const shipmentStatus of SHIPMENTS) {
        assert.deepEqual(
          shopOrderActions({ status, shipmentStatus }, false),
          [],
          String(shipmentStatus)
        )
      }
    })

  test('T-ORD-017 an order that awaits acceptance offers accept and reject, whatever the shipment', ({
    assert,
  }) => {
    for (const shipmentStatus of SHIPMENTS) {
      assert.deepEqual(
        shopOrderActions({ status: 'awaiting_acceptance', shipmentStatus }, true),
        ['accept', 'reject'],
        String(shipmentStatus)
      )
    }
  })

  test('T-ORD-017 an accepted order offers a late rejection while its shipment is pending or packed', ({
    assert,
  }) => {
    for (const shipmentStatus of ['pending', 'packed']) {
      assert.deepEqual(
        shopOrderActions({ status: 'accepted', shipmentStatus }, true),
        ['reject'],
        String(shipmentStatus)
      )
    }
  })

  test('T-ORD-017 an accepted order whose parcel is booked, shipped or beyond, or that has none, offers nothing', ({
    assert,
  }) => {
    assert.deepEqual(shopOrderActions({ status: 'accepted', shipmentStatus: null }, true), [])
    for (const shipmentStatus of SHIPMENT_STATUSES) {
      if (shipmentStatus === 'pending' || shipmentStatus === 'packed') continue
      assert.deepEqual(
        shopOrderActions({ status: 'accepted', shipmentStatus }, true),
        [],
        shipmentStatus
      )
    }
  })

  test('T-ORD-017 exactly these statuses offer anything to a role that may process', ({
    assert,
  }) => {
    const offered: Record<string, ShopOrderAction[]> = {}
    for (const status of SHOP_ORDER_STATUSES) {
      for (const shipmentStatus of SHIPMENTS) {
        const actions = shopOrderActions({ status, shipmentStatus }, true)
        if (actions.length > 0) offered[`${status}/${shipmentStatus}`] = actions
      }
    }
    const expected: Record<string, ShopOrderAction[]> = {
      'accepted/pending': ['reject'],
      'accepted/packed': ['reject'],
    }
    for (const shipmentStatus of SHIPMENTS) {
      expected[`awaiting_acceptance/${shipmentStatus}`] = ['accept', 'reject']
    }
    assert.deepEqual(offered, expected)
  })

  test(
    'T-ORD-017 an order that is waiting for payment, completed, cancelled or rejected offers nothing: {status}'
  )
    .with(['awaiting_payment', 'completed', 'cancelled', 'rejected'].map((status) => ({ status })))
    .run(({ assert }, { status }) => {
      for (const shipmentStatus of SHIPMENTS) {
        assert.deepEqual(
          shopOrderActions({ status, shipmentStatus }, true),
          [],
          String(shipmentStatus)
        )
      }
    })

  test('T-ORD-017 an unknown status offers nothing', ({ assert }) => {
    assert.deepEqual(shopOrderActions({ status: 'archived', shipmentStatus: null }, true), [])
  })
})

test.group('T-ORD-017 the body of a whole rejection', () => {
  test('T-ORD-017 the reasons are the four of the database check, in its order', ({ assert }) => {
    assert.deepEqual([...REJECTION_REASONS], [...SHOP_ORDER_REJECTION_REASONS])
  })

  test('T-ORD-017 a blank note is no note', ({ assert }) => {
    assert.deepEqual(rejectionBody('out_of_stock', ''), { scope: 'all', reason: 'out_of_stock' })
    assert.deepEqual(rejectionBody('other', '  \n\t '), { scope: 'all', reason: 'other' })
  })

  test('T-ORD-017 a note is sent trimmed', ({ assert }) => {
    assert.deepEqual(rejectionBody('cannot_fulfil', '  Sold in the shop today \n'), {
      scope: 'all',
      reason: 'cannot_fulfil',
      note: 'Sold in the shop today',
    })
  })
})

test.group('T-ORD-017 the shipment the pages show', () => {
  test('T-ORD-017 a rejected or cancelled order shows no parcel that was never handed over')
    .with([{ status: 'rejected' }, { status: 'cancelled' }])
    .run(({ assert }, { status }) => {
      assert.isNull(shownShipmentStatus(status, 'pending'))
      assert.isNull(shownShipmentStatus(status, 'packed'))
      assert.isNull(shownShipmentStatus(status, null))
    })

  test('T-ORD-017 any other shipment is shown as it is, whatever its shop order')
    .with(SHOP_ORDER_STATUSES.map((status) => ({ status })))
    .run(({ assert }, { status }) => {
      const ended = status === 'rejected' || status === 'cancelled'
      for (const shipmentStatus of SHIPMENT_STATUSES) {
        const unshipped = shipmentStatus === 'pending' || shipmentStatus === 'packed'
        assert.equal(
          shownShipmentStatus(status, shipmentStatus),
          ended && unshipped ? null : shipmentStatus,
          `${status}/${shipmentStatus}`
        )
      }
      assert.isNull(shownShipmentStatus(status, null))
    })
})

/*
 * T-ORD-018 (docs/10 §6; R1-S part 6b-ii): the order page offers "Record phone
 * confirmation" for a guest order still `pending` while its shop order awaits acceptance
 * or is accepted, to a caller who may process orders, table-driven over every shop order
 * status and verification status.
 */
test.group('T-ORD-018 the phone confirmation an order offers', () => {
  test('T-ORD-018 offered exactly for a guest order still pending: {status}')
    .with(SHOP_ORDER_STATUSES.map((status) => ({ status })))
    .run(({ assert }, { status }) => {
      const open = status === 'awaiting_acceptance' || status === 'accepted'
      for (const verificationStatus of ORDER_VERIFICATION_STATUSES) {
        const guest = { status, verificationStatus, phoneConfirmationRequired: true }
        assert.equal(
          offersPhoneConfirmation(guest, true),
          open && verificationStatus === 'pending',
          `${status} ${verificationStatus}`
        )
        assert.isFalse(offersPhoneConfirmation(guest, false), 'never without the permission')
        assert.isFalse(
          offersPhoneConfirmation({ ...guest, phoneConfirmationRequired: false }, true),
          'never for an account order'
        )
      }
    })
})
