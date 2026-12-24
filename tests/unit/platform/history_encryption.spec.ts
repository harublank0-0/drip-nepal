import { test } from '@japa/runner'
import { encryptsHistory } from '#config/inertia'

/*
 * T-SEC-043, the path rule (docs/07 §3.11): a surface counts as a whole
 * first path segment, the exact path included. The functional test covers
 * the rendered pages.
 */
test.group('T-SEC-043 which paths encrypt their history', () => {
  test('T-SEC-043 {path}: {expected}')
    .with([
      { path: '/account', expected: true },
      { path: '/account/', expected: true },
      { path: '/account/orders/42', expected: true },
      { path: '/sell', expected: true },
      { path: '/invitations/abc', expected: true },
      { path: '/seller/thulo-pasal/products', expected: true },
      { path: '/admin', expected: true },
      { path: '/checkout', expected: true },
      { path: '/track', expected: true },
      { path: '/track/DN-4K7Q2M9', expected: true },
      { path: '/messages', expected: true },
      // The same pages in a store of its own (store part S3b).
      { path: '/shops/thulo-pasal/checkout', expected: true },
      { path: '/shops/thulo-pasal/checkout/complete/DN-4K7Q2M9', expected: true },
      { path: '/shops/thulo-pasal/track/DN-4K7Q2M9', expected: true },
      { path: '/shops/thulo-pasal', expected: false },
      { path: '/shops/checkout', expected: false },
      { path: '/shops/thulo-pasal/cart', expected: false },
      { path: '/shops/thulo-pasal/p/tee-01', expected: false },
      { path: '/tracking', expected: false },
      { path: '/messaging', expected: false },
      { path: '/accounts', expected: false },
      { path: '/selling', expected: false },
      { path: '/sellers', expected: false },
      { path: '/', expected: false },
      { path: '/products/t-shirt', expected: false },
      { path: '/cart', expected: false },
      { path: '/Account', expected: false },
    ])
    .run(({ assert }, { path, expected }) => {
      assert.equal(encryptsHistory(path), expected)
    })
})
