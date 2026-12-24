import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import { ORDER_COMMENT_AUDIENCES, ORDER_COMMENT_POSTING_STATES } from '#shared/orders/order_comment'
import {
  choiceNow,
  COMMENT_FILTERS,
  feedOf,
  ofAudience,
  onlyTeam,
  reachesBack,
  readsCommentsEvery,
  withEarlier,
  withNewest,
  withoutWords,
  withWritten,
  type AudienceChoice,
  type CommentFeed,
  type OrderComment,
} from '#shared/ui/order_comments'

/*
 * T-UI-107 (docs/08 §4.3 `OrderComments`; docs/12 §9, workspace part V4c): the feed of the comments
 * on an order, and what its composer sends to whom. What the operations answer is T-ORD-121's.
 */
const read = (path: string) =>
  readFileSync(new URL(`../../../inertia/${path}`, import.meta.url), 'utf8').replaceAll(/\s+/g, ' ')

const at = (minute: number) => `2026-12-24T10:${String(minute).padStart(2, '0')}:00.000Z`

function comment(minute: number, more: Partial<OrderComment> = {}): OrderComment {
  return {
    id: `c${String(minute).padStart(2, '0')}`,
    audience: 'team',
    kind: 'comment',
    author: { type: 'shop', role: 'owner' },
    courier_name: null,
    body: `at ${minute}`,
    posting: null,
    written_at: at(minute),
    ...more,
  }
}
const shared = (minute: number, more: Partial<OrderComment> = {}) =>
  comment(minute, { audience: 'courier', courier_name: 'Nepal Can Move', ...more })

// A page as the list answers it: newest first.
const page = (items: OrderComment[], next: string | null = null) => ({
  items: [...items].reverse(),
  next_cursor: next,
})
const ids = (feed: CommentFeed) => feed.items.map((item) => item.id)

test.group('T-UI-107 the feed of the comments on an order', () => {
  test('T-UI-107 it is oldest first, and two of one moment keep one order', ({ assert }) => {
    const twins = [comment(5, { id: 'b' }), comment(5, { id: 'a' })]
    assert.deepEqual(ids(feedOf(page([comment(1), ...twins]))), ['c01', 'a', 'b'])
    assert.deepEqual(ids(feedOf(page([...twins].reverse()))), ['a', 'b'])
    assert.isNull(feedOf(page([comment(1)])).earlier)
    assert.deepEqual(feedOf(page([comment(1)], 'next')).earlier, { cursor: 'next' })
  })

  test('T-UI-107 the newest page read again brings what is new and how a post went, and loses nothing', ({
    assert,
  }) => {
    const first = feedOf(page([shared(3, { posting: 'pending' }), comment(4)], 'k3'))
    const all = withEarlier(first, page([comment(1), comment(2)], 'k1'))
    assert.deepEqual(ids(all), ['c01', 'c02', 'c03', 'c04'])
    assert.deepEqual(all.earlier, { cursor: 'k1' })
    const again = withNewest(
      all,
      page([shared(3, { posting: 'posted' }), comment(4), comment(5)], 'k3')
    )
    assert.deepEqual(ids(again), ['c01', 'c02', 'c03', 'c04', 'c05'])
    assert.equal(again.items[2].posting, 'posted')
    // The way to the earlier ones is still the one of the oldest held.
    assert.deepEqual(again.earlier, { cursor: 'k1' })
  })

  test('T-UI-107 a page that no longer reaches what is held takes its place, so none is left out', ({
    assert,
  }) => {
    const old = feedOf(page([comment(1), comment(2)], 'k1'))
    assert.isFalse(reachesBack(old, page([comment(8), comment(9)], 'k8')))
    assert.isTrue(reachesBack(old, page([comment(2), comment(9)], 'k2')))
    // One that holds the first comment holds them all, also for an order that had none.
    const whole = page([comment(1), comment(2), comment(3)])
    assert.isTrue(reachesBack(old, whole))
    assert.isTrue(reachesBack(feedOf(page([])), page([comment(1)])))
    assert.isNull(withNewest(old, whole).earlier)
    const source = read('components/seller/order_comments.tsx')
    assert.include(source, 'setAll(joins ? withNewest(all, page) : feedOf(page))')
    // What a filter had asked for goes with it, or the ones between would be missing there.
    assert.include(source, 'if (!joins) setHeld({})')
    assert.include(source, 'const joins = !meta.words_hidden && reachesBack(all, page)')
  })

  test('T-UI-107 one just written stands at the end, once, also when the page brings it', ({
    assert,
  }) => {
    const mine = shared(6, { author: { type: 'shop', role: 'you' }, posting: 'pending' })
    const feed = withWritten(feedOf(page([comment(5)], 'k5')), mine)
    assert.deepEqual(ids(feed), ['c05', 'c06'])
    assert.deepEqual(feed.earlier, { cursor: 'k5' })
    assert.deepEqual(ids(withNewest(feed, page([comment(5), mine], 'k5'))), ['c05', 'c06'])
    // A page that was read before it was written does not take it away.
    assert.deepEqual(ids(withNewest(feed, page([comment(5)]))), ['c05', 'c06'])
  })

  test('T-UI-107 a filter works at once, and asks for its own earlier ones from the newest on', ({
    assert,
  }) => {
    const all = feedOf(page([comment(5), shared(6), comment(7)], 'k5'))
    const team = ofAudience(all, undefined, 'team')
    assert.deepEqual(ids(team), ['c05', 'c07'])
    // A cursor belongs to its filter, so the first request under one has none.
    assert.deepEqual(team.earlier, { cursor: null })
    const held = withEarlier(team, page([comment(2), comment(5), comment(7)], 't2'))
    const more = ofAudience(withWritten(all, comment(8)), held, 'team')
    assert.deepEqual(ids(more), ['c02', 'c05', 'c07', 'c08'])
    assert.deepEqual(more.earlier, { cursor: 't2' })
    assert.deepEqual(ids(ofAudience(all, undefined, 'courier')), ['c06'])
    // With every comment held there is nothing to ask for.
    assert.isNull(ofAudience(feedOf(page([comment(5)])), undefined, 'courier').earlier)
    assert.deepEqual([...COMMENT_FILTERS], ['all', ...ORDER_COMMENT_AUDIENCES])
  })

  test('T-UI-107 a post on its way is looked at again soon', ({ assert }) => {
    assert.equal(readsCommentsEvery(feedOf(page([shared(1, { posting: 'posted' })]))), 60_000)
    assert.equal(readsCommentsEvery(feedOf(page([shared(1, { posting: 'pending' })]))), 10_000)
    // Not for one the newest page no longer holds: nothing could say how it went.
    const buried = [
      shared(1, { posting: 'pending' }),
      ...Array.from({ length: 10 }, (_, i) => comment(i + 2)),
    ]
    assert.equal(readsCommentsEvery(feedOf(page(buried))), 60_000)
  })
})

test.group('T-UI-107 who reads a comment', () => {
  const source = read('components/seller/order_comments.tsx')

  test('T-UI-107 the courier is chosen for the parcel it has now: a choice not sent does not come back with the next one', ({
    assert,
  }) => {
    const ncm = 'Nepal Can Move'
    // What the composer keeps, through each courier the parcel has had since.
    const through = (choice: AudienceChoice, ...couriers: (string | null)[]) =>
      couriers.reduce(choiceNow, choice).audience
    const chosen: AudienceChoice = { audience: 'courier', sharedWith: ncm }
    assert.equal(onlyTeam(ncm).audience, 'team')
    assert.equal(through(chosen, ncm, ncm), 'courier')
    assert.equal(through(chosen, null), 'team')
    assert.equal(through(chosen, null, ncm), 'team')
    assert.equal(through(chosen, 'Another courier'), 'team')
    assert.equal(through(chosen, 'Another courier', ncm), 'team')
    assert.equal(through({ audience: 'courier', sharedWith: null }, null), 'team')
    assert.equal(through(onlyTeam(ncm), null, ncm), 'team')
  })

  test('T-UI-107 "Only team" is chosen at the start, after every comment, and when the courier no longer has the parcel', ({
    assert,
  }) => {
    assert.include(source, 'useState(() => onlyTeam(sharedWith))')
    // Kept, not only shown: what is held follows the parcel as soon as the page is read again.
    assert.include(source, 'const current = choiceNow(choice, sharedWith)')
    assert.include(source, 'if (current.sharedWith !== choice.sharedWith) setChoice(current)')
    assert.include(source, 'const { audience } = current')
    assert.match(source, /onWritten\(\{[^}]*\}[^}]*\}\)[^}]*setChoice\(onlyTeam\(sharedWith\)\)/)
    assert.match(
      source,
      /'INVALID_STATE_TRANSITION'\) \{ setErrors\([^}]*?\) setChoice\(onlyTeam\(sharedWith\)\)/
    )
    assert.include(source, 'disabled={sharedWith === null}')
  })

  test('T-UI-107 once the words are held back none is shown, also one that arrives late', ({
    assert,
  }) => {
    const feed = feedOf(page([comment(1), shared(2)], 'k1'))
    const bare = withoutWords(feed)
    assert.deepEqual(ids(bare), ids(feed))
    assert.deepEqual(bare.earlier, feed.earlier)
    assert.deepEqual(
      bare.items.map((item) => item.body),
      [null, null]
    )
    assert.include(source, 'const feed = meta.words_hidden ? withoutWords(read) : read')
  })

  test('T-UI-107 the choice, the line under the field and the button say who will read it', ({
    assert,
  }) => {
    const words = JSON.parse(
      readFileSync(new URL('../../../resources/lang/en/seller.json', import.meta.url), 'utf8')
    ) as Record<string, string>
    const say = (key: string) => words[`order.comments.${key}`]
    assert.equal(say('only_team'), 'Only team')
    assert.equal(say('team_and_courier'), 'Team + {courier}')
    assert.equal(say('hidden_from'), 'Hidden from {courier}')
    assert.equal(say('visible_to'), 'Visible to your team and {courier}')
    assert.equal(say('add_note'), 'Add internal note')
    assert.equal(say('post_to'), 'Post to {courier}')
    for (const key of ['hidden_from', 'visible_to', 'add_note', 'post_to']) {
      assert.include(source, `t('seller.order.comments.${key}'`)
    }
  })

  test('T-UI-107 a request to cancel is said as one, by the shop, with or without the words', ({
    assert,
  }) => {
    // Before the side's own words: the list does not say whether it came from this page.
    assert.match(
      source,
      /function authorOf\([^)]*\) \{[^}]*if \(kind === 'cancellation_request'\) return t\('seller\.order\.comments\.by_shop'\)/
    )
    assert.match(
      source,
      /\{comment\.kind === 'cancellation_request' \? \( <p> \{t\('seller\.order\.comments\.asked_to_cancel'/
    )
  })

  test('T-UI-107 every way a post can go is said, but one that arrived', ({ assert }) => {
    for (const state of ORDER_COMMENT_POSTING_STATES) {
      const isSaid = source.includes(`${state}: 'seller.order.comments.posting_${state}'`)
      assert.equal(isSaid, state !== 'posted', state)
    }
  })

  test('T-UI-107 the composer goes where the words may not be read, and its button is not the page’s filled one', ({
    assert,
  }) => {
    assert.include(source, 'const writes = canWrite && !meta.words_hidden')
    assert.include(source, '{writes && (')
    assert.match(source, /type="submit" variant="outline"/)
    assert.include(read('components/seller/shop_order_view.tsx'), 'canWrite={canProcess}')
    // One order's feed and draft never show on another's page.
    assert.include(read('components/seller/shop_order_view.tsx'), 'key={order.number}')
  })

  test('T-UI-107 the feed keeps the reader’s place as the chat does', ({ assert }) => {
    for (const file of [
      'components/seller/order_comments.tsx',
      'components/chat/message_list.tsx',
    ]) {
      assert.include(read(file), 'const { region, onScroll } = useReadingPlace({', file)
      assert.include(read(file), 'ref={region}', file)
      assert.include(read(file), 'onScroll={onScroll}', file)
    }
    assert.include(source, "useQuietReload(['comments'], readsCommentsEvery(all)")
  })
})
