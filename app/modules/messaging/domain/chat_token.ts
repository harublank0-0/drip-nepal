import { createHash, randomBytes } from 'node:crypto'

/*
 * The guest chat cookie's token (docs/07 §3.2 "The chat cookie"; 04a §14.6; chat part C3). It is
 * the cart token's pattern, written again here because `messaging` may not import `cart`
 * (docs/09 §2.2): 32 random bytes travel as base64url without padding, 43 characters, in the
 * httpOnly cookie `dn_chat` (`chatCookieName` says under which name), and
 * `chat_visitors.token_hash` holds only the SHA-256 of the 32 bytes. 256 bits cannot be guessed,
 * so a plain hash is enough.
 *
 * A cookie value that is not exactly such a token counts as no cookie. The last base64url
 * character of 32 bytes carries only 4 bits, so a 43-character value with other bits set decodes
 * to the same bytes as the token it imitates; the round trip below refuses it, so one browser has
 * one cookie value.
 */

/*
 * The cookie's name (docs/07 §3.2): `__Host-dn_chat` where cookies are `Secure`, in staging and
 * production, and `dn_chat` in development and test, which run over plain HTTP. A browser takes a
 * `__Host-` cookie only over HTTPS, with `Secure`, `Path=/` and no `Domain`, so neither a sibling
 * subdomain nor an answer over plain HTTP can plant one. Only the name in force is read.
 */
export function chatCookieName(secure: boolean): '__Host-dn_chat' | 'dn_chat' {
  return secure ? '__Host-dn_chat' : 'dn_chat'
}

// How long the cookie lasts, and so how long a guest finds their chats again [Assumption A-71].
export const CHAT_COOKIE_DAYS = 365

export function newChatToken(): string {
  return randomBytes(32).toString('base64url')
}

// `chat_visitors.token_hash` for a token, or null when the value is not a well-formed token.
export function chatTokenHash(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value.length !== 43) return null
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.length !== 32 || bytes.toString('base64url') !== value) return null
  return createHash('sha256').update(bytes).digest()
}
