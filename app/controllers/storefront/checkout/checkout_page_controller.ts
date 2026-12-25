import { locationServices } from '#config/logistics'
import type { HttpContext } from '@adonisjs/core/http'
import { appUrl, mediaPublicUrl } from '#config/storefront'
import { readCartOwner } from '#controllers/support/cart_cookie'
import { hasBuyableLine } from '#controllers/support/checkout_page'
import { guestOrderNumbers } from '#controllers/support/guest_orders'
import { pathsOf } from '#controllers/support/store_pages'
import { DomainError } from '#exceptions/domain_error'
import { cartView, emptyCartView } from '#modules/cart/queries'
import { ownAccount, ownAddresses } from '#modules/identity/queries'
import { activeProvinces, placeNames } from '#modules/logistics/queries'
import { recentPlacedOrder } from '#modules/orders/queries'
import { LEGAL_DOCUMENTS, LEGAL_DOCUMENT_SLUGS } from '#modules/platform/legal_documents'
import { shopReturnPolicies } from '#modules/shops/queries'
import { cartPageJson } from '#transformers/cart/cart_transformer'
import { checkoutAccountJson } from '#transformers/checkout/checkout_account_transformer'
import { recentOrderJson } from '#transformers/checkout/recent_order_transformer'
import { addressJson } from '#transformers/identity/address_transformer'
import { legalDocumentLinkJson } from '#transformers/legal_document_transformer'
import { placeJson } from '#transformers/logistics/location_transformer'

/*
 * The checkout page `/checkout` (docs/08 §2.2, §3.1, §11.3, §11.4; 02 J-05, AC-J05-12,
 * AC-J05-14, AC-J05-18; 01 AC-FR-CHK-001-1 to -5; R1-S parts 4g-ii and 4g-iii-a),
 * server-rendered in the storefront layout, open to guests and signed-in
 * customers alike: no `guest` and no `auth` (T-UI-025). Since part 4f-ii a
 * guest checks out without an account, so the page no longer sends them to
 * `/login`; it offers the sign-in as a link (AC-FR-CHK-001-1 as built).
 * `/checkout` is an encrypted-history surface (`config/inertia.ts`).
 * `/shops/{shopSlug}/checkout` is the same page for the caller's cart in that store
 * (`ctx.store`, store part S3b): it orders that cart, goes to that store's cart when there
 * is nothing to buy, and speaks only of an order placed in that store.
 *
 * - `cart`: what the cart page has (`cartView`, the same lines, notices and
 *   totals), read for the caller as the cart page reads it (`readCartOwner`),
 *   without the sign-in's merge notices, which only the cart page shows and
 *   consumes. A caller without a cart, with an empty one, or with none of whose
 *   lines can be bought (`hasBuyableLine`) is redirected to `/cart` (02 J-05
 *   "Empty" row), where each line says why; no account, address or catalog is
 *   read for them. The exception is a caller whose cart has no line at all and
 *   who placed an order in the last 72 hours (`placed_order` below): that order
 *   converted the cart, so the page renders, with the empty cart, and says that
 *   the order was placed (02 J-05 Recovery row, AC-J05-12). A cart that has
 *   lines, none of them buyable, still goes to `/cart`, where each line says why.
 *   These redirects are for a full visit. An Inertia partial reload of this page
 *   (`X-Inertia-Partial-Data` with `X-Inertia-Partial-Component` naming it, which
 *   is what the order check sends for `placed_order` and `cart`, 08 §11.4) is never
 *   sent away: it answers the props it asks for, with `placed_order` null when
 *   there is none, so the browser learns that no order was found instead of being
 *   taken to `/cart` in the middle of its check.
 *   The page reads only: it makes no cart and sets no cookie.
 * - `placed_order`: the caller's newest order of the last 72 hours, the time a
 *   `placeOrder` key is kept (`recentPlacedOrder`): `number`, `placed_at` and
 *   `grand_total` and nothing else, or null. A signed-in customer's is found by
 *   their account, a guest's among the numbers their session lists
 *   (`guestOrderNumbers`) and among the orders with no account, so another
 *   customer's order never appears. A guest cannot call `listMyOrders` (R1-S part
 *   5c), so this, for either caller, is what
 *   the page checks when an answer to "Place order" was lost: the browser reads
 *   it again, with `cart`, by a partial reload and compares it with what it sent,
 *   and only an empty cart can mean that an order converted it (08 §11.4). It is
 *   on every render, whatever the cart: a customer who still has items gets their
 *   last order too, and the page decides what to show.
 * - `account`: null for a guest; for a signed-in customer `email_verified`,
 *   `has_phone`, the name and the phone's last four digits, and nothing else of
 *   the account (`checkoutAccountJson`).
 * - `addresses`: a signed-in customer's address book exactly as `/account/addresses`
 *   has it (the phone's last four digits only, 07 §5.5, T-SEC-036); a guest has
 *   none. `provinces` is the first step of the location cascade, as the same
 *   page has it, and the guest's form and the add-address form read the rest
 *   when the customer chooses (`listDistricts`, `listLocalLevels`).
 * - `return_policies`: the return policy text of each shop in the cart, by shop
 *   slug, as the product page shows it with the shop (`shopReturnPolicies`); the
 *   review step shows it in a collapsed "Returns" in each shop group (02 J-05
 *   step 4), so the customer can read it before placing the order. The product
 *   page shows no platform text with it.
 * - `legal_documents`: the terms of use and privacy notice links in the
 *   versions the order's audit row records (07 §5.3), read from the registry as
 *   the sign-up page reads it. A guest accepts the privacy notice here.
 * - No quote: the page asks `quoteCheckout` after it renders, so it never waits
 *   on the courier's rate.
 * - `seo`: the page is `noindex` (the header of `security_headers_middleware`
 *   and the tag), so its canonical link is only a courtesy.
 * - The page is personal: `private, no-store`, so no shared cache keeps one
 *   customer's address book for the next. The redirect carries it too.
 */
const COMPONENT = 'storefront/checkout'

// Whether the request is an Inertia partial reload of this very page (`router.reload({ only })`).
function isPartialReload(ctx: HttpContext) {
  const { request } = ctx
  return (
    Boolean(request.header('x-inertia-partial-data')) &&
    request.header('x-inertia-partial-component') === COMPONENT
  )
}

export default class CheckoutPageController {
  async show(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    const owner = readCartOwner(ctx)
    const view = owner ? await cartView(owner) : emptyCartView()
    const user = ctx.auth.user
    const recent = await recentPlacedOrder(
      user
        ? { kind: 'user', userId: String(user.id) }
        : { kind: 'guest', numbers: guestOrderNumbers(ctx) },
      { shopId: ctx.store?.id ?? null }
    )
    // A full visit with nothing to check out goes to the cart, unless the empty cart is an order that
    // was just placed. A partial reload of this page is never sent away: it asks for props.
    if (!isPartialReload(ctx) && !hasBuyableLine(view) && !(view.itemCount === 0 && recent)) {
      return ctx.response.redirect().toPath(pathsOf(ctx).cart)
    }

    let account: ReturnType<typeof checkoutAccountJson> | null = null
    let addresses: ReturnType<typeof addressJson>[] = []
    if (user) {
      const own = await ownAccount(String(user.id))
      // `silent_auth` has just loaded the row; a delete in between is a session without an account.
      if (!own) throw new DomainError('UNAUTHENTICATED')
      account = checkoutAccountJson(own)
      const rows = await ownAddresses(own.id)
      const names = await placeNames(rows.map((row) => row.local_level_code))
      addresses = rows.map((row) => addressJson(row, names.get(row.local_level_code)))
    }
    const provinces = await activeProvinces()
    const policies = await shopReturnPolicies(view.shops.map((shop) => shop.slug))
    return ctx.inertia.render(COMPONENT, {
      cart: cartPageJson(view, mediaPublicUrl),
      placed_order: recent ? recentOrderJson(recent) : null,
      account,
      addresses,
      provinces: provinces.map(placeJson),
      location_services: locationServices(),
      return_policies: Object.fromEntries(policies),
      legal_documents: LEGAL_DOCUMENT_SLUGS.map((slug) =>
        legalDocumentLinkJson(slug, LEGAL_DOCUMENTS[slug])
      ),
      seo: { canonical: `${appUrl}${pathsOf(ctx).checkout}` },
    })
  }
}
