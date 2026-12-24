import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

/*
 * T-UI-062 (docs/08 §6.3, §6.1 rule 4; redesign 2, the forms 4b): each seller
 * form's save row sticks to the bottom of the pane, which pads its scroll so a
 * focused field stays clear; the overview's checklist links to the page that
 * completes an item, says "Still to do" once the shop can sell, and gives way
 * to a short line when nothing is left. Comments are removed before the source
 * is read.
 */
const inertia = fileURLToPath(new URL('../../../inertia/', import.meta.url))

const read = (path: string) =>
  readFileSync(inertia + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

test('T-UI-062: every seller form saves from a sticky row the pane keeps focus above', ({
  assert,
}) => {
  for (const form of [
    'shop_settings_form',
    'shop_shipping_form',
    'product_details_form',
    'product_variants_form',
    'product_photos_form',
  ]) {
    const source = read(`components/seller/${form}.tsx`)
    assert.match(source, /className=\{cn\(\s*SAVE_BAR,/, form)
    // A result shown above the stuck row is scrolled into view.
    assert.match(
      source,
      /<Revealed shown=\{problem \|\| offline[^}]*\}>[\s\S]*?<ProblemAlert/,
      form
    )
  }

  assert.match(read('lib/forms.ts'), /export const SAVE_BAR = '[^']*\bsticky\b[^']*-bottom-4\b/)
  assert.match(
    read('layouts/seller_layout.tsx'),
    /scroll-region="" className="[^"]*\bscroll-pb-28\b/
  )
})

test('T-UI-062: the overview links its items and drops the checklist when done', ({ assert }) => {
  const overview = read('pages/seller/overview.tsx')
  const checklist = read('components/seller/setup_checklist.tsx')
  // Ready and live need an active shop with each item present and done: the server leaves out
  // what a member or a status may not read.
  assert.match(overview, /const ready = live && checklist\.every\(\(entry\) => entry\.done\)/)
  assert.match(
    overview,
    /const live =\s*shop\.status === 'active' &&\s*done\('seller_agreement'\) &&\s*done\('shipping_rates'\) &&\s*done\('product_live'\) &&\s*done\('storefront_published'\)/
  )
  assert.include(checklist, "t('seller.overview.checklist.heading_live')")
  assert.include(overview, "t('seller.overview.ready')")
  // A link only to a page the member may open.
  assert.match(checklist, /can\(shop, 'shop\.shipping\.manage'\)/)
  assert.match(checklist, /can\(shop, 'shop\.products\.view'\) && catalogViewable\(shop\.status\)/)
})
