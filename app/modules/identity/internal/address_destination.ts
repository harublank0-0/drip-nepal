import { decryptField } from '#modules/platform/crypto/field_decrypter'
import { openPin } from '#modules/platform/crypto/location_pin_field'

/*
 * The area and the delivery pin of the caller's own saved address, read to
 * choose the courier's destination branch for the delivery fee (docs/05 §3.3,
 * 07 §5.5). Neither is stored again, logged or sent to the courier: only the
 * name of the branch chosen from them leaves. It is on the field-decrypter
 * allowlist of docs/07 §5.5 (T-SEC-034) for that reason alone.
 */
export function addressDestination(row: {
  area_tole_enc: string
  location_pin_enc: string | null
}) {
  return {
    areaTole: decryptField(row.area_tole_enc, 'user_addresses.area_tole_enc'),
    pin: openPin(row.location_pin_enc, 'user_addresses.location_pin_enc'),
  }
}
