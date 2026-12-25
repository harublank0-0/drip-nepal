import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

/*
 * T-UI-058 (docs/08 §2.7, §6.2, §6.4; redesign 2, the forms): the listing's
 * sort, filter and chip controls are 44 px high on a phone; the product page's
 * waiting "Add to cart" is a muted fill, not half opacity, so its words stay
 * readable; the account pages line up under their header and mark the current
 * section by weight and a line, not by colour alone; the sign-in pages
 * show the brand's panel to customers and not to staff, raise the form's card
 * only from `sm`, and carry the wordmark. Comments are removed
 * before the source is read.
 */
const inertia = fileURLToPath(new URL('../../../inertia/', import.meta.url))

const read = (path: string) =>
  readFileSync(inertia + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

// The class string that holds `marker`, split into its utilities.
function classesOf(path: string, marker: string) {
  const found = read(path).match(new RegExp(`(["'\`])((?:(?!\\1).)*${marker}(?:(?!\\1).)*)\\1`))
  if (!found) throw new Error(`no class string with ${marker} in ${path}`)
  return found[2].split(/\s+/)
}

test('T-UI-058: the listing sort, filter and chip controls are 44 px on a phone', ({ assert }) => {
  const sort = classesOf('components/catalog/sort_select.tsx', 'border-input')
  assert.includeMembers(sort, ['h-11', 'text-base', 'lg:h-9'])
  const choice = classesOf('components/catalog/listing_filters.tsx', 'lg:min-h-8')
  assert.include(choice, 'min-h-11')
  const chip = classesOf('components/catalog/filter_chips.tsx', 'gap-1\\.5')
  assert.includeMembers(chip, ['h-11', 'lg:h-8'])
  const clear = classesOf('components/catalog/filter_chips.tsx', 'text-link')
  assert.include(clear, 'min-h-11')
  assert.include(classesOf('components/catalog/listing_browser.tsx', 'lg:hidden'), 'h-11')
})

test('T-UI-058: a waiting "Add to cart" stays readable', ({ assert }) => {
  const look = classesOf('lib/forms.ts', 'aria-disabled:border-input')
  assert.includeMembers(look, [
    'aria-disabled:bg-muted',
    'aria-disabled:text-muted-foreground',
    'forced-colors:aria-disabled:text-[GrayText]',
  ])
  assert.notMatch(look.join(' '), /opacity/)
})

test('T-UI-058: the account header lines up and the current section is marked', ({ assert }) => {
  const layout = read('layouts/account_layout.tsx')
  assert.match(layout, /<SiteHeader className="mx-auto w-full max-w-5xl" \/>/)
  assert.match(layout, /mx-auto flex w-full max-w-5xl /)

  const nav = read('components/account/account_nav.tsx')
  assert.match(
    nav,
    /const CURRENT = 'border-foreground font-semibold forced-colors:border-\[CanvasText\]'/
  )
  assert.match(nav, /const ITEM =\s*'[^']*\bborder-transparent\b[^']*\blg:border-l-2\b/)
})

test('T-UI-058: the sign-in pages have the brand panel, a raised card and the wordmark', ({
  assert,
}) => {
  const layout = read('layouts/auth_layout.tsx')
  assert.match(layout, /const panel = component !== 'auth\/mfa'/)
  assert.match(layout, /\{panel \? <BrandPanel /)
  // On a phone the form is on the page itself: every card style waits for `sm`.
  const card = layout.match(/key=\{component\}\s*className=\{cn\(([\s\S]*?)\)\}/)?.[1] ?? ''
  assert.match(card, /\bsm:shadow-xl\b/)
  assert.notMatch(card, /(?<=['\s])(?:bg-|border|shadow|rounded|p-)/)

  const header = read('components/common/site_header.tsx')
  assert.match(header, /<Wordmark /)
  assert.match(header, /<span className="sr-only">\{t\('common\.brand'\)\}<\/span>/)
})
