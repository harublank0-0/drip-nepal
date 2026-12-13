import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import type { AddressPlace } from '#modules/identity/internal/address_book'
import type {
  AddressSnapshot,
  ShippingAddressSnapshot,
} from '#modules/identity/internal/address_snapshot'
import { phoneBlindIndex } from '#modules/platform/crypto/blind_index'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { sealPin } from '#modules/platform/crypto/location_pin_field'
import type { LocationPin } from '#shared/location/pin'

/*
 * A guest's address as an order snapshots it (docs/04a §11.1 "The
 * `shipping_address` snapshot", schema version 1; docs/04 §2.9, 07 §5.3; R1-S
 * part 4f-ii). The address is in the request, not in `user_addresses`, so the
 * snapshot is built from it: the same `AddressSnapshot` as `address_snapshot.ts`
 * returns for a saved address, with `source_address_id` null.
 *
 * - The name, the phone, the area and the landmark are encrypted with the AAD
 *   of their place in the snapshot (`orders.shipping_address.<member>`); a
 *   landmark that was not given stays JSON `null`. The last four digits of the
 *   phone are the plain `recipient_phone_last4`, as for a saved address.
 * - The place is copied by code and by name (English and Nepali for the
 *   province and the district, English for the local level), read from the
 *   reference data inactive or not, as `placeNames` reads them; the three codes
 *   must be one chain, which `checkAddressPlace` has already refused otherwise,
 *   so rows that are missing are a bug (`InvariantViolation`). `postal_code` is
 *   the generated column's expression (`user_addresses`, 04a §5.5): the local
 *   level's code and the ward as two digits.
 * - The blind index of the phone is `orders.contact_phone_hash` (A-60).
 *
 * This file only encrypts: it decrypts nothing, so it is not on the
 * field-decrypter allowlist of docs/07 §5.5 (T-SEC-034).
 */

export type GuestContact = { name: string; phoneE164: string }

export type GuestPlace = AddressPlace & {
  areaTole: string
  streetLandmark: string | null
  location?: LocationPin | null
}

const toMember = (member: string) => `orders.shipping_address.${member}`

export async function guestAddressSnapshot(
  contact: GuestContact,
  place: GuestPlace,
  options: { client?: QueryClientContract } = {}
): Promise<AddressSnapshot> {
  const client = options.client ?? db.connection()
  const row = await client
    .from('local_levels as l')
    .join('districts as d', 'd.code', 'l.district_code')
    .join('provinces as p', 'p.code', 'd.province_code')
    .where({
      'l.code': place.localLevelCode,
      'd.code': place.districtCode,
      'p.code': place.provinceCode,
    })
    .select(
      'p.name_en as province_name_en',
      'p.name_ne as province_name_ne',
      'd.name_en as district_name_en',
      'd.name_ne as district_name_ne',
      'l.name_en as local_level_name_en'
    )
    .first()
  if (!row) {
    throw new InvariantViolation('a guest address that passed the place check has no place rows')
  }
  const snapshot: ShippingAddressSnapshot = {
    schema: 1,
    source_address_id: null,
    recipient_name_enc: encryptField(contact.name, toMember('recipient_name_enc')),
    recipient_phone_enc: encryptField(contact.phoneE164, toMember('recipient_phone_enc')),
    recipient_phone_last4: contact.phoneE164.slice(-4),
    province_code: place.provinceCode,
    province_name_en: row.province_name_en,
    province_name_ne: row.province_name_ne,
    district_code: place.districtCode,
    district_name_en: row.district_name_en,
    district_name_ne: row.district_name_ne,
    local_level_code: place.localLevelCode,
    local_level_name_en: row.local_level_name_en,
    ward_no: place.wardNo,
    postal_code: `${place.localLevelCode}${String(place.wardNo).padStart(2, '0')}`,
    area_tole_enc: encryptField(place.areaTole, toMember('area_tole_enc')),
    street_landmark_enc:
      place.streetLandmark === null
        ? null
        : encryptField(place.streetLandmark, toMember('street_landmark_enc')),
    location_pin_enc: sealPin(place.location ?? null, toMember('location_pin_enc')),
  }
  return {
    snapshot,
    districtCode: place.districtCode,
    districtName: row.district_name_en,
    recipientPhoneHash: phoneBlindIndex(contact.phoneE164),
  }
}
