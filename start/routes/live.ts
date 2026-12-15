import transmit from '@adonisjs/transmit/services/main'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { InvariantViolation } from '#exceptions/programming_errors'
import { LIVE_ROUTE_NAMES } from '#modules/platform/rate_limits'
import { knownLiveChannel } from '#start/live'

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
 * Each route is named from its pattern here, with the names of `LIVE_ROUTE_NAMES`
 * (`IP_LIMIT_OPERATIONS` limits the routes by the same constants). A pattern that
 * is not listed throws at boot, so a library update that adds a route cannot give
 * it no name and so no limit: the new route has to be named, and limited, first.
 *
 * The library reads `uid` and `channel` without checking them: no `uid`
 * throws, a `channel` that is not text throws, and either answers 500 (an
 * `http.error` line at `error`, from a caller who needs no account), and a
 * `uid` of any size becomes a key for the life of the stream. The route
 * middleware below answers what the library itself answers when it refuses a
 * subscribe, an empty 400, unless `uid` (and `channel`, on the two POSTs) is
 * text of 1 to 64 (`uid`) or 1 to 128 (`channel`) characters [Assumption: the
 * client's `uid` is a 36-character UUID and the longest planned channel is
 * about 55]. It is route middleware, so the router's `live_ip` limit has
 * charged the request first.
 *
 * The library also lets a subscribe through for a channel that matches none of
 * its rules (its `verifyAccess` answers true when it finds none), so
 * `live.subscribe` has a second check after the first: a channel that is not
 * exactly an instance of a pattern with a rule in start/live.ts gets the same
 * empty 400, whatever the caller is allowed. The rules are imported from
 * there, so they are registered exactly when these routes are.
 */
const MAX_UID_LENGTH = 64
const MAX_CHANNEL_LENGTH = 128

const ROUTE_NAME_BY_PATTERN: ReadonlyMap<string, string> = new Map([
  ['__transmit/events', LIVE_ROUTE_NAMES.events],
  ['__transmit/subscribe', LIVE_ROUTE_NAMES.subscribe],
  ['__transmit/unsubscribe', LIVE_ROUTE_NAMES.unsubscribe],
])

// The route name of a Transmit route pattern, with or without its leading slash.
function liveRouteName(pattern: string) {
  const name = ROUTE_NAME_BY_PATTERN.get(pattern.replace(/^\//, ''))
  if (name === undefined) {
    throw new InvariantViolation(
      `Transmit registered the route ${pattern}, which start/routes/live.ts does not name and IP_LIMIT_OPERATIONS does not limit`
    )
  }
  return name
}

const isText = (value: unknown, maxLength: number) =>
  typeof value === 'string' && value.length >= 1 && value.length <= maxLength

// Refuses with an empty 400 a request whose `uid`, or `channel` when asked, is not bounded text.
function boundedFields(options: { channel: boolean }) {
  return (ctx: HttpContext, next: NextFn) => {
    const { request, response } = ctx
    if (
      !isText(request.input('uid'), MAX_UID_LENGTH) ||
      (options.channel && !isText(request.input('channel'), MAX_CHANNEL_LENGTH))
    ) {
      return response.badRequest()
    }
    return next()
  }
}

// Refuses with the same empty 400 a subscribe to a channel that has no rule (deny by default, T-SHOP-013).
function knownChannelOnly(ctx: HttpContext, next: NextFn) {
  const channel = ctx.request.input('channel')
  if (typeof channel !== 'string' || !knownLiveChannel(channel)) return ctx.response.badRequest()
  return next()
}

transmit.registerRoutes((route) => {
  const name = liveRouteName(route.getPattern())
  route.as(name).use(boundedFields({ channel: name !== LIVE_ROUTE_NAMES.events }))
  // After the field check, on the subscribe only: leaving a channel one never followed changes nothing.
  if (name === LIVE_ROUTE_NAMES.subscribe) route.use(knownChannelOnly)
})
