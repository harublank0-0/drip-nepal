import vine from '@vinejs/vine'
import { nfcText } from '#validators/support/nfc_text'
import { SHOP_LIMITS } from '#shared/constants/limits'
import { readableName } from '#shared/format/shop_name'

/*
 * A shop's name (01 AC-FR-SHOP-001-3), for `createOwnerShop` and `updateShopProfile`: trimmed NFC
 * text of 2 to 60 characters that a reader can see (`readableName`), else 422 `invalid_character`.
 */
const readable = vine.createRule((value, _options, field) => {
  if (typeof value !== 'string' || !field.isValid || readableName(value)) return
  field.report(
    'The {{ field }} field has a character that is not allowed',
    'invalidCharacter',
    field
  )
})

export const shopName = () => nfcText(SHOP_LIMITS.name).use(readable())
