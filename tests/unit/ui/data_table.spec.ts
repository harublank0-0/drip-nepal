import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { createAskedState, type VisitEnd } from '#shared/ui/asked_state'
import { dayRangeProblems } from '#shared/ui/day_range'
import { boxDropped, boxSent, boxShows, boxTyped, searchBox } from '#shared/ui/search_box'
import { hiddenColumnsKey, readHiddenColumns, writeHiddenColumns } from '#shared/ui/hidden_columns'
import {
  defaultOrderSort,
  hasOrderFilters,
  onOrderTab,
  orderSearchTerm,
  orderSorts,
  ORDER_TABS,
  orderTabOf,
  shopOrderTableQuery,
  withoutOrderFilters,
  type ShopOrderTableState,
} from '#shared/ui/shop_order_table'
import { pageSizes, searchTermOf, sortNameOf, tableHref, tableSortOf } from '#shared/ui/table_state'
import { formatDay } from '#shared/format/date'
import { SHOP_ORDER_SORTS, SHOP_ORDER_TABS } from '#modules/orders/queries'

/*
 * T-UI-006 and T-UI-095 (docs/08 §4.3 `DataTable`, §7.2; 06 §6.2, §6.3), the parts that run without a
 * browser: the table's state and its address, what a quick second change builds on, the dates and
 * the hidden columns; and, from the source, what a phone shows and what the table tells a screen
 * reader. Comments are removed before a source is read.
 */
const inertia = fileURLToPath(new URL('../../../inertia/', import.meta.url))
const read = (path: string) =>
  readFileSync(inertia + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')
    .replaceAll(/\s+/g, ' ')

const ALL: ShopOrderTableState = {
  status: null,
  from: null,
  to: null,
  late: null,
  parcel: null,
  cod_missing: false,
  sold: false,
  channel: null,
  q: null,
  sort: 'created_desc',
  limit: 25,
}
const address = (state: ShopOrderTableState) => tableHref('/orders', shopOrderTableQuery(state))

test.group('T-UI-006 the address is the state of the orders table', () => {
  test('T-UI-006 the defaults are left out, so one view has one address', ({ assert }) => {
    assert.equal(address(ALL), '/orders')
    assert.equal(
      address({ ...ALL, status: 'awaiting_acceptance', sort: 'due_asc' }),
      '/orders?status=awaiting_acceptance'
    )
  })

  test('T-UI-006 every filter, sort and page size is in it, by the name the API reads', ({
    assert,
  }) => {
    assert.equal(
      address({
        status: 'accepted',
        from: '2026-12-01',
        to: '2026-12-24',
        late: false,
        parcel: 'to_pack',
        cod_missing: true,
        sold: true,
        channel: 'storefront',
        q: 'DN-7Q',
        sort: 'total_asc',
        limit: 50,
      }),
      '/orders?status=accepted&q=DN-7Q&late=false&parcel=to_pack&cod_missing=true&sold=true&channel=storefront&from=2026-12-01&to=2026-12-24&sort=total_asc&limit=50'
    )
    assert.equal(address({ ...ALL, q: 'a&b=c' }), '/orders?q=a%26b%3Dc')
  })

  test('T-UI-006 another tab keeps the search and filters, and takes its own default sort', ({
    assert,
  }) => {
    const state = { ...ALL, q: 'DN-7Q', late: true, from: '2026-12-01', sort: 'total_desc' }
    const fresh = onOrderTab(state, 'awaiting_acceptance')
    assert.deepEqual(fresh, { ...state, status: 'awaiting_acceptance', sort: 'due_asc' })
    // The server refuses a deadline sort on any other tab, so it never travels there.
    assert.equal(onOrderTab(fresh, 'accepted').sort, 'created_desc')
    assert.deepEqual(onOrderTab(fresh, 'all'), { ...state, status: null, sort: 'created_desc' })
  })

  test('T-UI-006 clearing the filters keeps the tab, the sort and the page size', ({ assert }) => {
    const state: ShopOrderTableState = {
      status: 'accepted',
      from: '2026-12-01',
      to: '2026-12-02',
      late: true,
      parcel: 'delivery_failed',
      cod_missing: true,
      sold: true,
      channel: 'unknown',
      q: 'DN-7Q',
      sort: 'total_asc',
      limit: 100,
    }
    const cleared = withoutOrderFilters(state)
    assert.deepEqual(cleared, { ...ALL, status: 'accepted', sort: 'total_asc', limit: 100 })
    assert.isTrue(hasOrderFilters(state))
    assert.isFalse(hasOrderFilters(cleared))
    for (const one of [
      { from: '2026-12-01' },
      { to: '2026-12-01' },
      { late: false },
      { parcel: 'to_pack' as const },
      { cod_missing: true },
      { sold: true },
      { channel: 'marketplace' as const },
      { q: 'DN' },
    ]) {
      assert.isTrue(hasOrderFilters({ ...ALL, ...one }), JSON.stringify(one))
    }
  })

  test('T-UI-006 the tabs and the sorts are the ones the server knows', ({ assert }) => {
    assert.deepEqual(
      ORDER_TABS.filter((tab) => tab !== 'all'),
      [...SHOP_ORDER_TABS]
    )
    for (const tab of ORDER_TABS) {
      const { status, sort } = onOrderTab(ALL, tab)
      assert.equal(orderTabOf(status), tab)
      assert.include(SHOP_ORDER_SORTS, sort)
    }
    // A status no tab shows, typed into the address, marks no tab.
    assert.isNull(orderTabOf('awaiting_payment'))
    assert.isNull(orderTabOf('all'))
    for (const sort of SHOP_ORDER_SORTS) assert.equal(sortNameOf(tableSortOf(sort)), sort)
    assert.deepEqual(tableSortOf('created_desc'), { id: 'created', desc: true })
    assert.equal(defaultOrderSort('awaiting_acceptance'), 'due_asc')
    // A phone's Sort menu holds what the headers can ask for, and no more than the tab takes.
    assert.sameMembers([...orderSorts('awaiting_acceptance')], [...SHOP_ORDER_SORTS])
    assert.sameMembers(
      [...orderSorts(null)],
      SHOP_ORDER_SORTS.filter((sort) => !sort.startsWith('due_'))
    )
    // Each sort has a column of its name, with a header to press.
    const columns = read('components/seller/shop_orders_table.tsx')
    for (const id of new Set(SHOP_ORDER_SORTS.map((sort) => tableSortOf(sort).id))) {
      assert.match(columns, new RegExp(`column\\.accessor\\([^{]*\\{ id: '${id}', sortDescFirst: `))
    }
  })

  test('T-UI-006 a size typed into the address is offered beside the three', ({ assert }) => {
    assert.deepEqual(pageSizes(25), [25, 50, 100])
    assert.deepEqual(pageSizes(10), [10, 25, 50, 100])
    assert.deepEqual(pageSizes(60), [25, 50, 60, 100])
  })

  test('T-UI-006 a search is nothing or at least two characters', ({ assert }) => {
    assert.isNull(searchTermOf('   '))
    assert.isUndefined(searchTermOf(' D '))
    assert.equal(searchTermOf(' DN '), 'DN')
    // One character of two code units is one character.
    assert.isUndefined(searchTermOf('😀'))
    // Two cells copied from a sheet: the API refuses the tab between them.
    assert.equal(searchTermOf('DN-7Q4K\t2MX\u0000 '), 'DN-7Q4K 2MX')
    assert.isNull(searchTermOf('\t'))
  })

  test('T-UI-006 a customer’s phone number is searched by its last four digits alone', ({
    assert,
  }) => {
    for (const typed of [
      '9849917947',
      '+977 984-991-7947',
      '09849917947',
      '977 9849917947',
      '(984) 991-7947',
      '984.991.7947',
      '+977 (984) 9917947',
      'Ph: 9849917947',
      'Sita 9849917947, Thamel',
      'Ward 5 9849917947',
      'DN-7Q4K2 9849917947',
      '9849917947 / 9812345678',
      '९८४९९१७९४७',
    ]) {
      assert.equal(orderSearchTerm(typed, false), '7947', typed)
      assert.equal(orderSearchTerm(typed, true), '7947', typed)
    }
    // On the way to one: held back until Enter, for it may be a tracking number.
    // Or it is a digit too long for one.
    for (const typed of [
      '98499',
      '984991794',
      '+977 98499',
      '0984991',
      '98499179470',
      'Ward 5 984991',
    ]) {
      assert.isUndefined(orderSearchTerm(typed, false), typed)
      assert.equal(orderSearchTerm(typed, true), typed)
    }
    // Everything else as in any box.
    assert.equal(orderSearchTerm(' 7947', false), '7947')
    assert.equal(orderSearchTerm('9849', false), '9849')
    assert.equal(orderSearchTerm('12345678', false), '12345678')
    assert.equal(orderSearchTerm('DN-7Q4K', false), 'DN-7Q4K')
    assert.equal(orderSearchTerm('NCM-88412', false), 'NCM-88412')
    assert.equal(orderSearchTerm('014123456', false), '014123456')
    assert.isNull(orderSearchTerm(' ', false))
    assert.isUndefined(orderSearchTerm('9', true))
    assert.include(read('pages/seller/orders.tsx'), 'termOf={orderSearchTerm}')
  })
})

// The visits asked for, each ended by the test.
function visits(first: ShopOrderTableState) {
  const asked = createAskedState(first, address)
  const open: { href: string; ended: (how: VisitEnd) => void }[] = []
  const dropped: string[] = []
  return {
    shows: asked.shows,
    change: (update: (state: ShopOrderTableState) => ShopOrderTableState, name = '') =>
      asked.change(
        update,
        (href, ended) => open.push({ href, ended }),
        () => dropped.push(name)
      ),
    dropped,
    open,
    hrefs: () => open.map((visit) => visit.href),
  }
}

test.group('T-UI-006 what the next change builds on', () => {
  test('T-UI-006 two quick changes both reach the list', ({ assert }) => {
    const table = visits(ALL)
    table.change((state) => ({ ...state, late: true }))
    table.change((state) => ({ ...state, q: 'DN-7Q' }))
    assert.deepEqual(table.hrefs(), ['/orders?late=true', '/orders?q=DN-7Q&late=true'])
    // The first is cancelled by the second: what the second asked for stays the base.
    table.open[0].ended('cancelled')
    assert.isEmpty(table.dropped)
    table.change((state) => ({ ...state, limit: 50 }))
    assert.equal(table.hrefs()[2], '/orders?q=DN-7Q&late=true&limit=50')
  })

  test('T-UI-006 a change that changes nothing asks nothing', ({ assert }) => {
    const table = visits(ALL)
    table.change((state) => ({ ...state }))
    table.change((state) => ({ ...state, late: true }))
    table.change((state) => ({ ...state, late: true }))
    assert.deepEqual(table.hrefs(), ['/orders?late=true'])
  })

  test('T-UI-006 after a visit that failed, the same change can be asked for again', ({
    assert,
  }) => {
    const table = visits(ALL)
    table.change((state) => ({ ...state, late: true }), 'first')
    table.open[0].ended('failed')
    assert.isEmpty(table.dropped, 'a failed change is not a dropped one')
    table.change((state) => ({ ...state, late: true }), 'second')
    assert.deepEqual(table.hrefs(), ['/orders?late=true', '/orders?late=true'])
    // The first one is over: only the second can still be dropped.
    table.open[1].ended('cancelled')
    assert.deepEqual(table.dropped, ['second'])
  })

  test('T-UI-006 the filters a landed visit brought, or Back, are the next base', ({ assert }) => {
    const table = visits(ALL)
    table.change((state) => ({ ...state, late: true }))
    // Landed, but the page has not drawn it yet.
    table.open[0].ended('landed')
    table.change((state) => ({ ...state, limit: 50 }))
    assert.equal(table.hrefs()[1], '/orders?late=true&limit=50')
    table.shows({ ...ALL, q: 'DN-ZZ' })
    table.change((state) => ({ ...state, limit: 100 }))
    assert.equal(table.hrefs()[2], '/orders?q=DN-ZZ&limit=100')
  })
})

test.group('T-UI-006 a change that never reached the list', () => {
  const search = (state: ShopOrderTableState) => ({ ...state, q: 'DN-7' })
  const late = (state: ShopOrderTableState) => ({ ...state, late: true })

  test('T-UI-006 is told so when the member goes elsewhere first', ({ assert }) => {
    const table = visits(ALL)
    table.change(search, 'search')
    table.open[0].ended('cancelled')
    assert.deepEqual(table.dropped, ['search'])
  })

  test('T-UI-006 is told so too when a newer change had taken it over', ({ assert }) => {
    const table = visits(ALL)
    table.change(search, 'search')
    table.change(late, 'late')
    table.open[0].ended('cancelled')
    assert.isEmpty(table.dropped)
    table.open[1].ended('cancelled')
    assert.deepEqual(table.dropped, ['search', 'late'])
  })

  test('T-UI-006 is not told once it has landed, by itself or with the newer change', ({
    assert,
  }) => {
    const alone = visits(ALL)
    alone.change(search, 'search')
    alone.open[0].ended('landed')
    alone.change(late, 'late')
    alone.open[1].ended('cancelled')
    assert.deepEqual(alone.dropped, ['late'])

    const together = visits(ALL)
    together.change(search, 'search')
    together.change(late, 'late')
    together.open[0].ended('cancelled')
    together.open[1].ended('landed')
    together.change((state) => ({ ...state, limit: 50 }), 'limit')
    together.open[2].ended('cancelled')
    assert.deepEqual(together.dropped, ['limit'])
  })
})

test.group('T-UI-006 what the search box shows', () => {
  const sentFor = (typed: string) =>
    boxSent(boxTyped(searchBox(null), typed), searchTermOf(typed) ?? null)

  test("T-UI-006 the answer to the box's own search leaves alone what was typed since", ({
    assert,
  }) => {
    const more = boxTyped(sentFor('DN-7 '), 'DN-7Q')
    const answered = boxShows(more, 'DN-7')
    assert.equal(answered.typed, 'DN-7Q')
    assert.equal(answered.inForce, 'DN-7')
    // Every later render with the same search is no news.
    assert.strictEqual(boxShows(answered, 'DN-7'), answered)
  })

  test('T-UI-006 a search that came or went another way replaces the text', ({ assert }) => {
    const answered = boxShows(sentFor('DN-7'), 'DN-7')
    assert.deepEqual(boxShows(answered, null), searchBox(null))
    assert.deepEqual(boxShows(boxTyped(answered, 'DN-7Q'), 'DN-ZZ'), searchBox('DN-ZZ'))
  })

  test('T-UI-006 a search dropped before it landed goes back to the one in force', ({ assert }) => {
    assert.deepEqual(boxDropped(sentFor('DN-7 '), 'DN-7'), searchBox(null))
    const again = boxSent(boxTyped(searchBox('DN-ZZ'), 'DN-7'), 'DN-7')
    assert.deepEqual(boxDropped(again, 'DN-7'), searchBox('DN-ZZ'))
    // More was typed, so it stays, and its own search follows.
    const more = boxDropped(boxTyped(sentFor('DN-7'), 'DN-7Q'), 'DN-7')
    assert.equal(more.typed, 'DN-7Q')
    assert.equal(boxShows(boxSent(more, 'DN-7Q'), 'DN-7Q').typed, 'DN-7Q')
    // The box's own rule tells whether more was typed.
    const phone = boxSent(boxTyped(searchBox(null), '9849917947'), '7947')
    assert.deepEqual(
      boxDropped(phone, '7947', (typed) => orderSearchTerm(typed, true)),
      searchBox(null)
    )
    // A newer search is not undone by the older one.
    const newer = boxSent(boxTyped(sentFor('DN-7'), 'DN-7Q'), 'DN-7Q')
    assert.strictEqual(boxDropped(newer, 'DN-7'), newer)
  })

  test('T-UI-006 the box and the visits use these rules', ({ assert }) => {
    const box = read('components/seller/data_table/table_search.tsx')
    assert.include(box, 'const shown = boxShows(box, term) if (shown !== box) setBox(shown)')
    assert.include(
      box,
      'onSearch(next, () => setBox((now) => boxDropped(now, next, (typed) => termOf(typed, true))))'
    )
    const visitsHook = read('hooks/use_table_visits.ts')
    assert.include(visitsHook, "onCancel: () => { how = 'cancelled' }")
    assert.include(visitsHook, 'onFinish: () => ended(how)')
    assert.include(visitsHook, 'asked.change(update, ask, dropped)')
    assert.match(
      read('pages/seller/orders.tsx'),
      /onSearch=\{\(q, dropped\) => change\(\(state\) => \(\{ \.\.\.state, q \}\), dropped\)\}/
    )
  })
})

test.group('T-UI-095 the date filter', () => {
  const whole = { from: false, to: false }

  test('T-UI-095 what the server would refuse is said under its own field', ({ assert }) => {
    const none = { from: null, to: null }
    assert.deepEqual(dayRangeProblems({ from: '', to: '' }, whole), none)
    assert.deepEqual(dayRangeProblems({ from: '2026-12-01', to: '2026-12-01' }, whole), none)
    assert.deepEqual(dayRangeProblems({ from: '2026-12-02', to: '2026-12-01' }, whole), {
      from: null,
      to: 'before_from',
    })
    assert.deepEqual(dayRangeProblems({ from: '1999-12-31', to: '2000-01-01' }, whole), {
      from: 'too_early',
      to: null,
    })
    // A year of five digits is no date the API reads.
    assert.equal(dayRangeProblems({ from: '', to: '12026-12-01' }, whole).to, 'incomplete')
  })

  test('T-UI-095 a partly typed date is not taken for an empty one', ({ assert }) => {
    assert.deepEqual(dayRangeProblems({ from: '', to: '2026-12-01' }, { from: true, to: false }), {
      from: 'incomplete',
      to: null,
    })
  })

  test('T-UI-095 a period needs both its days, none to come, and has a longest', ({ assert }) => {
    const limits = { last: '2026-12-24', maxDays: 92 }
    const said = (from: string, to: string) => dayRangeProblems({ from, to }, whole, limits)
    assert.deepEqual(said('2026-09-24', '2026-12-24'), { from: null, to: null })
    assert.deepEqual(said('2026-09-23', '2026-12-24'), { from: 'too_long', to: null })
    assert.deepEqual(said('', '2026-12-24'), { from: 'missing', to: null })
    assert.deepEqual(said('2026-12-24', ''), { from: null, to: 'missing' })
    assert.deepEqual(said('2026-12-24', '2026-12-25'), { from: null, to: 'not_yet' })
    assert.deepEqual(said('2026-12-24', '2026-12-23'), { from: null, to: 'before_from' })
  })

  test('T-UI-095 a day is written as the times are, whatever the zone', ({ assert }) => {
    assert.equal(formatDay('2026-12-01'), '1 Dec 2026')
    assert.equal(formatDay('2026-01-31'), '31 Jan 2026')
  })
})

test.group('T-UI-095 the hidden columns', () => {
  function memory(entries: Record<string, string> = {}) {
    const kept = new Map(Object.entries(entries))
    return {
      kept,
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    }
  }
  const HIDEABLE = ['created', 'payment', 'shipment']

  test('T-UI-095 are kept per table, and none leaves nothing behind', ({ assert }) => {
    const store = memory()
    writeHiddenColumns(store, 'orders', ['shipment', 'payment'])
    assert.deepEqual(readHiddenColumns(store, 'orders', HIDEABLE), ['payment', 'shipment'])
    assert.deepEqual(readHiddenColumns(store, 'products', HIDEABLE), [])
    writeHiddenColumns(store, 'orders', [])
    assert.equal(store.kept.size, 0)
  })

  test('T-UI-095 a column that may not be hidden, or is gone, shows whatever is stored', ({
    assert,
  }) => {
    const store = memory({ [hiddenColumnsKey('orders')]: '["order","status","payment","old",7]' })
    assert.deepEqual(readHiddenColumns(store, 'orders', HIDEABLE), ['payment'])
  })

  test('T-UI-095 a damaged or blocked store hides nothing and breaks nothing', ({ assert }) => {
    for (const text of ['{', 'null', '"payment"', '{"payment":true}']) {
      const store = memory({ [hiddenColumnsKey('orders')]: text })
      assert.deepEqual(readHiddenColumns(store, 'orders', HIDEABLE), [], text)
    }
    const refuses = () => {
      throw new Error('blocked')
    }
    const blocked = { getItem: refuses, setItem: refuses, removeItem: refuses }
    assert.deepEqual(readHiddenColumns(blocked, 'orders', HIDEABLE), [])
    assert.doesNotThrow(() => writeHiddenColumns(blocked, 'orders', ['payment']))
    assert.doesNotThrow(() => writeHiddenColumns(blocked, 'orders', []))
  })
})

test.group('T-UI-095 the shared data table, from its source', () => {
  test('T-UI-095 the region is named, focusable and busy while rows are on their way', ({
    assert,
  }) => {
    const table = read('components/seller/data_table/data_table.tsx')
    assert.match(table, /role="region" aria-label=\{label\} aria-busy=\{busy\}/)
    assert.include(table, 'tabIndex={0}')
    assert.include(table, '<caption className="sr-only">{label}</caption>')
    assert.include(table, 'scope="col"')
    assert.include(table, 'scope="row"')
    assert.match(table, /aria-sort=\{ sorted === 'asc' \? 'ascending' : sorted === 'desc' \?/)
    // The rows are the server's: nothing here sorts, filters or pages them.
    assert.include(table, 'manualSorting: true')
    assert.notMatch(read('components/seller/data_table/columns.ts'), /RowModel/)
  })

  test('T-UI-095 a phone shows what fits it, and never a card', ({ assert }) => {
    const table = read('components/seller/data_table/data_table.tsx')
    assert.include(table, "const narrowHidden = 'hidden @2xl/table:table-cell'")
    assert.include(table, '!meta?.phone && narrowHidden')
    // The width that counts is the table's own place, which the page names; without the name every
    // other column would stay hidden.
    for (const page of ['orders', 'products', 'inventory', 'stock_history']) {
      assert.include(read(`pages/seller/${page}.tsx`), '@container/table', page)
    }
    const onPhone = (path: string) => {
      const columns = read(path)
      assert.notMatch(columns, /<(ul|dl)\b/, path)
      const phone = [...columns.matchAll(/id: '([a-z_]+)',(?:(?! id: ').)*?phone: true/g)]
      return phone.map((match) => match[1])
    }
    assert.deepEqual(onPhone('components/seller/shop_orders_table.tsx'), [
      'order',
      'status',
      'total',
    ])
    // Its menu holds the only way to publish, hide or archive from here, so it is on a phone too.
    assert.sameMembers(onPhone('components/seller/products_table.tsx'), [
      'title',
      'status',
      'actions',
    ])
    // The SKU and the numbers behind "available" stand under the variant's name there.
    assert.sameMembers(onPhone('components/seller/inventory_table.tsx'), [
      'title',
      'available',
      'actions',
    ])
    assert.deepEqual(onPhone('components/seller/stock_history_table.tsx'), [
      'change',
      'on_hand',
      'reserved',
    ])
  })

  test('T-UI-095 the row actions stay in view while a narrow table scrolls', ({ assert }) => {
    const table = read('components/seller/data_table/data_table.tsx')
    assert.match(table, /const pinnedCell =\s+'@2xl\/table:sticky @2xl\/table:end-0 bg-card /)
    assert.include(table, 'meta?.pinned && pinnedCell')
    for (const columns of ['shop_orders_table', 'products_table', 'inventory_table']) {
      assert.match(
        read(`components/seller/${columns}.tsx`),
        /id: 'actions',(?:(?! id: ').)*?pinned: true/,
        columns
      )
    }
  })

  test('T-UI-095 a control that goes with the answer gives its focus to the table', ({
    assert,
  }) => {
    const visitsHook = read('hooks/use_table_visits.ts')
    assert.match(
      visitsHook,
      /if \(document\.activeElement !== document\.body\) return const place = regionElement\.current \?\? controlsElement\.current/
    )
    assert.include(visitsHook, 'hadFocus.current = document.activeElement !== document.body')
  })

  test('T-UI-095 the old rows cannot land on new filters: every reload goes through the queue', ({
    assert,
  }) => {
    const visitsHook = read('hooks/use_table_visits.ts')
    assert.include(visitsHook, 'createReloadQueue({')
    assert.match(
      visitsHook,
      /router\.on\('start', \(event\) => \{[^}]*\} = event\.detail if \(visit\.async\) return made\.hold\(\)/
    )
    assert.match(
      visitsHook,
      /router\.on\('finish', \(event\) => \{ if \(event\.detail\.visit\.async\) return setBusy\(false\) made\.release\(\)/
    )
    const page = read('pages/seller/orders.tsx')
    assert.notInclude(page, 'router.')
    assert.match(page, /useRowAccept\(\{ shopSlug, onDone: [\s\S]*? reload, \}\)/)
    const products = read('pages/seller/products.tsx')
    assert.notInclude(products, 'router.')
    assert.include(products, 'useRowMoves({ shop: current, reload })')
    assert.notInclude(read('components/seller/product_row_moves.tsx'), 'router')
    const stock = read('pages/seller/inventory.tsx')
    assert.include(stock, 'useStockActions({ shop: current, products: items, reload })')
    assert.notInclude(read('components/seller/stock_row_actions.tsx'), 'router')
  })
})
