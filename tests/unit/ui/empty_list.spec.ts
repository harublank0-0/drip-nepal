import { test } from '@japa/runner'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { emptyList } from '#shared/ui/empty_list'

/*
 * T-UI-093 (docs/08 §8.2): a seller's empty list says why. "Add your first product" is for a shop
 * without products, never for one whose products are archived, or whose page 2 has just emptied;
 * and "No messages yet" is for someone without a conversation.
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
    const stock = page('inventory')
    assert.include(
      stock,
      'emptyList({ laterPage: onLaterPage, filtered, onlyArchived: inventory.only_archived })'
    )
    // The filters hide only from a shop with nothing to filter.
    assert.include(stock, "{empty !== 'first_use' && ( <PhoneFilters")
    assert.include(stock, "qs={{ status: 'archived' }}")
    // The products page knows from its tabs' numbers, and opens the archived products' tab.
    const products = page('products')
    assert.include(
      products,
      'emptyList({ laterPage: onLaterPage, filtered: filters.q !== null || filters.status !== null, onlyArchived: onlyArchived(meta.status_counts), })'
    )
    assert.include(products, "{empty !== 'first_use' && ( <div ref={controls}")
    assert.include(products, "onClick={() => openTab('archived')}")
    // A tab narrows the list as a filter does, and a shop without an order has nothing to filter.
    assert.include(
      page('orders'),
      'emptyList({ laterPage: onLaterPage, filtered: filtered || filters.status !== null })'
    )
    assert.include(page('orders'), "{empty !== 'first_use' && ( <div ref={controls}")
  })

  test('T-UI-093 a later page of Messages that has emptied never says "No messages yet"', ({
    assert,
  }) => {
    const page = (name: string) =>
      readFileSync(
        join(import.meta.dirname, `../../../inertia/pages/${name}/messages.tsx`),
        'utf8'
      ).replace(/\s+/g, ' ')
    assert.include(page('account'), 'emptyList({ laterPage: onLaterPage, filtered: false })')
    // A guest who closed their chats here has none on any page.
    assert.include(
      page('storefront'),
      'emptyList({ laterPage: onLaterPage && !forgot, filtered: false })'
    )
    for (const name of ['account', 'storefront']) {
      const source = page(name)
      const later = source.indexOf("=== 'later_page' ? (")
      assert.isAbove(later, 0, name)
      assert.isAbove(source.indexOf("t('chat.list.empty_heading')"), later, name)
    }
  })
})
