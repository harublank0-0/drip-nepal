import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { SHIPMENT_STATUSES } from '#modules/orders/domain/shipment_status'
import { SHOP_ORDER_STATUSES } from '#modules/orders/domain/shop_order_status'
import { normalizeOrderNumber, ORDER_NUMBER_PATTERN } from '#shared/constants/orders'
import {
  EVENT_KEYS,
  eventKeyOf,
  orderProgress,
  PROGRESS_STEPS,
  SHIPMENT_STAGES,
  shipmentStageOf,
  TRACKED_ORDER_STATUSES,
} from '#shared/ui/order_tracking'

/*
 * T-ORD-013 (the pure part): what the order-tracking page says in plain words
 * (docs/08 §2.2; 02 J-07 steps 1 and 2; 05 §6.1, §6.3; 04a §11.4, §11.5; R1-S part
 * 5a). Every status the page labels is a status of the domain and every status
 * of the domain has a label; a shipment's status is reduced to what the customer
 * is told, so an internal courier state never shows; an event type with no label
 * of its own gets a general line; an order number is normalised and checked by
 * one rule. The words are in resources/lang/en/track.json, and the tracking
 * route's text module imports that catalog alone (T-UI-012: the base catalog
 * stays in the shared chunk). The page over the database is in
 * tests/functional/orders/track_page.spec.ts.
 */

async function track() {
  const text = await readFile(app.makePath('resources/lang/en/track.json'), 'utf8')
  return JSON.parse(text) as Record<string, string>
}

test.group('T-ORD-013 the words of the tracking page', () => {
  test('T-ORD-013 the labelled statuses are exactly the shop order statuses of the domain', ({
    assert,
  }) => {
    assert.sameMembers([...TRACKED_ORDER_STATUSES], [...SHOP_ORDER_STATUSES])
  })

  test('T-ORD-013 every status, shipment stage and event key has a label in track.json', async ({
    assert,
  }) => {
    const catalog = await track()
    const keys = [
      ...TRACKED_ORDER_STATUSES.map((status) => `status.${status}`),
      ...SHIPMENT_STAGES.map((stage) => `shipment.stage.${stage}`),
      ...Object.values(EVENT_KEYS).map((key) => `event.${key}`),
      'event.other',
      // T-UI-068: the progress bar's words.
      ...PROGRESS_STEPS.map((step) => `progress.${step}`),
      'progress.label',
      'progress.done',
      'progress.not_yet',
    ]
    for (const key of keys) assert.isString(catalog[key], key)
  })

  test('T-ORD-013 every live shipment status of the domain has a stage; the states before the parcel leaves are one stage', ({
    assert,
  }) => {
    const live = SHIPMENT_STATUSES.filter((status) => status !== 'cancelled')
    for (const status of live) {
      assert.include(SHIPMENT_STAGES, shipmentStageOf(status), status)
    }
    for (const status of [
      'pending',
      'packed',
      'booking_requested',
      'booked',
      'booking_failed',
      'needs_reconciliation',
    ]) {
      assert.equal(shipmentStageOf(status), 'preparing', status)
    }
    for (const status of [
      'shipped',
      'out_for_delivery',
      'delivered',
      'delivery_failed',
      'returning',
      'returned_to_origin',
    ]) {
      assert.equal(shipmentStageOf(status), status, status)
    }
  })

  test('T-ORD-013 a shipment status the map does not know counts as preparing, whatever its name', ({
    assert,
  }) => {
    assert.equal(shipmentStageOf('lost_in_space'), 'preparing')
    assert.equal(shipmentStageOf('toString'), 'preparing')
    assert.equal(shipmentStageOf(''), 'preparing')
  })

  test('T-ORD-013 an event type with a label maps to its key; any other type is "other"', ({
    assert,
  }) => {
    assert.equal(eventKeyOf('order.placed'), 'order_placed')
    assert.equal(eventKeyOf('shop_order.accepted'), 'shop_order_accepted')
    assert.equal(
      eventKeyOf('shop_order.cancellation_requested'),
      'shop_order_cancellation_requested'
    )
    assert.equal(eventKeyOf('shop_order.cancellation_declined'), 'shop_order_cancellation_declined')
    assert.equal(eventKeyOf('shipment.shipped'), 'shipment_shipped')
    // The two steps that only a courier's parcel has.
    assert.equal(eventKeyOf('shipment.booked'), 'shipment_booked')
    assert.equal(eventKeyOf('shipment.out_for_delivery'), 'shipment_out_for_delivery')
    for (const unknown of ['order.note', 'shop_order.placed', 'toString', '__proto__', '']) {
      assert.equal(eventKeyOf(unknown), 'other', unknown)
    }
  })

  test('T-ORD-013 the tracking text module imports the track catalog and nothing else of the catalogs', async ({
    assert,
  }) => {
    const source = await readFile(app.makePath('inertia/lib/track_text.ts'), 'utf8')
    const imported = [...source.matchAll(/^import[^'"]*from\s+['"]([^'"]+)['"]/gm)].map(
      (match) => match[1]
    )
    assert.sameMembers(imported, [
      '@lang/en/track.json',
      '@shared/i18n/translator',
      '@shared/ui/order_tracking',
    ])
  })
})

test.group('T-ORD-013 the order number the lookup reads', () => {
  test('T-ORD-013 "{raw}" normalises to "{normalised}"')
    .with([
      { raw: 'DN-4K7Q2M9', normalised: 'DN-4K7Q2M9' },
      { raw: 'dn-4k7q2m9', normalised: 'DN-4K7Q2M9' },
      { raw: '  Dn-4k7Q2m9 \n', normalised: 'DN-4K7Q2M9' },
      { raw: '', normalised: '' },
    ])
    .run(({ assert }, { raw, normalised }) => {
      assert.equal(normalizeOrderNumber(raw), normalised)
    })

  test('T-ORD-013 a number of the alphabet matches the pattern: {number}')
    .with([{ number: 'DN-4K7Q2M9' }, { number: 'DN-0000000' }, { number: 'DN-ZZZZZZZ' }])
    .run(({ assert }, { number }) => {
      assert.match(number, ORDER_NUMBER_PATTERN)
    })

  test('T-ORD-013 {label} does not match the pattern')
    .with([
      { label: 'a letter outside the alphabet (I)', number: 'DN-4K7Q2MI' },
      { label: 'a letter outside the alphabet (L)', number: 'DN-4K7Q2ML' },
      { label: 'a letter outside the alphabet (O)', number: 'DN-4K7Q2MO' },
      { label: 'a letter outside the alphabet (U)', number: 'DN-4K7Q2MU' },
      { label: 'lowercase letters', number: 'dn-4k7q2m9' },
      { label: 'a number too short', number: 'DN-4K7Q2M' },
      { label: 'a number too long', number: 'DN-4K7Q2M9A' },
      { label: 'a shop order number', number: 'DN-4K7Q2M9-1' },
      { label: 'no prefix', number: '4K7Q2M9' },
      { label: 'a space inside', number: 'DN-4K7 2M9' },
      { label: 'a trailing newline', number: 'DN-4K7Q2M9\n' },
    ])
    .run(({ assert }, { number }) => {
      assert.notMatch(number, ORDER_NUMBER_PATTERN)
    })
})

test.group('T-UI-068 the progress bar of a package', () => {
  const ticked = (...args: Parameters<typeof orderProgress>) =>
    orderProgress(...args)
      ?.filter((step) => step.reached)
      .map((step) => step.step) ?? null

  const BEFORE_LEAVING = [null, 'preparing'] as const

  test('T-UI-068 before the parcel leaves, the shop’s answer decides', ({ assert }) => {
    for (const stage of BEFORE_LEAVING) {
      assert.deepEqual(ticked('awaiting_payment', stage), ['placed'])
      assert.deepEqual(ticked('awaiting_acceptance', stage), ['placed'])
      assert.deepEqual(ticked('accepted', stage), ['placed', 'confirmed'])
    }
  })

  test('T-UI-068 a parcel on its way, failed or coming back is shipped, not delivered', ({
    assert,
  }) => {
    for (const stage of [
      'shipped',
      'out_for_delivery',
      'delivery_failed',
      'returning',
      'returned_to_origin',
    ] as const) {
      assert.deepEqual(ticked('accepted', stage), ['placed', 'confirmed', 'shipped'], stage)
    }
  })

  test('T-UI-068 a delivered parcel, or a completed order, ticks all four', ({ assert }) => {
    for (const stage of SHIPMENT_STAGES) {
      assert.lengthOf(ticked('completed', stage)!, 4, stage)
    }
    assert.lengthOf(ticked('accepted', 'delivered')!, 4)
    assert.lengthOf(ticked('completed', null)!, 4)
  })

  test('T-UI-068 a cancelled or rejected package has no bar, wherever its parcel is', ({
    assert,
  }) => {
    for (const stage of [null, ...SHIPMENT_STAGES]) {
      assert.isNull(orderProgress('cancelled', stage))
      assert.isNull(orderProgress('rejected', stage))
    }
  })

  test('T-UI-068 every status and stage gives the four steps with one current, the last reached', ({
    assert,
  }) => {
    for (const status of TRACKED_ORDER_STATUSES) {
      for (const stage of [null, ...SHIPMENT_STAGES]) {
        const steps = orderProgress(status, stage)
        if (steps === null) continue
        assert.deepEqual(
          steps.map((step) => step.step),
          [...PROGRESS_STEPS]
        )
        const reached = steps.filter((step) => step.reached)
        assert.deepEqual(
          steps.filter((step) => step.current),
          [reached.at(-1)]
        )
      }
    }
  })
})
