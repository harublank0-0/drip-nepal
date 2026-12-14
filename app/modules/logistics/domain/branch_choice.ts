/*
 * Which two courier branches price a delivery (docs/05 §3.3, T-CHK-021).
 * NCM's rate is between two branches, and it differs between branches of one
 * district, so the branch is chosen from the customer's place, not from the
 * district alone. Pure: the caller reads the branches and the place.
 */

export type BranchCandidate = {
  name: string
  districtCode: string | null
  // The courier's own list of the places the branch delivers to, comma-separated.
  coveredAreas: string | null
  latitude: number | null
  longitude: number | null
}

export type DeliveryPlace = {
  districtCode: string
  localLevelName: string | null
  areaTole: string | null
  // The customer's own point, when they shared it.
  pin: { latitude: number; longitude: number } | null
}

// Shorter names are too common inside other words and addresses to mean a place.
const MIN_PLACE_LENGTH = 4

// Lower case, without accents or punctuation; Devanagari is kept.
const words = (value: string | null | undefined) =>
  (value ?? '')
    // Joiners inside a Devanagari word are not word breaks.
    .replace(/[\u200c\u200d]/g, '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ऀ-ॿ]+/g, ' ')
    .trim()

const LOCAL_LEVEL_KINDS =
  /\b(sub metropolitan city|metropolitan city|rural municipality|municipality)\b/g

const placeNamed = (value: string) => {
  const place = words(value)
  return place.length >= MIN_PLACE_LENGTH ? place : null
}

// A branch's own name, and each area it covers.
const ownName = (branch: BranchCandidate) => [placeNamed(branch.name)].filter(Boolean)
const covered = (branch: BranchCandidate) =>
  (branch.coveredAreas ?? '')
    .split(/[,;|/]+/)
    .map(placeNamed)
    .filter(Boolean)

// Code-unit order, so the pick does not depend on the database's collation.
const byName = (branches: BranchCandidate[]) =>
  [...branches].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

// Squared planar distance, longitude scaled for Nepal's latitude: enough to order branches.
const distance = (branch: BranchCandidate, pin: { latitude: number; longitude: number }) => {
  if (branch.latitude === null || branch.longitude === null) return Number.POSITIVE_INFINITY
  const north = branch.latitude - pin.latitude
  const east = (branch.longitude - pin.longitude) * Math.cos((pin.latitude * Math.PI) / 180)
  return north * north + east * east
}

const nearest = (branches: BranchCandidate[], pin: DeliveryPlace['pin']) => {
  if (!pin) return null
  const placed = byName(branches).filter((branch) => Number.isFinite(distance(branch, pin)))
  return placed.sort((a, b) => distance(a, pin) - distance(b, pin))[0] ?? null
}

// Of several that match equally: the nearest to the pin, else the pickup branch, else by name.
const best = (matches: BranchCandidate[], place: DeliveryPlace, pickupName: string | null) =>
  nearest(matches, place.pin) ??
  matches.find((branch) => branch.name === pickupName) ??
  byName(matches)[0]

/*
 * The branches the address names: the area or tole before the local level, and
 * a branch of that name before one that only lists it among its areas.
 */
function namingThePlace(branches: BranchCandidate[], place: DeliveryPlace) {
  const tole = ` ${words(place.areaTole)} `
  const level = words(place.localLevelName).replace(LOCAL_LEVEL_KINDS, '').trim()
  const texts = [(name: string) => tole.includes(` ${name} `), (name: string) => name === level]
  for (const matches of texts) {
    for (const names of [ownName, covered]) {
      const found = branches.filter((branch) => names(branch).some((name) => matches(name!)))
      if (found.length > 0) return found
    }
  }
  return []
}

/*
 * The destination: a branch of the address's district. The one named for the
 * area or tole, or covering it, else the local level's; else the nearest to
 * the pin; else the pickup branch when it is there (a delivery inside one
 * town); else the first by name. A district with no branch gets null, and the
 * shop's zone rate applies: an address's words are not enough to send a parcel
 * to another district's branch.
 */
export function destinationBranch(
  branches: BranchCandidate[],
  place: DeliveryPlace,
  pickupName: string | null
): BranchCandidate | null {
  const local = branches.filter((branch) => branch.districtCode === place.districtCode)
  if (local.length === 0) return null
  const named = namingThePlace(local, place)
  if (named.length > 0) return best(named, place, pickupName)
  return (
    nearest(local, place.pin) ??
    local.find((branch) => branch.name === pickupName) ??
    byName(local)[0]
  )
}

/*
 * The pickup branch: one the courier assigns to the account, in the pickup
 * address's district first, else the nearest to the pickup pin, else the first
 * by name; without a usable list, a branch of that district, the nearest first.
 */
export function pickupBranch(
  branches: BranchCandidate[],
  assigned: readonly string[] | null,
  pickupDistrict: string | null,
  pin: DeliveryPlace['pin'] = null
): BranchCandidate | null {
  const names = new Set((assigned ?? []).map((name) => name.trim().toLowerCase()))
  const own = byName(branches.filter((branch) => names.has(branch.name.trim().toLowerCase())))
  const local = (list: BranchCandidate[]) =>
    list.filter((branch) => branch.districtCode === pickupDistrict)
  const closest = (list: BranchCandidate[]) => nearest(list, pin) ?? list[0] ?? null
  return closest(local(own)) ?? closest(own) ?? closest(byName(local(branches)))
}
