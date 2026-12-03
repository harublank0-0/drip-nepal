import { createHmac, timingSafeEqual } from 'node:crypto'
import { ORDER_LINK_TOKEN_PATTERN } from '#shared/constants/orders'

/*
 * The signed tracking link of a guest's order (01 §4.7: "the confirmation email
 * may carry a link with a signed token"; 07 §4.6; R1-S part 5b). The order-placed
 * email to a guest carries `/track/open/{token}`, which opens the order's
 * tracking page in any browser (`TrackController.open`) until the token expires.
 *
 * - The token is `{number}.{exp}.{sig}`: the order number, the expiry in whole
 *   epoch seconds and the signature, the HMAC-SHA256 with `HMAC_KEY_ORDER_LINK`
 *   (config/crypto.ts `hmacKeys.orderLink`, a key of its own, docs/07 §5.5) of
 *   `order-link:v1|{number}|{exp}`, in unpadded base64url (43 characters). The
 *   `order-link:v1` prefix binds the signature to this use and this format. It
 *   holds no personal data: the number is printed in the email anyway, and
 *   nothing else of the order is in it.
 * - It is valid for `ORDER_LINK_DAYS` after the order is placed
 *   (`orderLinkExpiry`), the same token for every send of the email, since it
 *   depends only on the order. Nothing is stored, so a link cannot be revoked
 *   one by one: rotating the key ends every link at once.
 * - `verifyOrderLink` gives the number of a token whose shape is
 *   `ORDER_LINK_TOKEN_PATTERN`, whose signature is the one this key gives (the
 *   canonical base64url text, compared in constant time, so a 43rd character
 *   whose two spare bits differ is refused), and whose expiry is still ahead;
 *   anything else is null. Whether such an order exists, and has no account, is
 *   the caller's read.
 */

// [Assumption A-68] The link works for 90 days after the order is placed.
export const ORDER_LINK_DAYS = 90

const DAY_MS = 24 * 60 * 60 * 1000

const SIGNED_PREFIX = 'order-link:v1'

// The signature of `number` and `exp` (the expiry's digits as the token carries them).
function signatureOf(key: Buffer, number: string, exp: string): string {
  return createHmac('sha256', key).update(`${SIGNED_PREFIX}|${number}|${exp}`).digest('base64url')
}

export function orderLinkExpiry(placedAt: Date): Date {
  return new Date(placedAt.getTime() + ORDER_LINK_DAYS * DAY_MS)
}

export function signOrderLink(key: Buffer, number: string, expiresAt: Date): string {
  const exp = String(Math.floor(expiresAt.getTime() / 1000))
  return `${number}.${exp}.${signatureOf(key, number, exp)}`
}

// The order number of a valid, unexpired token, else null. Exactly at the expiry it has expired.
export function verifyOrderLink(key: Buffer, token: string, now: Date): string | null {
  if (!ORDER_LINK_TOKEN_PATTERN.test(token)) return null
  const [number, exp, signature] = token.split('.')
  const given = Buffer.from(signature, 'utf8')
  const wanted = Buffer.from(signatureOf(key, number, exp), 'utf8')
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null
  if (Number(exp) * 1000 <= now.getTime()) return null
  return number
}
