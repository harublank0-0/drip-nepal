import vine from '@vinejs/vine'
import { nfcText } from '#validators/support/nfc_text'
import { SHOP_LIMITS } from '#shared/constants/limits'

/*
 * A shop's name (01 AC-FR-SHOP-001-3), for `createOwnerShop` and `updateShopProfile`: trimmed NFC
 * text of 2 to 60 characters that a reader can see. A name is what customers know a seller by, on
 * its store, its products and their orders, and nothing makes it unique, so a character that shows
 * nothing or turns the text around it (a zero-width space, a direction override, a line break)
 * could make one shop's name look like another's, or like none: 422 `invalid_character`. The
 * zero-width joiner and non-joiner stay, since Devanagari conjuncts need them; a name without a
 * letter or a digit is refused too.
 */
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cs}\p{Cn}]/gu
const JOINERS = new Set(['\u200C', '\u200D'])

export function readableName(name: string): boolean {
  const hidden = name.match(HIDDEN) ?? []
  return hidden.every((character) => JOINERS.has(character)) && /[\p{L}\p{N}]/u.test(name)
}

const readable = vine.createRule((value, _options, field) => {
  if (typeof value !== 'string' || !field.isValid || readableName(value)) return
  field.report(
    'The {{ field }} field has a character that is not allowed',
    'invalidCharacter',
    field
  )
})

export const shopName = () => nfcText(SHOP_LIMITS.name).use(readable())
