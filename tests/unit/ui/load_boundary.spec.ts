import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

/*
 * T-UI-083 (docs/08 §4.3 `LoadBoundary`, §8.4): a part of a page that loads on
 * demand and does not load costs that part, never the page. `lazy` throws while
 * React draws, and React takes the whole page away when nothing catches it. So
 * every lazy part is drawn inside a `LoadBoundary`, or loaded before it is drawn,
 * with the failure said in words. Comments are removed before a source is read.
 */
const inertia = fileURLToPath(new URL('../../../inertia/', import.meta.url))

const read = (path: string) =>
  readFileSync(inertia + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

const count = (source: string, part: RegExp) => source.match(part)?.length ?? 0

// The lazy parts of each file and how each is kept from taking the page with it.
const BOUNDARY = {
  'components/account/lazy_address_form.tsx': 1,
  'components/checkout/lazy_forms.tsx': 2,
  'components/forms/location_pin.tsx': 1,
}
const LOADED_FIRST = {
  'components/chat/chat_launcher.tsx': 1,
  'components/track/cancel_package.tsx': 1,
  'pages/storefront/messages.tsx': 2,
}

test('T-UI-083: every lazy part is one of these, in a boundary or loaded before it is drawn', ({
  assert,
}) => {
  const found: Record<string, number> = {}
  for (const path of globSync('**/*.{ts,tsx}', { cwd: inertia })) {
    const parts = count(read(path), /\blazy\(/g)
    if (parts > 0) found[path] = parts
  }
  assert.deepEqual(found, { ...BOUNDARY, ...LOADED_FIRST })
})

test('T-UI-083: a boundary is around each Suspense, not inside it', ({ assert }) => {
  for (const [path, parts] of Object.entries(BOUNDARY)) {
    const source = read(path)
    const wrapped = source.match(
      /<LoadBoundary(?:(?!<\/LoadBoundary>)[\s\S])*<Suspense[\s\S]*?<\/Suspense>\s*<\/LoadBoundary>/g
    )
    assert.lengthOf(wrapped ?? [], parts, path)
    assert.equal(count(source, /<Suspense\b/g), parts, path)
  }
})

test('T-UI-083: the boundary shows its message, or what the page gives it, and offers a reload', ({
  assert,
}) => {
  const boundary = read('components/common/load_boundary.tsx')
  assert.include(boundary, 'static getDerivedStateFromError()')
  assert.include(boundary, 'if (fallback !== undefined) return fallback')
  assert.include(boundary, 'role="alert"')
  assert.include(boundary, 'window.location.reload()')
})

test('T-UI-083: the cancel dialog is drawn only once it has loaded, and a failure is said', ({
  assert,
}) => {
  const source = read('components/track/cancel_package.tsx')
  assert.match(source, /loadDialog\(\)\.then\(/)
  assert.match(source, /load === 'loaded' && \(\s*<Suspense/)
  assert.match(source, /load === 'failed' && \(\s*<p role="alert"/)
})
