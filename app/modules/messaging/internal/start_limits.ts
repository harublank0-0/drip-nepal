import logger from '@adonisjs/core/services/logger'
import { errors as limiterErrors } from '@adonisjs/limiter'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { errorLogFields } from '#modules/platform/log_fields'
import { rateLimitKey, rateLimiter, type RateLimitName } from '#modules/platform/rate_limits'
import { guestChatsPerNetworkHour } from '#modules/platform/settings'

/*
 * The two limits on the conversations that guests start (docs/06 §9.1 `chat_start_guest` and
 * `chat_start_guest_ip`, proposed; 00 A-70; chat part C3). They count conversations created, not
 * calls: `startConversation` takes them only once the advisory lock has shown that there is no
 * conversation to reuse, so a retry and a reused conversation are never refused by them, also
 * while a browser's first start is still running.
 *
 * The browser's point comes first, keyed by the hex of the `dn_chat` token's hash (which exists
 * before the browser's row does, so its very first conversation takes the first of its three
 * points), then the network's, keyed by the client network, with the figure of the setting
 * `guest_chats_per_network_hour`. Past either, `consume` throws the limiter's
 * `E_TOO_MANY_REQUESTS` (429 with `Retry-After`). The store counts a refused attempt too, so the
 * points taken are given back when either limit refuses, and by `giveBack` when the creation then
 * fails, which leaves each count at the conversations that were made. A point goes back only while
 * the window it came from has time left, so it never lowers the count of a newer window (as the
 * guest checkout's `guest_orders` does). A failure to give one back is logged by its class and
 * SQLSTATE and swallowed: the point stays counted, which is the safe side. Nothing about the
 * browser or the network goes in a log line.
 */
const WINDOW_MARGIN_MS = 2000

type Limiter = ReturnType<typeof rateLimiter>
type Taken = { limiter: Limiter; key: string; windowEndsAt: number }

export type StartPoints = { giveBack(): Promise<void> }

export type StartOrigin = { tokenHash: Buffer; network: string }

export async function takeGuestStartPoints(
  origin: StartOrigin,
  client: QueryClientContract
): Promise<StartPoints> {
  const networkRequests = await guestChatsPerNetworkHour(client)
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
