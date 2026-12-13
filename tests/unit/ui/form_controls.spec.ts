import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { twMerge } from 'tailwind-merge'
import { controlSize } from '#shared/ui/control_size'

/*
 * T-UI-057 (docs/08 §6.4, §7.1; redesign 2, the forms): a field's error is
 * shown in text after an icon, never by colour alone, because every error is
 * drawn by `FormFieldError` and no file renders the bare `FieldError`
 * primitive; a field is 44 px high with 16 px text on a customer page, and 44
 * px on a phone and 36 px with 14 px text from `md` in the dashboards, because
 * every file that renders a `ui/` field takes its size from the surface
 * (`useControlSize`) and none gives one a height of its own. Comments are
 * removed before the source is read.
 */
const root = fileURLToPath(new URL('../../../inertia/', import.meta.url))
const UI = join(root, 'components', 'ui')
const FORMS = join(root, 'components', 'forms')
const FORM_FIELD_ERROR = join(FORMS, 'form_field_error.tsx')

const withoutComments = (source: string) =>
  source
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    // Only where a comment can start: `'./pages/dev/**'` in a string is not one.
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

function sourceFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (path !== UI) sourceFiles(path, files)
    } else if (/\.tsx?$/.test(entry.name)) {
      files.push(path)
    }
  }
  return files
}

const read = (path: string) => withoutComments(readFileSync(path, 'utf8'))
const relative = (path: string) => path.slice(root.length)

test('T-UI-057: every field error is drawn by FormFieldError, after an icon', ({ assert }) => {
  const bare: string[] = []
  let uses = 0
  for (const path of sourceFiles(root)) {
    if (path === FORM_FIELD_ERROR) continue
    const source = read(path)
    if (/<FieldError\b/.test(source)) bare.push(relative(path))
    uses += source.match(/<FormFieldError\b/g)?.length ?? 0
  }
  assert.deepEqual(bare, [], 'draw a field error with FormFieldError (docs/08 §7.1)')
  // The walk found the wrappers and forms it guards.
  assert.isAtLeast(uses, 14)

  const component = read(FORM_FIELD_ERROR)
  assert.match(component, /<CircleAlertIcon aria-hidden="true"/)
  assert.match(component, /<FieldError id=\{id\}>/)
})

// An opening JSX tag of a `ui/` field, as Prettier writes it: up to `/>`, or to
// a `>` that ends a line.
const FIELD_TAG =
  /<(?:Input|Textarea|SelectTrigger|InputGroup|InputGroupInput)\b[\s\S]*?(?:\/>|[^=]>\n)/g

test('T-UI-057: every ui/ field takes its size from the surface', ({ assert }) => {
  const unsized: string[] = []
  const ownHeight: string[] = []
  const shortInner: string[] = []
  let tags = 0
  for (const path of sourceFiles(root)) {
    const source = read(path)
    const found = source.match(FIELD_TAG) ?? []
    if (found.length === 0 && !source.includes('role="combobox"')) continue
    tags += found.length
    if (!/\buseControlSize\(\)/.test(source)) unsized.push(relative(path))
    for (const tag of found) {
      if (!/\bsize\.(?:box|text|trigger)\b/.test(tag)) unsized.push(relative(path))
      if (/(?<![\w-])h-\d/.test(tag)) ownHeight.push(relative(path))
      // The group is 44 px; its input keeps the 32 px of `ui/input` without this.
      if (tag.startsWith('<InputGroupInput') && !/\bh-full\b/.test(tag))
        shortInner.push(relative(path))
    }
  }
  assert.deepEqual(unsized, [], 'size a field with useControlSize (docs/08 §6.4)')
  assert.deepEqual(ownHeight, [], 'take a field height from useControlSize (docs/08 §6.4)')
  assert.deepEqual(shortInner, [], 'give an InputGroupInput h-full (docs/08 §6.4)')
  // The walk found the fields it guards.
  assert.isAtLeast(tags, 15)

  // The dashboards draw their forms at the compact size, and only they do.
  const compact = sourceFiles(root)
    .filter((path) => /<ControlDensityProvider density="compact"/.test(read(path)))
    .map(relative)
    .sort()
  assert.deepEqual(compact, ['layouts/admin_layout.tsx', 'layouts/seller_layout.tsx'])
})

// The base classes of a `ui/` component: its class string with the input border.
function baseClasses(file: string, component: string) {
  const source = readFileSync(join(UI, file), 'utf8')
  const body = source.slice(source.indexOf(`function ${component}(`))
  const found = body.match(/(["'])((?:(?!\1).)*\bborder-input\b(?:(?!\1).)*)\1/)
  if (!found) throw new Error(`no class string for ${component} in ui/${file}`)
  return found[2]
}

test('T-UI-057: the surface size wins over the ui/ field classes', ({ assert }) => {
  const input = baseClasses('input.tsx', 'Input')
  const trigger = baseClasses('select.tsx', 'SelectTrigger')
  for (const [density, fromMd] of [
    ['comfortable', 'md:text-base'],
    ['compact', 'md:text-sm'],
  ] as const) {
    const size = controlSize(density)
    const field = twMerge(input, size.box, size.text).split(' ')
    assert.includeMembers(field, ['h-11', 'text-base', fromMd])
    assert.notInclude(field, 'h-8')

    const inner = twMerge(input, 'h-full', size.text).split(' ')
    assert.include(inner, 'h-full')
    assert.notInclude(inner, 'h-8')

    const select = twMerge(trigger, size.trigger).split(' ')
    assert.includeMembers(select, ['data-[size=default]:h-11', 'text-base', fromMd])
    assert.notInclude(select, 'data-[size=default]:h-8')
    assert.notInclude(select, 'text-sm')
  }
})

test('T-UI-057: a customer field is 44 px with 16 px text at every width', ({ assert }) => {
  const size = controlSize('comfortable')
  for (const classes of [size.box, size.trigger])
    assert.match(classes, /(^| )(data-\[size=default\]:)?h-11( |$)/)
  for (const classes of [size.text, size.trigger]) {
    assert.match(classes, /(^| )text-base( |$)/)
    // The `ui/` fields drop to 14 px from `md`; a customer field does not.
    assert.match(classes, /(^| )md:text-base( |$)/)
  }
  assert.notMatch(`${size.box} ${size.trigger}`, /\bmd:(data-\[size=default\]:)?h-/)
})

test('T-UI-057: a dashboard field is 44 px on a phone and 36 px with 14 px text from md', ({
  assert,
}) => {
  const size = controlSize('compact')
  assert.match(size.box, /(^| )h-11( |$)/)
  assert.match(size.box, /(^| )md:h-9( |$)/)
  assert.match(size.trigger, /(^| )data-\[size=default\]:h-11( |$)/)
  assert.match(size.trigger, /(^| )md:data-\[size=default\]:h-9( |$)/)
  for (const classes of [size.text, size.trigger]) {
    assert.match(classes, /(^| )text-base( |$)/)
    assert.match(classes, /(^| )md:text-sm( |$)/)
  }
})
