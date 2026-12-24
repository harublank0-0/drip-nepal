import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import {
  readSidebarChoice,
  sidebarOpens,
  writeSidebarChoice,
  type SidebarChoice,
} from '../../../shared/ui/sidebar_choice.js'

/*
 * T-UI-098 (docs/08 §2.7, §6.3): the seller sidebar has an icon and a name for every page, and
 * folds to its icons. The member's choice is kept in this browser; without one the width decides.
 * Folded, a link keeps its name, a tooltip shows it, and unread messages are a dot. On a phone
 * the menu of either dashboard closes when a link is followed and gives its focus back.
 */
const inertia = fileURLToPath(new URL('../../../inertia/', import.meta.url))

// The source without comments, its white space folded, so a line break is no difference.
const read = (path: string) =>
  readFileSync(inertia + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')
    .replaceAll(/\s+/g, ' ')

function memory(initial: Record<string, string> = {}) {
  const kept = new Map(Object.entries(initial))
  return {
    kept,
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  }
}

const blocked = {
  getItem: (): string | null => {
    throw new Error('blocked')
  },
  setItem: () => {
    throw new Error('blocked')
  },
  removeItem: () => {
    throw new Error('blocked')
  },
}

test('T-UI-098: the choice is read back as it was made, and anything else is no choice', ({
  assert,
}) => {
  const store = memory()
  assert.isNull(readSidebarChoice(store))
  for (const choice of ['full', 'icons'] as SidebarChoice[]) {
    writeSidebarChoice(store, choice)
    assert.equal(readSidebarChoice(store), choice)
  }
  const [key] = [...store.kept.keys()]
  assert.lengthOf([...store.kept.keys()], 1)
  for (const damaged of ['', 'true', 'FULL', '{"open":true}']) {
    assert.isNull(readSidebarChoice(memory({ [key]: damaged })), damaged)
  }
})

test('T-UI-098: a browser that blocks its storage has no choice, and throws nothing', ({
  assert,
}) => {
  assert.isNull(readSidebarChoice(blocked))
  assert.doesNotThrow(() => writeSidebarChoice(blocked, 'icons'))
})

test('T-UI-098: the choice wins at every width; without one a wide window shows the names', ({
  assert,
}) => {
  assert.isTrue(sidebarOpens(null, true))
  assert.isFalse(sidebarOpens(null, false))
  for (const wide of [true, false]) {
    assert.isTrue(sidebarOpens('full', wide))
    assert.isFalse(sidebarOpens('icons', wide))
  }
})

test('T-UI-098: the sidebar folds to its icons, and the layout holds the choice', ({ assert }) => {
  assert.include(read('components/seller/seller_sidebar.tsx'), '<Sidebar collapsible="icon">')
  const layout = read('layouts/seller_layout.tsx')
  assert.include(layout, 'const [sidebarOpen, setSidebarOpen] = useSidebarOpen()')
  assert.match(layout, /<SidebarProvider open=\{sidebarOpen\} onOpenChange=\{setSidebarOpen\}/)
  // The hook reads the browser through an external store with a server value (docs/09 §13.8).
  const hook = read('lib/sidebar_open.ts')
  assert.match(hook, /useSyncExternalStore\( ?subscribe,[\s\S]*, \(\) => true ?\)/)
  assert.include(hook, "'(min-width: 64rem)'")
})

test('T-UI-098: every item has an icon of its own, hidden from screen readers, beside its name', ({
  assert,
}) => {
  const sidebar = read('components/seller/seller_sidebar.tsx')
  const items = [...sidebar.matchAll(/route: 'seller\.[a-z_]+', icon: ([A-Z][A-Za-z]+Icon),/g)]
  assert.lengthOf(items, [...sidebar.matchAll(/route: 'seller\./g)].length)
  assert.equal(new Set(items.map((item) => item[1])).size, items.length)
  // The name stays in the link when the sidebar is folded: it is cut off, not taken away.
  assert.match(
    sidebar,
    /<item\.icon aria-hidden="true"[^>]*\/> <span className="truncate">\{t\(item\.label\)\}<\/span>/
  )
  assert.notMatch(sidebar, /<Link[^>]*aria-label/)
})

test('T-UI-098: folded, a tooltip shows the name with its count, and does not say it twice', ({
  assert,
}) => {
  const sidebar = read('components/seller/seller_sidebar.tsx')
  assert.include(sidebar, 'tooltip={t(item.label) + unreadWords}')
  // The tooltip repeats the link's name, so it is not its description as well.
  assert.include(sidebar, 'aria-describedby={undefined}')
  // Unread messages are a dot on the icon there, decoration like the badge.
  assert.match(
    sidebar,
    /<span aria-hidden="true" className="[^"]*\bhidden\b[^"]*group-data-\[collapsible=icon\]:block[^"]*" \/>/
  )
})

test('T-UI-098: folded, a short window can still scroll to the last item', ({ assert }) => {
  assert.include(
    read('components/seller/seller_sidebar.tsx'),
    '<SidebarContent className="group-data-[collapsible=icon]:overflow-auto">'
  )
})

test('T-UI-098: the menu button of both dashboards says whether the menu is open', ({ assert }) => {
  const toggle = read('components/common/sidebar_toggle.tsx')
  assert.include(toggle, 'aria-expanded={isMobile ? openMobile : open}')
  for (const layout of ['layouts/seller_layout.tsx', 'layouts/admin_layout.tsx']) {
    assert.notInclude(read(layout), 'SidebarTrigger', layout)
  }
})

test('T-UI-098: on a phone the menu closes when a page is opened, not on a background read', ({
  assert,
}) => {
  const toggle = read('components/common/sidebar_toggle.tsx')
  assert.match(
    toggle,
    /router\.on\('start', \(event\) => \{ if \(!event\.detail\.visit\.async\) close\(\) \}\)/
  )
  assert.include(toggle, "window.addEventListener('popstate', close)")
  assert.include(toggle, "window.removeEventListener('popstate', close)")
  // The sheet has no trigger of its own to give the focus back to.
  assert.match(toggle, /if \(wasOpen\.current && !openMobile\) button\.current\?\.focus\(\)/)
})
