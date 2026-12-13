import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { phoneBlindIndex } from '#modules/platform/crypto/blind_index'
import { decryptField } from '#modules/platform/crypto/field_decrypter'
import { encryptField } from '#modules/platform/crypto/field_encrypter'

/*
 * A saved address as an order snapshots it (docs/04a §11.1 "The
 * `shipping_address` snapshot", schema version 1; docs/04 §2.9, 07 §5.5; R1-S
 * part 4f). The `user_addresses` row is read with its owner and
 * `archived_at IS NULL` in the one query, so another user's, an archived and an
 * unknown address are all null (T-SEC-006), never loaded and then checked.
 *
 * - Every encrypted member is decrypted with the AAD of its column
 *   (`user_addresses.<column>`) and encrypted again with the AAD of its place in
 *   the snapshot (`orders.shipping_address.<member>`), so a ciphertext copied
 *   between the two fails to decrypt. A landmark that is null stays JSON `null`
 *   (the CHECKs of 04a §11.1 pass it).
 * - The place is copied by code and by name (English and Nepali for the province
 *   and the district, English for the local level, as 04a lists them), with the
 *   generated `postal_code` and the ward as a number, so an order still prints
 *   the old name after a renaming. The names are read inactive or not, as
 *   `placeNames` reads them.
 * - The blind index of the recipient phone is `orders.contact_phone_hash`
 *   (04a §11.1, A-60), computed here from the decrypted E.164 number as
 *   `users.phone_hash` is. No plaintext leaves this file: the snapshot holds
 *   ciphertext and the last four digits, and the one name returned in the clear
 *   is the district's, for a refusal's message.
 *
 * This file is on the field-decrypter allowlist of docs/07 §5.5 (T-SEC-034) for
 * that reason alone.
 */

export type ShippingAddressSnapshot = {
  schema: 1
  // Null for a guest's address, which was never saved (`guest_address_snapshot.ts`).
  source_address_id: string | null
  recipient_name_enc: string
  recipient_phone_enc: string
  recipient_phone_last4: string
  province_code: string
  province_name_en: string
  province_name_ne: string
  district_code: string
  district_name_en: string
  district_name_ne: string
  local_level_code: string
  local_level_name_en: string
  ward_no: number
  postal_code: string
  area_tole_enc: string
  street_landmark_enc: string | null
  /** The delivery location pin; orders placed before pins have no such member. */
  location_pin_enc?: string | null
}

export type AddressSnapshot = {
  snapshot: ShippingAddressSnapshot
  districtCode: string
  // The English name, for the message of a district the shop does not deliver to.
  districtName: string
  recipientPhoneHash: Buffer
}

const fromColumn = (column: string) => `user_addresses.${column}`
const toMember = (member: string) => `orders.shipping_address.${member}`

// A ciphertext of the address row as the snapshot's member holds it.
const reseal = (value: string, member: string) =>
  encryptField(decryptField(value, fromColumn(member)), toMember(member))

export async function addressSnapshot(
  client: QueryClientContract,
  userId: string,
  addressId: string
): Promise<AddressSnapshot | null> {
  const row = await client
    .from('user_addresses as a')
    .join('provinces as p', 'p.code', 'a.province_code')
    .join('districts as d', 'd.code', 'a.district_code')
    .join('local_levels as l', 'l.code', 'a.local_level_code')
    .where({ 'a.id': addressId, 'a.user_id': userId })
    .whereNull('a.archived_at')
    .select(
      'a.id',
      'a.recipient_name_enc',
      'a.recipient_phone_enc',
      'a.recipient_phone_last4',
      'a.province_code',
      'a.district_code',
      'a.local_level_code',
      'a.ward_no',
      'a.postal_code',
      'a.area_tole_enc',
      'a.street_landmark_enc',
      'a.location_pin_enc',
      'p.name_en as province_name_en',
      'p.name_ne as province_name_ne',
      'd.name_en as district_name_en',
      'd.name_ne as district_name_ne',
      'l.name_en as local_level_name_en'
    )
    .first()
  if (!row) return null
  const phone = decryptField(row.recipient_phone_enc, fromColumn('recipient_phone_enc'))
  return {
    snapshot: {
      schema: 1,
      source_address_id: row.id,
      recipient_name_enc: reseal(row.recipient_name_enc, 'recipient_name_enc'),
      recipient_phone_enc: encryptField(phone, toMember('recipient_phone_enc')),
      recipient_phone_last4: row.recipient_phone_last4,
      province_code: row.province_code,
      province_name_en: row.province_name_en,
      province_name_ne: row.province_name_ne,
      district_code: row.district_code,
      district_name_en: row.district_name_en,
      district_name_ne: row.district_name_ne,
      local_level_code: row.local_level_code,
      local_level_name_en: row.local_level_name_en,
      ward_no: Number(row.ward_no),
      postal_code: row.postal_code,
      area_tole_enc: reseal(row.area_tole_enc, 'area_tole_enc'),
      street_landmark_enc:
        row.street_landmark_enc === null
          ? null
          : reseal(row.street_landmark_enc, 'street_landmark_enc'),
      location_pin_enc:
        row.location_pin_enc === null ? null : reseal(row.location_pin_enc, 'location_pin_enc'),
    },
    districtCode: row.district_code,
    districtName: row.district_name_en,
    recipientPhoneHash: phoneBlindIndex(phone),
  }
}
