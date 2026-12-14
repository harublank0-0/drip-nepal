import { appUrl } from '#config/app'
import env from '#start/env'

/*
 * Courier configuration (docs/03 §11.6, docs/04a §9.14; M6). Application
 * code imports this file, never #start/env (docs/09 §6.3).
 *
 * - `ncm`: Nepal Can Move hosts per account environment, https only; an
 *   unset host makes every call for that environment `not_configured`.
 * - `callbackKeys`: the key ring that derives each courier account's callback
 *   URL token, and the active key that new URLs use (`COURIER_CALLBACK_KEYS`).
 */
export const courierConfig = {
  ncm: {
    sandbox: env.get('COURIER_NCM_SANDBOX_URL') || null,
    production: env.get('COURIER_NCM_PRODUCTION_URL') || null,
  },
  callbackKeys: env.get('COURIER_CALLBACK_KEYS'),
  callbackActiveKeyId: env.get('COURIER_CALLBACK_ACTIVE_KEY_ID') ?? null,
}

/*
 * The outside services of the delivery location (docs/06 §13.2, 07 §7.3): the
 * address lookup, the place search and the map's tiles. Each is off until its
 * URL is set, so no environment talks to them unless it is told to. The launch
 * sets the public OpenStreetMap and Photon servers: they ask not to be sent
 * personal data and can block the site, a risk the product owner accepted
 * (risks log 2026-12-14), and the privacy notice names them. None needs a key;
 * a lookup or search server is told which site is calling.
 */
const userAgent = `DripNepal/1 (+${appUrl})`

export const geocoderConfig = { url: env.get('GEOCODER_URL') || null, userAgent }

export const placeSearchConfig = { url: env.get('PLACE_SEARCH_URL') || null, userAgent }

// A tile URL template with `{z}`, `{x}` and `{y}`.
export const mapTilesConfig = { url: env.get('MAP_TILES_URL') || null }

/** What the address forms may offer (the page prop `location_services`). */
export const locationServices = () => ({
  lookup: geocoderConfig.url !== null,
  search: placeSearchConfig.url !== null,
  map_tiles: mapTilesConfig.url,
})
