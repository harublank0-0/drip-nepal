import vine from '@vinejs/vine'
import { NEPAL_BOUNDS } from '#shared/location/pin'
import { PLACE_QUERY } from '#shared/location/search'
import { nfcText } from '#validators/support/nfc_text'

/*
 * The query of the address cascades (docs/06 §13.2 `listDistricts`,
 * `listLocalLevels`): one required code of the shape of docs/04a §9.1 or
 * §9.2. The controller refuses any other query parameter first, and answers
 * a refusal here with 400 `INVALID_QUERY_PARAMETER`, not 422 (06 §6.3).
 */
export const listDistrictsValidator = vine.create({
  province: vine.string().regex(/^[1-7]$/),
})

export const listLocalLevelsValidator = vine.create({
  district: vine.string().regex(/^[1-7]\d{2}$/),
})

/*
 * The body of `lookUpAddress` (docs/06 §13.2): a point inside Nepal, in the
 * body and not the query, so it is never in a URL that gets logged.
 */
export const lookUpAddressValidator = vine.create({
  latitude: vine
    .number({ strict: true })
    .range([NEPAL_BOUNDS.latitude.min, NEPAL_BOUNDS.latitude.max]),
  longitude: vine
    .number({ strict: true })
    .range([NEPAL_BOUNDS.longitude.min, NEPAL_BOUNDS.longitude.max]),
})

/*
 * The body of `searchPlaces` (docs/06 §13.2): the words typed, in the body so
 * they are never in a URL that gets logged.
 */
// `words`, not `query`: the typed client keeps `query` for the query string.
export const searchPlacesValidator = vine.create({
  words: nfcText(PLACE_QUERY),
})
