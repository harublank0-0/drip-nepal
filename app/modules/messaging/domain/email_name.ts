/*
 * How a name that a guest typed may appear in an email to a shop (docs/07 §5.2 rule 6; docs/06
 * §13.8 "Reply emails"; chat part C4). A guest's name is text from a stranger: nothing checks it
 * (07 §4.6), and mail programs turn text that looks like a link, an address or a phone number
 * into one a reader can press. So the email prints such a name as "A guest", and the words
 * come from the catalog, not from here: this function answers the name to print, or null.
 *
 * - The name is cleaned first, for every reader and for the test below: control characters, line
 *   breaks and every kind of space become one space, and the invisible characters that carry no
 *   letter are dropped (zero-width spaces, the bidirectional marks and overrides, which could
 *   reorder the line around the name, the soft hyphen, tag characters and the blank fillers). The
 *   zero-width joiner and non-joiner stay, since Devanagari conjuncts and other scripts need them.
 *   A name with no letter or digit left, such as one made of invisible characters only, gives null.
 * - What looks like a link, an address or a number is judged on a copy that is also folded by
 *   NFKC (full-width letters, dots and digits become plain ones), with the ideographic full stops
 *   read as dots and the joiners dropped, so that none of those hides it. Any one of these gives null:
 *   a scheme and `//`, `mailto:`, `tel:` and the like, `www.`, a dot between a word and two or
 *   more letters (`evil.com`, `bit.ly/x`), an `@` between two characters, and seven digits or
 *   more anywhere in the name, of any script, however they are separated (`(984) 123 4567`,
 *   `९८४१-२३४५६७`).
 * - "S.K. Rai", "Dr. Sita Rai" and "सीता श्रेष्ठ" are none of those and stay. A dot between two
 *   words with no space, such as "J.Smith", reads as a domain and is printed as "A guest": a name
 *   is cheap to lose and a link in a shop's mail is not.
 */

// The characters that a reader sees as nothing, or as a gap: spaces of every kind and the blank fillers.
const GAPS = /[\p{Cc}\p{Z}\u115F\u1160\u3164\uFFA0\u2800]+/gu

// Format, private-use, surrogate and unassigned characters, which are invisible or unsafe in a line.
const INVISIBLE = /[\p{Cf}\p{Co}\p{Cs}\p{Cn}]/gu

const JOINERS = new Set(['\u200C', '\u200D'])

// The ideographic and full-width full stops that an address bar reads as a dot.
const FULL_STOPS = /[\u3002\uFF0E\uFF61\u2024]/gu

const LOOKS_LIKE = [
  // A scheme and `//`, or the schemes that open an app.
  /[a-z][a-z0-9+.-]*:\/\//iu,
  /\b(?:mailto|tel|sms|callto|javascript|data):/iu,
  // `www.`, and a word, a dot and two or more letters: `evil.com`, `bit.ly/x`. One letter after the dot is an initial.
  /\bwww\./iu,
  /[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.[\p{L}\p{M}]{2,}/u,
  // An address: an `@` with something on each side.
  /[^\s@]@[^\s@]/u,
]

// A phone number has no one shape, so it is counted: seven digits of any script, wherever they are.
const DIGITS = /\p{Nd}/gu
const NUMBER_DIGITS = 7

function cleaned(name: string) {
  return name
    .replaceAll(GAPS, ' ')
    .replaceAll(INVISIBLE, (character) => (JOINERS.has(character) ? character : ''))
    .replaceAll(/ {2,}/g, ' ')
    .trim()
}

// The name as an email may print it, or null: it has nothing visible, or it looks like a link, an address or a number.
export function guestNameInEmail(name: string): string | null {
  const text = cleaned(name)
  if (!/[\p{L}\p{N}]/u.test(text)) return null
  const probe = text
    .normalize('NFKC')
    .replaceAll(FULL_STOPS, '.')
    .replaceAll(/[\u200C\u200D]/g, '')
  const digits = probe.match(DIGITS)?.length ?? 0
  return digits >= NUMBER_DIGITS || LOOKS_LIKE.some((pattern) => pattern.test(probe)) ? null : text
}
