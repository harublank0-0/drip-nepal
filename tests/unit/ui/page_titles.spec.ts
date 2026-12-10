import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

/*
 * T-UI-056 (docs/08 §5.3; redesign 2): every visible page title (`h1`) a
 * customer sees, on the storefront, the cart and checkout, order tracking, the
 * account pages and the sign-in pages, is set in the display face
 * (`font-display`). A title that is visually hidden (`sr-only`, the home page's)
 * is exempt. The dashboards' titles stay in `font-heading` and are not read.
 * `components/common/typography.tsx` is an unused upstream helper and is skipped.
 */
const root = fileURLToPath(new URL('../../../inertia/', import.meta.url))
const CUSTOMER_FOLDERS = [
  'pages/storefront',
  'pages/account',
  'pages/auth',
  'components/cart',
  'components/checkout',
  'components/track',
  'components/account',
  'components/auth',
  'components/catalog',
  'components/common',
]
const SKIPPED = new Set([join(root, 'components', 'common', 'typography.tsx')])

// The opening tag of each `<h1`, up to the first `>` that is not part of an arrow `=>`.
function openingTags(source: string): string[] {
  const tags: string[] = []
  for (const match of source.matchAll(/<h1\b/g)) {
    const tail = source.slice(match.index)
    const end = tail.search(/(?<!=)>/)
    tags.push(end < 0 ? tail : tail.slice(0, end))
  }
  return tags
}

test('T-UI-056: every visible customer page title is set in the display face', ({ assert }) => {
  const offenders: string[] = []
  let titles = 0
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(path)
        continue
      }
      if (!entry.name.endsWith('.tsx') || SKIPPED.has(path)) continue
      for (const tag of openingTags(readFileSync(path, 'utf8'))) {
        if (/(?<![-\w])sr-only(?![-\w])/.test(tag)) continue
        titles += 1
        if (!/(?<![-\w])font-display(?![-\w])/.test(tag)) offenders.push(path.slice(root.length))
      }
    }
  }
  for (const folder of CUSTOMER_FOLDERS) walk(join(root, folder))
  // The walk found the titles it guards (the product, listing, cart, checkout, account and sign-in pages).
  assert.isAtLeast(titles, 15)
  assert.deepEqual(offenders, [], 'set a customer page title in font-display (docs/08 §5.3)')
})
