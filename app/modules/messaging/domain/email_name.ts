/*
 * How a name that a stranger typed may appear in an email to a shop (docs/07 §5.2 rule 6; docs/06
 * §13.8 "Reply emails"; chat part C4): a guest's typed name, and an account's, which anyone could
 * type at sign-up. Nothing checks either, and mail programs turn text that looks like a link, an
 * address or a phone number into one a reader can press. So the email prints such a name as "A
 * guest" or "A customer", and the words come from the catalog, not from here: `nameInEmail`
 * answers the name to print, or null.
 *
 * - The name is cleaned first, whoever typed it (`cleanedForEmail`): control characters, line
 *   breaks and every kind of space become one space, and every default-ignorable character is
 *   dropped (zero-width spaces, the bidirectional marks and overrides, which could reorder the
 *   line around the name, the soft hyphen, the combining grapheme joiner, the variation selectors,
 *   tag characters), with private-use and unassigned ones and the blank fillers. The zero-width
 *   joiner and non-joiner stay, since Devanagari conjuncts and other scripts need them. A name
 *   with no letter or digit left, such as one made of invisible characters only, gives null.
 * - A dot that ends an initial or a short title and has a name after it gets a space: `D.B.Thapa`
 *   and `Md.Rahim` are printed `D. B. Thapa` and `Md. Rahim`, `डा.राम` as `डा. राम`. The segment is
 *   one capital letter with at most one more letter, or one letter of a script without capitals
 *   with its marks, at the start, after a space or after another such dot, and what follows the dot
 *   is a capital letter or a letter of a script without capitals. Initials are how Nepali names
 *   are written, and no mail program makes a link of text with a space after its dot.
 * - What looks like a link, an address or a number is then judged on a copy that is also folded by
 *   NFKC (full-width letters, dots and digits become plain ones), with the ideographic full stops
 *   read as dots and the joiners dropped, so that none of those hides it. Any one of these gives
 *   null: a scheme and `//`, `mailto:`, `tel:` and the like, `www.`, a dot with any character but
 *   a space or a dot before it and two or more letters or marks after it (`evil.com`, `t.me/x`,
 *   `सीता.com`, `सीता.भारत`), an `@` between two characters, and seven digits or more anywhere in
 *   the name, of any script, however they are separated (`(984) 123 4567`, `९८४१-२३४५६७`).
 * - "Dr. Sita Rai" and "सीता श्रेष्ठ" are none of those and stay as typed. A dot between two words
 *   that is no initial, such as "J.smith" or "Ram.Thapa", reads as a domain and is printed as
 *   "A guest": a name is cheap to lose and a link in a shop's mail is not.
 */

// The characters that a reader sees as nothing, or as a gap: spaces of every kind and the blank fillers.
const GAPS = /[\p{Cc}\p{Z}\u115F\u1160\u3164\uFFA0\u2800]+/gu

// Default-ignorable (zero-width, direction marks, variation selectors, tags), format, private-use,
// surrogate and unassigned characters, which are invisible or unsafe in a line.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cs}\p{Cn}]/gu

const JOINERS = new Set(['\u200C', '\u200D'])

// The ideographic and full-width full stops that an address bar reads as a dot.
const FULL_STOPS = /[\u3002\uFF0E\uFF61\u2024]/gu

/*
 * An initial or a short title with its dot, at the start or after a space, when a name follows:
 * one capital letter and at most one more letter, or one letter of a script without capitals and
 * its marks, where letters that a Devanagari virama joins (`श्री`) count as one. One pass spaces the
 * first of a chain, which then follows a space, so `withSpacedInitials` goes on until none is left.
 */
const INITIAL = /(^| )((?:\p{Lu}\p{L}?|\p{Lo}(?:\u094D\p{Lo})*\p{M}*)\.)(?=[\p{Lu}\p{Lo}])/gu

const LOOKS_LIKE = [
  // A scheme and `//`, or the schemes that open an app.
  /[a-z][a-z0-9+.-]*:\/\//iu,
  /\b(?:mailto|tel|sms|callto|javascript|data):/iu,
  // `www.`, and a dot after anything but a space or a dot with two or more letters or marks after it.
  /\bwww\./iu,
  /[^\s.]\.[\p{L}\p{M}]{2,}/u,
  // An address: an `@` with something on each side.
  /[^\s@]@[^\s@]/u,
]

// A phone number has no one shape, so it is counted: seven digits of any script, wherever they are.
const DIGITS = /\p{Nd}/gu
const NUMBER_DIGITS = 7

// A name, a title or a shop's name as an email may print it: no line break, no direction mark, no invisible character.
export function cleanedForEmail(text: string) {
  return text
    .replaceAll(GAPS, ' ')
    .replaceAll(INVISIBLE, (character) => (JOINERS.has(character) ? character : ''))
    .replaceAll(/ {2,}/g, ' ')
    .trim()
}

function withSpacedInitials(text: string) {
  let spaced = text
  for (;;) {
    const next = spaced.replace(INITIAL, '$1$2 ')
    if (next === spaced) return spaced
    spaced = next
  }
}

// The name as an email may print it, or null: it has nothing visible, or it looks like a link, an address or a number.
export function nameInEmail(name: string): string | null {
  const text = withSpacedInitials(cleanedForEmail(name))
  if (!/[\p{L}\p{N}]/u.test(text)) return null
  const probe = text.normalize('NFKC').replaceAll(FULL_STOPS, '.').replaceAll(INVISIBLE, '')
  const digits = probe.match(DIGITS)?.length ?? 0
  return digits >= NUMBER_DIGITS || LOOKS_LIKE.some((pattern) => pattern.test(probe)) ? null : text
}
