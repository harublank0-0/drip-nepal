import { test } from '@japa/runner'
import { InvariantViolation } from '#exceptions/programming_errors'
import { deriveOrderStatus } from '#modules/orders/domain/derive_order_status'
import type { OrderStatus } from '#modules/orders/domain/order_status'
import { SHOP_ORDER_STATUSES, type ShopOrderStatus } from '#modules/orders/domain/shop_order_status'

/*
 * T-ORD-001: the parent order's status from its shop orders' statuses (docs/05 §3.8,
 * §6.2), checked over every sequence of one to three shop order statuses (6 + 36 + 216
 * cases) against the rules as the table of §3.8 words them, and against the table's
 * own examples. The oracle reads the five rules in order, as the document does, and
 * shares no code with `deriveOrderStatus`. An order without shop orders is a programming
 * error.
 */

const dead = (status: ShopOrderStatus) => status === 'cancelled' || status === 'rejected'
const terminal = (status: ShopOrderStatus) => dead(status) || status === 'completed'

// Rule 1 to 5 of docs/05 §3.8, first match wins.
function oracle(statuses: ShopOrderStatus[]): OrderStatus {
  if (statuses.some((status) => status === 'awaiting_payment')) return 'awaiting_payment'
  if (statuses.every(dead)) return 'cancelled'
  if (statuses.every(terminal) && statuses.some((status) => status === 'completed')) {
    return 'completed'
  }
  const live = statuses.filter((status) => !dead(status))
  if (live.every((status) => status === 'awaiting_acceptance')) return 'placed'
  return 'in_progress'
}

function sequences(length: number): ShopOrderStatus[][] {
  if (length === 1) return SHOP_ORDER_STATUSES.map((status) => [status])
  return sequences(length - 1).flatMap((head) =>
    SHOP_ORDER_STATUSES.map((status) => [...head, status])
  )
}

const ALL = [1, 2, 3].flatMap(sequences)

test.group('T-ORD-001 deriveOrderStatus', () => {
  test('T-ORD-001 there are 6 + 36 + 216 sequences, and each derives what the rules say', ({
    assert,
  }) => {
    assert.lengthOf(ALL, 258)
    for (const sequence of ALL) {
      assert.equal(deriveOrderStatus(sequence), oracle(sequence), sequence.join(', '))
    }
  })

  test('T-ORD-001 the examples of docs/05 §3.8')
    .with([
      { statuses: ['awaiting_payment', 'awaiting_payment'], parent: 'awaiting_payment' },
      { statuses: ['awaiting_acceptance'], parent: 'placed' },
      { statuses: ['awaiting_acceptance', 'cancelled'], parent: 'placed' },
      { statuses: ['accepted', 'awaiting_acceptance'], parent: 'in_progress' },
      { statuses: ['completed', 'accepted'], parent: 'in_progress' },
      { statuses: ['completed', 'awaiting_acceptance'], parent: 'in_progress' },
      { statuses: ['completed', 'rejected'], parent: 'completed' },
      { statuses: ['cancelled', 'rejected'], parent: 'cancelled' },
      { statuses: ['completed'], parent: 'completed' },
    ] as { statuses: ShopOrderStatus[]; parent: OrderStatus }[])
    .run(({ assert }, { statuses, parent }) => {
      assert.equal(deriveOrderStatus(statuses), parent)
    })

  test('T-ORD-001 the order of the shop orders does not matter', ({ assert }) => {
    for (const sequence of ALL) {
      assert.equal(deriveOrderStatus(sequence), deriveOrderStatus([...sequence].reverse()))
    }
  })

  test('T-ORD-001 an order without shop orders is a programming error', ({ assert }) => {
    assert.throws(() => deriveOrderStatus([]), InvariantViolation)
  })
})
