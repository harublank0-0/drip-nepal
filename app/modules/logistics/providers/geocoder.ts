import { geocoderConfig } from '#config/logistics'
import type { GeocodedAddress } from '#modules/logistics/domain/address_match'
import { PortAdapter } from '#modules/platform/ports/port_adapter'

/*
 * The reverse lookup of a delivery pin (docs/03 §11.1): OpenStreetMap's
 * Nominatim, which needs no key. Its public service asks for an identifying
 * User-Agent, at most one request a second and cached answers
 * (operations.osmfoundation.org/policies/nominatim): the caller does the last
 * two. The coordinates are in the URL, so no URL is ever logged or thrown.
 */
export interface Geocoder {
  /** The address at a point, or null when there is none or the service fails. */
  reverse(latitude: number, longitude: number): Promise<GeocodedAddress | null>
}

const TIMEOUT_MS = 5000

export class NominatimGeocoder extends PortAdapter implements Geocoder {
  protected readonly adapterName = 'NominatimGeocoder'

  readonly #options: { baseUrl: string | null; userAgent: string; fetch?: typeof fetch }

  constructor(options: { baseUrl: string | null; userAgent: string; fetch?: typeof fetch }) {
    super()
    this.#options = options
  }

  async reverse(latitude: number, longitude: number): Promise<GeocodedAddress | null> {
    this.guard('reverse')
    const { baseUrl, userAgent } = this.#options
    if (!baseUrl) return null
    const url = new URL('/reverse', baseUrl)
    url.search = new URLSearchParams({
      'format': 'jsonv2',
      'lat': String(latitude),
      'lon': String(longitude),
      'zoom': '18',
      'addressdetails': '1',
      'accept-language': 'en',
    }).toString()
    try {
      const response = await (this.#options.fetch ?? fetch)(url, {
        headers: { 'Accept': 'application/json', 'User-Agent': userAgent },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      })
      if (!response.ok) return null
      const body = (await response.json()) as { address?: unknown }
      return typeof body.address === 'object' && body.address !== null
        ? textMembers(body.address)
        : null
    } catch {
      return null
    }
  }
}

const textMembers = (address: object): GeocodedAddress =>
  Object.fromEntries(
    Object.entries(address).filter(([, value]) => typeof value === 'string')
  ) as GeocodedAddress

let current: Geocoder | null = null

export function geocoder(): Geocoder {
  current ??= new NominatimGeocoder({
    baseUrl: geocoderConfig.url,
    userAgent: geocoderConfig.userAgent,
  })
  return current
}

// Tests only: replaces the lookup and returns the function that restores it.
export function swapGeocoder(replacement: Geocoder) {
  const previous = current
  current = replacement
  return () => {
    current = previous
  }
}
