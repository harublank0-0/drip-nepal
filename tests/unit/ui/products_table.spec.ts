import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { PRODUCT_STATUSES } from '#modules/catalog/domain/product_status'
import { SHOP_PRODUCT_SORTS } from '#modules/catalog/queries'
import { emptyList } from '#shared/ui/empty_list'
import {
  afterMove,
  asAnswered,
  DEFAULT_PRODUCT_SORT,
  onlyArchived,
  onProductTab,
  PRODUCT_SORTS,
  PRODUCT_TABS,
  productTabOf,
  shopProductTableQuery,
  shownProductTabs,
  type ProductTab,
  type ShopProductTableState,
} from '#shared/ui/shop_product_table'
import { sortNameOf, tableHref, tableSortOf } from '#shared/ui/table_state'

/*
 * T-UI-096 (docs/08 §2.5 `/products`, §7.2; 06 §6.3): the seller's products table, the parts that
 * run without a browser: its address, which tabs show, why the list is empty, and what a row shows
 * between a move's answer and the list that has it; and, from the source, the row's menu. The
 * table's shared rules are tests/unit/ui/data_table.spec.ts. Comments are removed before a source
 * is read.
 */
const inertia = fileURLToPath(new URL('../../../inertia/', import.meta.url))
const read = (path: string) =>
  readFileSync(inertia + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')
    .replaceAll(/\s+/g, ' ')

const ALL: ShopProductTableState = { status: null, q: null, sort: 'updated_desc', limit: 25 }
const address = (state: ShopProductTableState) =>
  tableHref('/products', shopProductTableQuery(state))

const countsOf = (some: Partial<Record<ProductTab, number>>) =>
  Object.fromEntries(PRODUCT_TABS.map((tab) => [tab, { count: some[tab] ?? 0 }])) as Record<
    ProductTab,
    { count: number }
  >

test.group('T-UI-096 the address of the products table', () => {
  test('T-UI-096 holds what differs from the defaults, by the names the API reads', ({
    assert,
  }) => {
    assert.equal(address(ALL), '/products')
    assert.equal(
      address({ status: 'draft', q: 'linen 100%', sort: 'title_asc', limit: 50 }),
      '/products?status=draft&q=linen+100%25&sort=title_asc&limit=50'
    )
  })

  test('T-UI-096 another tab keeps the search, the sort and the page size', ({ assert }) => {
    const state = { status: 'draft', q: 'linen', sort: 'title_desc', limit: 100 }
    assert.deepEqual(onProductTab(state, 'archived'), { ...state, status: 'archived' })
    assert.deepEqual(onProductTab(state, 'all'), { ...state, status: null })
  })

  test('T-UI-096 the tabs and the sorts are the ones the server knows', ({ assert }) => {
    assert.sameMembers(
      PRODUCT_TABS.filter((tab) => tab !== 'all'),
      [...PRODUCT_STATUSES]
    )
    for (const tab of PRODUCT_TABS) assert.equal(productTabOf(onProductTab(ALL, tab).status), tab)
    assert.isNull(productTabOf('all'))
    assert.sameMembers([...PRODUCT_SORTS], [...SHOP_PRODUCT_SORTS])
    assert.equal(DEFAULT_PRODUCT_SORT, SHOP_PRODUCT_SORTS[0])
    // Each sort has a column of its name, with a header to press.
    const columns = read('components/seller/products_table.tsx')
    for (const sort of PRODUCT_SORTS) {
      assert.equal(sortNameOf(tableSortOf(sort)), sort)
      const { id } = tableSortOf(sort)
      assert.match(columns, new RegExp(`column\\.accessor\\([^{]*\\{ id: '${id}', sortDescFirst: `))
    }
  })
})

test.group('T-UI-096 the tabs that show', () => {
  const everyday: ProductTab[] = ['all', 'published', 'draft', 'unpublished', 'archived']

  test('T-UI-096 a shop without reviews or blocks sees no tab for them', ({ assert }) => {
    assert.deepEqual(shownProductTabs(countsOf({}), null), everyday)
    assert.deepEqual(shownProductTabs(countsOf({ all: 4, draft: 4 }), 'draft'), everyday)
  })

  test('T-UI-096 a tab with a product in it always shows', ({ assert }) => {
    const shown = shownProductTabs(countsOf({ all: 2, rejected: 1, blocked: 1 }), null)
    assert.deepEqual(shown, [
      'all',
      'published',
      'draft',
      'unpublished',
      'rejected',
      'blocked',
      'archived',
    ])
  })

  test('T-UI-096 the open tab shows although it is empty', ({ assert }) => {
    assert.include(shownProductTabs(countsOf({}), 'pending_review'), 'pending_review')
  })
})

test.group('T-UI-096 a shop with nothing but archived products', () => {
  test('T-UI-096 is told so, and never asked to add its first', ({ assert }) => {
    const why = (counts: Partial<Record<ProductTab, number>>) =>
      emptyList({ laterPage: false, filtered: false, onlyArchived: onlyArchived(countsOf(counts)) })
    assert.equal(why({ archived: 3 }), 'only_archived')
    assert.equal(why({}), 'first_use')
    assert.isFalse(onlyArchived(countsOf({ all: 1, archived: 3 })))
  })
})

test.group('T-UI-096 a row between a move and the list that has it', () => {
  const listed = { id: 'p', title: 'Linen shirt', status: 'draft', version: 4 }

  test('T-UI-096 shows what the move answered', ({ assert }) => {
    assert.deepEqual(asAnswered(listed, { status: 'published', version: 5 }), {
      ...listed,
      status: 'published',
      version: 5,
    })
    assert.strictEqual(asAnswered(listed, undefined), listed)
  })

  test('T-UI-096 a list as new as the answer, or newer, wins', ({ assert }) => {
    const answer = { status: 'published', version: 5 }
    const same = { ...listed, status: 'published', version: 5 }
    assert.strictEqual(asAnswered(same, answer), same)
    // Another tab hid it since.
    const newer = { ...listed, status: 'unpublished', version: 6 }
    assert.strictEqual(asAnswered(newer, answer), newer)
  })
})

test.group('T-UI-096 what the page does with the answer to a move', () => {
  const failed = (code: string, errors?: unknown[]) => ({
    ok: false as const,
    problem: { code, errors },
  })

  test('T-UI-096 a done move closes the dialog and reads the list again', ({ assert }) => {
    assert.deepEqual(afterMove({ ok: true }, true), {
      show: 'done',
      closeDialog: true,
      readAgain: true,
      toast: false,
    })
  })

  test('T-UI-096 {code}: the list is out of date, so it is read again')
    .with([
      { code: 'INVALID_STATE_TRANSITION' },
      { code: 'NOT_FOUND' },
      { code: 'SHOP_NOT_ACTIVE' },
      { code: 'FORBIDDEN' },
    ])
    .run(({ assert }, { code }) => {
      assert.deepEqual(afterMove(failed(code), false), {
        show: 'problem',
        closeDialog: true,
        readAgain: true,
        toast: true,
      })
    })

  test('T-UI-096 any other failure leaves the rows, and says so where the row is', ({ assert }) => {
    const said = { closeDialog: true, readAgain: false, toast: true }
    assert.deepEqual(afterMove(failed('INTERNAL_ERROR'), false), { show: 'problem', ...said })
    assert.deepEqual(afterMove({ ok: false, offline: true }, false), { show: 'offline', ...said })
    // Without a list of what is missing there is nothing to point at.
    assert.deepEqual(afterMove(failed('VALIDATION_FAILED', []), false), {
      show: 'problem',
      ...said,
    })
  })

  test('T-UI-096 a refused publish lists what is missing and takes the focus', ({ assert }) => {
    assert.deepEqual(afterMove(failed('VALIDATION_FAILED', [{ code: 'required' }]), false), {
      show: 'refused',
      closeDialog: true,
      readAgain: false,
      toast: false,
    })
  })

  test('T-UI-096 a rate limit keeps the archive dialog, which counts the seconds', ({ assert }) => {
    const wait = { show: 'wait' as const, closeDialog: false, readAgain: false }
    assert.deepEqual(afterMove(failed('RATE_LIMITED'), true), { ...wait, toast: false })
    assert.deepEqual(afterMove(failed('RATE_LIMITED'), false), { ...wait, toast: true })
  })
})

test.group('T-UI-096 the row menu, from its source', () => {
  test('T-UI-096 is named with its product, and is a full touch target on a phone', ({
    assert,
  }) => {
    assert.include(
      read('components/seller/product_moves.tsx'),
      "t('seller.product.move.actions_for', { title })"
    )
    const menu = read('components/seller/data_table/row_menu.tsx')
    assert.include(menu, 'aria-label={label}')
    assert.include(menu, 'className="size-11 @2xl/table:size-9"')
  })

  test('T-UI-096 a role without a move gets no column of menus', ({ assert }) => {
    assert.include(
      read('pages/seller/products.tsx'),
      'productColumns({ shopSlug, mediaBase, withMenu: mayMove })'
    )
    assert.include(read('components/seller/products_table.tsx'), '...(withMenu ? [menu] : [])')
  })

  test('T-UI-096 focus that fell with its row goes to the heading', ({ assert }) => {
    const focus = read('hooks/use_row_focus.ts')
    assert.include(
      focus,
      'if (!readFor || rowButton(readFor.id)) return if (document.activeElement === document.body) focusPageHeading()'
    )
    assert.include(focus, 'readAgain: (id: string) => reload(() => setReadFor({ id }))')
  })

  test('T-UI-096 a failure is also said where the row is', ({ assert }) => {
    assert.include(
      read('components/seller/product_row_moves.tsx'),
      "if (after.toast) toast.error(t('seller.products.move_failed', { title: item.title }))"
    )
  })

  test('T-UI-096 an archived product shows neither a price nor a stock', ({ assert }) => {
    const columns = read('components/seller/products_table.tsx')
    assert.lengthOf(
      [...columns.matchAll(/product\.status === 'archived' \? \( <NotForSale \/>/g)],
      2
    )
    assert.include(columns, "{product.status !== 'archived' && ( <p")
  })
})
