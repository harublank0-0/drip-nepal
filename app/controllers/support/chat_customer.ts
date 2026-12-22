import type { HttpContext } from '@adonisjs/core/http'
import { runtime } from '#config/runtime'
import { DomainError } from '#exceptions/domain_error'
import { guestOrderNumbers, trackedOrderNumbers } from '#controllers/support/guest_orders'
import { touchChatVisitor } from '#modules/messaging/actions/touch_chat_visitor'
import {
  CHAT_COOKIE_DAYS,
  chatCookieName,
  chatTokenHash,
  newChatToken,
  visitorByTokenHash,
  type ChatCustomer,
} from '#modules/messaging/queries'
import { errorLogFields } from '#modules/platform/log_fields'
import {
  clientNetwork,
  rateLimitKey,
  rateLimiter,
  type RateLimitName,
} from '#modules/platform/rate_limits'
import type { CardReader } from '#transformers/messaging/item_card_json'

/*
 * Who the customer of a chat call is, and the guest's cookie (docs/06 §13.8 "Guests", §9.1;
 * docs/07 §3.2 "The chat cookie", §4.6; chat part C3). The cookie `dn_chat` holds the raw token,
 * 43 base64url characters, which needs no encoding and is not encrypted or signed: 256 random
 * bits are the secret, and only their hash is stored (`chat_visitors.token_hash`). It is
 * `httpOnly`, `SameSite=Lax`, `Secure` where the session cookie is (`runtime.secureCookies`) and
 * lasts 12 months, renewed by each guest write that succeeds. Where it is `Secure` its name is
 * `__Host-dn_chat`, with `Path=/` and no `Domain`, and only the name in force is read (the one
 * place that says which is `cookieName` below). It is read and written with `plainCookie` and no
 * encoding, as the cart's cookie is.
 *
 * The caller is the signed-in user, whatever cookie the browser holds: the cookie is not even
 * read then. Without a user it is the browser that a well-formed cookie names, found by one read
 * of `chat_visitors`; no read at all without a well-formed cookie. A token that no row holds
 * (not used yet, made up, or its row deleted) names nobody, and its cookie is neither cleared nor
 * replaced, since the server may have just drawn it.
 *
 * Two things clear the cookie, and each deletes the browser's row with it: a sign-in (`logIn`,
 * through `adoptGuestChatsAtSignIn` of controllers/support/chat_session.ts), which never fails
 * for it, and the guest's own `closeGuestChats`, whose failure is its answer. The session has
 * started by then, so `resolve` would take the user and not read the cookie: `heldChatTokenHash`
 * reads it, and this file stays the one place that knows the cookie's name.
 */
type HeldToken = { token: string; hash: Buffer }

// The cookie's name in this deployment (docs/07 §3.2).
const cookieName = () => chatCookieName(runtime.secureCookies)

// The well-formed token the request's cookie holds, or null: no cookie, or a value that is none.
function heldToken(ctx: HttpContext): HeldToken | null {
  const value: unknown = ctx.request.plainCookie(cookieName(), { encoded: false })
  const hash = chatTokenHash(value)
  return typeof value === 'string' && hash ? { token: value, hash } : null
}

async function resolve(
  ctx: HttpContext
): Promise<{ customer: ChatCustomer | null; held: HeldToken | null }> {
  const user = ctx.auth.user
  if (user) return { customer: { kind: 'user', userId: user.id }, held: null }
  const held = heldToken(ctx)
  if (!held) return { customer: null, held: null }
  const visitor = await visitorByTokenHash(held.hash)
  return {
    customer: visitor
      ? {
          kind: 'guest',
          visitorId: visitor.id,
          verifiedEmail: visitor.verifiedEmail,
          openedIds: visitor.openedIds,
        }
      : null,
    held,
  }
}

/*
 * The hash of the token the browser's cookie holds, or null when it holds none or a malformed one,
 * whoever the caller is: `logIn` asks it after the session has started, to forget the browser's
 * row (docs/07 §3.2 "Cleared at sign-in"). It reads no row and charges no limit.
 */
export function heldChatTokenHash(ctx: HttpContext): Buffer | null {
  return heldToken(ctx)?.hash ?? null
}

// The customer of the call, or null when it has none: no user and no known browser. It charges no
// limit.
export async function chatCustomer(ctx: HttpContext): Promise<ChatCustomer | null> {
  const { customer } = await resolve(ctx)
  return customer
}

/*
 * What `admitChatCaller` found: the customer, null for no user and no known browser, and the
 * well-formed token the browser holds, whether or not a row names it (null for a signed-in user,
 * who is not asked for it). A guest write renews the cookie with this token.
 */
export type ChatCaller = { customer: ChatCustomer | null; token: string | null }

const charge = (name: RateLimitName, key: string) =>
  rateLimiter(name).consume(rateLimitKey(name, key))

/*
 * The caller of one of the customer's chat operations and what the call costs, first thing in each
 * controller method (docs/06 §9.1, §13.8 "Guests"). A signed-in user takes `api_user` from the API
 * limits middleware and no guest point, whatever cookie the browser holds. A guest whose cookie
 * names a known browser takes a point of `chat_guest` on the hex of the token's hash; everyone else
 * without a user, a made-up or malformed or absent cookie, takes one of `chat_guest_ip` on the
 * client network, so a token the client chooses is never a new bucket. The point is taken before
 * the call is refused for anything else, the 401 for a caller without a customer included, and past
 * the limit the call is 429. The 401 is the controller's, by `chatCustomerOf`.
 *
 * `knownBrowser` is the limit of a guest whose cookie names a known browser. A photo's view
 * (`viewChatPhoto`, chat part C5) passes `chat_photo_view`, which takes the place of `chat_guest`
 * and of `api_user` for that call (06 §9.1): the key is the same, the hex of the token's hash. A
 * browser that is not known takes `chat_guest_ip` for it too.
 */
export async function admitChatCaller(
  ctx: HttpContext,
  knownBrowser: 'chat_guest' | 'chat_photo_view' = 'chat_guest'
): Promise<ChatCaller> {
  const { customer, held } = await resolve(ctx)
  if (customer?.kind !== 'user') {
    if (customer && held) await charge(knownBrowser, held.hash.toString('hex'))
    else await charge('chat_guest_ip', clientNetwork(ctx.request.ip()))
  }
  return { customer, token: held?.token ?? null }
}

const unauthenticated = () =>
  new DomainError('UNAUTHENTICATED', { detail: 'Please log in to continue.' })

// The customer of an admitted call, else 401 `UNAUTHENTICATED`: neither a signed-in user nor a
// known guest browser.
export function chatCustomerOf(caller: ChatCaller): ChatCustomer {
  if (!caller.customer) throw unauthenticated()
  return caller.customer
}

/*
 * The answer to a guest's call that holds no well-formed cookie: a fresh token in the cookie with
 * the 401, and nothing written. The client sends the same call once more, now with the cookie
 * (docs/07 §3.2 "The chat cookie", "Set").
 */
export function freshCookieThen401(ctx: HttpContext): never {
  setChatCookie(ctx, newChatToken())
  throw unauthenticated()
}

// Sets the cookie, or renews its 12 months.
export function setChatCookie(ctx: HttpContext, token: string) {
  ctx.response.plainCookie(cookieName(), token, {
    encode: false,
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: runtime.secureCookies,
    maxAge: CHAT_COOKIE_DAYS * 24 * 60 * 60,
  })
}

// Drops the cookie with the attributes it was set with, which a `__Host-` cookie needs (07 §3.2).
// `logIn` does, always, and `closeGuestChats` once its delete has succeeded.
export function clearChatCookie(ctx: HttpContext) {
  ctx.response.clearCookie(cookieName(), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: runtime.secureCookies,
  })
}

/*
 * After a guest's chat write succeeded (`startConversation`, `sendMessage`, `markConversationRead`,
 * `blockConversation`, `unblockConversation`, `setConversationEmails`, `requestChatCode`,
 * `verifyChatCode` and `openChatLink`; docs/07 §3.2): the cookie is renewed with the same token for
 * 12 months, and the browser's `last_seen_at` moves, at most once a day (docs/04a §14.6). A refused
 * write and a read renew nothing, and a signed-in user has no chat cookie. A failure to move
 * `last_seen_at` never fails the write: the error's class and SQLSTATE are logged, never a value.
 */
export async function renewChatCookie(ctx: HttpContext, caller: ChatCaller) {
  const { customer, token } = caller
  if (customer?.kind !== 'guest' || token === null) return
  setChatCookie(ctx, token)
  try {
    await touchChatVisitor(customer.visitorId)
  } catch (error) {
    ctx.logger.warn(
      { event: 'chat.visitor_touch_failed', ...errorLogFields(error) },
      'the chat browser was not marked as seen'
    )
  }
}

/*
 * The guest orders this browser's session may attach to a chat and open from a card: the numbers it
 * placed and the ones it looked up (docs/07 §3.2; 06 §13.8 "Guests", "Item cards"), newest last in
 * each list. `startConversation` checks an `order` item against them, and an order card links
 * `/track/{orderNumber}` only while the number is still in them.
 */
export function sessionOrderNumbers(ctx: HttpContext): string[] {
  return [...guestOrderNumbers(ctx), ...trackedOrderNumbers(ctx)]
}

// Who reads the order cards of a customer's answer: the reader's own orders and pages decide their
// `url`.
export function chatCardReader(ctx: HttpContext, customer: ChatCustomer): CardReader {
  return customer.kind === 'user'
    ? { side: 'customer', userId: customer.userId }
    : { side: 'guest', trackable: new Set(sessionOrderNumbers(ctx)) }
}
