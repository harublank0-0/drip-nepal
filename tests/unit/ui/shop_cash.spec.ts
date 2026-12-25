import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import { CASH_STATES, isCollectedState } from '#shared/orders/cash_state'
import {
  CASH_TABS,
  cashSorts,
  defaultCashSort,
  hasCashFilters,
  onCashTab,
  shopCashFilterQuery,
  shopCashTableQuery,
  withoutCashFilters,
  type ShopCashTableState,
} from '#shared/ui/shop_cash_table'

/*
 * The seller's Cash page without a server (docs/08 §2.5 `/finance`, §4.3; 01 FR-SHOP-017; vendor
 * workspace part V6b).
 *
 * T-UI-111: the page's address, its tabs with the days that belong to collected cash only, and the
 * file's own; that every amount opens the rows it is of, from the first page too; and that what
 * nobody records says so and is never a number. The rows and their sums are T-ORD-124's.
 */
const read = (path: string) =>
  readFileSync(new URL(`../../../inertia/${path}`, import.meta.url), 'utf8').replaceAll(/\s+/g, ' ')

const plain: ShopCashTableState = {
  state: null,
  from: null,
  to: null,
  channel: null,
  q: null,
  sort: 'created_desc',
  limit: 25,
}

test.group('T-UI-111 the address of the Cash page', () => {
  test('T-UI-111 holds only what is not the default', ({ assert }) => {
    assert.deepEqual(shopCashTableQuery(plain), {})
    const state: ShopCashTableState = {
      state: 'by_courier',
      from: '2026-12-01',
      to: '2026-12-10',
      channel: 'marketplace',
      q: 'DN-4',
      sort: 'created_asc',
      limit: 50,
    }
    const filters = {
      state: 'by_courier',
      from: '2026-12-01',
      to: '2026-12-10',
      channel: 'marketplace',
      q: 'DN-4',
    }
    assert.deepEqual(shopCashTableQuery(state), { ...filters, sort: 'created_asc', limit: '50' })
    // The file refuses an order and a page size of its own.
    assert.deepEqual(shopCashFilterQuery(state), filters)
    assert.deepEqual(shopCashTableQuery({ ...plain, state: 'by_shop', sort: 'collected_desc' }), {
      state: 'by_shop',
    })
  })

  test('T-UI-111 the days go with the collected cash, and the order with the tab', ({ assert }) => {
    const collected: ShopCashTableState = {
      ...plain,
      state: 'by_courier',
      from: '2026-12-01',
      to: '2026-12-10',
      channel: 'storefront',
      q: 'DN-4',
      sort: 'collected_asc',
      limit: 50,
    }
    for (const tab of CASH_TABS) {
      const state = tab === 'all' ? null : tab
      const opened = onCashTab(collected, tab)
      const days = isCollectedState(state)
      assert.deepEqual(
        opened,
        {
          ...collected,
          state,
          from: days ? '2026-12-01' : null,
          to: days ? '2026-12-10' : null,
          sort: days ? 'collected_desc' : 'created_desc',
        },
        tab
      )
      assert.include(cashSorts(state), defaultCashSort(state), tab)
      assert.equal((cashSorts(state) as readonly string[]).includes('collected_desc'), days, tab)
    }
  })

  test('T-UI-111 clearing the filters leaves the tab, the order and the page size', ({
    assert,
  }) => {
    const state: ShopCashTableState = {
      state: 'by_shop',
      from: '2026-12-01',
      to: null,
      channel: 'unknown',
      q: 'x',
      sort: 'created_asc',
      limit: 50,
    }
    assert.isTrue(hasCashFilters(state))
    const cleared = withoutCashFilters(state)
    assert.isFalse(hasCashFilters(cleared))
    assert.deepEqual(cleared, { ...plain, state: 'by_shop', sort: 'created_asc', limit: 50 })
  })
})

test.group('T-UI-111 the page of the cash', () => {
  const page = read('pages/seller/finance.tsx')
  const figures = read('components/seller/finance/cash_figures.tsx')
  const settlement = read('components/seller/finance/settlement.tsx')
  const card = read('components/seller/today/cash_card.tsx')
  const words = JSON.parse(
    readFileSync(new URL('../../../resources/lang/en/seller.json', import.meta.url), 'utf8')
  ) as Record<string, string>

  test('T-UI-111 every amount opens its own tab under the filters in force', ({ assert }) => {
    assert.match(
      figures,
      /CASH_STATES\.map\(\(state, index\) => [\s\S]*route="seller\.finance" routeParams=\{\{ shopSlug \}\} qs=\{shopCashTableQuery\(onCashTab\(filters, state\)\)\}/
    )
    assert.include(figures, 'formatWorkspaceNPR(totals[state].amount.amount_minor)')
    for (const state of CASH_STATES) assert.isString(words[`finance.state.${state}`], state)
    // The tab without days is counted without them.
    assert.include(page, 'orders: every, meta } = cash')
    assert.include(page, "count: key === 'all' ? every : totals[key].orders")
  })

  test('T-UI-111 the first page’s amounts open the same rows: what is to come of any channel, the rest of its period', ({
    assert,
  }) => {
    assert.include(card, "qs={{ state: 'to_collect' }}")
    assert.include(card, 'qs={{ state, ...period }}')
    assert.match(
      card,
      /const period = \{ from: day\.from, to: day\.to, \.\.\.\(day\.channel === null \? \{\} : \{ channel: day\.channel \}\), \}/
    )
    assert.match(card, /state: 'by_shop',[^}]*value: cash\.collected_by_shop/)
    assert.match(card, /state: 'by_courier',[^}]*value: cash\.collected_by_courier/)
  })

  test('T-UI-111 the day an order was placed is read from its time', ({ assert }) => {
    // `formatDay` takes a calendar day; a time gives "NaN" there.
    const table = read('components/seller/finance/cash_orders_table.tsx')
    assert.include(table, '{formatDayAndClock(order.placed_at).day}')
    assert.notInclude(table, 'formatDay(')
  })

  test('T-UI-111 the file is of the rows on the page, or says why there is none', ({ assert }) => {
    assert.include(page, 'new URLSearchParams(shopCashFilterQuery(filters))')
    assert.include(page, "urlFor('exportShopCash', { shopSlug })")
    assert.match(
      page,
      /if \(tooLong\) \{ return \( <p[^>]*>\{t\('seller\.finance\.csv_too_long'\)\}/
    )
    assert.include(page, '{collectedOnly && ( <TableDateFilter')
  })

  test('T-UI-111 what nobody records says so and is never a number', ({ assert }) => {
    for (const what of ['passed_on', 'courier_charges', 'fees', 'refunds', 'paid_out']) {
      assert.include(settlement, `'seller.finance.settlement.${what}'`)
      assert.isString(words[`finance.settlement.${what}`], what)
    }
    assert.include(settlement, "t('seller.today.cash.unavailable')")
    assert.include(settlement, "t('seller.finance.settlement_why')")
    assert.notMatch(settlement, /NPR|amount|0\b/)
    // The shop may have sent the parcel with a courier of its own, which may hold the cash.
    for (const key of ['finance.state.by_shop', 'today.cash.by_shop']) {
      assert.match(words[key], /your own deliveries$/i, key)
    }
    assert.match(words['finance.settlement_why'], /it may still hold it/)
    assert.include(page, '<Settlement />')
  })
})
