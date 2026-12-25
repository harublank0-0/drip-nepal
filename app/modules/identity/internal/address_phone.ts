import { phoneBlindIndex } from '#modules/platform/crypto/blind_index'
import { decryptField } from '#modules/platform/crypto/field_decrypter'

/*
 * The blind index of a saved address's recipient phone (docs/04 §2.9, 04a
 * §5.5, 07 §5.5; R1-S part 4e). `user_addresses` keeps the phone encrypted
 * and has no blind-index column, so the per-phone COD count of A-60 reads it
 * here: decrypt with the column's AAD, hash at once, and hand on only the
 * hash. The number never leaves this function. It is on the field-decrypter
 * allowlist of docs/07 §5.5 (T-SEC-034) for that reason alone.
 */
export function recipientPhoneHash(recipientPhoneEnc: string): Buffer {
  return phoneBlindIndex(decryptField(recipientPhoneEnc, 'user_addresses.recipient_phone_enc'))
}

/*
 * The account's own mobile number, for an address saved without one (`createAddress`, 06 §13.4):
 * the page is never given the number (07 §5.5), so the server reads it, and `sealedAddress` seals it
 * again for the address. It goes nowhere else.
 */
export const accountPhone = (phoneEnc: string) => decryptField(phoneEnc, 'users.phone_enc')
