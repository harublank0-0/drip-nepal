/*
 * The text of a chat message (docs/06 §13.8 "Text"; docs/04a §14.5,
 * `conversation_messages_message_check`; 01 FR-SHOP-015). The server trims it
 * and normalises it to NFC, then it must hold 1 to 2,000 characters, counted in
 * code points as PostgreSQL's `char_length` counts them, and no NUL, which
 * PostgreSQL refuses in text. The order matters, as for `nfcText`: NFC can make
 * a text longer (the Devanagari nukta letters U+0958 to U+095F are composition
 * exclusions and each becomes two code points), so the length is counted after
 * the normalising. Counting UTF-16 units instead would refuse an emoji text
 * that the column accepts, and counting before the normalising would let a text
 * through that the CHECK refuses, which answers 500 instead of 422.
 */

export const MESSAGE_BODY_MAX = 2000

// Why a text is refused: nothing left after trimming, over the maximum, or a NUL.
export type MessageBodyFault = 'empty' | 'too_long' | 'nul'

export type MessageBodyReading = { text: string } | { fault: MessageBodyFault }

export function readMessageBody(raw: string): MessageBodyReading {
  const text = raw.trim().normalize('NFC')
  if (text.includes('\u0000')) return { fault: 'nul' }
  if (text === '') return { fault: 'empty' }
  // A code point takes at most two UTF-16 units, so a text of more than twice
  // the maximum in units is too long without counting it.
  if (text.length > MESSAGE_BODY_MAX * 2 || [...text].length > MESSAGE_BODY_MAX) {
    return { fault: 'too_long' }
  }
  return { text }
}

// The text as stored, or null when `readMessageBody` refuses it.
export function normaliseMessageBody(raw: string): string | null {
  const reading = readMessageBody(raw)
  return 'text' in reading ? reading.text : null
}
