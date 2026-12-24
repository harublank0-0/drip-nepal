import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'

/*
 * The best sellers of the seller's first page (docs/08 §4.3 `BestSellersList`; 01 AC-FR-SHOP-017-14;
 * vendor workspace part V5).
 *
 * T-UI-109: the whole row opens the stock of that very size; what is left is said in the stock
 * table's own words when it is little or nothing, and a size put away says so instead of a number;
 * without a sale the list says so. What each row holds is T-ORD-119's, on the page itself.
 */
const read = (path: string) =>
  readFileSync(new URL(`../../../inertia/${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')

const LIST = read('components/seller/today/best_sellers.tsx')
const PAGE = read('pages/seller/overview.tsx')

test.group('T-UI-109 the best sellers', () => {
  test('T-UI-109 one link covers the row and opens the stock of that size', ({ assert }) => {
    assert.match(
      LIST,
      /route="seller\.inventory\.history" routeParams=\{\{ shopSlug, variantId: size\.variant_id \}\} className="[^"]*after:absolute after:inset-0/
    )
    assert.lengthOf(LIST.match(/<Link /g) ?? [], 1)
    // The row it covers, and not the page.
    assert.match(LIST, /<li key=\{size\.variant_id\} className="[^"]*\brelative\b/)
  })

  test('T-UI-109 what is left is in words when it is little, nothing or put away', ({ assert }) => {
    const left = LIST.slice(LIST.indexOf('function Left('))
    const order = [
      "if (size.status === 'archived') {",
      "t('seller.stock.archived')",
      'if (isSoldOut(size)) {',
      "t('seller.stock.out_of_stock')",
      "t('seller.today.best_left', { count: size.available })",
      '{isRunningLow(size, threshold) && (',
      "t('seller.stock.running_low')",
    ].map((part) => left.indexOf(part))
    assert.notInclude(order, -1)
    assert.deepEqual(
      order,
      order.toSorted((a, b) => a - b)
    )
    assert.include(LIST, '<Left size={size} threshold={best.low_stock_threshold} />')
  })

  test('T-UI-109 a period without a sale says so, and a role without the figures has no list', ({
    assert,
  }) => {
    assert.match(
      LIST,
      /best\.items\.length === 0 \? \( <p[^>]*>\{t\('seller\.today\.best_none'\)\}/
    )
    assert.include(PAGE, '{best && <BestSellersList shopSlug={shop.slug} best={best} />}')
    // It is of the period, so choosing another one reads it again.
    assert.match(PAGE, /OF_THE_PERIOD = \[[^\]]*'best_sellers'[^\]]*\]/)
  })
})
