import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import { SHIPMENT_STATUSES } from '#modules/orders/domain/shipment_status'
import { SHOP_ORDER_REJECTION_REASONS } from '#modules/orders/domain/shop_order_rejection_reason'
import { SHOP_ORDER_STATUSES } from '#modules/orders/domain/shop_order_status'
import { ORDER_VERIFICATION_STATUSES } from '#modules/orders/domain/order_verification_status'
import { DELIVERY_FAILURE_REASONS as SERVER_FAILURE_REASONS } from '#modules/orders/domain/delivery_failure_reason'
import {
  DELIVERY_FAILURE_REASONS,
  REJECTION_REASONS,
  codOutcomes,
  courierActions,
  fulfillmentActions,
  mainOrderAction,
  itemsRejectionBody,
  offersItemRejection,
  offersPhoneConfirmation,
  readRejectedUnits,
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

test.group('T-ORD-003 rejecting some items on the order page', () => {
  const line = (id: string, quantity: number, rejected = 0) => ({
    id,
    quantity,
    rejected_quantity: rejected,
  })

  test('T-ORD-003 it is offered with the whole rejection, while more than one unit is left', ({
    assert,
  }) => {
    assert.isTrue(offersItemRejection(['accept', 'reject'], [line('a', 2)]))
    assert.isTrue(offersItemRejection(['reject'], [line('a', 1), line('b', 1)]))
    assert.isFalse(offersItemRejection(['reject'], [line('a', 1)]))
    assert.isFalse(offersItemRejection(['reject'], [line('a', 3, 2), line('b', 1, 1)]))
    assert.isFalse(offersItemRejection([], [line('a', 5)]))
  })

  test('T-ORD-003 the numbers typed become the lines to reject; a wrong one is named, and all of them is the whole order', ({
    assert,
  }) => {
    const lines = [line('a', 3, 1), line('b', 1)]
    assert.deepEqual(readRejectedUnits(lines, { a: ' 1 ', b: '' }), {
      items: [{ order_item_id: 'a', quantity: 1 }],
      invalid: [],
      all: false,
    })
    assert.deepEqual(readRejectedUnits(lines, {}), { items: [], invalid: [], all: false })
    assert.isTrue(readRejectedUnits(lines, { a: '2', b: '1' }).all)
    for (const wrong of ['3', '-1', '1.5', 'one']) {
      const read = readRejectedUnits(lines, { a: wrong, b: '1' })
      assert.deepEqual([read.invalid, read.all], [['a'], false], wrong)
    }
  })

  test('T-ORD-003 the body names the items, the reason and a note that holds something', ({
    assert,
  }) => {
    const items = [{ order_item_id: 'a', quantity: 1 }]
    assert.deepEqual(itemsRejectionBody(items, 'other', ' '), {
      scope: 'items',
      items,
      reason: 'other',
    })
    assert.deepEqual(itemsRejectionBody(items, 'other', ' Torn '), {
      scope: 'items',
      items,
      reason: 'other',
      note: 'Torn',
    })
  })
})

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

/*
 * T-UI-035 (docs/10 §6; R1-S part 6c-ii): the courier actions the order page offers
 * (`courierActions`), table-driven over every shop order status and shipment status: booking
 * for an accepted order whose live shipment is `pending` or `packed`, in a mode that books on
 * an account with booking on, while the verification allows dispatch; cancelling a failed
 * booking or a `booked` one not asked to be cancelled yet; once asked, the two answers, only
 * where the shop may record them (`cancellationRecordable`); nothing without the permission
 * or the settings.
 */
const VENDOR = { fulfillment_mode: 'vendor', is_enabled: true }
const order = (overrides: Partial<Parameters<typeof courierActions>[0]> = {}) => ({
  status: 'accepted',
  shipmentStatus: 'pending' as string | null,
  cancelRequested: false,
  cancellationRecordable: false,
  verificationStatus: 'verified',
  phoneConfirmationRequired: true,
  ...overrides,
})

test.group('T-UI-035 the courier actions an order offers', () => {
  test('T-UI-035 exactly these states offer anything, in vendor mode with booking on', ({
    assert,
  }) => {
    const offered: Record<string, string[]> = {}
    for (const status of SHOP_ORDER_STATUSES) {
      for (const shipmentStatus of SHIPMENTS) {
        const actions = courierActions(order({ status, shipmentStatus }), VENDOR, true)
        if (actions.length > 0) offered[`${status}/${shipmentStatus}`] = actions
      }
    }
    const expected: Record<string, string[]> = {
      'accepted/pending': ['book_courier'],
      'accepted/packed': ['book_courier'],
    }
    for (const status of SHOP_ORDER_STATUSES) {
      expected[`${status}/booked`] = ['cancel_booking']
      expected[`${status}/booking_failed`] = ['cancel_booking']
    }
    assert.deepEqual(offered, expected)
  })

  test('T-UI-035 a booked parcel already asked to be cancelled offers nothing more', ({
    assert,
  }) => {
    assert.deepEqual(
      courierActions(order({ shipmentStatus: 'booked', cancelRequested: true }), VENDOR, true),
      []
    )
  })

  test('T-UI-035 once asked, the shop records the answer for a parcel on its own account', ({
    assert,
  }) => {
    const asked = order({
      shipmentStatus: 'booked',
      cancelRequested: true,
      cancellationRecordable: true,
    })
    assert.deepEqual(courierActions(asked, VENDOR, true), ['courier_cancelled', 'courier_declined'])
    assert.deepEqual(courierActions(asked, VENDOR, false), [])
  })

  test('T-UI-035 booking needs a courier mode with booking on: {label}')
    .with([
      {
        label: 'manual',
        settings: { fulfillment_mode: 'manual', is_enabled: true },
        offered: false,
      },
      {
        label: 'vendor, switched off',
        settings: { fulfillment_mode: 'vendor', is_enabled: false },
        offered: false,
      },
      {
        label: 'platform',
        settings: { fulfillment_mode: 'platform', is_enabled: true },
        offered: true,
      },
    ])
    .run(({ assert }, { settings, offered }) => {
      assert.deepEqual(courierActions(order(), settings, true), offered ? ['book_courier'] : [])
    })

  test('T-UI-035 booking waits for the verification: {label}')
    .with([
      {
        label: 'staff review',
        verificationStatus: 'review_required',
        guest: false,
        offered: false,
      },
      { label: 'staff failed', verificationStatus: 'failed', guest: false, offered: false },
      {
        label: 'a guest order not confirmed by phone',
        verificationStatus: 'pending',
        guest: true,
        offered: false,
      },
      {
        label: 'an account order still pending',
        verificationStatus: 'pending',
        guest: false,
        offered: true,
      },
      {
        label: 'a guest order confirmed',
        verificationStatus: 'verified',
        guest: true,
        offered: true,
      },
    ])
    .run(({ assert }, { verificationStatus, guest, offered }) => {
      assert.deepEqual(
        courierActions(
          order({ verificationStatus, phoneConfirmationRequired: guest }),
          VENDOR,
          true
        ),
        offered ? ['book_courier'] : []
      )
    })

  test('T-UI-035 nothing without the permission or the settings', ({ assert }) => {
    for (const shipmentStatus of ['pending', 'booked', 'booking_failed']) {
      assert.deepEqual(courierActions(order({ shipmentStatus }), VENDOR, false), [])
      assert.deepEqual(courierActions(order({ shipmentStatus }), null, true), [])
    }
  })
})

/*
 * T-UI-053 (docs/10 §6; R1-S part 6d-i): the shop's own shipment steps the order page
 * offers (08 §2.5 orders row; 05 §6.3 manual path), from `fulfillmentEventsFrom`, the rule
 * of the server's 409: packed and shipped before the parcel leaves (shipped held back by
 * the dispatch rule), then delivered, failed and the tracking correction, then a retry
 * below three attempts and the send-back; failed and send-back hidden while the cash is
 * recorded as collected; nothing on a booked parcel, before acceptance or after the order
 * ended, or for a caller who may not process orders. The page only offers: the server
 * decides.
 */
const parcel = (values: Partial<Parameters<typeof fulfillmentActions>[0]> = {}) => ({
  status: 'accepted',
  shipmentStatus: 'pending',
  courierPath: false,
  attemptCount: 0,
  paymentStatus: 'awaiting_collection',
  verificationStatus: 'verified',
  phoneConfirmationRequired: false,
  ...values,
})

test.group('T-UI-053 the shipment steps an order offers', () => {
  test('T-UI-053 the steps from each state of a parcel the shop ships itself', ({ assert }) => {
    const offered = (shipmentStatus: string, attemptCount = 1) =>
      fulfillmentActions(parcel({ shipmentStatus, attemptCount }), true)
    assert.deepEqual(offered('pending', 0), ['pack', 'ship'])
    assert.deepEqual(offered('packed', 0), ['ship'])
    assert.deepEqual(offered('shipped'), ['deliver', 'fail_delivery', 'correct_tracking'])
    assert.deepEqual(offered('delivery_failed'), ['reattempt', 'send_back'])
    assert.deepEqual(offered('delivery_failed', 3), ['send_back'])
    assert.deepEqual(offered('returning'), ['confirm_returned'])
    for (const status of ['delivered', 'returned_to_origin']) {
      assert.deepEqual(offered(status), [], status)
    }
  })

  test('T-UI-053 while the cash is recorded as collected, failed and send-back are hidden', ({
    assert,
  }) => {
    const collected = (shipmentStatus: string) =>
      fulfillmentActions(
        parcel({ shipmentStatus, attemptCount: 1, paymentStatus: 'collected' }),
        true
      )
    assert.deepEqual(collected('shipped'), ['deliver', 'correct_tracking'])
    assert.deepEqual(collected('delivery_failed'), ['reattempt'])
    assert.deepEqual(collected('returning'), [])
  })

  test('T-UI-053 shipping is held back while the dispatch rule holds the order: {label}')
    .with([
      { label: 'staff review', verificationStatus: 'review_required', guest: false, ships: false },
      { label: 'staff failed', verificationStatus: 'failed', guest: false, ships: false },
      {
        label: 'a guest order not confirmed',
        verificationStatus: 'pending',
        guest: true,
        ships: false,
      },
      {
        label: 'an account order still pending',
        verificationStatus: 'pending',
        guest: false,
        ships: true,
      },
      {
        label: 'a guest order confirmed',
        verificationStatus: 'verified',
        guest: true,
        ships: true,
      },
    ])
    .run(({ assert }, { verificationStatus, guest, ships }) => {
      assert.deepEqual(
        fulfillmentActions(parcel({ verificationStatus, phoneConfirmationRequired: guest }), true),
        ships ? ['pack', 'ship'] : ['pack']
      )
    })

  test('T-UI-053 nothing on a booked parcel, outside an accepted order, or without the permission', ({
    assert,
  }) => {
    for (const shipmentStatus of SHIPMENT_STATUSES) {
      assert.deepEqual(
        fulfillmentActions(parcel({ shipmentStatus, courierPath: true }), true),
        shipmentStatus === 'returning' ? ['confirm_returned'] : [],
        shipmentStatus
      )
      assert.deepEqual(fulfillmentActions(parcel({ shipmentStatus }), false), [], shipmentStatus)
    }
    for (const status of SHOP_ORDER_STATUSES.filter((value) => value !== 'accepted')) {
      assert.deepEqual(fulfillmentActions(parcel({ status }), true), [], status)
    }
    assert.deepEqual(fulfillmentActions(parcel({ shipmentStatus: null }), true), [])
  })

  test('T-UI-053 the dialog lists the reasons the server takes', ({ assert }) => {
    assert.sameMembers([...DELIVERY_FAILURE_REASONS], [...SERVER_FAILURE_REASONS])
  })
})

test.group('T-UI-053 the cash outcomes an order offers', () => {
  const cod = (values: Partial<Parameters<typeof codOutcomes>[0]> = {}) => ({
    status: 'accepted',
    shipmentStatus: 'shipped',
    paymentMethod: 'cod',
    paymentStatus: 'awaiting_collection',
    ...values,
  })

  test('T-UI-053 the outcomes by the parcel’s state', ({ assert }) => {
    const offered = (shipmentStatus: string | null) => codOutcomes(cod({ shipmentStatus }), true)
    assert.deepEqual(offered('shipped'), ['collected'])
    assert.deepEqual(offered('out_for_delivery'), ['collected'])
    assert.deepEqual(offered('delivered'), ['collected', 'not_collected'])
    assert.deepEqual(offered('returning'), ['not_collected'])
    for (const status of [
      null,
      'pending',
      'packed',
      'booked',
      'delivery_failed',
      'returned_to_origin',
    ]) {
      assert.deepEqual(offered(status), [], String(status))
    }
  })

  test('T-UI-053 nothing once the cash is recorded, outside an accepted order, or without the permission', ({
    assert,
  }) => {
    for (const paymentStatus of ['collected', 'not_collected', 'cancelled']) {
      assert.deepEqual(codOutcomes(cod({ paymentStatus }), true), [], paymentStatus)
    }
    for (const status of SHOP_ORDER_STATUSES.filter((value) => value !== 'accepted')) {
      assert.deepEqual(codOutcomes(cod({ status, shipmentStatus: 'delivered' }), true), [], status)
    }
    assert.deepEqual(codOutcomes(cod({ paymentMethod: 'khalti' }), true), [])
    assert.deepEqual(codOutcomes(cod(), false), [])
  })
})

const read = (path: string) =>
  readFileSync(new URL(`../../../inertia/${path}`, import.meta.url), 'utf8').replaceAll(/\s+/g, ' ')

const NO_CASH = { outcomes: [], delivered: false } as const

test.group('T-UI-105 the main action of the order page', () => {
  test('T-UI-105 what brings the order forward comes first, one at a time', ({ assert }) => {
    // A guest order is accepted, then confirmed by phone, before anything ships.
    assert.equal(mainOrderAction(['accept', 'confirm_phone', 'reject'], NO_CASH), 'accept')
    assert.equal(mainOrderAction(['confirm_phone', 'reject', 'pack'], NO_CASH), 'confirm_phone')
    // The courier, where the shop books one; else packed, then shipped.
    assert.equal(
      mainOrderAction(['reject', 'book_courier', 'pack', 'ship'], NO_CASH),
      'book_courier'
    )
    assert.equal(mainOrderAction(['reject', 'pack', 'ship'], NO_CASH), 'pack')
    assert.equal(mainOrderAction(['reject', 'ship'], NO_CASH), 'ship')
    assert.equal(
      mainOrderAction(['deliver', 'fail_delivery', 'correct_tracking'], NO_CASH),
      'deliver'
    )
    // Tried again while it may be, sent back once it may not.
    assert.equal(mainOrderAction(['reattempt', 'send_back'], NO_CASH), 'reattempt')
    assert.equal(mainOrderAction(['send_back'], NO_CASH), 'send_back')
    assert.equal(mainOrderAction(['confirm_returned'], NO_CASH), 'confirm_returned')
  })

  test('T-UI-105 nothing that ends or corrects an order is ever the main one', ({ assert }) => {
    assert.isNull(mainOrderAction([], NO_CASH))
    assert.isNull(
      mainOrderAction(
        ['reject', 'cancel_booking', 'courier_cancelled', 'courier_declined', 'correct_tracking'],
        NO_CASH
      )
    )
    assert.isNull(mainOrderAction(['fail_delivery'], NO_CASH))
  })

  test('T-UI-105 the cash is the main one once the parcel was delivered', ({ assert }) => {
    const outcomes = ['collected', 'not_collected'] as const
    assert.equal(mainOrderAction([], { outcomes, delivered: true }), 'record_cash')
    // On its way with a courier: it may be recorded, and nothing asks for it yet.
    assert.isNull(mainOrderAction([], { outcomes: ['collected'], delivered: false }))
    // Coming back: the parcel first.
    assert.equal(
      mainOrderAction(['confirm_returned'], { outcomes: ['not_collected'], delivered: false }),
      'confirm_returned'
    )
    assert.isNull(mainOrderAction([], { outcomes: [], delivered: true }))
  })

  test('T-UI-105 a long product name does not stretch the photo beside it', ({ assert }) => {
    assert.match(
      read('components/seller/shop_order_view.tsx'),
      /<div className="flex items-start gap-3">\s*<LinePhoto/
    )
  })

  test('T-UI-105 each button is told whether it is the main one, and only that one is filled', ({
    assert,
  }) => {
    for (const file of ['shop_order_actions', 'courier_shipment_actions', 'fulfillment_actions']) {
      assert.include(read(`components/seller/${file}.tsx`), 'main={action === main}', file)
    }
    assert.include(
      read('components/seller/fulfillment_actions.tsx'),
      "main={main === 'record_cash'}"
    )
    const button = read('components/seller/order_action_button.tsx')
    assert.include(button, "variant={main ? 'default' : 'outline'}")
    // The same button in the bar of a phone, never a second one.
    assert.include(button, 'return inBar ? createPortal(button, bar) : button')
    assert.include(button, '{shown && narrow && (')
    assert.include(read('components/seller/shop_order_view.tsx'), 'shown={main !== null}')
  })
})
