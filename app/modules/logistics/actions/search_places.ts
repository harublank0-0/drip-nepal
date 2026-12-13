import type { Logger } from '@adonisjs/core/logger'
import { errors as limiterErrors } from '@adonisjs/limiter'
import { placeSearch } from '#modules/logistics/providers/place_search'
import { rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import type { Place } from '#shared/location/search'

/*
 * Places by name for the delivery pin (docs/06 §13.2 `searchPlaces`; 01
 * AC-FR-IAM-012-8). Best effort: a busy or failing service answers none.
 * The free service is asked at most twice a second for the whole site, and
 * the last answers are kept in memory. Nothing is stored or logged.
 */
const answers = new Map<string, Place[]>()
const ANSWERS_KEPT = 200

/** Tests only: forgets the cached answers. */
export const forgetPlaceSearches = () => answers.clear()

export async function searchPlaces(
  query: string,
  options: { logger?: Logger } = {}
): Promise<Place[]> {
  const key = query.toLowerCase()
  const known = answers.get(key)
  if (known) return known
  try {
    await rateLimiter('place_search_out').consume(rateLimitKey('place_search_out', 'site'))
  } catch (error) {
    if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) return []
    throw error
  }
  const places = await placeSearch().search(query)
  if (!places) {
    options.logger?.warn({ event: 'logistics.place_search_failed' }, 'the place search failed')
    return []
  }
  if (answers.size >= ANSWERS_KEPT) answers.delete(answers.keys().next().value!)
  answers.set(key, places)
  return places
}
