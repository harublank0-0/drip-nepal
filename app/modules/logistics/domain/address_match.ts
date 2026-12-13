import { ADDRESS_LIMITS } from '#shared/constants/limits'

/*
 * The place read from a delivery pin (docs/06 §13.2): OpenStreetMap's reverse
 * lookup names it in its own spelling, so the names are matched to our
 * reference data here. Its province is an ISO code; its district, local level
 * and ward are words. A name that is not clearly one place gives null, and the
 * customer chooses that part by hand. Pure.
 */

/** The members of a reverse lookup's `address` that are read. */
export type GeocodedAddress = Partial<
  Record<
    | 'ISO3166-2-lvl4'
    | 'county'
    | 'municipality'
    | 'city'
    | 'town'
    | 'village'
    | 'city_district'
    | 'neighbourhood'
    | 'suburb'
    | 'quarter'
    | 'hamlet'
    // Named by the reply but never taken for the area: often a road code.
    | 'road',
    string
  >
>

type Named = { name: string }

// The two halves of districts the lookup names differently from the reference data.
const ALIASES = new Map([
  ['nawalpur', 'nawalparasieast'],
  ['parasi', 'nawalparasiwest'],
  ['easternrukum', 'rukumeast'],
  ['westernrukum', 'rukumwest'],
])

const TYPE_WORDS =
  /\b(sub[- ]?metropolitan city|metropolitan city|rural municipality|municipality|gaunpalika|nagarpalika|district)\b/g

// A name's letters only, without its accents or the word for its kind.
const letters = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(TYPE_WORDS, '')
    .replace(/[^a-z]/g, '')

// The fewest single-letter changes that turn one spelling into the other.
function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + same)
    }
    previous = row
  }
  return previous[b.length]
}

// How many letters may differ before two spellings are two places.
const tolerated = (length: number) => {
  if (length <= 4) return 0
  return length <= 8 ? 1 : 2
}

// The one place a name means: exactly, by a close spelling, or as the start of its longer name.
function closest<T extends Named>(name: string, places: T[]): T | null {
  const read = letters(name)
  const wanted = ALIASES.get(read) ?? read
  if (wanted === '') return null
  const spelled = places.map((place) => ({ place, spelling: letters(place.name) }))
  const exact = spelled.filter(({ spelling }) => spelling === wanted)
  if (exact.length > 0) return exact.length === 1 ? exact[0].place : null
  const near = spelled
    .map(({ place, spelling }) => ({ place, changes: distance(wanted, spelling) }))
    .filter(({ changes }) => changes <= tolerated(wanted.length))
    .sort((a, b) => a.changes - b.changes)
  if (near.length > 0) {
    return near.length === 1 || near[0].changes < near[1].changes ? near[0].place : null
  }
  // "Janakpur" for Janakpurdham.
  const longer =
    wanted.length >= 6 ? spelled.filter(({ spelling }) => spelling.startsWith(wanted)) : []
  return longer.length === 1 ? longer[0].place : null
}

export function provinceCodeOf(address: GeocodedAddress): string | null {
  return /^NP-P([1-7])$/.exec(address['ISO3166-2-lvl4'] ?? '')?.[1] ?? null
}

/** The district of the province's `districts` that the reply means. */
export function districtOf<T extends Named>(address: GeocodedAddress, districts: T[]): T | null {
  return address.county ? closest(address.county, districts) : null
}

// "Kathmandu-26": the local level's short name and the ward.
const WARD = /^(.*?)-\s*0*(\d{1,2})$/

/**
 * The local level of the district's `levels`: by the reply's municipality, city
 * or town, or the name in its city district. A village name is often an older,
 * smaller unit, so it is read only when the reply has none of the first three.
 */
export function localLevelOf<T extends Named>(address: GeocodedAddress, levels: T[]): T | null {
  const official = [address.municipality, address.city, address.town]
  const names = [
    ...official,
    WARD.exec(address.city_district ?? '')?.[1],
    official.some(Boolean) ? undefined : address.village,
  ]
  for (const name of names) {
    const found = name ? closest(name, levels) : null
    if (found) return found
  }
  return null
}

/** The ward, when the city district names this local level and a ward it has. */
export function wardOf(address: GeocodedAddress, level: Named & { wardCount: number }) {
  const [, name, number] = WARD.exec(address.city_district ?? '') ?? []
  if (number === undefined) return null
  if (!['', 'ward'].includes(letters(name)) && !closest(name, [level])) return null
  const ward = Number(number)
  return ward >= 1 && ward <= level.wardCount ? ward : null
}

/** The area or tole: a neighbourhood or village name, never a road or the town again. */
export function toleOf(address: GeocodedAddress, level: Named): string | null {
  const { min, max } = ADDRESS_LIMITS.areaTole
  for (const name of [
    address.neighbourhood,
    address.suburb,
    address.quarter,
    address.hamlet,
    address.village,
  ]) {
    const text = name?.trim().normalize('NFC') ?? ''
    const length = [...text].length
    if (length >= min && length <= max && letters(text) !== letters(level.name)) return text
  }
  return null
}
