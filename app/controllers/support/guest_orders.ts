import type { HttpContext } from '@adonisjs/core/http'
import { SESSION_KEYS } from '#controllers/support/session'

/*
 * The guest orders of a browser session (docs/05 §4.1; 06 §13.4; 07 §4.6; 02
 * AC-J05-01, J-07; R1-S parts 4g-i and 5a). A guest has no account to own an
 * order, so the session holds two lists of order numbers, and each key means one
 * thing. HTTP layer only, because it holds `ctx` (09 §3.4).
 *
 * - `SESSION_KEYS.guestOrders` (`guest_orders`): the orders this browser PLACED.
 *   `placeOrder` records the number of every 201 it answers a guest
 *   (`rememberGuestOrder`; a replay's too, so a retry from a new session still
 *   reaches the page). The order-complete page `/checkout/complete/{number}`
 *   (`guestMayRead`), the checkout page's recovery (`guestOrderNumbers`, which
 *   `recentPlacedOrder` searches for the guest's newest order; R1-S part
 *   4g-iii-a) and the tracking page read it.
 * - `SESSION_KEYS.trackedOrders` (`tracked_orders`): the orders this browser
 *   LOOKED UP, by number and phone (`lookupOrder`, R1-S part 5a) or by the
 *   signed link of a guest's order email (`/track/open/{token}`, part 5b):
 *   both record the number (`rememberTrackedOrder`), and only the tracking page `/track/{number}`
 *   (`trackedMayRead`) and, since chat part C3, a guest's chat read it (`trackedOrderNumbers`: the
 *   order a guest attaches to a chat, and the card's link to the tracking page). A lookup proves
 *   that the buyer knows the number and the phone, not that this browser placed the order, so it
 *   never opens the order-complete page or the checkout recovery, and it never pushes a placed
 *   order off the first list.
 * - Each list is the newest `GUEST_ORDERS_KEPT` numbers, oldest first
 *   (`withGuestOrder`). A value that is not an array of strings counts as
 *   empty, so a stored value of another shape never grants or breaks anything.
 * - `startSession` forgets both keys at sign-in, so an account never reads a
 *   guest order through a list; `logOut` clears the whole session.
 */
export const GUEST_ORDERS_KEPT = 5

type ListKey = typeof SESSION_KEYS.guestOrders | typeof SESSION_KEYS.trackedOrders

const isNumbers = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')

// The list a session holds, or an empty one when the stored value is anything else.
const numbersOf = (stored: unknown): string[] => (isNumbers(stored) ? stored : [])

/*
 * The list after `number` is recorded: it moves to the end when it is already
 * there, and only the newest `GUEST_ORDERS_KEPT` stay.
 */
export function withGuestOrder(stored: unknown, number: string): string[] {
  const numbers = [...numbersOf(stored).filter((entry) => entry !== number), number]
  return numbers.slice(-GUEST_ORDERS_KEPT)
}

const listOf = (ctx: HttpContext, key: ListKey): string[] => numbersOf(ctx.session.get(key))

function remember(ctx: HttpContext, key: ListKey, number: string) {
  ctx.session.put(key, withGuestOrder(ctx.session.get(key), number))
}

// After a guest's `placeOrder` answered 201 for `number`.
export function rememberGuestOrder(ctx: HttpContext, number: string) {
  remember(ctx, SESSION_KEYS.guestOrders, number)
}

// After a hit of `lookupOrder`, or a valid tracking link, for `number`.
export function rememberTrackedOrder(ctx: HttpContext, number: string) {
  remember(ctx, SESSION_KEYS.trackedOrders, number)
}

// The numbers this session placed, oldest first; none for a session that placed no order.
export function guestOrderNumbers(ctx: HttpContext): string[] {
  return listOf(ctx, SESSION_KEYS.guestOrders)
}

// The numbers this session looked up, oldest first; none for a session that looked up no order.
export function trackedOrderNumbers(ctx: HttpContext): string[] {
  return listOf(ctx, SESSION_KEYS.trackedOrders)
}

// Whether this session placed the guest order `number`.
export function guestMayRead(ctx: HttpContext, number: string): boolean {
  return guestOrderNumbers(ctx).includes(number)
}

// Whether this session looked up the guest order `number`; for the tracking page only.
export function trackedMayRead(ctx: HttpContext, number: string): boolean {
  return listOf(ctx, SESSION_KEYS.trackedOrders).includes(number)
}
