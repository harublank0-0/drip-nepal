import { test } from '@japa/runner'
import { InvalidStateTransition } from '#exceptions/domain_error'
import { allowedTargets, assertTransition, canTransition } from '#modules/platform/state_machine'
import { SHOP_ORDER } from '#modules/orders/domain/shop_order_machine'
import { SHOP_ORDER_STATUSES, type ShopOrderStatus } from '#modules/orders/domain/shop_order_status'

/*
 * T-ORD-017 (the state half): the shop order's transition table is the diagram of
 * docs/05 §6.1, no pair more and none less, and `assertTransition` refuses every other
 * pair with 409 `INVALID_STATE_TRANSITION` carrying the statuses the current one may
 * move to. The three terminal statuses have no way out.
 */

const DIAGRAM: [ShopOrderStatus, ShopOrderStatus][] = [
  ['awaiting_payment', 'awaiting_acceptance'],
  ['awaiting_payment', 'cancelled'],
  ['awaiting_acceptance', 'accepted'],
  ['awaiting_acceptance', 'rejected'],
  ['awaiting_acceptance', 'cancelled'],
  ['accepted', 'rejected'],
  ['accepted', 'cancelled'],
  ['accepted', 'completed'],
]

test.group('T-ORD-017 the shop order machine', () => {
  test('T-ORD-017 the allowed pairs are those of the diagram of docs/05 §6.1, and no others', ({
    assert,
  }) => {
    for (const from of SHOP_ORDER_STATUSES) {
      for (const to of SHOP_ORDER_STATUSES) {
        const listed = DIAGRAM.some(([a, b]) => a === from && b === to)
        assert.equal(canTransition(SHOP_ORDER, from, to), listed, `${from} → ${to}`)
      }
    }
  })

  test('T-ORD-017 completed, cancelled and rejected have no way out', ({ assert }) => {
    for (const status of ['completed', 'cancelled', 'rejected'] as const) {
      assert.deepEqual(allowedTargets(SHOP_ORDER, status), [], status)
    }
  })

  test('T-ORD-017 a refused pair is 409 INVALID_STATE_TRANSITION with the current status and the way on', ({
    assert,
  }) => {
    assert.doesNotThrow(() => assertTransition(SHOP_ORDER, 'awaiting_acceptance', 'accepted'))
    try {
      assertTransition(SHOP_ORDER, 'accepted', 'accepted')
      assert.fail('accepted → accepted must be refused')
    } catch (error) {
      assert.instanceOf(error, InvalidStateTransition)
      const refused = error as InvalidStateTransition
      assert.equal(refused.problemCode, 'INVALID_STATE_TRANSITION')
      assert.deepEqual(refused.options.extensions, {
        current_status: 'accepted',
        allowed_events: ['rejected', 'cancelled', 'completed'],
      })
    }
  })
})
