import { test } from '@japa/runner'
import { readFileSync } from 'node:fs'
import { createTranslator, type Catalog } from '#shared/i18n/translator'

/*
 * T-UI-091: what a customer is promised about the price and the delivery is on the page.
 * - Every price on the product, cart and checkout pages is labelled tax-inclusive (01 REG-21).
 * - The account's order page shows the delivery fee, the estimate and the shop's deadline of the
 *   checkout (01 AC-FR-ORD-001-2, REG-08; 02 AC-J05-19), as the tracking page does. When
 *   the deadline shows is `customerOrderJson`'s rule (T-ORD-015).
 * - The product page, the checkout, the order's email and the seller's order page word the same
 *   estimate the same way, and the seller's pages say when it runs out.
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

  test('T-UI-091 the estimate is worded the same on the product page, at checkout and in the email', ({
    assert,
  }) => {
    const catalog = (file: string) => JSON.parse(read(`resources/lang/en/${file}.json`)) as Catalog
    const t = createTranslator({
      storefront: catalog('storefront'),
      checkout: catalog('checkout'),
      emails: catalog('emails'),
      seller: catalog('seller'),
    })
    const said = (key: string, values: Record<string, number>) => [
      t(`storefront.product.delivery_days${key}`, values),
      t(`checkout.complete.estimate${key}`, values).replace('Estimated delivery: ', ''),
      t(`emails.order.placed.customer.estimate${key}`, values).replace('Estimated delivery: ', ''),
      t(`seller.order.estimate${key}`, { ...values, time: 'NOON' })
        .replace('Delivery estimate given to the customer: ', '')
        .replace('. Due by NOON', ''),
    ]
    const same = (words: string) => [words, words, words, words]
    assert.deepEqual(said('', { min: 2, max: 4 }), same('2 to 4 days'))
    assert.deepEqual(said('_exact', { days: 1 }), same('1 day'))
    // 0 days means the same day (01 AC-FR-SHOP-004-1).
    assert.deepEqual(said('_exact', { days: 0 }), same('the same day'))
    assert.deepEqual(said('_within', { days: 1 }), same('within 1 day'))

    const order = source('components/seller/shop_order_view.tsx')
    assert.match(order, /order\.deliver_by !== null && \(/)
    assert.include(order, 'const time = formatDateTime(by)')
    assert.match(order, /min === 0\s*\? t\('seller\.order\.estimate_within'/)
    const parcel = source('components/seller/shop_parcels_table.tsx')
    assert.include(parcel, 'formatDateTime(parcel.deliver_by)')
    assert.include(parcel, '{parcel.late && <LateChip />}')

    for (const file of [
      'inertia/components/catalog/service_summary.tsx',
      'inertia/lib/checkout_text.ts',
      'resources/views/emails/order/placed/customer.html.edge',
      'resources/views/emails/order/placed/customer.text.edge',
    ]) {
      assert.match(read(file), /(?:min_days|minDays|MinDays) === 0/, file)
    }
  })
})
