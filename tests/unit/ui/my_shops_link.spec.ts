import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

/*
 * T-UI-114 (docs/08 §4.3; FR-SHOP-006): the public headers lead into every
 * shop whose overview opens for the user, not only the first.
 */
const read = (path: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../inertia/components/common/${path}`, import.meta.url)),
    'utf8'
  )

test('T-UI-114: both public headers use the one shop link', ({ assert }) => {
  for (const header of ['storefront_header.tsx', 'site_header.tsx']) {
    const source = read(header)
    assert.include(source, '<MyShopsLink ', header)
    assert.notInclude(source, 'seller.overview', header)
  }
})

test('T-UI-114: the phone menu lists the shops, since a menu outside its dialog is inert', ({
  assert,
}) => {
  assert.include(read('storefront_header.tsx'), 'accountLinks(SHEET_ACCOUNT_LINK, {}, true)')
  assert.include(read('storefront_header.tsx'), 'expanded={inSheet}')
})

test('T-UI-114: every open shop is listed, and one shop stays a plain link', ({ assert }) => {
  const source = read('my_shops_link.tsx')
  assert.include(source, 'filter((shop) => memberRoutesOpen(shop.status, shop.role))')
  assert.include(source, 'open.length === 1')
  assert.match(
    source,
    /open\.map\(\(shop\) => \([\s\S]*?routeParams=\{\{ shopSlug: shop\.slug \}\}/
  )
})
