/*
 * How the shop sees a signed-in customer in chat (docs/07 §5.2 rule 5; openapi `ShopConversation`
 * `customer.display_name`; 01 FR-SHOP-015; chat part C2): the first word of `users.full_name`, a
 * space, the first letter of its last word and a full stop. It is made on each read from the
 * name and never stored, and the shop never learns more of the customer than this: the least a
 * pre-sale chat needs, since the shop sees a recipient's full name on its own orders anyway.
 *
 * - "Ram Bahadur Thapa" gives "Ram T.", and "राम थापा" gives "राम था.": the letter is the first
 *   grapheme of the last word, the unit a reader sees as one letter, not the first code point
 *   (the Devanagari "था" is a consonant and a vowel sign, two code points and one grapheme).
 * - A name of one word stays as it is ("Cher"), since there is no last word to abbreviate.
 * - Extra spaces between and around the words are ignored.
 * - No name, an empty one or one of spaces only gives "Customer": an anonymised account has no
 *   `full_name` (04a §3.1).
 */

export const ANONYMOUS_CUSTOMER_NAME = 'Customer'

// The locale only picks the rules for words; grapheme boundaries follow the text.
const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' })

export function customerDisplayName(fullName: string | null): string {
  const words = (fullName ?? '').split(/\s+/u).filter((word) => word !== '')
  if (words.length === 0) return ANONYMOUS_CUSTOMER_NAME
  if (words.length === 1) return words[0]
  const [initial] = graphemes.segment(words[words.length - 1])
  // A word is never empty, so it has a first grapheme; the guard is for the type.
  if (!initial) return words[0]
  return `${words[0]} ${initial.segment}.`
}
