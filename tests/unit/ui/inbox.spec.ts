import { test } from '@japa/runner'
import {
  INBOX_COMPONENT,
  INBOX_PROPS,
  composerNote,
  refusalEnds,
  reloadProps,
  rowTag,
  withFirstPage,
  withMore,
  withOpenRow,
  type ConversationList,
  type ShopConversation,
} from '#shared/ui/inbox'

/*
 * T-UI-071 (docs/08 §2.5 "Messages in the seller area", §3.1 "Chat", §4.3 `InboxList`,
 * `InboxThread`; docs/09 §13.12 rules 8 and 11; chat part C2): the rules of the seller's Messages
 * page, with no browser.
 *
 * - `withFirstPage`: the list's first page, read again on every signal and reconnect, is the truth
 *   for the part of the list it covers, and the older pages the member loaded below it stay while
 *   the page reaches them (its last row is held, unchanged). A page that does not reach them (after
 *   a long gap, every row of it has changed) replaces the list. A row that left the page by being
 *   read under Unread, or is newer than the page's last row and not in it, is gone; another filter
 *   is another list; an older answer never replaces a newer row; "Seen" only moves forward.
 * - `withOpenRow`: the open conversation's own row refreshes the row the list holds for it (a read
 *   mark moves no row into the first page), is dropped under Unread once it is read, and is never
 *   added to a list that does not hold it.
 * - `rowTag`: the tag a row shows when its conversation has no card.
 * - `refusalEnds`: whether the page's props, applied after a refusal, end it.
 * - `withMore`: "Load more" joins only while its cursor is still the list's next one, a row held
 *   already is kept once in its newer form.
 * - `reloadProps`: the props a reload asks for, the shared `chat` on every seller page and, on the
 *   Messages page, the shop's `current_shop` and the page's own.
 * - `composerNote`: what replaces the composer.
 */

// A minute of Kathmandu morning on 16 Dec 2026 (05:00 UTC is 10:45 there).
const at = (minute: number) => `2026-12-16T05:${String(minute).padStart(2, '0')}:00.000Z`

const row = (
  id: string,
  minute: number,
  extra: Partial<ShopConversation> = {}
): ShopConversation => ({
  id,
  customer: { display_name: `Customer ${id}`, is_guest: false },
  started_from: 'product',
  last_message_at: at(minute),
  last_message_preview: `Message of ${id}`,
  last_message_photo_count: 0,
  unread: false,
  customer_read_at: null,
  latest_item: null,
  ...extra,
})

const list = (
  items: ShopConversation[],
  next: string | null,
  filter: ConversationList['filter'] = 'all'
): ConversationList => ({ filter, items, next })

const ids = (held: ConversationList) => held.items.map((item) => item.id)

test.group('T-UI-071 the first page of the list, read again', () => {
  test('T-UI-071 the pages the member loaded stay below a first page that is newer', ({
    assert,
  }) => {
    // Two rows a page: the member loaded the second and the third page, and a row got a message.
    const held = list([row('p1', 30), row('p2', 29), row('p3', 20), row('p4', 19)], 'cursor-4')
    const fresh = list([row('p5', 40), row('p1', 30)], 'cursor-fresh')
    const next = withFirstPage(held, fresh)
    // p2 was pushed out of the first page by p5, p3 and p4 were loaded: all stay.
    assert.deepEqual(ids(next), ['p5', 'p1', 'p2', 'p3', 'p4'])
    // The rows below the page reach to where the held list's cursor starts.
    assert.equal(next.next, 'cursor-4')
  })

  test('T-UI-071 a row loaded below that got a message moves to the top, once, in its new form', ({
    assert,
  }) => {
    const held = list([row('p1', 30), row('p2', 29), row('p3', 20)], 'cursor-3')
    const fresh = list(
      [row('p3', 45, { unread: true, last_message_preview: 'New' }), row('p1', 30)],
      'cursor-fresh'
    )
    const next = withFirstPage(held, fresh)
    assert.deepEqual(ids(next), ['p3', 'p1', 'p2'])
    assert.equal(next.items[0].last_message_preview, 'New')
    assert.isTrue(next.items[0].unread)
    assert.equal(next.next, 'cursor-3')
  })

  test('T-UI-071 with nothing held below the page, its own cursor is the list’s', ({ assert }) => {
    const held = list([row('a', 30), row('b', 29)], 'cursor-held')
    const fresh = list([row('c', 40), row('a', 30)], 'cursor-fresh')
    // b was pushed out of the page, so it is below it and the held cursor starts after it.
    assert.equal(withFirstPage(held, fresh).next, 'cursor-held')
    // Nothing held lies below the page's last row: a page of its own.
    const alone = withFirstPage(
      list([row('a', 40)], 'cursor-held'),
      list([row('c', 50), row('a', 40)], 'f')
    )
    assert.deepEqual(ids(alone), ['c', 'a'])
    assert.equal(alone.next, 'f')
  })

  test('T-UI-071 a held row newer than the page’s last row that the page does not hold is gone', ({
    assert,
  }) => {
    // A row read under Unread is no longer in the first page, nor is it below it.
    const held = list(
      [
        row('x', 50, { unread: true }),
        row('a', 30, { unread: true }),
        row('z', 25, { unread: true }),
        row('y', 20, { unread: true }),
      ],
      'cursor-held',
      'unread'
    )
    const fresh = list(
      [row('a', 30, { unread: true }), row('z', 25, { unread: true })],
      'cursor-fresh',
      'unread'
    )
    const next = withFirstPage(held, fresh)
    assert.deepEqual(ids(next), ['a', 'z', 'y'])
    assert.equal(next.next, 'cursor-held')
  })

  test('T-UI-071 a first page with no next cursor is the whole list: what left the filter is gone', ({
    assert,
  }) => {
    const held = list([row('a', 30), row('b', 20), row('c', 10)], null, 'unread')
    const fresh = list([row('a', 30), row('c', 10)], null, 'unread')
    const next = withFirstPage(held, fresh)
    assert.deepEqual(ids(next), ['a', 'c'])
    assert.isNull(next.next)
    assert.deepEqual(ids(withFirstPage(held, list([], null, 'unread'))), [])
  })

  test('T-UI-071 another filter is another list, and replaces it', ({ assert }) => {
    // The page has a next cursor and its last row is held, so the same filter would keep b below it.
    const held = list([row('a', 30), row('b', 20)], 'cursor-held', 'all')
    const fresh = list(
      [row('x', 50, { unread: true }), row('a', 30, { unread: true })],
      'cursor-fresh',
      'unread'
    )
    assert.deepEqual(withFirstPage(held, fresh), fresh)
  })

  test('T-UI-071 a page that does not reach the held list replaces it: the rows between are missing and the held rows are stale', ({
    assert,
  }) => {
    // A long gap: every row of the page has changed, and the conversations between it and the held rows are unknown.
    const held = list([row('p1', 30), row('p2', 29), row('p3', 20)], 'cursor-held')
    const changed = withFirstPage(held, list([row('p3', 60), row('p2', 55)], 'cursor-fresh'))
    assert.deepEqual(ids(changed), ['p3', 'p2'])
    assert.equal(changed.next, 'cursor-fresh')
    // Rows that are all new reach nothing either.
    const fresh = list([row('n1', 70), row('n2', 65)], 'cursor-fresh')
    assert.deepEqual(withFirstPage(held, fresh), fresh)
  })

  test('T-UI-071 a page that replaces the list keeps "Seen" where it was, and its rows newest first', ({
    assert,
  }) => {
    const held = list(
      [row('a', 30, { customer_read_at: at(20) }), row('b', 29, { customer_read_at: at(15) })],
      'cursor-held'
    )
    // The page's last row, `a`, has a newer message than the held one, so the page does not reach the
    // held list and replaces it; its answer for `a` carries an older mark than the one held.
    const replaced = withFirstPage(
      held,
      list(
        [
          row('z', 40, { customer_read_at: null }),
          row('a', 45, { customer_read_at: at(10), last_message_preview: 'New' }),
        ],
        'cursor-fresh'
      )
    )
    assert.deepEqual(ids(replaced), ['a', 'z'])
    assert.equal(replaced.next, 'cursor-fresh')
    assert.equal(replaced.items[0].customer_read_at, at(20))
    assert.equal(replaced.items[0].last_message_preview, 'New')
    assert.isNull(replaced.items[1].customer_read_at)
    // A page that is the whole list keeps it too, as the other paths do.
    const whole = withFirstPage(held, list([row('a', 30, { customer_read_at: at(10) })], null))
    assert.equal(whole.items[0].customer_read_at, at(20))
  })

  test('T-UI-071 a page whose last row is held, unchanged, reaches the held list and keeps the rows below', ({
    assert,
  }) => {
    const held = list([row('p1', 30), row('p2', 29), row('p3', 20)], 'cursor-held')
    // p1 moved to the top and p2 is the page's last row, as it was.
    const reached = withFirstPage(held, list([row('p1', 40), row('p2', 29)], 'cursor-fresh'))
    assert.deepEqual(ids(reached), ['p1', 'p2', 'p3'])
    assert.equal(reached.next, 'cursor-held')
    // The same last row with another time is a changed row: it does not reach.
    const moved = withFirstPage(held, list([row('p1', 40), row('p2', 35)], 'cursor-fresh'))
    assert.deepEqual(ids(moved), ['p1', 'p2'])
    assert.equal(moved.next, 'cursor-fresh')
  })

  test('T-UI-071 a row held at the last row’s millisecond that the page does not hold stays', ({
    assert,
  }) => {
    // The stored times are finer than a millisecond, so a row at the same one may be below the page.
    const held = list([row('id-b', 30), row('id-a', 30)], 'cursor-held')
    const fresh = list([row('id-b', 30)], 'cursor-fresh')
    const next = withFirstPage(held, fresh)
    assert.deepEqual(ids(next), ['id-b', 'id-a'])
    assert.equal(next.next, 'cursor-held')
  })

  test('T-UI-071 an older answer never replaces a newer row, and a tie takes the incoming one', ({
    assert,
  }) => {
    const held = list([row('a', 40, { last_message_preview: 'Newer', unread: true })], null)
    const stale = list([row('a', 30, { last_message_preview: 'Older' })], null)
    const kept = withFirstPage(held, stale).items[0]
    assert.equal(kept.last_message_preview, 'Newer')
    assert.isTrue(kept.unread)

    // The same message, read since: the incoming row's flags are the newest.
    const read = list([row('a', 40, { last_message_preview: 'Newer', unread: false })], null)
    assert.isFalse(withFirstPage(held, read).items[0].unread)
  })

  test('T-UI-071 "Seen" only moves forward', ({ assert }) => {
    const held = list([row('a', 30, { customer_read_at: at(20) })], null)
    const older = list([row('a', 30, { customer_read_at: at(10) })], null)
    const newer = list([row('a', 30, { customer_read_at: at(25) })], null)
    const unread = list([row('a', 30, { customer_read_at: null })], null)
    assert.equal(withFirstPage(held, older).items[0].customer_read_at, at(20))
    assert.equal(withFirstPage(held, newer).items[0].customer_read_at, at(25))
    assert.equal(withFirstPage(held, unread).items[0].customer_read_at, at(20))
  })

  test('T-UI-071 rows are newest message first, the ID breaking a tie, whatever order they came in', ({
    assert,
  }) => {
    const held = list([row('c', 30), row('b', 30), row('a', 10)], 'cursor-held')
    const fresh = list([row('d', 50), row('b', 30)], 'cursor-fresh')
    // The page's last row is b at 30, held unchanged, so a (10) and c (30, below by its millisecond) stay.
    assert.deepEqual(ids(withFirstPage(held, fresh)), ['d', 'c', 'b', 'a'])
  })
})

test.group('T-UI-071 "Load more"', () => {
  test('T-UI-071 the next page joins while its cursor is still the list’s next one', ({
    assert,
  }) => {
    const held = list([row('a', 30), row('b', 29)], 'cursor-1', 'unread')
    const next = withMore(held, 'cursor-1', {
      items: [row('c', 20), row('d', 19)],
      next: 'cursor-2',
    })
    assert.deepEqual(ids(next), ['a', 'b', 'c', 'd'])
    assert.equal(next.next, 'cursor-2')
    assert.equal(next.filter, 'unread')
  })

  test('T-UI-071 an answer for a cursor the list has moved from is dropped', ({ assert }) => {
    const held = list([row('a', 30)], 'cursor-other')
    assert.strictEqual(withMore(held, 'cursor-1', { items: [row('c', 20)], next: null }), held)
    // The end of the list has no next cursor, so no answer joins it.
    const end = list([row('a', 30)], null)
    assert.strictEqual(withMore(end, 'cursor-1', { items: [row('c', 20)], next: null }), end)
  })

  test('T-UI-071 a row held already is kept once, in its newer form', ({ assert }) => {
    // A message moved `a` to the top while the page was being read; the page still names it below.
    const held = list([row('a', 40, { last_message_preview: 'New' }), row('b', 20)], 'cursor-1')
    const next = withMore(held, 'cursor-1', {
      items: [row('a', 30, { last_message_preview: 'Old' }), row('c', 10)],
      next: null,
    })
    assert.deepEqual(ids(next), ['a', 'b', 'c'])
    assert.equal(next.items[0].last_message_preview, 'New')
    assert.isNull(next.next)
  })
})

test.group('T-UI-071 the open conversation’s own row', () => {
  test('T-UI-071 a conversation read from a loaded page loses its dot: the row the list holds is refreshed', ({
    assert,
  }) => {
    // The member loaded the second page, opened p3 and marked it read: that moves no row into the first page.
    const held = list(
      [row('p1', 30, { unread: true }), row('p2', 29), row('p3', 20, { unread: true })],
      'cursor-3'
    )
    const fresh = list([row('p1', 30, { unread: true }), row('p2', 29)], 'cursor-fresh')
    const reread = withFirstPage(held, fresh)
    assert.isTrue(
      reread.items.find((item) => item.id === 'p3')?.unread,
      'the first page alone leaves it'
    )
    const next = withOpenRow(reread, row('p3', 20, { unread: false }))
    assert.deepEqual(ids(next), ['p1', 'p2', 'p3'])
    assert.isFalse(next.items[2].unread)
    assert.equal(next.next, 'cursor-3')
  })

  test('T-UI-071 under Unread it leaves the list once it is read, as a first page without it does', ({
    assert,
  }) => {
    const held = list(
      [row('a', 30, { unread: true }), row('b', 20, { unread: true })],
      'cursor-held',
      'unread'
    )
    assert.deepEqual(ids(withOpenRow(held, row('b', 20, { unread: false }))), ['a'])
    assert.deepEqual(ids(withOpenRow(held, row('b', 20, { unread: true }))), ['a', 'b'])
    // Under All the row stays, read.
    const all = list([row('a', 30), row('b', 20, { unread: true })], 'cursor-held')
    assert.isFalse(withOpenRow(all, row('b', 20, { unread: false })).items[1].unread)
  })

  test('T-UI-071 it is never added to a list that does not hold it', ({ assert }) => {
    const held = list([row('a', 30)], 'cursor-held')
    assert.strictEqual(withOpenRow(held, row('z', 40, { unread: true })), held)
    assert.strictEqual(withOpenRow(held, null), held)
    // Not under Unread either, whatever its state.
    const unread = list([row('a', 30, { unread: true })], null, 'unread')
    assert.strictEqual(withOpenRow(unread, row('z', 40, { unread: true })), unread)
  })

  test('T-UI-071 the later of the two rows wins, and "Seen" only moves forward', ({ assert }) => {
    const held = list(
      [row('a', 40, { last_message_preview: 'Newer', unread: true, customer_read_at: at(20) })],
      null
    )
    const stale = row('a', 30, {
      last_message_preview: 'Older',
      unread: false,
      customer_read_at: at(10),
    })
    const kept = withOpenRow(held, stale).items[0]
    assert.equal(kept.last_message_preview, 'Newer')
    assert.isTrue(kept.unread)
    assert.equal(kept.customer_read_at, at(20))
    // A stale row of an unread conversation does not drop it from the Unread list.
    const unread = list([row('a', 40, { unread: true })], null, 'unread')
    assert.deepEqual(ids(withOpenRow(unread, row('a', 30, { unread: false }))), ['a'])
  })
})

test.group('T-UI-071 the tag of a row', () => {
  const card = (item: ShopConversation['latest_item'], from: ShopConversation['started_from']) =>
    row('a', 30, { latest_item: item, started_from: from })

  test('T-UI-071 a conversation from the cart or the checkout with no card has its tag', ({
    assert,
  }) => {
    assert.equal(rowTag(card(null, 'cart')), 'cart')
    assert.equal(rowTag(card(null, 'checkout')), 'checkout')
    assert.isNull(rowTag(card(null, 'product')))
    assert.isNull(rowTag(card(null, 'order')))
  })

  test('T-UI-071 a card says what the conversation is about, so a row with one has no tag', ({
    assert,
  }) => {
    const order = { type: 'order', shop_order_number: 'DN-4K7Q2M9-1' } as const
    const product = { type: 'product', title: 'Washed Hoodie', image: null } as const
    for (const item of [order, product]) {
      assert.isNull(rowTag(card(item, 'cart')), item.type)
      assert.isNull(rowTag(card(item, 'checkout')), item.type)
    }
  })
})

test.group('T-UI-071 when a refusal ends', () => {
  const base = { fresh: true, chatEnabled: true, status: 'active' } as const

  test('T-UI-071 chat paused ends on props applied after it that say chat is on', ({ assert }) => {
    assert.isTrue(refusalEnds({ ...base, refusal: 'paused' }))
    assert.isFalse(refusalEnds({ ...base, refusal: 'paused', chatEnabled: false }))
    // The shop's status does not end the switch.
    assert.isTrue(refusalEnds({ ...base, refusal: 'paused', status: 'suspended' }))
  })

  test('T-UI-071 the shop’s note ends on props applied after it that say the shop can answer', ({
    assert,
  }) => {
    assert.isTrue(refusalEnds({ ...base, refusal: 'shop_inactive' }))
    for (const status of ['suspended', 'pending_review', 'rejected', 'closed']) {
      assert.isFalse(refusalEnds({ ...base, refusal: 'shop_inactive', status }), status)
    }
    // The chat switch is not the shop's note's to end: with chat off and an active shop the note ends,
    // and the composer then says "Chat is paused." by itself.
    assert.isTrue(refusalEnds({ ...base, refusal: 'shop_inactive', chatEnabled: false }))
    assert.equal(composerNote({ chatEnabled: false, closed: null, status: 'active' }), 'paused')
  })

  test('T-UI-071 the props the refusal came under end nothing, whatever they say', ({ assert }) => {
    for (const refusal of ['paused', 'shop_inactive'] as const) {
      assert.isFalse(refusalEnds({ ...base, refusal, fresh: false }), refusal)
    }
  })
})

test.group('T-UI-071 what a reload asks for', () => {
  test('T-UI-071 the shared chat prop on every seller page, the shop and the page’s own props on the Messages page', ({
    assert,
  }) => {
    assert.deepEqual(reloadProps('seller/orders'), ['chat'])
    assert.deepEqual(reloadProps('seller/overview'), ['chat'])
    assert.deepEqual(reloadProps(INBOX_COMPONENT), ['chat', 'current_shop', ...INBOX_PROPS])
    assert.equal(INBOX_COMPONENT, 'seller/messages')
    assert.sameMembers(INBOX_PROPS, [
      'filter',
      'conversations',
      'next_cursor',
      'conversation',
      'messages',
    ])
  })
})

test.group('T-UI-071 what replaces the composer', () => {
  test('T-UI-071 chat paused wins, whatever the shop’s status', ({ assert }) => {
    for (const status of ['active', 'suspended', 'pending_review']) {
      assert.equal(composerNote({ chatEnabled: false, closed: null, status }), 'paused', status)
    }
    assert.equal(composerNote({ chatEnabled: true, closed: 'paused', status: 'active' }), 'paused')
    assert.equal(
      composerNote({ chatEnabled: true, closed: 'paused', status: 'suspended' }),
      'paused'
    )
  })

  test('T-UI-071 a suspended shop has its own words, any other status that cannot answer a plain note', ({
    assert,
  }) => {
    assert.equal(
      composerNote({ chatEnabled: true, closed: null, status: 'suspended' }),
      'suspended'
    )
    assert.equal(
      composerNote({ chatEnabled: true, closed: 'shop_inactive', status: 'suspended' }),
      'suspended'
    )
    for (const status of ['pending_review', 'rejected', 'closed']) {
      assert.equal(composerNote({ chatEnabled: true, closed: null, status }), 'not_active', status)
    }
  })

  test('T-UI-071 an active shop with chat on has a composer, until a refusal says otherwise', ({
    assert,
  }) => {
    assert.isNull(composerNote({ chatEnabled: true, closed: null, status: 'active' }))
    assert.equal(
      composerNote({ chatEnabled: true, closed: 'shop_inactive', status: 'active' }),
      'not_active'
    )
  })
})
