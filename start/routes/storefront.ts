import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'
import { ORDER_NUMBER_PATTERN } from '#shared/constants/orders'

const CartController = () => import('#controllers/storefront/cart/cart_controller')
const ChatLinksController = () => import('#controllers/storefront/messaging/chat_links_controller')
const CheckoutCompleteController = () =>
  import('#controllers/storefront/checkout/checkout_complete_controller')
const CheckoutPageController = () =>
  import('#controllers/storefront/checkout/checkout_page_controller')
const HomeController = () => import('#controllers/storefront/catalog/home_controller')
const ListingController = () => import('#controllers/storefront/catalog/listing_controller')
const ProductController = () => import('#controllers/storefront/catalog/product_controller')
const TrackController = () => import('#controllers/storefront/orders/track_controller')
import { NAVIGATION } from '#modules/catalog/navigation'
const LegalDocumentsController = () =>
  import('#controllers/storefront/platform/legal_documents_controller')
const SeoController = () => import('#controllers/storefront/platform/seo_controller')

/*
 * Storefront and public pages (docs/08 §2.2), GET only (ADR-0004 decision
 * 6), server-rendered (config/inertia.ts), open to everyone: no `guest`
 * here (T-UI-025): the storefront home `/` (R1-S part 3d-iii-b-2, which
 * replaced M1's interim page), the draft terms of use and privacy notice,
 * the catalogue pages below; `/legal` comes with M7. An unknown document
 * slug answers the 404 page from the controller.
 */
router.get('/', [HomeController, 'show']).as('home')
router.get('/legal/:documentSlug', [LegalDocumentsController, 'show']).as('legal.document')

/*
 * The listing pages (docs/08 §2.2, §11.1; R1-S part 3d-i): one fixed route
 * per navigation entry (`/men`, `/men/t-shirts`, …; 04 §3.12, no catch-all,
 * AC-FR-SRCH-007-1), the category pages and the search page.
 */
for (const entry of NAVIGATION) {
  router
    .get(entry.path, [ListingController, 'navigation'])
    .as(`listing.${entry.path.slice(1).replaceAll('/', '.')}`)
}
router
  .get('/c/:categorySlug', [ListingController, 'category'])
  .as('listing.category')
  .where('categorySlug', { match: /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/ })
router.get('/search', [ListingController, 'search']).as('listing.search')

/*
 * A store's own pages (docs/08 §2.2; 01 FR-SRCH-003, FR-SHOP-016; store part S3): its home,
 * the permanent link its owner shares, and its catalogue, whether or not the marketplace
 * lists the store. The routes take any one segment; the controller answers the 404 page for
 * a slug that names no open store and redirects a retired one.
 */
router.get('/shops/:shopSlug', [ListingController, 'store']).as('store.show')
router.get('/shops/:shopSlug/products', [ListingController, 'storeProducts']).as('store.products')

/*
 * Shopping inside a store of its own (docs/08 §2.2; 01 AC-FR-SHOP-016-7; store part S3b): the
 * marketplace's own pages, under the store's link. `storeContext` finds the store, redirects a
 * retired slug and answers 404 for a store that is not open; the controllers are the ones below,
 * which read `ctx.store`. The pages of an order outlive the store: once it is not open they are the
 * marketplace's. A store has no sign-in, account or messages of its own.
 */
router
  .group(() => {
    router.get('/p/:segment', [ProductController, 'show']).as('product')
    router.get('/cart', [CartController, 'show']).as('cart')
    router.get('/checkout', [CheckoutPageController, 'show']).as('checkout')
    router.get('/track', [TrackController, 'form']).as('track')
  })
  .prefix('/shops/:shopSlug')
  .as('store')
  .use(middleware.storeContext())
router
  .group(() => {
    router
      .get('/checkout/complete/:orderNumber', [CheckoutCompleteController, 'show'])
      .as('checkout_complete')
      .where('orderNumber', { match: ORDER_NUMBER_PATTERN })
    router
      .get('/track/:orderNumber', [TrackController, 'show'])
      .as('track_order')
      .where('orderNumber', { match: ORDER_NUMBER_PATTERN })
  })
  .prefix('/shops/:shopSlug')
  .as('store')
  .use(middleware.storeContext({ orderPage: true }))

/*
 * The product page (docs/08 §2.2; ADR-0017 decision 1; R1-S part 3d-ii):
 * one path segment, `{slug}-{publicId}`, read by the controller, which
 * redirects any form but the canonical one and answers 404 for a segment
 * holding no public ID.
 */
router.get('/p/:segment', [ProductController, 'show']).as('product.show')

/*
 * The cart page (docs/08 §2.2, §11.3; R1-S part 4c): the caller's cart, a
 * guest's or a signed-in customer's, read from the cart module as `getCart`
 * does. The writes are the cart's JSON operations (06 §13.4), not routes here.
 */
router.get('/cart', [CartController, 'show']).as('cart.show')

/*
 * The checkout page (docs/08 §2.2, §3.1, §11.4; 02 J-05; R1-S part 4g-ii), for a
 * guest or a signed-in customer: open to both (no `auth`, no `guest`), because a
 * guest places a cash-on-delivery order without an account since part 4f-ii. A
 * caller whose cart has nothing to buy is redirected to `/cart` by the
 * controller. The quote and the order are the checkout's JSON operations
 * (`quoteCheckout`, `placeOrder`, 06 §13.4), not routes here.
 */
router.get('/checkout', [CheckoutPageController, 'show']).as('checkout.show')

/*
 * The order-complete page (docs/08 §2.2, §3.1; 02 J-05; R1-S part 4g-i): the
 * page `placeOrder`'s `next_action` names, for the order's account or for the
 * guest whose session lists the number. The number's shape is the alphabet of
 * `newOrderNumber` (Crockford's: no I, L, O or U), so any other segment is the
 * router's 404 page; every other miss is the controller's, the same page, which
 * only adds `Cache-Control: private, no-store`. A malformed number tells nothing
 * about any order, so the header gives nothing away.
 */
router
  .get('/checkout/complete/:orderNumber', [CheckoutCompleteController, 'show'])
  .as('checkout.complete')
  .where('orderNumber', { match: ORDER_NUMBER_PATTERN })

/*
 * Order tracking (docs/08 §2.2; 02 J-07 steps 1 and 2; 01 §4.7; 07 §4.6; R1-S part
 * 5a), for a guest or a signed-in customer: open to both (no `auth`, no `guest`).
 * `/track` is the form a guest finds an order with, from its number and the mobile
 * number given at checkout (`lookupOrder`, 06 §13.4, a JSON operation, not a route
 * here). `/track/{orderNumber}` is the order's tracking page, for the order's
 * account or for the guest whose session lists the number, which the lookup (and
 * `placeOrder`) puts there; it has the order-complete page's matcher, so any other
 * segment is the router's 404 page. Every other miss is the controller's: the 404
 * page for a signed-in user and for a partial reload of the tracking page, the
 * lookup form with the number filled in for anyone else. Both are personal pages:
 * `noindex` and `private, no-store`.
 */
router.get('/track', [TrackController, 'form']).as('track.form')
router
  .get('/track/:orderNumber', [TrackController, 'show'])
  .as('track.order')
  .where('orderNumber', { match: ORDER_NUMBER_PATTERN })

/*
 * The signed tracking link of a guest's order-placed email (01 §4.7; 07 §4.6;
 * R1-S part 5b), open to everyone, as the other `/track` pages. A token that
 * verifies and names a guest order puts the number in the session's looked-up
 * orders and redirects to `/track/{orderNumber}`; one that does not renders the
 * lookup form with a notice; a signed-in caller gets the 404 page. The token's
 * route takes any one segment and `verifyOrderLink` checks its shape
 * (`ORDER_LINK_TOKEN_PATTERN`: the order number, the expiry and the signature),
 * so a link a mail client mangled still gets the form, and every answer here
 * carries the headers below. The answers are
 * `noindex`, `private, no-store` and `Referrer-Policy: no-referrer`, since the
 * URL holds the token.
 */
router
  .get('/track/open/:token', [TrackController, 'open'])
  .as('track.open')
  .where('token', { match: /^[^/]{1,200}$/ })

/*
 * The page of the link in an email about a chat's answer (docs/08 §2.2, §3.1; 07 §3.8 "Chat's
 * emailed links"; chat part C4), open to everyone, signed in or not. It writes nothing and sets no
 * chat cookie, since mail scanners open links too: its button is `openChatLink` (06 §13.8). The
 * route takes any one segment, as the tracking link's does, so a link that a mail program mangled
 * still gets the page, which says that it opens no chat, with the headers of a token page. `/messages`
 * itself is in start/routes/account.ts.
 */
router
  .get('/messages/open/:token', [ChatLinksController, 'open'])
  .as('messages.open')
  .where('token', { match: /^[^/]{1,200}$/ })

/*
 * The page of the stop link in a reply email (docs/08 §2.2, §3.1; 06 §13.8 "Stopping the emails";
 * 07 §3.8; chat part C4), open to everyone, with the same token rules as the link above. It writes
 * nothing and sets no cookie, and it does not look at the chat switch: stopping works while chat
 * is off. Its button is `setChatEmails`.
 */
router
  .get('/messages/emails/:token', [ChatLinksController, 'emails'])
  .as('messages.emails')
  .where('token', { match: /^[^/]{1,200}$/ })

/*
 * The crawler files (ADR-0017 decision 8; R1-S part 3d-iii-a): `robots.txt`
 * and the sitemap the nightly job writes, an index and its numbered files.
 */
router.get('/robots.txt', [SeoController, 'robots']).as('seo.robots')
router.get('/sitemap.xml', [SeoController, 'sitemapIndex']).as('seo.sitemap')
router
  .get('/sitemaps/:file', [SeoController, 'sitemapFile'])
  .as('seo.sitemap_file')
  .where('file', { match: /^urls-[1-9]\d{0,3}\.xml$/ })
