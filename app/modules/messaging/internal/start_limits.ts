import logger from '@adonisjs/core/services/logger'
import { errors as limiterErrors } from '@adonisjs/limiter'
import { errorLogFields } from '#modules/platform/log_fields'
import { rateLimitKey, rateLimiter, type RateLimitName } from '#modules/platform/rate_limits'
import { guestChatsPerNetworkHour } from '#modules/platform/settings'

/*
 * The two limits on the conversations that guests start (docs/06 §9.1 `chat_start_guest` and
 * `chat_start_guest_ip`, proposed; 00 A-70; chat part C3, ruling R12). They count conversations
 * created, not calls, and they are taken BEFORE the start's transaction, as the guest checkout
 * takes `guest_orders`: the limiter's store takes a connection of its own, so a call made inside
 * the transaction would make every start hold one connection while it waits for a second, and a
 * burst as large as the pool would stand the site still. `startConversation` takes them only for
 * a guest whose plain read finds no conversation with the shop to reuse and no message with the
 * `client_message_id` (a retry), so a retry and a reused conversation are never refused by them;
 * a duplicate sent while the first start still runs can be, at the browser's last point or at the
 * network's, and its next retry finds the first message. When the transaction ends without
 * creating a conversation (a reuse or a repeat that the read could not see yet) or fails,
 * `giveBack` returns the points.
 *
 * The browser's point comes first, keyed by the hex of the `dn_chat` token's hash (which exists
 * before the browser's row does, so its very first conversation takes the first of its three
 * points), then the network's, keyed by the client network, with the figure of the setting
 * `guest_chats_per_network_hour`. Past either, `consume` throws the limiter's
 * `E_TOO_MANY_REQUESTS` (429 with `Retry-After`). The store counts a refused attempt too, so the
 * points taken are given back when either limit refuses, which leaves each count at the
 * conversations that were made. A point goes back only while the window it came from has more
 * than `WINDOW_MARGIN_MS` left, so it never lowers the count of a newer window: the window's end
 * is worked out from `availableIn`, a whole number of seconds, and the call that took the point
 * may have been slow, so the store's own window can end a few seconds before the clock here says
 * it does (the guest checkout's `guest_orders` does the same with a shorter margin). A failure to
 * give one back is logged by its class and SQLSTATE and swallowed: the point stays counted, which
 * is the safe side. Nothing about the browser or the network goes in a log line.
 */
const WINDOW_MARGIN_MS = 10_000

type Limiter = ReturnType<typeof rateLimiter>
type Taken = { limiter: Limiter; key: string; windowEndsAt: number }

export type StartPoints = { giveBack(): Promise<void> }

export type StartOrigin = { tokenHash: Buffer; network: string }

export async function takeGuestStartPoints(origin: StartOrigin): Promise<StartPoints> {
  const networkRequests = await guestChatsPerNetworkHour()
  const taken: Taken[] = []

  const giveBack = async () => {
    for (const point of taken.splice(0).reverse()) {
      if (Date.now() >= point.windowEndsAt - WINDOW_MARGIN_MS) continue
      try {
        await point.limiter.decrement(point.key)
      } catch (error) {
        logger.warn(
          { event: 'chat.start_point_kept', ...errorLogFields(error) },
          'a chat start point could not be given back'
        )
      }
    }
  }

  const take = async (name: RateLimitName, key: string, options?: { requests: number }) => {
    const limiter = rateLimiter(name, options)
    // Timed from before the call; `availableIn` may still overshoot by under a second.
    const before = Date.now()
    try {
      const response = await limiter.consume(key)
      taken.push({ limiter, key, windowEndsAt: before + response.availableIn * 1000 })
    } catch (error) {
      if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) {
        taken.push({ limiter, key, windowEndsAt: before + error.response.availableIn * 1000 })
      }
      throw error
    }
  }

  try {
    await take(
      'chat_start_guest',
      rateLimitKey('chat_start_guest', origin.tokenHash.toString('hex'))
    )
    await take('chat_start_guest_ip', rateLimitKey('chat_start_guest_ip', origin.network), {
      requests: networkRequests,
    })
  } catch (error) {
    await giveBack()
    throw error
  }
  return { giveBack }
}
