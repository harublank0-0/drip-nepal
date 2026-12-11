import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { controlSize } from '#shared/ui/control_size'

/*
 * T-UI-057 (docs/08 §6.4, §7.1; redesign 2, the forms): a field's error is
 * shown in text after an icon, never by colour alone, because every error is
 * drawn by `FormFieldError` and no file renders the bare `FieldError`
 * primitive; a field is 44 px high with 16 px text on a customer page, and 44
 * px on a phone and 36 px with 14 px text from `md` in the dashboards, because
 * the form wrappers take their size from the surface (`useControlSize`) and no
 * page passes a select trigger a height of its own. Comments are removed
 * before the source is read.
 */
const root = fileURLToPath(new URL('../../../inertia/', import.meta.url))
const UI = join(root, 'components', 'ui')
const FORMS = join(root, 'components', 'forms')
const FORM_FIELD_ERROR = join(FORMS, 'form_field_error.tsx')

const withoutComments = (source: string) =>
  source
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/\/\*[\s\S]*?\*\//g, '')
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

test('T-UI-057: the form wrappers take their size from the surface', ({ assert }) => {
  const fields = /<(?:Input|InputGroup|SelectTrigger|Textarea)\b|role="combobox"/
  const unsized = sourceFiles(FORMS)
    .filter((path) => fields.test(read(path)) && !/\buseControlSize\(\)/.test(read(path)))
    .map(relative)
  assert.deepEqual(unsized, [], 'size a form wrapper with useControlSize (docs/08 §6.4)')

  // A page sizes no select trigger itself: the wrapper's size is the surface's.
  const sized = sourceFiles(root)
    .filter((path) => /triggerClassName=[^\n]*\bh-\d/.test(read(path)))
    .map(relative)
  assert.deepEqual(sized, [])

  // The dashboards draw their forms at the compact size, and only they do.
  const compact = sourceFiles(root)
    .filter((path) => /<ControlDensityProvider density="compact"/.test(read(path)))
    .map(relative)
    .sort()
  assert.deepEqual(compact, ['layouts/admin_layout.tsx', 'layouts/seller_layout.tsx'])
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
