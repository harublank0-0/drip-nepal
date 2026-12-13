import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

/*
 * T-UI-061 (docs/08 §6.3, §6.4; redesign 2, the forms 4a): the dashboards' menu
 * button is 44 px on a phone and named from the catalog; the seller sidebar
 * carries the wordmark and marks the current item by a line as well as a
 * colour; on a phone each seller list's filters sit behind a button that names
 * how many apply; the stock table's columns have one set of widths. Comments
 * are removed before the source is read.
 */
const inertia = fileURLToPath(new URL('../../../inertia/', import.meta.url))

const read = (path: string) =>
  readFileSync(inertia + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

test('T-UI-061: the menu button is 44 px on a phone and named from the catalog', ({ assert }) => {
  for (const [layout, key] of [
    ['layouts/seller_layout.tsx', 'seller.layout.menu'],
    ['layouts/admin_layout.tsx', 'admin.layout.menu'],
  ]) {
    const trigger = read(layout).match(/<SidebarTrigger[\s\S]*?\/>/)?.[0] ?? ''
    assert.match(trigger, /className="[^"]*\bsize-11\b[^"]*"/, layout)
    assert.include(trigger, `aria-label={t('${key}')}`, layout)
  }
})

test('T-UI-061: the sidebar has the wordmark and marks the current item with a line', ({
  assert,
}) => {
  const sidebar = read('components/seller/seller_sidebar.tsx')
  assert.match(sidebar, /<Wordmark /)
  assert.include(sidebar, "t('seller.layout.brand')")
  // In forced colours a transparent line is painted, so the others take the background's.
  assert.include(
    sidebar,
    'forced-colors:border-[Canvas] forced-colors:data-active:border-[CanvasText]'
  )
  assert.match(
    sidebar,
    /className="[^"]*\bdata-active:border-foreground\b[^"]*\bborder-transparent\b[^"]*"/
  )
})

test('T-UI-061: a phone list starts below a Filters button, not the filters', ({ assert }) => {
  for (const page of [
    'pages/seller/orders.tsx',
    'pages/seller/products.tsx',
    'pages/seller/inventory.tsx',
  ])
    assert.match(read(page), /<PhoneFilters\s+count=\{[\s\S]*?<\/PhoneFilters>/, page)

  const panel = read('components/seller/phone_filters.tsx')
  assert.match(panel, /aria-expanded=\{open\}/)
  assert.match(panel, /aria-controls=\{id\}/)
  assert.include(panel, "cn(!open && 'max-md:hidden')")
  assert.match(panel, /className="[^"]*\bh-11\b[^"]*\bmd:hidden\b[^"]*"/)
})

test('T-UI-061: every product table of the stock list has the same columns', ({ assert }) => {
  const table = read('components/seller/inventory_table.tsx')
  assert.match(table, /<table className="[^"]*\btable-fixed\b[^"]*">/)
  assert.match(table, /<colgroup>/)
})
