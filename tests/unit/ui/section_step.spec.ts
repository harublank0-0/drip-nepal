import { test } from '@japa/runner'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sectionStep } from '#shared/ui/section_step'

/*
 * T-UI-092 (docs/08 §7.1 "Concurrent edits"): the product editor's details, variants and photos are
 * saved one by one on one product version. A form whose own part was changed elsewhere keeps the
 * version its values came from, so its save answers 412 and asks; it never sends old values with
 * the newest version, which the server would take.
 */
const never = () => {
  throw new Error('the parts are compared only when they matter')
}

test.group('T-UI-092 a form and a newer product', () => {
  const from = { version: 4 }

  test('T-UI-092 a product as new as the values, or older, changes nothing', ({ assert }) => {
    for (const version of [3, 4]) {
      const newest = { version }
      assert.equal(sectionStep({ from, newest, edited: false, differs: never }), 'stay')
      assert.equal(sectionStep({ from, newest, edited: true, differs: never }), 'stay')
    }
  })

  test('T-UI-092 a form nobody changed starts again from the newer product', ({ assert }) => {
    const newest = { version: 5 }
    assert.equal(sectionStep({ from, newest, edited: false, differs: never }), 'restart')
  })

  test('T-UI-092 a changed form moves to the new version only when its own part is the same', ({
    assert,
  }) => {
    const newest = { version: 6 }
    assert.equal(sectionStep({ from, newest, edited: true, differs: () => false }), 'advance')
    assert.equal(sectionStep({ from, newest, edited: true, differs: () => true }), 'stay')
  })
})

// Whitespace collapsed, so a pattern reads the same however Prettier wraps it.
const form = (name: string) =>
  readFileSync(join(import.meta.dirname, `../../../inertia/components/seller/${name}.tsx`), 'utf8')
    .replace(/\s+/g, ' ')
    .trim()

test.group('T-UI-092 the product editor forms', () => {
  const forms = {
    product_details_form: {
      version: 'conflict?.version ?? base.version',
      differs: 'differs: () => changedFields(base, newest).length > 0',
      restart: 'if (restart) form.reset(detailsFrom(restart))',
      conflict: 'changedFields(base, conflict)',
    },
    product_variants_form: {
      version: 'conflict?.version ?? base.version',
      differs: 'differs: () => variantConflictFields(base, newest).length > 0',
      restart: 'if (restart) form.reset(variantValuesFrom(restart, attributes))',
      conflict: 'variantConflictFields(base, conflict)',
    },
    product_photos_form: {
      version: 'conflict?.version ?? itemsFrom.version',
      differs: 'differs: () => !sameGallery(galleryFrom(itemsFrom), base)',
      restart: "if (step === 'restart') setItems(galleryFrom(base))",
      conflict: 'sameGallery(galleryFrom(itemsFrom), conflict)',
    },
  }

  test('T-UI-092 each sends the version its values came from, and compares its own part', ({
    assert,
  }) => {
    for (const [name, parts] of Object.entries(forms)) {
      const source = form(name)
      for (const part of Object.values(parts)) assert.include(source, part, name)
      // One version is sent, and it is that one.
      assert.lengthOf(source.match(/const version = /g) ?? [], 1, name)
      assert.include(source, `const version = ${parts.version} `, name)
    }
  })

  test('T-UI-092 `base` is the product the values came from, set where they are set', ({
    assert,
  }) => {
    for (const name of ['product_details_form', 'product_variants_form']) {
      const source = form(name)
      assert.include(source, 'const [base, setBase] = useState(product)', name)
      assert.include(source, 'setLatest(next) setBase(next)', name)
      assert.lengthOf(source.match(/setBase\(/g) ?? [], 2, name)
      assert.include(source, "if (step !== 'stay') setBase(newest)", name)
      assert.include(source, "if (step === 'restart') setRestart(newest)", name)
    }
    const photos = form('product_photos_form')
    assert.include(photos, 'setLatest(next) setItemsFrom(next)')
    assert.include(photos, "if (step !== 'stay') setItemsFrom(base)")
  })
})
