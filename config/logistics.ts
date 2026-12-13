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
 * The reverse lookup of a delivery pin (docs/06 §13.2): OpenStreetMap's
 * public Nominatim unless `GEOCODER_URL` names another. It needs no key; it
 * asks to be told which site is calling (a developer's machine calls it too,
 * as `localhost`, to try the form). Off in tests, so none calls out.
 */
export const geocoderConfig = {
  url:
    env.get('GEOCODER_URL') ||
    (env.get('NODE_ENV') === 'test' ? null : 'https://nominatim.openstreetmap.org'),
  userAgent: `DripNepal/1 (+${appUrl})`,
}

/*
 * Places by name (docs/06 §13.2): Photon's public server unless
 * `PLACE_SEARCH_URL` names another. No key; off in tests, so none calls out.
 */
export const placeSearchConfig = {
  url:
    env.get('PLACE_SEARCH_URL') ||
    (env.get('NODE_ENV') === 'test' ? null : 'https://photon.komoot.io'),
  userAgent: `DripNepal/1 (+${appUrl})`,
}
