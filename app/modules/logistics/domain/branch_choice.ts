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
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9ऀ-ॿ]+/g, ' ')
    .trim()

const LOCAL_LEVEL_KINDS =
  /\b(sub metropolitan city|metropolitan city|rural municipality|municipality)\b/g

// The names a branch answers to: its own, and each area it covers.
const placesOf = (branch: BranchCandidate) =>
  [branch.name, ...(branch.coveredAreas ?? '').split(/[,;|/]+/)]
    .map(words)
    .filter((place) => place.length >= MIN_PLACE_LENGTH)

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

// Of several that match equally: the pickup branch, else the nearest, else the first by name.
const best = (matches: BranchCandidate[], place: DeliveryPlace, pickupName: string | null) =>
  matches.find((branch) => branch.name === pickupName) ??
  nearest(matches, place.pin) ??
  byName(matches)[0] ??
  null

// The branches that name the area or tole, else those of the local level.
function namingThePlace(branches: BranchCandidate[], place: DeliveryPlace) {
  const tole = ` ${words(place.areaTole)} `
  const inTole = branches.filter((branch) =>
    placesOf(branch).some((name) => tole.includes(` ${name} `))
  )
  if (inTole.length > 0) return inTole
  const level = words(place.localLevelName).replace(LOCAL_LEVEL_KINDS, '').trim()
  return level === '' ? [] : branches.filter((branch) => placesOf(branch).includes(level))
}

/*
 * The destination: in the address's district, the branch that names the area
 * or tole, else the local level; else the nearest to the pin; else the pickup
 * branch when it is there (a delivery inside one town); else the first by
 * name. A district with no branch takes one elsewhere only if it names the
 * place; null otherwise, and the shop's zone rate applies.
 */
export function destinationBranch(
  branches: BranchCandidate[],
  place: DeliveryPlace,
  pickupName: string | null
): BranchCandidate | null {
  const local = branches.filter((branch) => branch.districtCode === place.districtCode)
  if (local.length === 0) return best(namingThePlace(branches, place), place, pickupName)
  const named = namingThePlace(local, place)
  if (named.length > 0) return best(named, place, pickupName)
  return (
    nearest(local, place.pin) ??
    local.find((branch) => branch.name === pickupName) ??
    byName(local)[0]
  )
}

/*
 * The pickup branch: one the courier assigns to the account, the pickup
 * address's district first; without a usable list, a branch of that district.
 */
export function pickupBranch(
  branches: BranchCandidate[],
  assigned: readonly string[] | null,
  pickupDistrict: string | null
): BranchCandidate | null {
  const names = new Set((assigned ?? []).map((name) => name.trim().toLowerCase()))
  const own = byName(branches.filter((branch) => names.has(branch.name.toLowerCase())))
  const inDistrict = (list: BranchCandidate[]) =>
    list.find((branch) => branch.districtCode === pickupDistrict)
  return inDistrict(own) ?? own[0] ?? inDistrict(byName(branches)) ?? null
}
