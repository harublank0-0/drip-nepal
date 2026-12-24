import type { HttpContext } from '@adonisjs/core/http'
import { runtime } from '#config/runtime'
import { InvariantViolation } from '#exceptions/programming_errors'
import {
  CART_LIFETIME_DAYS,
  GUEST_CART_COOKIE,
  guestTokenHash,
  newGuestToken,
  type CartOwner,
} from '#modules/cart/queries'

/*
 * The guest cart's cookie (docs/04a §10.1; 01 AC-FR-CART-001-1; 06 §13.4).
 * `dripnepal_cart` holds the raw token, 43 base64url characters, which needs
 * no encoding and is not encrypted or signed: 256 random bits are the
 * secret, and only their hash is stored. It is `httpOnly`, `SameSite=Lax`,
 * `Secure` where the session cookie is (staging and production,
 * `runtime.secureCookies`) and lasts 30 days, renewed by every guest write.
 * It is read and written with `plainCookie` and no encoding, as the theme
 * cookie is read (app/middleware/inertia_middleware.ts).
 */
export type GuestToken = { token: string; hash: Buffer }

// The caller's token, or null when there is no cookie or it is not a well-formed token.
export function readGuestToken(ctx: HttpContext): GuestToken | null {
  const value: unknown = ctx.request.plainCookie(GUEST_CART_COOKIE, { encoded: false })
  const hash = guestTokenHash(value)
  return typeof value === 'string' && hash ? { token: value, hash } : null
}

/*
 * Whose cart a page reads (docs/07 §4.6; R1-S part 4c): a signed-in user's
 * own, else the guest cookie's. Null for a guest without a well-formed
 * cookie, who has no cart to read. It only reads: no cart is made and no
 * cookie set. `ctx.auth` may be missing on a page rendered before the auth
 * middleware ran (a 404 page), which then reads as a guest. On a page of a store of its own
 * (`ctx.store`, store part S3b) it is their cart in that store.
 */
export function readCartOwner(ctx: HttpContext): CartOwner | null {
  const { auth, store } = ctx as Partial<HttpContext>
  const shopId = store?.id ?? null
  if (auth?.user) return { kind: 'user', userId: String(auth.user.id), shopId }
  const held = readGuestToken(ctx)
  return held ? { kind: 'guest', tokenHash: held.hash, shopId } : null
}

// A token for a guest who has none yet; it only becomes a cart, and a cookie, when a write succeeds.
export function freshGuestToken(): GuestToken {
  const token = newGuestToken()
  const hash = guestTokenHash(token)
  if (!hash) throw new InvariantViolation('a generated guest token must be well formed')
  return { token, hash }
}

// Sets the cookie, or renews its 30 days.
export function setGuestCookie(ctx: HttpContext, token: string) {
  ctx.response.plainCookie(GUEST_CART_COOKIE, token, {
    encode: false,
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: runtime.secureCookies,
    maxAge: CART_LIFETIME_DAYS.guest * 24 * 60 * 60,
  })
}

/*
 * Drops the cookie of a token that names no active cart (an old token after
 * checkout or expiry, or a made-up one), so the browser's next cart read is
 * the free no-cookie path instead of another `cart_guest_ip` point (06 §9.1).
 * `logIn` clears it too, once the guest cart has merged into the user's
 * (`mergeGuestCartAtSignIn`, R1-S part 4b).
 */
export function clearGuestCookie(ctx: HttpContext) {
  ctx.response.clearCookie(GUEST_CART_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: runtime.secureCookies,
  })
}
