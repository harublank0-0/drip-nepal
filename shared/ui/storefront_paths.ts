/*
 * The addresses of the shopping pages, in the marketplace and in a store of its own
 * (docs/08 §2.2; 01 FR-SHOP-016, proposed; store part S3b). A store's pages are the
 * marketplace's under the store's link: `/cart` is the marketplace's cart and
 * `/shops/{slug}/cart` that store's. Every link to one of them is built here from the
 * store the page is in, so a shopper who came by a store's link stays in it.
 */
export const STORE_ROOT = '/shops'

export type StorefrontPaths = {
  home: string
  cart: string
  checkout: string
  complete: (orderNumber: string) => string
  track: (orderNumber?: string) => string
  // `path` is the product's own, `/p/{slug}-{publicId}` (ADR-0017), as the server sends it.
  product: (path: string) => string
  category: (categorySlug: string) => string
  search: (term: string) => string
}

export function storefrontPaths(storeSlug: string | null): StorefrontPaths {
  const root = storeSlug === null ? '' : `${STORE_ROOT}/${storeSlug}`
  return {
    home: storeSlug === null ? '/' : root,
    cart: `${root}/cart`,
    checkout: `${root}/checkout`,
    complete: (orderNumber) => `${root}/checkout/complete/${orderNumber}`,
    track: (orderNumber) =>
      orderNumber === undefined ? `${root}/track` : `${root}/track/${orderNumber}`,
    product: (path) => `${root}${path}`,
    category: (categorySlug) =>
      storeSlug === null ? `/c/${categorySlug}` : `${root}?category=${categorySlug}`,
    // The store page has its own search; the marketplace's is a page of its own.
    search: (term) => `${storeSlug === null ? '/search' : root}?q=${encodeURIComponent(term)}`,
  }
}

// The sign-in page, which comes back to `path` afterwards (`return_to`, docs/07 TM-14).
export const signInTo = (path: string) => `/login?return_to=${encodeURIComponent(path)}`

/*
 * The page a request path names, whichever store it is in: `/shops/{slug}/checkout` is
 * `/checkout`, and the store's own page stays `/shops/{slug}`. The rules that go by the
 * first segment (encrypted history, `noindex`, no stored tokens) read this, so a store's
 * checkout is as private as the marketplace's.
 */
export function pageOfPath(path: string): string {
  const [, root, slug, ...rest] = path.split('/')
  return `/${root}` === STORE_ROOT && slug && rest.length > 0 && rest[0] !== ''
    ? `/${rest.join('/')}`
    : path
}
