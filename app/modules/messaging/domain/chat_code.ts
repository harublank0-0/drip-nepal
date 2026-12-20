import { randomInt, timingSafeEqual } from 'node:crypto'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'

/*
 * The 6-digit email code with which a guest proves an address (docs/07 §3.8 "Chat's email code";
 * 04a §14.7; 06 §13.8 "Email codes"; chat part C3). Six digits from `crypto.randomInt`, with
 * leading zeros kept, so the text is always six characters. The database holds only their
 * HMAC-SHA-256 under a key of its own, `HMAC_KEY_CHAT_CODE` (`hmacKeys.chatCode`): a million values
 * hide in no plain hash. The key is a parameter, so the functions are pure and a test can pass its
 * own. The comparison is `timingSafeEqual` on two hashes of the same length.
 */

// The code lives 10 minutes [Assumption A-72].
export const CHAT_CODE_LIFETIME_SECONDS = 10 * 60

// A code is tried at most five times, the right try included [Assumption A-72].
export const CHAT_CODE_MAX_TRIES = 5

// What a guest may send as the code: six digits, after trimming.
export const CHAT_CODE_PATTERN = /^[0-9]{6}$/

export function newChatCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0')
}

export function chatCodeHash(key: Buffer, code: string): Buffer {
  return keyedHash(key, code)
}

// Whether `code` is the one whose hash is `stored`, in constant time.
export function chatCodeMatches(key: Buffer, code: string, stored: Buffer): boolean {
  const wanted = chatCodeHash(key, code)
  return stored.length === wanted.length && timingSafeEqual(stored, wanted)
}
