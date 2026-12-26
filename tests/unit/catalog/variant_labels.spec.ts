import { test } from '@japa/runner'
import { labelVariants } from '#modules/catalog/domain/variant_labels'

/*
 * T-PERF-004: naming variants takes one pass over their options. The sales report of a year names
 * every size a shop sold; with one pass for each variant, a shop with 4,000 products kept the web process busy
 * for 13 seconds, and every other visitor waited (docs/audit/FINDINGS.md, PA-16).
 */
const option = (id: string, name: string, label: string) => ({ variant_id: id, name, label })

test.group('T-PERF-004 labelVariants', () => {
  test('T-PERF-004 names each variant by its own options, in their order', ({ assert }) => {
    const labels = labelVariants(
      [
        { id: 'a', is_default: false },
        { id: 'b', is_default: true },
        { id: 'c', is_default: false },
        { id: 'd', is_default: false },
      ],
      [
        option('c', 'Size', 'M'),
        option('a', 'Size', 'S'),
        option('a', 'Colour', 'Black'),
        option('c', 'Colour', 'White'),
      ]
    )
    assert.deepEqual(
      [...labels],
      [
        ['a', 'Size: S / Colour: Black'],
        ['b', 'Default'],
        ['c', 'Size: M / Colour: White'],
        ['d', ''],
      ]
    )
  })

  // One pass takes some 20 ms; one pass for each variant took 200 times that and more.
  test('T-PERF-004 20,000 variants with two options each are named within a second', ({
    assert,
  }) => {
    const ids = Array.from({ length: 20_000 }, (_, n) => `variant-${n}`)
    const options = ids.flatMap((id) => [option(id, 'Size', 'M'), option(id, 'Colour', 'Black')])
    const started = performance.now()
    const labels = labelVariants(
      ids.map((id) => ({ id, is_default: false })),
      options
    )
    const took = performance.now() - started
    assert.equal(labels.get('variant-19999'), 'Size: M / Colour: Black')
    assert.isBelow(took, 1000)
  }).timeout(60_000)
})
