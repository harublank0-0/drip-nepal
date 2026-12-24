import string from '@adonisjs/core/helpers/string'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { browserHeaders, csp } from '#config/shield'
import { REPORT_GROUP, serializePolicy } from '#modules/platform/content_security_policy'
import { pageOfPath } from '#shared/ui/storefront_paths'

/*
 * The browser headers of docs/07 §7.3, set in the server middleware stack so
 * that every answer carries them: routed pages, the API, static files, and
 * the 404 page of an unknown URL, which never reaches the router middleware
 * where Shield runs (docs/07 note 35). Shield keeps CSRF only.
 *
 * Each request gets one nonce (16 random characters, as Shield makes it),
 * shared with the views as `cspNonce` for the root view's inline theme script
 * (docs/08 §1.2). Both CSP headers carry it: the enforced policy and, until
 * M7, the target policy in report-only mode (RF-34). CSP is off in
 * development, where Vite injects inline scripts and a websocket.
 */
/*
 * The pages search engines must not index (ADR-0017 decision 8, docs/03
 * §6.1; R1-S part 3d-iii-a): the seller, account and admin surfaces, the
 * cart and checkout, the order-tracking pages (R1-S part 5a), the customer's
 * Messages page (chat part C2), the sign-in pages and the payment return. Each answer
 * there carries `X-Robots-Tag: noindex`, redirects and errors included,
 * and `robots.txt` does not disallow them, so a crawler sees the header. The cart, checkout and
 * tracking pages of a store of its own (`/shops/{shopSlug}/cart`, store part S3b) are the same
 * pages (`pageOfPath`).
 */
export const NOINDEX_PREFIXES = [
  '/seller',
  '/account',
  '/messages',
  '/admin',
  '/cart',
  '/checkout',
  '/track',
  '/payments',
  '/login',
  '/signup',
  '/verify-email',
  '/forgot-password',
  '/reset-password',
  '/mfa',
]

/*
 * The pages whose address holds a live token, in the path or as `?token=` (docs/07 §3.8, TM-14): the
 * two links of chat's emails (chat part C4), the tracking link of an order's email, and the links
 * that confirm an email, reset a password and set up two-step verification. A CSP report names the
 * address of its page, path and query included, and goes to the error tracker, so on these pages
 * neither policy names a report endpoint: the token must not leave with a report. Both policies stay
 * in force, and a violation shows in the browser's console only. Whatever answers under them, a 404
 * or a redirect too, is treated alike, and sends no referrer (`Referrer-Policy: no-referrer`).
 *
 * A new page that a token opens joins this list. tests/functional/platform/security_headers.spec.ts
 * fails for a route with a `:token` parameter, or a page that an email links with `?token=`, that
 * is not under it.
 */
export const TOKEN_ADDRESS_PREFIXES = [
  '/messages/open',
  '/messages/emails',
  '/track/open',
  '/verify-email',
  '/reset-password',
  '/mfa',
]

// Whole segments: `/track/opening` is not under `/track/open`.
function isUnder(prefixes: readonly string[], path: string) {
  const page = pageOfPath(path)
  return prefixes.some((prefix) => page === prefix || page.startsWith(`${prefix}/`))
}

export const isNoindexPath = (path: string) => isUnder(NOINDEX_PREFIXES, path)
export const isTokenAddress = (path: string) => isUnder(TOKEN_ADDRESS_PREFIXES, path)

export default class SecurityHeadersMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const { response } = ctx
    const nonce = string.generateRandom(16)
    response.nonce = nonce
    ctx.view.share({ cspNonce: nonce })

    if (csp.enabled) {
      // No report leaves a page whose address holds a token: it would carry the address.
      const reportUri = isTokenAddress(ctx.request.url()) ? undefined : csp.reportUri
      response.header('Content-Security-Policy', serializePolicy(csp.enforced, nonce, reportUri))
      response.header(
        'Content-Security-Policy-Report-Only',
        serializePolicy(csp.target, nonce, reportUri)
      )
      if (reportUri) {
        response.header('Reporting-Endpoints', `${REPORT_GROUP}="${reportUri}"`)
      }
    }
    // A 404 or an error that ends before the page's controller sets no policy of its own, and the
    // next page would carry this address as its referrer (docker/Caddyfile only fills a missing one).
    if (isTokenAddress(ctx.request.url())) response.header('Referrer-Policy', 'no-referrer')
    response.header('X-Frame-Options', browserHeaders.frameOptions)
    response.header('X-Content-Type-Options', 'nosniff')
    response.header('Strict-Transport-Security', browserHeaders.strictTransportSecurity)
    // Every API answer is private and never stored (docs/03 §12.5); a handler may not loosen it,
    // but for the 200 and 304 of the two chat photo views, which `sendChatPhoto` of
    // controllers/support/chat_photo_http.ts gives `private, no-cache` after the route has
    // passed its checks (docs/06 §3.8, T-API-014). A refusal of theirs is never `no-cache`: the
    // exception handler answers it, as it answers every API refusal.
    if (ctx.request.url().startsWith('/api/v1/'))
      response.header('Cache-Control', 'private, no-store')
    // The private and non-content pages are never indexed, redirects included (ADR-0017 decision 8).
    if (isNoindexPath(ctx.request.url())) response.header('X-Robots-Tag', 'noindex')

    return next()
  }
}
