import { defineConfig } from '@adonisjs/inertia'
import { pageOfPath } from '#shared/ui/storefront_paths'

export const SSR_SURFACES = ['storefront/', 'auth/', 'payments/', 'errors/'] as const

/*
 * The signed-in surfaces whose pages render with Inertia's `encryptHistory`
 * (docs/07 §3.11, RF-34), so the back button on a shared phone cannot show
 * the previous user's pages once their history key is cleared: Account
 * (`/account`, `/sell`, `/invitations`, docs/03 §6.1), Seller, Admin and
 * Checkout, the customer's chats (`/messages`, chat part C2: the text of their
 * conversations is in the page's props), and the order-tracking pages
 * (`/track`, R1-S part 5a), which show a guest's order to whoever holds the
 * browser. The checkout and tracking pages of a store of its own (`/shops/{shopSlug}/checkout`,
 * store part S3b) count as the marketplace's (`pageOfPath`). Other storefront pages are not encrypted. History encryption needs
 * a secure context: HTTPS, or a loopback origin such as http://localhost.
 */
export const ENCRYPTED_HISTORY_SURFACES = [
  '/account',
  '/sell',
  '/invitations',
  '/seller',
  '/admin',
  '/checkout',
  '/messages',
  '/track',
] as const

/** Whether a request path belongs to a surface: a whole first segment, so `/accounts` does not. */
export function encryptsHistory(path: string) {
  const page = pageOfPath(path)
  return ENCRYPTED_HISTORY_SURFACES.some(
    (surface) => page === surface || page.startsWith(`${surface}/`)
  )
}

/*
 * The pages that show the signed-in account's email: the dashboards' "Signed in as …", and the
 * two auth pages that name it. Only they carry it in the shared `user` prop (docs/09 §4.2); a
 * storefront page is not `no-store`, so it holds no personal data (docs/07 §3.11).
 */
export const ACCOUNT_EMAIL_SURFACES = ['/seller', '/admin', '/mfa', '/verify-email'] as const

/** Whether a request path's page may show the account's email: a whole first segment, as `encryptsHistory`. */
export const showsAccountEmail = (path: string) =>
  ACCOUNT_EMAIL_SURFACES.some((surface) => path === surface || path.startsWith(`${surface}/`))

/*
 * The surfaces whose layouts do not show the storefront header (docs/08
 * §2.7), so the shared `cart_count` is not read for their pages (R1-S part
 * 4c): the dashboards. The prop is 0 there. The public, auth and account
 * pages read it, because the storefront header is theirs to adopt.
 */
export const NO_CART_COUNT_SURFACES = ['/seller', '/admin'] as const

/** Whether a request path's page may show the cart count: a whole first segment, as `encryptsHistory`. */
export const readsCartCount = (path: string) =>
  !NO_CART_COUNT_SURFACES.some((surface) => path === surface || path.startsWith(`${surface}/`))

/*
 * Which of the three chat counts of the shared `chat` prop a request's page may show (docs/09
 * §13.12 rule 12): the storefront and account pages show the customer's (`unread`,
 * `has_conversations`), the seller pages the shop's (`shop_unread`), and the admin pages none.
 * A whole first segment, as `encryptsHistory`, so `/sellers` is a storefront page.
 */
export type ChatSurface = 'storefront' | 'seller' | 'admin'

export function chatSurface(path: string): ChatSurface {
  if (path === '/seller' || path.startsWith('/seller/')) return 'seller'
  if (path === '/admin' || path.startsWith('/admin/')) return 'admin'
  return 'storefront'
}

const inertiaConfig = defineConfig({
  /**
   * Server-side rendering options.
   */
  ssr: {
    /**
     * Toggle SSR mode for Inertia pages.
     */
    enabled: true,

    /**
     * Entry file used by the SSR server build.
     */
    entrypoint: 'inertia/ssr.tsx',
    /*
     * Server-rendered surfaces (docs/03 §6.1, ADR-0003): the storefront,
     * the sign-in pages, payment returns and the error pages, which every
     * surface can show. Seller, admin, account and development pages render
     * in the browser. inertia/ssr.tsx bundles the same folders
     * (docs/09 §13.8 rule 4).
     */
    pages: (_ctx, page) => SSR_SURFACES.some((surface) => page.startsWith(surface)),
  },
})

export default inertiaConfig
