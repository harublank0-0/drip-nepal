/*
 * Which outside services the delivery location may use (docs/07 §7.3): the
 * page prop `location_services`. Each is off unless configured.
 */
export type LocationServices = {
  /** Filling the address from a pin (`lookUpAddress`). */
  lookup: boolean
  /** Searching for a place by name (`searchPlaces`). */
  search: boolean
  /** The map's tile URL template, or null for no map. */
  map_tiles: string | null
}

export const NO_LOCATION_SERVICES: LocationServices = {
  lookup: false,
  search: false,
  map_tiles: null,
}
