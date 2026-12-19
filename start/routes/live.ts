import transmit from '@adonisjs/transmit/services/main'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { chatCustomer } from '#controllers/support/chat_customer'
import {
  liveDraining,
  liveStreamOpener,
  reserveLiveStream,
  type LiveStreamRefusal,
} from '#modules/platform/live_streams'
import { clientNetwork, LIVE_ROUTE_NAMES } from '#modules/platform/rate_limits'
import { chatEnabled } from '#modules/platform/settings'
import { knownLiveChannel } from '#start/live'

/*
 * The live-update routes (ADR-0021, 01 FR-SHOP-015): the three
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
 *
 * A stream belongs to the caller who opened it (docs/07 §4.8 "Open streams", docs/06 §2.5
 * "Streams", `T-SHOP-014`, `T-OPS-028`): the signed-in user, whatever cookie the browser holds, or
 * with no signed-in user the guest browser that the `dn_chat` cookie names (`chatCustomer`, which
 * reads nothing for a user and nothing for a cookie that is not well-formed). A user and a guest
 * browser are never the same opener, so a guest's stream cannot be changed after that browser
 * signs in. The registry in `#modules/platform/live_streams` holds who the opener is.
 *
 * After its field check an `events` request is refused, in this order and before the library runs,
 * when the process drains after SIGTERM (an empty 503), when `chat_enabled` is off (an empty 503),
 * when the caller is neither a signed-in user nor a known guest browser, or the `uid` is held by an
 * open stream (the empty 400), and when the opener or the client network holds its cap of open
 * streams (429 `RATE_LIMITED` as problem details, without `Retry-After`). The opener is read only
 * once the first two have passed, and the drain and closed-connection checks come again after that
 * read, which is the last thing the request waits for: a drain or a closed connection that comes
 * meanwhile is met before the stream is recorded, and the record is made in the same turn as the
 * last check. A `subscribe` or an `unsubscribe` gets the empty 400 unless the `uid` is held by a
 * stream the same opener opened, so a `uid` is no bearer, and the answer is the same for a `uid`
 * that another caller holds and one that nobody holds. The 503 is empty like the 400: these
 * routes' own refusals carry no body, so no problem code is thrown for it. Each refusal of
 * `events` logs one `live.stream_refused` line with its `reason` and nothing else, never the
 * `uid`, a user ID, a guest browser's ID or a network.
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

// The reasons a stream request is refused, in the order they are checked (the `reason` of `live.stream_refused`).
type RefusalReason = 'draining' | 'chat_disabled' | 'no_opener' | LiveStreamRefusal

// One line at `info`, with the reason only: a refusal is the client's doing or a deploy's, and a flood of them is read by count.
function logRefusal(ctx: HttpContext, reason: RefusalReason) {
  ctx.logger.info({ event: 'live.stream_refused', reason }, 'a live stream request was refused')
}

// The empty 503 of a process that drains, with its one log line.
function refuseDraining(ctx: HttpContext) {
  logRefusal(ctx, 'draining')
  return ctx.response.serviceUnavailable()
}

/*
 * The owner of a stream: `user:{id}` for a signed-in user, else `guest:{visitorId}` for the guest
 * browser that a well-formed `dn_chat` cookie names, else null. One read of `chat_visitors` at
 * most, and none for a user or for a cookie that is not well-formed.
 */
async function openerOf(ctx: HttpContext): Promise<string | null> {
  const customer = await chatCustomer(ctx)
  if (!customer) return null
  return customer.kind === 'user' ? `user:${customer.userId}` : `guest:${customer.visitorId}`
}

/*
 * The checks of an `events` request, in the order of docs/06 §2.5 "Streams". The registry
 * records the stream in the call that admits it, so a request that passes is already counted
 * when the library opens the stream, and one that is refused has recorded nothing. Exported
 * for the tests of T-OPS-028 that call it with a fake context: a request whose connection
 * closes, and a drain that begins, while the setting or the opener is read.
 *
 * The opener is read last, once the process is not draining and chat is on, and it is the
 * request's last wait: after it come the drain check, the closed-connection check, the answer for
 * a caller with no opener and the registry's call, with no `await` between them, so that nothing
 * can change between a check and the record.
 */
export async function openStream(ctx: HttpContext, next: NextFn) {
  const { request, response } = ctx
  if (liveDraining()) return refuseDraining(ctx)
  if (!(await chatEnabled())) {
    logRefusal(ctx, 'chat_disabled')
    return response.serviceUnavailable()
  }
  // A SIGTERM may have arrived while the setting was read: no read of the opener starts then.
  if (liveDraining()) return refuseDraining(ctx)
  const opener = await openerOf(ctx)
  // A SIGTERM may have arrived while the opener was read.
  if (liveDraining()) return refuseDraining(ctx)
  /*
   * The client may have gone while the session, the setting or the opener was read. Its response
   * has emitted `close` and will not again, so the library, which forgets a stream on that event,
   * would keep the stream for good: a ghost that takes a ping every 30 seconds and sits outside
   * both caps. A closed request gets nothing, no stream and no log line: there is nobody to answer.
   */
  if (response.response.destroyed) return
  if (opener === null) {
    logRefusal(ctx, 'no_opener')
    return response.badRequest()
  }
  const uid = request.input('uid')
  if (typeof uid !== 'string') return response.badRequest()
  const refusal = reserveLiveStream({
    uid,
    opener,
    network: clientNetwork(request.ip()),
    response: response.response,
  })
  if (refusal === 'uid_held') {
    logRefusal(ctx, refusal)
    return response.badRequest()
  }
  if (refusal !== null) {
    logRefusal(ctx, refusal)
    // No `Retry-After`: a place frees only when an open stream ends, which no one can time.
    throw new DomainError('RATE_LIMITED')
  }
  return next()
}

/*
 * Refuses with the empty 400 a `uid` that is not held by an open stream of the calling opener: one
 * that nobody holds (checked first, so a made-up `uid` costs no read), one that another opener
 * holds, and any `uid` from a caller who is neither signed in nor a known guest browser.
 */
async function ownStreamOnly(ctx: HttpContext, next: NextFn) {
  const uid = ctx.request.input('uid')
  if (typeof uid !== 'string' || liveStreamOpener(uid) === null) return ctx.response.badRequest()
  const opener = await openerOf(ctx)
  // Held again after the read: the stream may have closed meanwhile.
  if (opener === null || liveStreamOpener(uid) !== opener) return ctx.response.badRequest()
  return next()
}

transmit.registerRoutes((route) => {
  const name = liveRouteName(route.getPattern())
  route.as(name).use(boundedFields({ channel: name !== LIVE_ROUTE_NAMES.events }))
  // After the field check on all three: the stream's own checks, or the check that the stream is the caller's.
  route.use(name === LIVE_ROUTE_NAMES.events ? openStream : ownStreamOnly)
  // After the stream check, on the subscribe only: leaving a channel one never followed changes nothing.
  if (name === LIVE_ROUTE_NAMES.subscribe) route.use(knownChannelOnly)
})
