import type { Logger } from '@adonisjs/core/logger'
import { errors as limiterErrors } from '@adonisjs/limiter'
import {
  districtOf,
  localLevelOf,
  provinceCodeOf,
  toleOf,
  wardOf,
  type GeocodedAddress,
} from '#modules/logistics/domain/address_match'
import { geocoder } from '#modules/logistics/providers/geocoder'
import { activeDistricts, activeLocalLevels } from '#modules/logistics/queries'
import { rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import type { AddressGuess } from '#shared/location/fill'

/*
 * The place at a delivery pin (docs/06 §13.2 `lookUpAddress`; 01
 * AC-FR-IAM-012-7): our codes for what OpenStreetMap names there, with null
 * for every part that is not clearly one. Best effort: a busy or failing
 * service answers all null, and the customer chooses the place by hand.
 * Nothing is stored in the database and no coordinate is logged.
 */
const UNKNOWN: AddressGuess = {
  province_code: null,
  district_code: null,
  local_level_code: null,
  ward_no: null,
  area_tole: null,
}

// The service's answers by point, four decimals (about 11 m), as its policy asks; in memory only.
const answers = new Map<string, GeocodedAddress>()
const ANSWERS_KEPT = 500
const point = (value: number) => Math.round(value * 1e4) / 1e4

async function addressAt(latitude: number, longitude: number, logger?: Logger) {
  const key = `${point(latitude)},${point(longitude)}`
  const known = answers.get(key)
  if (known) return known
  try {
    // One request a second from the whole site.
    await rateLimiter('place_lookup_out').consume(rateLimitKey('place_lookup_out', 'site'))
  } catch (error) {
    if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) return null
    throw error
  }
  const answer = await geocoder().reverse(point(latitude), point(longitude))
  if (!answer) {
    logger?.warn({ event: 'logistics.place_lookup_failed' }, 'no address for a delivery pin')
    return null
  }
  if (answers.size >= ANSWERS_KEPT) answers.delete(answers.keys().next().value!)
  answers.set(key, answer)
  return answer
}

/** Tests only: forgets the cached answers. */
export const forgetAddressAnswers = () => answers.clear()

export async function lookUpAddress(
  latitude: number,
  longitude: number,
  options: { logger?: Logger } = {}
): Promise<AddressGuess> {
  const address = await addressAt(latitude, longitude, options.logger)
  const provinceCode = address ? provinceCodeOf(address) : null
  if (!address || !provinceCode) return UNKNOWN
  const district = districtOf(address, await activeDistricts(provinceCode))
  const level = district ? localLevelOf(address, await activeLocalLevels(district.code)) : null
  return {
    province_code: provinceCode,
    district_code: district?.code ?? null,
    local_level_code: level?.code ?? null,
    ward_no: level ? wardOf(address, level) : null,
    area_tole: level ? toleOf(address, level) : null,
  }
}
