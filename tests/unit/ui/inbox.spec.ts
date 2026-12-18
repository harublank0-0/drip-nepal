import { test } from '@japa/runner'
import {
  INBOX_COMPONENT,
  INBOX_PROPS,
  composerNote,
  reloadProps,
  withFirstPage,
  withMore,
  type ConversationList,
  type ShopConversation,
} from '#shared/ui/inbox'

/*
 * T-UI-071 (docs/08 §2.5 "Messages in the seller area", §3.1 "Chat", §4.3 `InboxList`,
 * `InboxThread`; docs/09 §13.12 rules 8 and 11; chat part C2): the rules of the seller's Messages
 * page, with no browser.
 *
 * - `withFirstPage`: the list's first page, read again on every signal and reconnect, is the truth
 *   for the part of the list it covers, and the older pages the member loaded below it stay. A row
 *   that left the page by being read under Unread, or is newer than the page's last row and not in
 *   it, is gone; another filter is another list; an older answer never replaces a newer row; "Seen"
 *   only moves forward.
 * - `withMore`: "Load more" joins only while its cursor is still the list's next one, a row held
 *   already is kept once in its newer form.
 * - `reloadProps`: the props a reload asks for, the shared `chat` on every seller page and the
 *   page's own on the Messages page.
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
  customer: { display_name: `Customer ${id}` },
  started_from: 'product',
  last_message_at: at(minute),
  last_message_preview: `Message of ${id}`,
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
      [row('x', 50, { unread: true }), row('a', 30, { unread: true })],
      'cursor-held',
      'unread'
    )
    const fresh = list(
      [row('a', 30, { unread: true }), row('z', 25, { unread: true })],
      'cursor-fresh',
      'unread'
    )
    const next = withFirstPage(held, fresh)
    assert.deepEqual(ids(next), ['a', 'z'])
    assert.equal(next.next, 'cursor-fresh')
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
    const held = list([row('a', 30), row('b', 20)], 'cursor-held', 'all')
    const fresh = list([row('b', 20, { unread: true })], null, 'unread')
    assert.deepEqual(withFirstPage(held, fresh), fresh)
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
    const held = list([row('a', 10), row('c', 30)], 'cursor-held')
    const fresh = list([row('d', 50), row('b', 30)], 'cursor-fresh')
    // The page's last row is b at 30, so a (10) and c (30, below by its millisecond) stay.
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

test.group('T-UI-071 what a reload asks for', () => {
  test('T-UI-071 the shared chat prop on every seller page, the page’s own props on the Messages page', ({
    assert,
  }) => {
    assert.deepEqual(reloadProps('seller/orders'), ['chat'])
    assert.deepEqual(reloadProps('seller/overview'), ['chat'])
    assert.deepEqual(reloadProps(INBOX_COMPONENT), ['chat', ...INBOX_PROPS])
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
