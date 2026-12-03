import { test } from '@japa/runner'
import {
  CONTACT_WINDOW_DAYS,
  contactWindowOpen,
  showsRecipient,
  type ContactWindowCheck,
} from '#modules/orders/queries'
import { SHOP_PERMISSIONS, shopMay } from '#modules/shops/permissions'

/*
 * T-SEC-033 (the rule's boundaries): whether a shop sees the recipient of its shop
 * order unmasked (docs/07 §5.2 rules 1 and 2; 01 AC-FR-ORD-008-3; 02 AC-J12-02;
 * R1-S part 6a). Open while the shop order is `awaiting_acceptance` or `accepted`;
 * after it became `completed`, `cancelled` or `rejected`, for 30 days from the time
 * its transition set [Assumption A-18; Open OD-17], and closed at exactly 30 days;
 * never for a member without `shop.customer_contact.view`, which the `viewer` role
 * never holds (07 §4.3). R1-S has no return requests, so "while a return request is
 * open" has no case yet. The answers over the database are
 * tests/functional/orders/shop_orders.spec.ts.
 */

const ENDED = new Date('2026-11-01T06:00:00.000Z')
const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const after = (ms: number) => new Date(ENDED.getTime() + ms)

const check = (overrides: Partial<ContactWindowCheck> = {}): ContactWindowCheck => ({
  status: 'awaiting_acceptance',
  completedAt: null,
  cancelledAt: null,
  rejectedAt: null,
  ...overrides,
})

// A terminal shop order with its own time column set, as 04a §11.2's CHECKs require.
const ended = (status: 'completed' | 'cancelled' | 'rejected') =>
  check({
    status,
    completedAt: status === 'completed' ? ENDED : null,
    cancelledAt: status === 'cancelled' ? ENDED : null,
    rejectedAt: status === 'rejected' ? ENDED : null,
  })

test.group('T-SEC-033 the contact window', () => {
  test('T-SEC-033 the window is the 30 days of OD-17 option (b)', ({ assert }) => {
    assert.equal(CONTACT_WINDOW_DAYS, 30)
  })

  test('T-SEC-033 an open shop order shows its recipient: {status}')
    .with([{ status: 'awaiting_acceptance' }, { status: 'accepted' }])
    .run(({ assert }, { status }) => {
      // However long it has been open.
      assert.isTrue(contactWindowOpen(check({ status }), after(365 * DAY)))
    })

  test('T-SEC-033 a {status} shop order shows it until 30 days after, and not from exactly 30 days')
    .with([
      { status: 'completed' as const },
      { status: 'cancelled' as const },
      { status: 'rejected' as const },
    ])
    .run(({ assert }, { status }) => {
      const shopOrder = ended(status)
      assert.isTrue(contactWindowOpen(shopOrder, ENDED))
      assert.isTrue(contactWindowOpen(shopOrder, after(30 * DAY - MINUTE)))
      assert.isTrue(contactWindowOpen(shopOrder, after(30 * DAY - 1)))
      assert.isFalse(contactWindowOpen(shopOrder, after(30 * DAY)), 'exactly 30 days is masked')
      assert.isFalse(contactWindowOpen(shopOrder, after(30 * DAY + MINUTE)))
    })

  test('T-SEC-033 the window counts from the time of the state reached, not another column', ({
    assert,
  }) => {
    // Completed long ago by its own column; a recent cancelled_at on it means nothing.
    const shopOrder = check({
      status: 'completed',
      completedAt: ENDED,
      cancelledAt: after(29 * DAY),
    })
    assert.isFalse(contactWindowOpen(shopOrder, after(31 * DAY)))
  })

  test('T-SEC-033 a shop order a shop never sees, or a terminal one without its time, is masked', ({
    assert,
  }) => {
    assert.isFalse(contactWindowOpen(check({ status: 'awaiting_payment' }), ENDED))
    assert.isFalse(contactWindowOpen(check({ status: 'completed' }), ENDED))
    assert.isFalse(contactWindowOpen(check({ status: 'paused' }), ENDED))
  })

  test('T-SEC-033 the window is configurable in one place', ({ assert }) => {
    const shopOrder = ended('completed')
    assert.isTrue(contactWindowOpen(shopOrder, after(10 * DAY), 14))
    assert.isFalse(contactWindowOpen(shopOrder, after(14 * DAY), 14))
  })

  test('T-SEC-033 without shop.customer_contact.view the recipient is always masked', ({
    assert,
  }) => {
    assert.isFalse(showsRecipient(false, check({ status: 'awaiting_acceptance' }), ENDED))
    assert.isFalse(showsRecipient(false, ended('completed'), after(DAY)))
    assert.isTrue(showsRecipient(true, check({ status: 'accepted' }), ENDED))
    assert.isFalse(showsRecipient(true, ended('rejected'), after(30 * DAY)))
  })

  test(
    'T-SEC-033 the viewer role never holds shop.customer_contact.view; the order roles do: {role}'
  )
    .with([
      { role: 'owner' as const, holds: true },
      { role: 'manager' as const, holds: true },
      { role: 'order_fulfiller' as const, holds: true },
      { role: 'viewer' as const, holds: false },
      { role: 'catalog_editor' as const, holds: false },
    ])
    .run(({ assert }, { role, holds }) => {
      assert.equal(shopMay(role, 'shop.customer_contact.view'), holds)
      assert.equal(
        (SHOP_PERMISSIONS['shop.customer_contact.view'] as readonly string[]).includes(role),
        holds
      )
    })
})
