/*
 * The delivery location pin (docs/04a §5.5): the point a customer's phone gave
 * for "Use my current location", optional beside the written address. Shared by
 * the server and the address forms. Pure.
 */

/** Degrees, and the reading's accuracy in metres, as the browser reports it. */
export type LocationPin = {
  latitude: number
  longitude: number
  // 0 when the customer chose the point: searched for it, or moved the marker.
  accuracy_m: number
  /** The place searched for, while the pin is still on it. */
  near?: string
}

/** The members of a pin on the wire (docs/06 §13). */
export const LOCATION_PIN_MEMBERS = ['latitude', 'longitude', 'accuracy_m', 'near'] as const

/** A box around Nepal: a pin outside it cannot be a delivery address. */
export const NEPAL_BOUNDS = {
  latitude: { min: 26, max: 30.5 },
  longitude: { min: 80, max: 88.3 },
} as const

export const PIN_ACCURACY_MAX_M = 100_000
/** The longest name of a searched place kept with a pin. */
export const PIN_NEAR_MAX = 100
/** A reading wider than this is shown as rough: a rider may not find the door. */
export const ROUGH_ACCURACY_M = 100

export const isInNepal = ({ latitude, longitude }: { latitude: number; longitude: number }) =>
  latitude >= NEPAL_BOUNDS.latitude.min &&
  latitude <= NEPAL_BOUNDS.latitude.max &&
  longitude >= NEPAL_BOUNDS.longitude.min &&
  longitude <= NEPAL_BOUNDS.longitude.max

const degrees = (value: number) => Math.round(value * 1e6) / 1e6

// A place name goes into a courier's note: line breaks and control characters become spaces.
const oneLine = (text: string) => text.replace(/[\p{Cc}\s]+/gu, ' ').trim()

/** Six decimals (about 0.1 m) and whole metres: what is stored and shown. */
export const roundPin = (pin: LocationPin): LocationPin => {
  const near = oneLine(pin.near ?? '')
  return {
    latitude: degrees(pin.latitude),
    longitude: degrees(pin.longitude),
    accuracy_m: Math.round(pin.accuracy_m),
    ...(near ? { near } : {}),
  }
}

/** The pin in Google Maps (its documented search URL); opens the app on a phone. */
export const mapsUrl = ({ latitude, longitude }: LocationPin) =>
  `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`

export const isRough = (pin: LocationPin) => pin.accuracy_m > ROUGH_ACCURACY_M

/**
 * A browser's reading as a pin, or null when it cannot be one: outside Nepal,
 * or not numbers. A very wide accuracy is capped at what the server takes.
 */
export function readPin(coords: {
  latitude: number
  longitude: number
  accuracy: number
}): LocationPin | null {
  if (!Number.isFinite(coords.accuracy) || !isInNepal(coords)) return null
  return roundPin({
    latitude: coords.latitude,
    longitude: coords.longitude,
    accuracy_m: Math.min(Math.max(coords.accuracy, 0), PIN_ACCURACY_MAX_M),
  })
}

type PinPlace = {
  province_code: string
  district_code: string
  local_level_code: string
  ward_no: string | number
}

/** The place a pin was taken for, as one value; '' while any part of it is unchosen. */
export function placeKey(place: PinPlace): string {
  const parts = [
    place.province_code,
    place.district_code,
    place.local_level_code,
    String(place.ward_no),
  ]
  return parts.includes('') ? '' : parts.join('/')
}

/**
 * The pin that goes with this address. A pin belongs to the place it was taken
 * for: another district or ward leaves it out, and the same one brings it back.
 * One taken before the place was complete ('') goes with what is chosen next, and
 * the forms then give it that place.
 */
export const pinFor = (location: LocationPin | null, takenFor: string, place: PinPlace) =>
  location && (takenFor === '' || takenFor === placeKey(place)) ? location : null
/**
 * The pin of a place picked from the search: on the place, not the door, so it
 * keeps the place's name; null outside Nepal.
 */
export function searchedPin({
  name,
  context,
  latitude,
  longitude,
}: {
  name: string
  context: string
  latitude: number
  longitude: number
}): LocationPin | null {
  if (!isInNepal({ latitude, longitude })) return null
  const near = [...(context ? `${name}, ${context}` : name)].slice(0, PIN_NEAR_MAX).join('')
  return roundPin({ latitude, longitude, accuracy_m: 0, near })
}

/** The pin where the customer put the marker, or null outside Nepal. */
export function movedPin(latitude: number, longitude: number): LocationPin | null {
  return isInNepal({ latitude, longitude })
    ? roundPin({ latitude, longitude, accuracy_m: 0 })
    : null
}
