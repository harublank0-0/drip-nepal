import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { IntlMessageFormat } from 'intl-messageformat'

/*
 * T-UI-061 (docs/08 §6.3, §6.4; redesign 2, the forms 4a): the dashboards' menu
 * button is 44 px on a phone and named from the catalog; the seller sidebar
 * carries the wordmark and marks the current item by a line as well as a
 * colour; on a phone each seller list's filters sit behind a button that names
 * how many apply; the stock table's columns have one set of widths. Comments
 * are removed before the source is read.
 *
 * T-SHOP-017 (docs/08 §2.5 "Messages in the seller area", §2.7; chat part C2): the sidebar's
 * Messages entry sits between Orders and Shipping, is shown exactly when the shared prop
 * `chat.shop_unread` is a number (the server decides who and when), carries its count as a badge
 * that is decoration, since the link's name says it in words ("Messages, 2 unread"), and the
 * phone's sheet draws the same items; the seller layout keeps the one live connection of the
 * tab on the channel the server names and builds none, and makes the title again when only the
 * count changes; the document title takes its "(n) " from one helper.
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
  // The stock page only: the orders and products pages have the data table's controls (T-UI-095).
  assert.match(
    read('pages/seller/inventory.tsx'),
    /<PhoneFilters\s+count=\{[\s\S]*?<\/PhoneFilters>/
  )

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

// The routes of the sidebar's items, in the order they show.
function sidebarRoutes(sidebar: string) {
  return [...sidebar.matchAll(/route: '(seller\.[a-z_]+)'/g)].map((match) => match[1])
}

test('T-SHOP-017: the sidebar shows Messages between Orders and Shipping, only when chat.shop_unread is a number', ({
  assert,
}) => {
  const sidebar = read('components/seller/seller_sidebar.tsx')
  assert.deepEqual(sidebarRoutes(sidebar), [
    'seller.overview',
    'seller.products',
    'seller.inventory',
    'seller.orders',
    'seller.messages',
    'seller.shipping',
    'seller.settings',
  ])
  const item = /route: 'seller\.messages',[\s\S]*?\n {2}\}/.exec(sidebar)?.[0] ?? ''
  assert.include(item, "components: ['seller/messages']")
  assert.include(item, "label: 'seller.nav.messages'")
  // The server says whether it shows, by giving the shared prop a number, so no permission or status here.
  assert.include(item, 'permission: null')
  assert.include(item, 'byChat: true')
  assert.notInclude(item, 'opens:')
  assert.include(sidebar, 'const unread = props.chat.shop_unread')
  assert.match(sidebar, /item\.byChat\s*\?\s*unread !== null/)
  // Every other entry keeps its own rule.
  assert.include(sidebar, '(item.permission === null || can(shop, item.permission))')
})

test('T-SHOP-017: the Messages link says its count in hidden words after its label, and the badge is decoration, nothing at 0', ({
  assert,
}) => {
  const sidebar = read('components/seller/seller_sidebar.tsx')
  assert.include(sidebar, 'item.byChat && unread !== null ? unread : 0')
  // The name is the content, so it holds the visible label (WCAG 2.5.3): the link has no aria-label.
  assert.match(sidebar, /aria-current=\{page \? 'page' : current \? 'true' : undefined\}\s*>/)
  assert.match(
    sidebar,
    /\{count > 0 \? \(\s*<>\s*<span className="sr-only">\s*\{t\('seller\.nav\.unread_count', \{ count \}\)\}\s*<\/span>\s*<span\s+aria-hidden="true"/
  )
  // In forced colours a background is dropped, so the count keeps one there.
  assert.include(sidebar, 'forced-colors:bg-[Highlight]')

  const catalog = JSON.parse(
    readFileSync(
      fileURLToPath(new URL('../../../resources/lang/en/seller.json', import.meta.url)),
      'utf8'
    )
  ) as Record<string, string>
  assert.equal(catalog['nav.messages'], 'Messages')
  // The label, then the hidden words, which start with the comma: "Messages, 2 unread".
  const unread = new IntlMessageFormat(catalog['nav.unread_count'], 'en')
  assert.equal(`${catalog['nav.messages']}${unread.format({ count: 2 })}`, 'Messages, 2 unread')
  assert.equal(`${catalog['nav.messages']}${unread.format({ count: 12 })}`, 'Messages, 12 unread')
})

test('T-SHOP-017: the sidebar is one component, in the page on a computer and in the sheet on a phone', ({
  assert,
}) => {
  const layout = read('layouts/seller_layout.tsx')
  // `Sidebar` draws its children in its own place or in the sheet, so the entry is in both.
  assert.equal(layout.match(/<SellerSidebar /g)?.length, 1)
  assert.include(read('components/seller/seller_sidebar.tsx'), '<nav id={SELLER_NAV_ID}')
})

test('T-SHOP-017: the seller layout follows the channel the server names, on every seller page, and builds none', ({
  assert,
}) => {
  const layout = read('layouts/seller_layout.tsx')
  // Before the early return, so the hooks keep their order, and only the layout calls it.
  assert.match(
    layout,
    /useShopInbox\(shop \? props\.chat\.shop_channel : null\)\s*\n\s*if \(!shop\)/
  )
  assert.notInclude(layout, 'chat/shops')
  assert.notInclude(layout, 'useLiveChannel')
  assert.notInclude(layout, 'live_client')
  // The title is made again when only the count changes: an empty Head keyed by it.
  assert.include(layout, "<Head key={props.chat.shop_unread ?? 'none'} />")
})

test('T-SHOP-017: every page title comes from pageTitle, so "(n) " is written once', ({
  assert,
}) => {
  for (const entry of ['app.tsx', 'ssr.tsx']) {
    const source = read(entry)
    assert.include(
      source,
      'title: (title, current) => pageTitle(title, appName, shopUnreadOf(current.props))',
      entry
    )
  }
  for (const path of [
    'layouts/seller_layout.tsx',
    'components/seller/seller_sidebar.tsx',
    'pages/seller/messages.tsx',
    'hooks/use_shop_inbox.ts',
  ]) {
    assert.notInclude(read(path), 'document.title', path)
  }
})
