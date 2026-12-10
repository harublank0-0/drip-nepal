import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

/*
 * T-UI-056 (docs/08 §5.3; redesign 2): every visible page title (`h1`) a
 * customer sees is set in the display face (`font-display`): the storefront,
 * the cart and checkout, order tracking, the account and sign-in pages, and
 * the full-page error screens (which a shop member meets too). The walk covers
 * all of `inertia/` except the dashboards' folders and the upstream `ui/`
 * copies, so a title in a new folder is guarded by default. Comments are
 * removed first. A visually hidden title (`sr-only`, the home page's) is
 * exempt. When a title's class is chosen by an expression, every quoted class
 * list in it that sets a text size must carry `font-display`. The unused
 * upstream helper `components/common/typography.tsx` renders an `h1` through a
 * component the walk cannot follow, so no file may import it.
 */
const root = fileURLToPath(new URL('../../../inertia/', import.meta.url))
const DASHBOARDS = [
  'pages/seller',
  'pages/admin',
  'pages/dev',
  'components/seller',
  'components/admin',
  'components/ui',
].map((folder) => join(root, folder))
const TYPOGRAPHY = join(root, 'components', 'common', 'typography.tsx')

const withoutComments = (source: string) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')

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

const DISPLAY = /(?<![-\w])font-display(?![-\w])/

// Whether every class list of the tag that sets a text size is in the display face.
function inDisplayFace(tag: string): boolean {
  const lists = [...tag.matchAll(/(['"`])([^'"`]*?)\1/g)]
    .map((match) => match[2])
    .filter((list) =>
      /(?<![-\w])text-(?:xs|sm|base|lg|[2-9]?xl|hero|giant|\[[^\]]+\])(?![-\w])/.test(list)
    )
  return lists.length > 0 && lists.every((list) => DISPLAY.test(list))
}

function customerFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!DASHBOARDS.includes(path)) customerFiles(path, files)
    } else if (/\.tsx?$/.test(entry.name) && path !== TYPOGRAPHY) {
      files.push(path)
    }
  }
  return files
}

test('T-UI-056: every visible customer page title is set in the display face', ({ assert }) => {
  const offenders: string[] = []
  let titles = 0
  for (const path of customerFiles(root)) {
    for (const tag of openingTags(withoutComments(readFileSync(path, 'utf8')))) {
      if (/(?<![-\w])sr-only(?![-\w])/.test(tag)) continue
      titles += 1
      if (!inDisplayFace(tag)) offenders.push(path.slice(root.length))
    }
  }
  // The walk found the titles it guards (the product, listing, cart, checkout, account,
  // sign-in and error pages).
  assert.isAtLeast(titles, 18)
  assert.deepEqual(offenders, [], 'set a customer page title in font-display (docs/08 §5.3)')
})

test('T-UI-056: no page renders a title through the unused typography helper', ({ assert }) => {
  const importers = customerFiles(root)
    .concat(DASHBOARDS.flatMap((dir) => customerFiles(dir)))
    // `~/components/common/typography`, or `./typography` from beside it.
    .filter((path) => /from\s+['"][^'"]*\/typography['"]/.test(readFileSync(path, 'utf8')))
    .map((path) => path.slice(root.length))
  assert.deepEqual(importers, [])
})
