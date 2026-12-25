import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { onProductTab } from '#shared/ui/shop_product_table'
import {
  clearedStockFilters,
  isRunningLow,
  isSoldOut,
  onStockLevel,
  shopStockTableQuery,
  type ShopStockTableState,
} from '#shared/ui/shop_stock_table'
import { tableHref } from '#shared/ui/table_state'

/*
 * T-UI-097 (docs/08 §2.5 `/inventory`, §6.3, §7.2; 06 §6.3 `listInventory`): the seller's stock
 * table and a variant's stock history, the parts that run without a browser: the address, and
 * which variant is marked as sold out; and, from the source, how the variants stand under their
 * product and what both pages take from the shared table. The table's own rules are
 * tests/unit/ui/data_table.spec.ts, what the stock and products pages share
 * tests/unit/ui/products_table.spec.ts. Comments are removed before a source is read.
 */
const inertia = fileURLToPath(new URL('../../../inertia/', import.meta.url))
const read = (path: string) =>
  readFileSync(inertia + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')
    .replaceAll(/\s+/g, ' ')

const ALL: ShopStockTableState = {
  status: null,
  q: null,
  out_of_stock: false,
  low_stock: false,
  sort: 'updated_desc',
  limit: 25,
}
const SOLD_OUT: ShopStockTableState = {
  status: 'draft',
  q: 'linen',
  out_of_stock: true,
  low_stock: false,
  sort: 'title_asc',
  limit: 50,
}
const address = (state: ShopStockTableState) => tableHref('/inventory', shopStockTableQuery(state))

test.group('T-UI-097 the address of the stock table', () => {
  test('T-UI-097 holds what differs from the defaults, by the names the API reads', ({
    assert,
  }) => {
    assert.equal(address(ALL), '/inventory')
    assert.equal(address({ ...ALL, out_of_stock: true }), '/inventory?out_of_stock=true')
    assert.equal(address({ ...ALL, low_stock: true }), '/inventory?low_stock=true')
    assert.equal(
      address(SOLD_OUT),
      '/inventory?status=draft&q=linen&sort=title_asc&limit=50&out_of_stock=true'
    )
  })

  test('T-UI-097 another tab keeps "Out of stock"; clearing the filters keeps the rest', ({
    assert,
  }) => {
    assert.deepEqual(onProductTab(SOLD_OUT, 'published'), { ...SOLD_OUT, status: 'published' })
    assert.deepEqual(clearedStockFilters(SOLD_OUT), { ...SOLD_OUT, q: null, out_of_stock: false })
    const low = { ...ALL, low_stock: true }
    assert.deepEqual(clearedStockFilters(low), ALL)
  })

  test('T-UI-097 "Running low" and "Out of stock" are one choice, for a sold-out size is a low one', ({
    assert,
  }) => {
    const low = onStockLevel(SOLD_OUT, 'low_stock')
    assert.deepEqual(low, { ...SOLD_OUT, out_of_stock: false, low_stock: true })
    assert.deepEqual(onStockLevel(low, 'out_of_stock'), SOLD_OUT)
    assert.deepEqual(onStockLevel(low, null), { ...SOLD_OUT, out_of_stock: false })
  })
})

test.group('T-UI-097 which variants are marked as sold out', () => {
  test('T-UI-097 {status} with {available} to sell: {marked}')
    .with([
      { status: 'active' as const, available: 0, marked: true },
      { status: 'active' as const, available: 1, marked: false },
      // An archived one is not for sale, so it never runs out.
      { status: 'archived' as const, available: 0, marked: false },
      { status: 'archived' as const, available: 4, marked: false },
    ])
    .run(({ assert }, { marked, ...variant }) => {
      assert.equal(isSoldOut(variant), marked)
    })
})

test.group('T-UI-097 which variants are marked as running low', () => {
  test('T-UI-097 {status} with {available} to sell, low at {threshold}: {marked}')
    .with([
      // Sold out has its own words.
      { status: 'active' as const, available: 0, threshold: 2, marked: false },
      { status: 'active' as const, available: 1, threshold: 2, marked: true },
      { status: 'active' as const, available: 2, threshold: 2, marked: true },
      { status: 'active' as const, available: 3, threshold: 2, marked: false },
      // The shop's own number decides, and with 0 nothing is low before it sells out.
      { status: 'active' as const, available: 3, threshold: 10, marked: true },
      { status: 'active' as const, available: 1, threshold: 0, marked: false },
      { status: 'archived' as const, available: 1, threshold: 2, marked: false },
    ])
    .run(({ assert }, { marked, threshold, ...variant }) => {
      assert.equal(isRunningLow(variant, threshold), marked)
    })
})

test.group('T-UI-097 the stock table, from its source', () => {
  test('T-UI-097 a group has a row header of its own over all its rows', ({ assert }) => {
    const table = read('components/seller/data_table/data_table.tsx')
    // One body per group, so its header names its own rows and no others (WCAG 1.3.1).
    assert.match(table, /groups\.map\(\(group\) => [\s\S]*?<TableBody key=\{group\.id\}/)
    assert.include(table, 'scope="rowgroup" colSpan={table.getVisibleLeafColumns().length}')
    const columns = read('components/seller/inventory_table.tsx')
    assert.include(columns, 'route="seller.products.edit"')
    assert.include(columns, 'route="seller.inventory.history"')
  })

  test('T-UI-097 the links of the stock rows, and of a size’s product, have a full touch area on a phone, and 28 px elsewhere', ({
    assert,
  }) => {
    // Text of 16 to 20 px, so the press reaches past it without moving the rows apart.
    const links = [
      ...read('components/seller/inventory_table.tsx').matchAll(
        /<Link [\s\S]*?className="([^"]+)"/g
      ),
      ...read('pages/seller/stock_history.tsx').matchAll(
        /<Link route="seller\.products\.edit"[\s\S]*?className="([^"]+)"/g
      ),
    ].map(([, classes]) => classes)
    assert.lengthOf(links, 3)
    for (const classes of links) {
      assert.match(
        classes,
        /\brelative after:absolute after:inset-x-0 after:-inset-y-3\.5 md:after:-inset-y-1$/
      )
    }
  })

  test('T-UI-097 a sold-out or low variant says so in words, not by colour alone', ({ assert }) => {
    assert.match(
      read('components/seller/inventory_table.tsx'),
      /isRunningLow\(variant, threshold\) && \( ?<span[^>]*> ?\{t\('seller\.stock\.running_low'\)\}/
    )
    assert.match(
      read('components/seller/inventory_table.tsx'),
      /isSoldOut\(variant\) && \( ?<span[^>]*> ?\{t\('seller\.stock\.out_of_stock'\)\}/
    )
  })

  test('T-UI-097 a phone has the SKU and the numbers under the name', ({ assert }) => {
    assert.match(
      read('components/seller/inventory_table.tsx'),
      /@2xl\/table:hidden"> <span[^>]*>\{variant\.sku\}<\/span> <span[^>]*> <PriceText variant=\{variant\} \/> <\/span> <span[^>]*> \{t\('seller\.stock\.held', \{ on_hand: variant\.on_hand, reserved: variant\.reserved \}\)\}/
    )
  })

  test('T-UI-097 the page says what counts as low, and only who may change stock can change that', ({
    assert,
  }) => {
    const page = read('pages/seller/inventory.tsx')
    assert.match(page, /<LowStockSetting [\s\S]*?threshold=\{threshold\} mayChange=\{mayChange\}/)
    // The marks and the empty list speak of the same number.
    assert.include(page, 'stockColumns({ shopSlug, threshold, withMenu: mayChange })')
    assert.include(page, "t('seller.stock.none_low_body', { count: threshold })")
    const setting = read('components/seller/low_stock_setting.tsx')
    assert.include(setting, "t('seller.stock.low.rule', { count: threshold })")
    assert.match(setting, /\{mayChange && \( <Button/)
    // The list is read again, since the filter, its counts and the marks follow the number.
    assert.match(setting, /toast\.success\([\s\S]*?\) onChanged\(\) onOpenChange\(false\)/)
  })

  test('T-UI-097 a role that may not change stock gets no column of menus', ({ assert }) => {
    assert.include(read('pages/seller/inventory.tsx'), 'withMenu: mayChange')
    assert.include(read('components/seller/inventory_table.tsx'), '...(withMenu ? [menu] : [])')
  })

  test('T-UI-097 every sort is within reach on a wide screen too, where one header sorts', ({
    assert,
  }) => {
    // Its rows have no column for the product's own change, so the menu stays beside the table.
    assert.include(read('pages/seller/inventory.tsx'), 'sortMenu="always"')
    assert.match(
      read('components/seller/product_list_controls.tsx'),
      /<TableSortMenu always=\{sortMenu === 'always'\}/
    )
    assert.include(
      read('components/seller/data_table/table_filters.tsx'),
      "!always && '@2xl/table:hidden'"
    )
  })

  test('T-UI-097 a dialog shows the numbers last read, and gives its focus back to the row', ({
    assert,
  }) => {
    const actions = read('components/seller/stock_row_actions.tsx')
    assert.include(actions, 'variant: listed(variant.variant_id) ?? variant')
    assert.include(actions, 'onStale: () => reload()')
    assert.match(
      actions,
      /onCloseAutoFocus: \(event: Event\) => \{ event\.preventDefault\(\) focusRow\(variant\.variant_id\) \}/
    )
    assert.match(actions, /toast\.success\([\s\S]*?\) readAgain\(variant\.variant_id\)/)
    assert.match(actions, /mayChange \? \( <RowMenu/)
    // The history's two buttons go when a refusal shows that the shop or the role changed.
    assert.match(
      read('pages/seller/stock_history.tsx'),
      /const button = dialog && document\.getElementById\(ACTION_IDS\[dialog\]\) if \(button\) button\.focus\(\) else focusPageHeading\(\)/
    )
  })

  test('T-UI-097 a refusal that says the page is out of date reads it again through the page', ({
    assert,
  }) => {
    const dialogs = read('components/seller/stock_dialogs.tsx')
    assert.include(dialogs, "new Set(['NOT_FOUND', 'SHOP_NOT_ACTIVE', 'FORBIDDEN'])")
    assert.lengthOf([...dialogs.matchAll(/if \(OUT_OF_DATE\.has\(found\.code\)\) onStale\(\)/g)], 2)
    assert.notInclude(dialogs, 'router')
  })

  test('T-UI-097 both pages use the shared table and its visits, with no list of cards', ({
    assert,
  }) => {
    for (const page of ['inventory', 'stock_history']) {
      const source = read(`pages/seller/${page}.tsx`)
      assert.include(source, '<DataTable', page)
      assert.include(source, '<TableFooter', page)
      assert.include(source, '@container/table', page)
      assert.include(source, 'useTableVisits<', page)
      assert.notMatch(source, /md:hidden|router\./, page)
    }
  })

  test('T-UI-097 a change saved on an older page of the history shows the newest again', ({
    assert,
  }) => {
    const page = read('pages/seller/stock_history.tsx')
    assert.include(page, 'if (onLaterPage) restart() else reload()')
    // In place: the page, its scroll and so the focus stay, and Back does not return to old rows.
    assert.match(
      read('hooks/use_table_visits.ts'),
      /restart\(\) \{ router\.get\( tableHref\(path, query\(state\)\), \{\}, \{ preserveState: true, preserveScroll: true, replace: true, only \} \) \}/
    )
  })
})
