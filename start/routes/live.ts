import transmit from '@adonisjs/transmit/services/main'
import { InvariantViolation } from '#exceptions/programming_errors'

/*
 * The live-update routes (ADR-0021 (proposed), 01 FR-SHOP-015): the three
 * routes of Transmit, which opens the Server-Sent Events stream of a page and
 * lets it subscribe to channels. The library fixes their paths, so they sit
 * outside `/api/v1` and are not operations of docs/openapi.yaml. They run the
 * whole router stack (body, session, CSRF through the `X-XSRF-TOKEN` header
 * the client sends) and are charged `live_ip` per client network by the API
 * limits middleware, which finds the row by route name
 * (`IP_LIMIT_OPERATIONS`).
 *
 * Each route is named from its pattern here. A pattern that is not listed
 * throws at boot, so a library update that adds a route cannot give it no
 * name and so no limit: the new route has to be named, and limited, first.
 */
const LIVE_ROUTE_NAMES: ReadonlyMap<string, string> = new Map([
  ['__transmit/events', 'live.events'],
  ['__transmit/subscribe', 'live.subscribe'],
  ['__transmit/unsubscribe', 'live.unsubscribe'],
])

// The route name of a Transmit route pattern, with or without its leading slash.
function liveRouteName(pattern: string) {
  const name = LIVE_ROUTE_NAMES.get(pattern.replace(/^\//, ''))
  if (name === undefined) {
    throw new InvariantViolation(
      `Transmit registered the route ${pattern}, which start/routes/live.ts does not name and IP_LIMIT_OPERATIONS does not limit`
    )
  }
  return name
}

transmit.registerRoutes((route) => {
  route.as(liveRouteName(route.getPattern()))
})
