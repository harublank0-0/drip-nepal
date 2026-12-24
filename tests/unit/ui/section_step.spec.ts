import { test } from '@japa/runner'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hasUnreadableText, sameAsSaved, variantsBody } from '#shared/ui/product_variants'
import type { SellerProduct } from '#shared/ui/product_details'
import type { VariantRow } from '#shared/ui/product_variants'
import { sectionStep, versionToSend } from '#shared/ui/section_step'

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

test.group('T-UI-092 the version a save sends', () => {
  const at = (version: number, part: string) => ({ version, part })
  const differs = (a: { part: string }, b: { part: string }) => a.part !== b.part

  test('T-UI-092 without a 412, the version of the product the values came from', ({ assert }) => {
    const from = at(4, 'old')
    assert.equal(versionToSend({ from, conflict: null, newest: at(6, 'new'), differs }), 4)
  })

  test('T-UI-092 "Keep my changes" sends the version the 412 showed', ({ assert }) => {
    const from = at(4, 'old')
    const conflict = at(5, 'theirs')
    assert.equal(versionToSend({ from, conflict, newest: from, differs }), 5)
    // Another part was changed elsewhere, and so was this one once more: the next 412 shows it.
    assert.equal(versionToSend({ from, conflict, newest: at(7, 'theirs again'), differs }), 5)
  })

  test('T-UI-092 saving another part here meanwhile raises no second question', ({ assert }) => {
    const from = at(4, 'old')
    assert.equal(
      versionToSend({ from, conflict: at(5, 'theirs'), newest: at(6, 'theirs'), differs }),
      6
    )
    // Also when the 412 was about another part, and the form moved on by itself.
    assert.equal(
      versionToSend({ from: at(6, 'old'), conflict: at(5, 'old'), newest: at(6, 'old'), differs }),
      6
    )
  })
})

test.group('T-UI-092 text the variants form cannot read', () => {
  const row = (typed: Partial<VariantRow> = {}) =>
    ({
      id: 'v1',
      codes: {},
      sku: 'TEE',
      price: '0',
      compareAt: '',
      weight: '',
      ...typed,
    }) as VariantRow
  // A draft's first variant: no price yet, no earlier price, no weight.
  const saved = {
    option_axes: [],
    variants: [
      {
        id: 'v1',
        status: 'active',
        sku: 'TEE',
        option_value_codes: {},
        price: { amount_minor: 0 },
        compare_at_price: null,
        weight_grams: null,
      },
    ],
  } as unknown as SellerProduct
  const unchanged = (rows: VariantRow[]) =>
    JSON.stringify(variantsBody({ axes: [], values: {}, rows })) ===
    JSON.stringify(variantsBody({ axes: [], values: {}, rows: [row()] }))

  test('T-UI-092 {typed} is a change, though the body to send does not show it')
    .with(
      [{ price: '1299/-' }, { compareAt: '1999/-' }, { weight: '300g' }].map((typed) => ({
        typed,
      }))
    )
    .run(({ assert }, { typed }) => {
      assert.isTrue(unchanged([row(typed)]), 'the body looks like the saved set')
      assert.isTrue(hasUnreadableText([row(typed)]))
    })

  test('T-UI-092 what can be read, or is empty, is left to the comparison', ({ assert }) => {
    const rows = [
      row(),
      row({ price: '' }),
      row({ price: '1299.00', compareAt: '1,999', weight: '300' }),
      // Below the price: readable, refused by its own check.
      row({ price: '1299', compareAt: '999' }),
    ]
    assert.isFalse(hasUnreadableText(rows))
    assert.isTrue(sameAsSaved(variantsBody({ axes: [], values: {}, rows: [row()] }), saved))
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
      version:
        'versionToSend({ from: base, conflict, newest: newest ?? base, differs: (a, b) => changedFields(a, b).length > 0, })',
      differs: 'differs: () => changedFields(base, newest).length > 0',
      restart: 'if (restart) form.reset(restart)',
      restartFrom: "if (step === 'restart' && newest) setRestart(detailsFrom(newest))",
      conflict: 'changedFields(base, conflict)',
    },
    product_variants_form: {
      version:
        'versionToSend({ from: base, conflict, newest, differs: (a, b) => variantConflictFields(a, b).length > 0, })',
      differs: 'differs: () => variantConflictFields(base, newest).length > 0',
      restart: 'if (restart) form.reset(restart)',
      restartFrom: "if (step === 'restart') setRestart(variantValuesFrom(newest, attributes))",
      conflict: 'variantConflictFields(base, conflict)',
      // Text that cannot be read is a change too, so it is never cleared: T-UI-043 tests the function.
      edited:
        'const dirty = editedSinceOpened({ axes, values: chosenValues, rows }, base, attributes)',
    },
    product_photos_form: {
      version:
        'versionToSend({ from: itemsFrom, conflict, newest: base, differs: (a, b) => !sameGallery(galleryFrom(a), b), })',
      differs: 'differs: () => !sameGallery(galleryFrom(itemsFrom), base)',
      restart: "if (step === 'restart') setItems(galleryFrom(base))",
      conflict: 'sameGallery(galleryFrom(itemsFrom), conflict)',
    },
  }

  test('T-UI-092 each sends the version its own rule gives, and compares its own part', ({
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
    }
    const photos = form('product_photos_form')
    assert.include(photos, 'setLatest(next) setItemsFrom(next)')
    assert.include(photos, "if (step !== 'stay') setItemsFrom(base)")
  })
})
