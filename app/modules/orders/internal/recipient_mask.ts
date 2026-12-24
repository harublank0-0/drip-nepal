/*
 * The members of the address snapshot the masked recipient is made from (07 §5.2 rule 2), for the
 * rows of the seller's lists. Neither the phone's ciphertext nor the street is read, so no list can
 * hand out contact (rule 1).
 */
export type RecipientMaskSource = {
  recipientNameEnc: string | null
  district: string
  recipientPhoneLast4: string | null
}

// The columns of a query that joins the order as `o`.
export const RECIPIENT_MASK_SQL = `o.shipping_address ->> 'recipient_name_enc' AS recipient_name_enc,
  o.shipping_address ->> 'recipient_phone_last4' AS recipient_phone_last4,
  coalesce(o.shipping_address ->> 'district_name_en', o.shipping_address ->> 'district_code') AS district`

export type RecipientMaskRow = {
  recipient_name_enc: string | null
  recipient_phone_last4: string | null
  district: string
}

export const recipientMaskSource = (row: RecipientMaskRow): RecipientMaskSource => ({
  recipientNameEnc: row.recipient_name_enc,
  district: row.district,
  recipientPhoneLast4: row.recipient_phone_last4,
})
