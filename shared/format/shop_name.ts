/*
 * Whether a shop's name is one a reader can see (01 AC-FR-SHOP-001-3): the server's rule
 * (`shopName`, app/validators/support/shop_name.ts), and the settings form's, which says what to do
 * about a character nobody can see.
 *
 * A name is what customers know a seller by, on its store, its products and their orders, and
 * nothing makes it unique, so a character that shows nothing or turns the text around it (a
 * zero-width space, a direction override, a line break) could make one shop's name look like
 * another's, or like none. The zero-width joiner and non-joiner stay, since Devanagari conjuncts
 * need them, and so does the selector that a phone's keyboard puts after a pictograph to show it in
 * colour. A name without a letter or a digit is refused too.
 */
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cs}\p{Cn}]/gu
const JOINERS = new Set(['\u200C', '\u200D'])
const EMOJI_STYLE = /(?<=\p{Extended_Pictographic})\uFE0F/gu

export function readableName(name: string): boolean {
  const hidden = name.replaceAll(EMOJI_STYLE, '').match(HIDDEN) ?? []
  return hidden.every((character) => JOINERS.has(character)) && /[\p{L}\p{N}]/u.test(name)
}
