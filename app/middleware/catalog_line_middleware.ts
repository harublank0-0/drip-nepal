import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { DomainError } from '#exceptions/domain_error'
import { NAVIGATION } from '#modules/catalog/navigation'
import { WaitingLine } from '#modules/platform/waiting_line'

/*
 * The catalog-read cap of docs/07 TM-24 (`T-SEC-024`): the pages people browse, and `listProducts`,
 * share a line of 4 places; whoever has waited 1 second gets 503 `SERVICE_BUSY` with `Retry-After`.
 *
 * One process renders every page and holds 8 database connections. Without the line, a rush of
 * visitors queues for both together with the people who are buying: the load test (docs/11 §13.7)
 * measured orders that waited behind every page that had come before them. With it, at most 4 pages
 * are being worked on at any moment, and carts, checkout, orders, chat, accounts and the
 * dashboards never stand in the line.
 *
 * It is the first router middleware, before the session: a visitor who waits or is turned away
 * holds no connection and writes no session row. The place covers the whole answer, the session,
 * the reads and the server rendering, and is given back when the handler returns or throws.
 * Rendering is most of a page's cost, so a line around the queries alone would not protect
 * checkout.
 */

// Both [Assumption] (docs/07 TM-24): half of the web process's connections, and what a visitor
// waits before a short answer serves them better than a longer wait.
export const CATALOG_PLACES = 4
export const CATALOG_WAIT_MS = 1_000
export const CATALOG_RETRY_AFTER_SECONDS = 5

// By route name (start/routes/storefront.ts, start/routes/api_v1/public.ts).
export const CATALOG_ROUTES: ReadonlySet<string> = new Set([
  'home',
  ...NAVIGATION.map((entry) => `listing.${entry.path.slice(1).replaceAll('/', '.')}`),
  'listing.category',
  'listing.search',
  'product.show',
  'listProducts',
])

// Nobody receives it; it tells such a request from a served page in the access line (09 §7.3).
const CLIENT_GONE = 499

export const catalogLine = new WaitingLine({ places: CATALOG_PLACES, waitMs: CATALOG_WAIT_MS })

export default class CatalogLineMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    if (!CATALOG_ROUTES.has(ctx.route?.name ?? '')) return next()
    const leave = await catalogLine.enter()
    if (!leave) {
      throw new DomainError('SERVICE_BUSY', { retryAfterSeconds: CATALOG_RETRY_AFTER_SECONDS })
    }
    try {
      // Gone while waiting (a reload, a closed tab): nobody would read the page. The socket says it;
      // the request itself also counts as destroyed once its body has been read.
      if (ctx.request.request.socket.destroyed) {
        ctx.response.status(CLIENT_GONE)
        return
      }
      return await next()
    } finally {
      leave()
    }
  }
}
