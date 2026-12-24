import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { createAskedState } from '#shared/ui/asked_state'
import { dayRangeProblems } from '#shared/ui/day_range'
import { hiddenColumnsKey, readHiddenColumns, writeHiddenColumns } from '#shared/ui/hidden_columns'
import {
  defaultOrderSort,
  hasOrderFilters,
  onOrderTab,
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
        q: 'DN-7Q',
        sort: 'total_asc',
        limit: 50,
      }),
      '/orders?status=accepted&q=DN-7Q&late=false&from=2026-12-01&to=2026-12-24&sort=total_asc&limit=50'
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
    const state = {
      status: 'accepted',
      from: '2026-12-01',
      to: '2026-12-02',
      late: true,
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
  })
})

// The visits asked for, each ended by the test.
function visits(first: ShopOrderTableState) {
  const asked = createAskedState(first, address)
  const open: { href: string; ended: (landed: boolean) => void }[] = []
  return {
    shows: asked.shows,
    change: (update: (state: ShopOrderTableState) => ShopOrderTableState) =>
      asked.change(update, (href, ended) => open.push({ href, ended })),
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
    table.open[0].ended(false)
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
    table.change((state) => ({ ...state, late: true }))
    table.open[0].ended(false)
    table.change((state) => ({ ...state, late: true }))
    assert.deepEqual(table.hrefs(), ['/orders?late=true', '/orders?late=true'])
  })

  test('T-UI-006 the filters a landed visit brought, or Back, are the next base', ({ assert }) => {
    const table = visits(ALL)
    table.change((state) => ({ ...state, late: true }))
    // Landed, but the page has not drawn it yet.
    table.open[0].ended(true)
    table.change((state) => ({ ...state, limit: 50 }))
    assert.equal(table.hrefs()[1], '/orders?late=true&limit=50')
    table.shows({ ...ALL, q: 'DN-ZZ' })
    table.change((state) => ({ ...state, limit: 100 }))
    assert.equal(table.hrefs()[2], '/orders?q=DN-ZZ&limit=100')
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

  test('T-UI-095 a phone shows the order, its status and its total, and never a card', ({
    assert,
  }) => {
    const table = read('components/seller/data_table/data_table.tsx')
    assert.include(table, "const narrowHidden = 'hidden @2xl/table:table-cell'")
    assert.include(table, '!meta?.phone && narrowHidden')
    // The width that counts is the table's own place, which the page names; without the name every
    // other column would stay hidden.
    assert.include(read('pages/seller/orders.tsx'), '@container/table')
    const columns = read('components/seller/shop_orders_table.tsx')
    const phone = [...columns.matchAll(/id: '([a-z_]+)',(?:(?! id: ').)*?phone: true/g)]
    assert.deepEqual(
      phone.map((match) => match[1]),
      ['order', 'status', 'total']
    )
    assert.notMatch(columns, /<(ul|dl)\b/)
  })

  test('T-UI-095 the row actions stay in view while a narrow table scrolls', ({ assert }) => {
    const table = read('components/seller/data_table/data_table.tsx')
    assert.match(table, /const pinnedCell =\s+'@2xl\/table:sticky @2xl\/table:end-0 bg-background /)
    assert.include(table, 'meta?.pinned && pinnedCell')
    assert.match(
      read('components/seller/shop_orders_table.tsx'),
      /id: 'actions',(?:(?! id: ').)*?pinned: true/
    )
  })

  test('T-UI-095 the old rows cannot land on new filters: every reload goes through the queue', ({
    assert,
  }) => {
    const visitsHook = read('hooks/use_table_visits.ts')
    assert.include(visitsHook, 'createReloadQueue({')
    assert.match(visitsHook, /router\.on\('start'[\s\S]*?made\.hold\(\)/)
    assert.match(visitsHook, /router\.on\('finish'[\s\S]*?made\.release\(\)/)
    const page = read('pages/seller/orders.tsx')
    assert.notInclude(page, 'router.')
    assert.match(page, /useRowAccept\(\{ shopSlug, onDone: [\s\S]*? reload, \}\)/)
  })
})
