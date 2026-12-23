import { test } from '@japa/runner'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { emptyList } from '#shared/ui/empty_list'

/*
 * T-UI-093 (docs/08 §8.2): a seller's empty list says why. "Add your first product" is for a shop
 * without products, never for one whose products are archived, or whose page 2 has just emptied.
 */
test.group('T-UI-093 why a list is empty', () => {
  test('T-UI-093 {why}')
    .with([
      { laterPage: true, filtered: false, onlyArchived: false, why: 'later_page' as const },
      { laterPage: true, filtered: true, onlyArchived: false, why: 'later_page' as const },
      { laterPage: false, filtered: true, onlyArchived: false, why: 'no_match' as const },
      { laterPage: false, filtered: false, onlyArchived: true, why: 'only_archived' as const },
      { laterPage: false, filtered: false, onlyArchived: false, why: 'first_use' as const },
    ])
    .run(({ assert }, { why, ...list }) => {
      assert.equal(emptyList(list), why)
    })

  test('T-UI-093 the products, stock and orders pages ask it, and keep the filters in reach', ({
    assert,
  }) => {
    const page = (name: string) =>
      readFileSync(
        join(import.meta.dirname, `../../../inertia/pages/seller/${name}.tsx`),
        'utf8'
      ).replace(/\s+/g, ' ')
    for (const [name, prop] of [
      ['products', 'products'],
      ['inventory', 'inventory'],
    ]) {
      const source = page(name)
      assert.include(
        source,
        `emptyList({ laterPage: onLaterPage, filtered, onlyArchived: ${prop}.only_archived })`,
        name
      )
      // The filters hide only from a shop with nothing to filter.
      assert.include(source, "{empty !== 'first_use' && ( <PhoneFilters", name)
      assert.include(source, "qs={{ status: 'archived' }}", name)
    }
    assert.include(page('orders'), 'emptyList({ laterPage: onLaterPage, filtered })')
  })
})
