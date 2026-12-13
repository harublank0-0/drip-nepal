import { placeSearchConfig } from '#config/logistics'
import { PortAdapter } from '#modules/platform/ports/port_adapter'
import { isInNepal } from '#shared/location/pin'
import type { Place } from '#shared/location/search'

/*
 * Places by name (docs/03 §11.1): Photon, the search-as-you-type geocoder on
 * OpenStreetMap data, which needs no key and asks for reasonable use. Asked
 * inside Nepal, in English. The query can be someone's address, so it is never
 * logged or thrown.
 */
export interface PlaceSearch {
  /** The places for a few words, or null when the service fails. */
  search(query: string): Promise<Place[] | null>
}

export type { Place }

const TIMEOUT_MS = 5000
const RESULTS = 5
// Photon's box: west, south, east, north.
const NEPAL = '80,26,88.3,30.5'

type Feature = {
  geometry?: { coordinates?: unknown }
  properties?: Record<string, unknown>
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim().normalize('NFC') : '')
const cut = (value: string, length: number) => [...value].slice(0, length).join('')

// A feature as a place with a name, or null when it is not one inside Nepal.
function placeOf({ geometry, properties = {} }: Feature): Place | null {
  const [longitude, latitude] = Array.isArray(geometry?.coordinates) ? geometry.coordinates : []
  const name = text(properties.name) || text(properties.street)
  if (!name || text(properties.countrycode) !== 'NP') return null
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return null
  if (!isInNepal({ latitude, longitude })) return null
  const around = [
    text(properties.district) || text(properties.locality),
    text(properties.city) || text(properties.county),
  ].filter((part, index, parts) => part && part !== name && parts.indexOf(part) === index)
  return { name: cut(name, 80), context: cut(around.join(', '), 80), latitude, longitude }
}

export class PhotonPlaceSearch extends PortAdapter implements PlaceSearch {
  protected readonly adapterName = 'PhotonPlaceSearch'

  readonly #options: { baseUrl: string | null; userAgent: string; fetch?: typeof fetch }

  constructor(options: { baseUrl: string | null; userAgent: string; fetch?: typeof fetch }) {
    super()
    this.#options = options
  }

  async search(query: string): Promise<Place[] | null> {
    this.guard('search')
    const { baseUrl, userAgent } = this.#options
    if (!baseUrl) return null
    const url = new URL('/api/', baseUrl)
    url.search = new URLSearchParams({
      q: query,
      lang: 'en',
      // More than are kept, since some are left out.
      limit: String(RESULTS * 2),
      bbox: NEPAL,
    }).toString()
    try {
      const response = await (this.#options.fetch ?? fetch)(url, {
        headers: { 'Accept': 'application/json', 'User-Agent': userAgent },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      })
      if (!response.ok) return null
      const { features } = (await response.json()) as { features?: unknown }
      if (!Array.isArray(features)) return null
      const places = new Map<string, Place>()
      for (const feature of features as Feature[]) {
        const place = placeOf(feature)
        const key = place && `${place.name}|${place.context}`
        if (place && key && !places.has(key)) places.set(key, place)
      }
      return [...places.values()].slice(0, RESULTS)
    } catch {
      return null
    }
  }
}

let current: PlaceSearch | null = null

export function placeSearch(): PlaceSearch {
  current ??= new PhotonPlaceSearch({
    baseUrl: placeSearchConfig.url,
    userAgent: placeSearchConfig.userAgent,
  })
  return current
}

// Tests only: replaces the search and returns the function that restores it.
export function swapPlaceSearch(replacement: PlaceSearch) {
  const previous = current
  current = replacement
  return () => {
    current = previous
  }
}
