import { createHmac, timingSafeEqual } from 'node:crypto'

/*
 * The two signed links of chat's reply emails (docs/07 §3.8 "Chat's emailed links"; 06 §13.8
 * "Reply emails"; 04a §14.8; chat part C4). Each token is an ID, for one kind an expiry, and a
 * signature: the HMAC-SHA-256 under `HMAC_KEY_CHAT_LINK` (`hmacKeys.chatLink`, a key of its own,
 * docs/07 §5.5) of a text that names the use, in unpadded base64url (43 characters). The key is a
 * parameter, so the functions are pure and a test can pass its own, as `order_link.ts` does.
 *
 * - The open link, `/messages/open/{token}`, is `{conversation_id}.{exp}.{sig}`, `exp` in whole
 *   epoch seconds, signed over `chat-link:v1|open|{conversation_id}|{exp}`. It lives
 *   `CHAT_LINK_DAYS` from the claim of the email (`chatLinkExpiry`), so every attempt of one email
 *   carries the same token. What it opens is the caller's rule (04a §14.8, 07 §4.6), not this file's:
 *   `verifyChatLink` hands out `expiresAt` as signed, and the caller never opens the chat for longer
 *   than `CHAT_LINK_DAYS` from the press, whatever `exp` says.
 * - The stop link, `/messages/emails/{token}`, is `c.{conversation_id}.{sig}` for the customer's
 *   side and `s.{shop_id}.{sig}` for the shop's, signed over `chat-link:v1|stop|c|{id}` or
 *   `chat-link:v1|stop|s|{id}`. It has no expiry: an unsubscribe link that has died is worse than
 *   one that lives (07 §3.8 "Residuals" says what its holder can do).
 * - The signed text names the use, so an open token stops nothing and a stop token opens nothing,
 *   and the stop text names the side, so a customer's token is none for a shop.
 * - Whatever does not fit exactly is no token: IDs are in lower case, `exp` has 1 to 11 digits, the
 *   signature is the canonical text this key gives (compared in constant time, so a 43rd
 *   character whose two spare bits differ is refused), and an open token at or past its expiry has
 *   expired. Whether the conversation or the shop exists is the caller's read.
 */

// [Assumption A-73] An emailed link opens the chat for 7 days after the email was claimed.
export const CHAT_LINK_DAYS = 7

export type StopTarget =
  | { side: 'customer'; conversationId: string }
  | { side: 'shop'; shopId: string }

const DAY_MS = 24 * 60 * 60 * 1000

const SIGNED_PREFIX = 'chat-link:v1'

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.source
const SIGNATURE = /[A-Za-z0-9_-]{43}/.source
const OPEN_TOKEN = new RegExp(String.raw`^(${UUID})\.(\d{1,11})\.(${SIGNATURE})$`)
const STOP_TOKEN = new RegExp(String.raw`^([cs])\.(${UUID})\.(${SIGNATURE})$`)

// The signature of `text`, the part of the signed text after the prefix, under `key`.
function signatureOf(key: Buffer, text: string): string {
  return createHmac('sha256', key).update(`${SIGNED_PREFIX}|${text}`).digest('base64url')
}

// Whether `given` is exactly the text `wanted`, in constant time; both are 43 ASCII characters.
function sameSignature(given: string, wanted: string): boolean {
  const left = Buffer.from(given, 'utf8')
  const right = Buffer.from(wanted, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

export function chatLinkExpiry(claimedAt: Date): Date {
  return new Date(claimedAt.getTime() + CHAT_LINK_DAYS * DAY_MS)
}

export function signChatLink(key: Buffer, conversationId: string, expiresAt: Date): string {
  const exp = String(Math.floor(expiresAt.getTime() / 1000))
  return `${conversationId}.${exp}.${signatureOf(key, `open|${conversationId}|${exp}`)}`
}

// The conversation and expiry of a valid, unexpired open token, else null. At the expiry it has expired.
export function verifyChatLink(
  key: Buffer,
  token: string,
  now: Date
): { conversationId: string; expiresAt: Date } | null {
  const match = OPEN_TOKEN.exec(token)
  if (!match) return null
  const [, conversationId, exp, signature] = match
  if (!sameSignature(signature, signatureOf(key, `open|${conversationId}|${exp}`))) return null
  const expiresAt = new Date(Number(exp) * 1000)
  if (expiresAt.getTime() <= now.getTime()) return null
  return { conversationId, expiresAt }
}

export function signStopLink(key: Buffer, target: StopTarget): string {
  const [kind, id] =
    target.side === 'customer' ? ['c', target.conversationId] : ['s', target.shopId]
  return `${kind}.${id}.${signatureOf(key, `stop|${kind}|${id}`)}`
}

// What a valid stop token stops the emails of, else null. It never expires.
export function verifyStopLink(key: Buffer, token: string): StopTarget | null {
  const match = STOP_TOKEN.exec(token)
  if (!match) return null
  const [, kind, id, signature] = match
  if (!sameSignature(signature, signatureOf(key, `stop|${kind}|${id}`))) return null
  return kind === 'c' ? { side: 'customer', conversationId: id } : { side: 'shop', shopId: id }
}
