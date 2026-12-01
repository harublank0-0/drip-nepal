import type { HttpContext } from '@adonisjs/core/http'
import { SESSION_KEYS } from '#controllers/support/session'

/*
 * The guest orders of a browser session (docs/05 §4.1; 06 §13.4; 02 AC-J05-01;
 * R1-S part 4g-i). A guest has no account to own an order, so the order-complete
 * page `/checkout/complete/{orderNumber}` lets a guest read an order only when
 * this session placed it: `placeOrder` records the number of every 201 it
 * answers a guest (a replay's too, so a retry from a new session still reaches
 * the page), and the page reads the list. HTTP layer only, because it holds
 * `ctx` (09 §3.4).
 *
 * - The list is the newest `GUEST_ORDERS_KEPT` numbers, oldest first, kept in
 *   the session under `SESSION_KEYS.guestOrders`. A value that is not an array
 *   of strings counts as empty, so a stored value of another shape never
 *   grants or breaks anything. `guestOrderNumbers` reads it for the checkout
 *   page's recovery (`recentPlacedOrder`, R1-S part 4g-iii-a), which looks
 *   among these numbers for the guest's newest order.
 * - `startSession` forgets the key at sign-in, so an account never reads a
 *   guest order through the list; `logOut` clears the whole session.
 */
export const GUEST_ORDERS_KEPT = 5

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

export function rememberGuestOrder(ctx: HttpContext, number: string) {
  ctx.session.put(
    SESSION_KEYS.guestOrders,
    withGuestOrder(ctx.session.get(SESSION_KEYS.guestOrders), number)
  )
}

// The numbers this session placed, oldest first; none for a session that placed no order.
export function guestOrderNumbers(ctx: HttpContext): string[] {
  return numbersOf(ctx.session.get(SESSION_KEYS.guestOrders))
}

// Whether this session placed the guest order `number`.
export function guestMayRead(ctx: HttpContext, number: string): boolean {
  return guestOrderNumbers(ctx).includes(number)
}
