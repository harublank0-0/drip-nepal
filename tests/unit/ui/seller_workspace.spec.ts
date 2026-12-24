import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { formatRupees, formatWorkspaceNPR } from '#shared/format/money'

/*
 * T-UI-103 (docs/08 §2.7, §5.2, §5.11, note 204; docs/12 §9, workspace part V2c): the seller's
 * workspace. Which pages carry its colours is checked on real pages in
 * `tests/functional/ui/seller_pages.spec.ts`, and their contrast by T-UI-003. Here, from the
 * source: amounts read "NPR 12,450" everywhere in the workspace and nowhere else, the shared
 * price and money field follow the layout, and the phone's bar holds the pages of the day.
 */
const root = fileURLToPath(new URL('../../../', import.meta.url))
const read = (path: string) => readFileSync(root + path, 'utf8')

const sources = (dir: string): string[] =>
  readdirSync(root + dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) return sources(path)
    return /\.tsx?$/.test(entry.name) ? [path] : []
  })

const isWorkspace = (path: string) =>
  /^inertia\/(components|pages)\/seller\//.test(path) || path === 'inertia/lib/money_style.tsx'

test('T-UI-103: every amount of the workspace is written "NPR", and none of a customer page', ({
  assert,
}) => {
  const files = sources('inertia')
  const using = (name: string) =>
    files.filter((path) => new RegExp(`\\b${name}\\b`).test(read(path)))
  const customer = using('formatNPR')
  assert.isAbove(customer.length, 5)
  assert.deepEqual(
    customer.filter((path) => isWorkspace(path)),
    ['inertia/lib/money_style.tsx']
  )
  const workspace = using('formatWorkspaceNPR')
  assert.isAbove(workspace.length, 5)
  assert.deepEqual(
    workspace.filter((path) => !isWorkspace(path)),
    []
  )
  // Nor does a text of the workspace write the other prefix out.
  const texts = Object.entries(JSON.parse(read('resources/lang/en/seller.json')) as object)
  assert.deepEqual(
    texts.filter(([, text]) => /\bRs\b/.test(String(text))),
    []
  )
})

test('T-UI-103: the scale beside the chart groups its numbers as the amounts do', ({ assert }) => {
  const chart = read('inertia/components/seller/today/sales_chart.tsx')
  // A count is grouped in thousands (`{count, number}`), an amount in lakhs (docs/08 §5.11).
  assert.match(chart, /scale\.map\(\(step\) => \([\s\S]*?\{formatRupees\(step\)\}[\s\S]*?<\/span>/)
  assert.equal(formatRupees(10_000_000), '1,00,000')
  assert.include(formatWorkspaceNPR(10_000_000), formatRupees(10_000_000))
})

test('T-UI-103: every mark of an unread message is clay', ({ assert }) => {
  for (const path of [
    'inertia/components/seller/seller_sidebar.tsx',
    'inertia/components/seller/seller_bar.tsx',
    'inertia/components/seller/inbox_list.tsx',
  ]) {
    assert.include(read(path), 'bg-brand', path)
    assert.notInclude(read(path), 'bg-primary', path)
  }
  // The customer's own list keeps the brand's crimson.
  assert.include(read('inertia/components/chat/conversation_list.tsx'), 'bg-primary')
})

test('T-UI-103: what both surfaces show writes amounts as its layout says', ({ assert }) => {
  for (const path of [
    'inertia/components/catalog/price_tag.tsx',
    'inertia/components/forms/money_input.tsx',
  ]) {
    assert.include(read(path), 'useMoneyStyle()', path)
    assert.notInclude(read(path), "from '@shared/format/money'", path)
  }
  const holders = sources('inertia').filter((path) => read(path).includes('<WorkspaceMoney>'))
  assert.deepEqual(holders, ['inertia/layouts/seller_layout.tsx'])
})

test('T-UI-103: the layout puts the class on a page opened from elsewhere, and takes it off', ({
  assert,
}) => {
  assert.include(
    read('inertia/layouts/seller_layout.tsx'),
    'useLayoutEffect(() => enterWorkspace(theme), [theme])'
  )
  const theme = read('inertia/lib/theme.ts')
  assert.match(
    theme,
    /classList\.add\(WORKSPACE_CLASS\)\s+applyTheme\(theme\)\s+return \(\) => \{\s+document\.documentElement\.classList\.remove\(WORKSPACE_CLASS\)\s+applyTheme\(theme\)/
  )
})

test('T-UI-103: the phone’s bar holds the pages of the day, and nothing lies under it', ({
  assert,
}) => {
  const nav = read('inertia/components/seller/seller_nav.ts')
  const items = nav.slice(nav.indexOf('const ITEMS')).split(/\n {2}\{\n/)
  assert.deepEqual(
    items
      .filter((item) => /\n {4}bar: true,/.test(item))
      .map((item) => /route: '([^']+)'/.exec(item)?.[1]),
    ['seller.overview', 'seller.orders', 'seller.inventory', 'seller.messages']
  )
  const bar = read('inertia/components/seller/seller_bar.tsx')
  // The same rules as the sidebar's, never a copy of them.
  assert.include(bar, 'useSellerNav(shop).filter((item) => item.bar)')
  assert.include(bar, 'aria-current={item.ariaCurrent}')
  assert.match(bar, /fixed inset-x-0 bottom-0[^"]*md:hidden/)
  assert.include(bar, 'useBottomBarHeight(bar, shown)')
  const layout = read('inertia/layouts/seller_layout.tsx')
  assert.match(layout, /<div aria-hidden="true" className="h-bottom-bar [^"]*md:hidden" \/>/)
  // After the page, not inside its `main`.
  assert.match(layout, /<\/SidebarInset>\s*<SellerBar shop=\{shop\} \/>/)
})
