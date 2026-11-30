import { createHash, randomBytes } from 'node:crypto'

/*
 * The guest cart's token (docs/04a §10.1; 01 AC-FR-CART-001-1; 07 §4.6).
 * 32 random bytes travel as base64url without padding, 43 characters, in the
 * httpOnly cookie `dripnepal_cart`; the cart stores only the SHA-256 of the
 * 32 bytes (`carts.guest_token_hash`), so neither the token nor the session
 * ID is stored (RF-19). 256 bits cannot be guessed, so a plain hash is
 * enough (04a §10.1).
 *
 * A cookie value that is not exactly such a token is treated as absent.
 * The last base64url character of 32 bytes carries only 4 bits, so a
 * 43-character value with other bits set decodes to the same bytes as the
 * token it imitates; the round trip below refuses it, so one cart has one
 * cookie value.
 */
export const GUEST_CART_COOKIE = 'dripnepal_cart'

export function newGuestToken(): string {
  return randomBytes(32).toString('base64url')
}

// The 32 bytes of a well-formed token, else null.
function guestTokenBytes(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value.length !== 43) return null
  const bytes = Buffer.from(value, 'base64url')
  return bytes.length === 32 && bytes.toString('base64url') === value ? bytes : null
}

// `carts.guest_token_hash` for a token, or null when the value is not a well-formed token.
export function guestTokenHash(value: unknown): Buffer | null {
  const bytes = guestTokenBytes(value)
  return bytes ? createHash('sha256').update(bytes).digest() : null
}

/*
 * The idempotency scope of a guest's `placeOrder` (docs/06 §7.1, 04a §15.2;
 * R1-S part 4f-ii): a guest has no user ID, so the key is scoped by the cart
 * cookie, and a retry from the same cookie shares one scope. It is `guest:` and
 * the hex SHA-256 of `idempotency_scope:` followed by the token's hash, 64
 * lowercase hex characters (`idempotency_keys_actor_scope_check`). The prefix
 * keeps the value from being `carts.guest_token_hash`, so the stored scope is
 * not the cart's lookup key.
 */
export function guestActorScope(tokenHash: Buffer): string {
  const scope = createHash('sha256').update('idempotency_scope:').update(tokenHash).digest('hex')
  return `guest:${scope}`
}
