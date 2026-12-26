import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import { pageOfPath, signInTo, storefrontPaths, withVariant } from '#shared/ui/storefront_paths'

/*
 * T-UI-100: the addresses of the shopping pages, in the marketplace and in a store of its own
 * (docs/08 §2.2; 01 AC-FR-SHOP-016-7; store part S3b). Every link to one is built by
 * `storefrontPaths`, and `pageOfPath` is the page behind a store's address, by which the headers
 * and the encrypted history go.
 */
test.group('T-UI-100 the addresses of the shopping pages', () => {
  test("T-UI-100 the marketplace's addresses", ({ assert }) => {
    const paths = storefrontPaths(null)
    assert.deepEqual(
      [paths.home, paths.cart, paths.checkout, paths.track(), paths.track('DN-4K7Q2M9')],
      ['/', '/cart', '/checkout', '/track', '/track/DN-4K7Q2M9']
    )
    assert.equal(paths.complete('DN-4K7Q2M9'), '/checkout/complete/DN-4K7Q2M9')
    assert.equal(paths.product('/p/tee-01'), '/p/tee-01')
    assert.equal(paths.category('jeans'), '/c/jeans')
    assert.equal(paths.products, '/search')
    assert.equal(paths.search('a&b c'), '/search?q=a%26b%20c')
  })

  test("T-UI-100 a store's addresses, all under its link", ({ assert }) => {
    const paths = storefrontPaths('thulo-pasal')
    assert.deepEqual(
      [paths.home, paths.cart, paths.checkout, paths.track(), paths.track('DN-4K7Q2M9')],
      ['', '/cart', '/checkout', '/track', '/track/DN-4K7Q2M9'].map(
        (page) => `/shops/thulo-pasal${page}`
      )
    )
    assert.equal(paths.complete('DN-4K7Q2M9'), '/shops/thulo-pasal/checkout/complete/DN-4K7Q2M9')
    assert.equal(paths.product('/p/tee-01'), '/shops/thulo-pasal/p/tee-01')
    assert.equal(paths.products, '/shops/thulo-pasal/products')
    assert.equal(paths.category('jeans'), '/shops/thulo-pasal/products?category=jeans')
    assert.equal(paths.search('a&b c'), '/shops/thulo-pasal/products?q=a%26b%20c')
  })

  test('T-UI-100 the page behind an address: {path}')
    .with([
      { path: '/shops/thulo-pasal/checkout', page: '/checkout' },
      { path: '/shops/thulo-pasal/track/DN-4K7Q2M9', page: '/track/DN-4K7Q2M9' },
      { path: '/shops/thulo-pasal', page: '/shops/thulo-pasal' },
      { path: '/shops/thulo-pasal/', page: '/shops/thulo-pasal/' },
      { path: '/shops', page: '/shops' },
      // The router takes an empty slug too: its order pages must lead on, never back to themselves.
      { path: '/shops//track/DN-4K7Q2M9', page: '/track/DN-4K7Q2M9' },
      { path: '/shops//', page: '/shops//' },
      { path: '/shopsy/thulo-pasal/checkout', page: '/shopsy/thulo-pasal/checkout' },
      { path: '/checkout', page: '/checkout' },
      { path: '/', page: '/' },
    ])
    .run(({ assert }, { path, page }) => {
      assert.equal(pageOfPath(path), page)
    })

  test('T-UI-100 a chosen variant stays on the page it was chosen on: {from}')
    .with([
      { from: '/shops/thulo-pasal/p/tee-01', to: '/shops/thulo-pasal/p/tee-01' },
      { from: '/shops/thulo-pasal/p/tee-01?variant=old&utm=x', to: '/shops/thulo-pasal/p/tee-01' },
      { from: '/p/tee-01?variant=old#details', to: '/p/tee-01' },
    ])
    .run(({ assert }, { from, to }) => {
      assert.equal(withVariant(from, 'v1'), `${to}?variant=v1`)
      assert.equal(withVariant(from, null), to)
    })

  test('T-UI-100 the product page builds that address from its own, not from the canonical one', async ({
    assert,
  }) => {
    const page = await readFile(
      new URL('../../../inertia/pages/storefront/product.tsx', import.meta.url),
      'utf8'
    )
    assert.include(page, 'withVariant(url, variant?.id ?? null)')
    assert.notMatch(page, /new URL\(seo\.canonical\)/)
  })

  test('T-UI-100 the sign-in page comes back to the store', ({ assert }) => {
    assert.equal(
      signInTo(storefrontPaths('thulo-pasal').checkout),
      '/login?return_to=%2Fshops%2Fthulo-pasal%2Fcheckout'
    )
  })
})
