import { test } from '@japa/runner'
import { missingCodStep, type CodOutcomeFacts } from '#modules/orders/domain/cod_outcome'

/*
 * T-NOT-005, the rule of the shop's COD-outcome reminder (docs/05 §8.9; R1-S part 6e-ii):
 * which step a COD shop order is still missing, for the senders of
 * `orders.cod_outcome_reminder`, the job and the email's check at send. The delivery is
 * asked for on the manual path only: on a booked parcel it is the courier's to record.
 */

const facts = (overrides: Partial<CodOutcomeFacts>): CodOutcomeFacts => ({
  shopOrderStatus: 'accepted',
  shipmentStatus: 'delivered',
  codStatus: 'awaiting_collection',
  courierPath: false,
  ...overrides,
})

test.group('T-NOT-005 missingCodStep', () => {
  test('T-NOT-005 {case}')
    .with([
      { case: 'delivered, cash awaited: the cash', overrides: {}, step: 'collection' },
      {
        case: 'delivered by the courier, cash awaited: the cash',
        overrides: { courierPath: true },
        step: 'collection',
      },
      {
        case: 'cash recorded while shipped: the delivery',
        overrides: { shipmentStatus: 'shipped', codStatus: 'collected' },
        step: 'delivery',
      },
      {
        case: 'cash recorded while out for delivery: the delivery',
        overrides: { shipmentStatus: 'out_for_delivery', codStatus: 'collected' },
        step: 'delivery',
      },
      {
        case: 'cash recorded while a booked parcel is on its way: nothing, the courier records it',
        overrides: { shipmentStatus: 'shipped', codStatus: 'collected', courierPath: true },
        step: null,
      },
      {
        case: 'delivered and collected: nothing',
        overrides: { codStatus: 'collected' },
        step: null,
      },
      {
        case: 'delivered, cash not collected: nothing',
        overrides: { codStatus: 'not_collected' },
        step: null,
      },
      {
        case: 'shipped, cash awaited: nothing yet',
        overrides: { shipmentStatus: 'shipped' },
        step: null,
      },
      { case: 'not paid in cash: nothing', overrides: { codStatus: null }, step: null },
      {
        case: 'a shop order no longer accepted: nothing',
        overrides: { shopOrderStatus: 'completed' },
        step: null,
      },
    ] as const)
    .run(({ assert }, row) => {
      assert.strictEqual(missingCodStep(facts(row.overrides)), row.step)
    })
})
