import { test } from '@japa/runner'
import { readFileSync } from 'node:fs'

/*
 * T-UI-091: what a customer is promised about the price and the delivery is on the page.
 * - Every price on the product, cart and checkout pages is labelled tax-inclusive (01 REG-21).
 * - The account's order page shows the delivery fee, the estimate and the shop's deadline of the
 *   checkout (01 AC-FR-ORD-001-2, REG-08; 02 AC-J05-19), as the tracking page does. When
 *   the deadline shows is `customerOrderJson`'s rule (T-ORD-015).
 */
const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8')
const source = (path: string) => read(`inertia/${path}`)

test.group('T-UI-091 the promise on the page', () => {
  test('T-UI-091 {page} says that its prices include tax')
    .with([
      { page: 'pages/storefront/product.tsx', key: 'storefront.product.tax_included' },
      { page: 'components/cart/cart_screen.tsx', key: 'cart.tax_included' },
      { page: 'components/checkout/order_summary.tsx', key: 'checkout.page.tax_included' },
      { page: 'components/checkout/review_step.tsx', key: 'checkout.page.tax_included' },
    ])
    .run(({ assert }, { page, key }) => {
      const [catalog, ...rest] = key.split('.')
      const messages = JSON.parse(read(`resources/lang/en/${catalog}.json`))
      assert.match(messages[rest.join('.')], /includes? all taxes/)
      assert.include(source(page), `t('${key}')`)
    })

  test('T-UI-091 the account’s order page shows the fee, the deadline and the estimate', ({
    assert,
  }) => {
    const page = source('components/account/customer_order_view.tsx')
    assert.include(page, 'formatNPR(shopOrder.shipping_fee.amount_minor)')
    assert.include(page, 'formatDateTime(shopOrder.confirm_by)')
    assert.include(page, 'estimateLabel(shopOrder.est_min_days, shopOrder.est_max_days)')
    assert.match(page, /const arriving =\s*!cancelled && stillArriving\(/)
  })
})
