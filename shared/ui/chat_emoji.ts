/*
 * The composer's emoji (docs/08 §3.1 "The ⋮ menu, blocks and emails in chat", §9.2; T-UI-081).
 * A fixed list with no joined sequences and no skin tones, so each is one or two code points and
 * the reader's own font draws it. `name` is its key in the catalog.
 */
export const CHAT_EMOJI = [
  { emoji: '🙂', name: 'chat.emoji.slightly_smiling' },
  { emoji: '😀', name: 'chat.emoji.grinning' },
  { emoji: '😂', name: 'chat.emoji.tears_of_joy' },
  { emoji: '😍', name: 'chat.emoji.heart_eyes' },
  { emoji: '🥰', name: 'chat.emoji.smiling_hearts' },
  { emoji: '😊', name: 'chat.emoji.smiling_eyes' },
  { emoji: '😉', name: 'chat.emoji.winking' },
  { emoji: '😢', name: 'chat.emoji.crying' },
  { emoji: '😮', name: 'chat.emoji.surprised' },
  { emoji: '😅', name: 'chat.emoji.grinning_sweat' },
  { emoji: '🤔', name: 'chat.emoji.thinking' },
  { emoji: '👍', name: 'chat.emoji.thumbs_up' },
  { emoji: '👎', name: 'chat.emoji.thumbs_down' },
  { emoji: '🙏', name: 'chat.emoji.folded_hands' },
  { emoji: '👏', name: 'chat.emoji.clapping' },
  { emoji: '👋', name: 'chat.emoji.waving' },
  { emoji: '❤️', name: 'chat.emoji.red_heart' },
  { emoji: '🔥', name: 'chat.emoji.fire' },
  { emoji: '🎉', name: 'chat.emoji.party_popper' },
  { emoji: '✨', name: 'chat.emoji.sparkles' },
  { emoji: '✅', name: 'chat.emoji.check_mark' },
  { emoji: '❌', name: 'chat.emoji.cross_mark' },
  { emoji: '📦', name: 'chat.emoji.package' },
  { emoji: '🛍️', name: 'chat.emoji.shopping_bags' },
] as const

export const EMOJI_COLUMNS = 8

/*
 * The text with `emoji` in place of what is selected from `start` to `end`, and the caret after
 * it. The offsets are UTF-16 units, as a textarea gives and takes them.
 */
export function insertEmoji(
  text: string,
  start: number,
  end: number,
  emoji: string
): { text: string; caret: number } {
  return { text: text.slice(0, start) + emoji + text.slice(end), caret: start + emoji.length }
}

/*
 * Where a key moves from the emoji at `index`, or null for a key that is not the grid's. Left and
 * Right run through the rows; nothing wraps from the last emoji to the first or between the bottom
 * and the top row.
 */
export function emojiStep(index: number, key: string): number | null {
  const last = CHAT_EMOJI.length - 1
  if (key === 'ArrowLeft') return Math.max(index - 1, 0)
  if (key === 'ArrowRight') return Math.min(index + 1, last)
  if (key === 'ArrowUp') return index >= EMOJI_COLUMNS ? index - EMOJI_COLUMNS : index
  if (key === 'ArrowDown') return index + EMOJI_COLUMNS <= last ? index + EMOJI_COLUMNS : index
  if (key === 'Home') return 0
  if (key === 'End') return last
  return null
}
