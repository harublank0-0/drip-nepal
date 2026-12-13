import { decryptField } from '#modules/platform/crypto/field_decrypter'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { roundPin, type LocationPin } from '#shared/location/pin'

/*
 * A delivery location pin as a `location_pin_enc` value (docs/04 §2.9): the
 * rounded pin as JSON, encrypted under the column's or member's own name.
 */
export const sealPin = (pin: LocationPin | null, aad: string): string | null =>
  pin === null ? null : encryptField(JSON.stringify(roundPin(pin)), aad)

/** The pin, or null for an address without one (or a snapshot older than pins). */
export const openPin = (value: string | null | undefined, aad: string): LocationPin | null =>
  value ? (JSON.parse(decryptField(value, aad)) as LocationPin) : null
