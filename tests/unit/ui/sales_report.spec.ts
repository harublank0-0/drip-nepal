import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import { SHOP_ORDER_CANCEL_REASONS } from '#modules/orders/domain/shop_order_cancel_reason'
import { SHOP_ORDER_REJECTION_REASONS } from '#modules/orders/domain/shop_order_rejection_reason'
import { csvText } from '#shared/format/csv'
import { defaultGroup, REPORT_MAX_DAYS, reportRows } from '#shared/ui/sales_report'

/*
 * The seller's reports without a server (docs/08 §2.5 `/reports`, §4.3; 01 FR-SHOP-017; vendor
 * workspace part V6a).
 *
 * T-UI-110: how the days of a period become its rows by day, week and month; the text of a CSV file;
 * and that the page's parts open the orders they count and say what is not in the figures. That the
 * figures agree with the first page and the file is T-ORD-123's.
 */
const read = (path: string) =>
  readFileSync(new URL(`../../../inertia/${path}`, import.meta.url), 'utf8').replaceAll(/\s+/g, ' ')

const sold = (at: string, orders = 1, units = 2, netSalesMinor = 1000) => ({
  at,
  orders,
  units,
  netSalesMinor,
})

test.group('T-UI-110 the rows of a report', () => {
  test('T-UI-110 a week starts on Sunday, and the first and last say they are cut', ({
    assert,
  }) => {
    // Thursday the 10th to Thursday the 24th of December 2026.
    const rows = reportRows({ from: '2026-12-10', to: '2026-12-24' }, 'week', [
      sold('2026-12-12'),
      sold('2026-12-13', 2, 3, 500),
      sold('2026-12-19'),
      sold('2026-12-24', 1, 1, 7),
    ])
    assert.deepEqual(rows, [
      { from: '2026-12-20', to: '2026-12-24', partial: true, ...figures(1, 1, 7) },
      { from: '2026-12-13', to: '2026-12-19', partial: false, ...figures(3, 5, 1500) },
      { from: '2026-12-10', to: '2026-12-12', partial: true, ...figures(1, 2, 1000) },
    ])
  })

  test('T-UI-110 a month is its own days, over the year and in a leap year', ({ assert }) => {
    const rows = reportRows({ from: '2027-12-31', to: '2028-03-01' }, 'month', [
      sold('2028-02-29'),
      sold('2028-02-01'),
    ])
    assert.deepEqual(
      rows.map((row) => [row.from, row.to, row.partial, row.orders]),
      [
        ['2028-03-01', '2028-03-01', true, 0],
        ['2028-02-01', '2028-02-29', false, 2],
        ['2028-01-01', '2028-01-31', false, 0],
        ['2027-12-31', '2027-12-31', true, 0],
      ]
    )
  })

  test('T-UI-110 every day has its row, also one without a sale, the latest first', ({
    assert,
  }) => {
    const rows = reportRows({ from: '2026-12-30', to: '2027-01-02' }, 'day', [sold('2026-12-31')])
    assert.deepEqual(
      rows.map((row) => [row.from, row.to, row.orders, row.partial]),
      [
        ['2027-01-02', '2027-01-02', 0, false],
        ['2027-01-01', '2027-01-01', 0, false],
        ['2026-12-31', '2026-12-31', 1, false],
        ['2026-12-30', '2026-12-30', 0, false],
      ]
    )
  })

  test('T-UI-110 a sale outside the period is a mistake, not a sale to drop', ({ assert }) => {
    assert.throws(
      () => reportRows({ from: '2026-12-10', to: '2026-12-11' }, 'week', [sold('2026-12-12')]),
      'No row for 2026-12-12'
    )
  })

  test('T-UI-110 a period opens with rows that fit one look', ({ assert }) => {
    const by = (to: string) => defaultGroup({ from: '2026-01-01', to })
    assert.equal(by('2026-01-01'), 'day')
    assert.equal(by('2026-01-31'), 'day')
    assert.equal(by('2026-02-01'), 'week')
    assert.equal(by('2026-04-02'), 'week')
    assert.equal(by('2026-04-03'), 'month')
    assert.equal(REPORT_MAX_DAYS, 366)
  })
})

function figures(orders: number, units: number, netSalesMinor: number) {
  return { orders, units, netSalesMinor }
}

test.group('T-UI-110 the text of a file', () => {
  test('T-UI-110 cells between commas, lines ended by CR LF, after a byte order mark', ({
    assert,
  }) => {
    assert.equal(
      csvText(
        ['product', 'units'],
        [
          ['Kurta', 2],
          ['साइज M', 0],
        ]
      ),
      '\uFEFFproduct,units\r\nKurta,2\r\nसाइज M,0\r\n'
    )
    assert.equal(csvText(['product'], []), '\uFEFFproduct\r\n')
  })

  test('T-UI-110 a cell with a comma, a quote or a line end is quoted', ({ assert }) => {
    const cell = (text: string | number) => csvText(['a'], [[text]]).slice('\uFEFFa\r\n'.length, -2)
    assert.equal(cell('Kurta, red'), '"Kurta, red"')
    assert.equal(cell('5" heel'), '"5"" heel"')
    assert.equal(cell('two\nlines'), '"two\nlines"')
    assert.equal(cell("Men's"), "Men's")
  })

  test('T-UI-110 a text that looks like a formula is read as text, and a number stays one', ({
    assert,
  }) => {
    const cell = (text: string | number) => csvText(['a'], [[text]]).slice('\uFEFFa\r\n'.length, -2)
    for (const text of ['=1+1', '+977', '-2', '@SUM(A1)', '  =1+1']) {
      assert.equal(cell(text), `'${text}`, text)
    }
    assert.equal(cell('\t=1'), "'\t=1")
    assert.equal(cell('=A1,"x"'), `"'=A1,""x"""`)
    assert.equal(cell(-2), '-2')
    assert.equal(cell('KS-001'), 'KS-001')
    assert.equal(cell('1200.50'), '1200.50')
  })
})

test.group('T-UI-110 the page of the reports', () => {
  const page = read('pages/seller/reports.tsx')
  const table = read('components/seller/reports/sales_table.tsx')
  const products = read('components/seller/reports/products_sold.tsx')
  const outcomes = read('components/seller/reports/outcomes.tsx')

  test('T-UI-110 a row is opened by its own cell, and what "Show all" brought takes the focus', ({
    assert,
  }) => {
    // Where a table's row does not hold it, an overlay covers the table and the last row takes every press.
    assert.notInclude(table, 'after:absolute')
    for (const list of [table, products]) {
      assert.include(list, 'if (all) next.current?.focus()')
      assert.match(list, /ref=\{index === FIRST_(?:ROWS|PRODUCTS) \? next : undefined\}/)
    }
  })

  test('T-UI-110 a row opens the sold orders of its own days and channel, and none without a sale', ({
    assert,
  }) => {
    assert.match(
      table,
      /row\.orders === 0 \? \( <span [^>]*> \{rowText\(row, by\)\} <Units of=\{row\.units\} \/> <\/span> \) : \( <Link route="seller\.orders" routeParams=\{\{ shopSlug \}\} qs=\{\{ sold: 'true', from: row\.from, to: row\.to, \.\.\.\(day\.channel === null \? \{\} : \{ channel: day\.channel \}\), \}\}/
    )
    // The foot is the period's own figures, never a sum the page makes.
    assert.include(table, 'formatWorkspaceNPR(totals.net_sales.amount_minor)')
    assert.notInclude(table, 'reduce(')
    assert.include(table, "by === 'month' && !row.partial")
  })

  test('T-UI-110 the file is of the days and the channel on the page, or says why there is none', ({
    assert,
  }) => {
    assert.match(
      page,
      /new URLSearchParams\(\{ from: day\.from, to: day\.to, \.\.\.\(day\.channel === null \? \{\} : \{ channel: day\.channel \}\), \}\)/
    )
    assert.include(page, "urlFor('exportShopSales', { shopSlug })")
    assert.match(
      page,
      /if \(tooLong\) \{ return \( <p[^>]*>\{t\('seller\.reports\.csv_too_long'\)\}/
    )
  })

  test('T-UI-110 a size opens its own stock, and a product its sizes', ({ assert }) => {
    assert.match(
      products,
      /<details[^>]*> <summary[\s\S]*route="seller\.inventory\.history" routeParams=\{\{ shopSlug, variantId: size\.variant_id \}\}/
    )
    assert.include(products, "t('seller.today.best_none')")
  })

  test('T-UI-110 every way an order ends has its words', ({ assert }) => {
    const words = JSON.parse(
      readFileSync(new URL('../../../resources/lang/en/seller.json', import.meta.url), 'utf8')
    ) as Record<string, string>
    for (const reason of SHOP_ORDER_CANCEL_REASONS) {
      assert.include(outcomes, `${reason}: 'seller.reports.cancelled.${reason}'`)
      assert.isString(words[`reports.cancelled.${reason}`], reason)
    }
    for (const reason of SHOP_ORDER_REJECTION_REASONS) {
      assert.include(outcomes, `${reason}: 'seller.order.reject_reason.${reason}'`)
    }
  })

  test('T-UI-110 it says that refunds and what a courier paid out are not in the figures', ({
    assert,
  }) => {
    assert.include(page, "t('seller.reports.refunds_unavailable')")
    // Without a period before: the first page compares, the report adds up.
    assert.include(page, '<SalesFigures shopSlug={shop.slug} day={day} totals={totals} />')
  })
})
