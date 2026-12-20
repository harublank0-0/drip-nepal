import { pinFor, type LocationPin } from '../location/pin.js'
import { ORDER_LIMITS } from '../constants/limits.js'
import type { Problem, ProblemItem } from '../api/problem.js'
import { toNepalMobileE164 } from '../format/phone.js'
import type { Money } from './cart_notices.js'

/*
 * The checkout page's rules (docs/08 §11.3 "At checkout", §11.4 "Outcomes of
 * 'Place order'", "Review step"; 02 J-05, AC-J05-06 to AC-J05-09, AC-J05-15,
 * AC-J05-17; R1-S part 4g-ii), pure so they are tested without a browser
 * (T-UI-017). The server decides every amount, problem and total: nothing here
 * derives one. This module reads what `quoteCheckout` answered (and what a 409
 * `PRICE_CHANGED` carries in its `quote` member, the same shape), says which
 * problems block "Place order" and which group a problem is about, compares two
 * quotes to find what changed, builds the exact `placeOrder` body, says what
 * each failed `placeOrder` or `quoteCheckout` means for the page, decides
 * whether an order the server lists is the one the customer asked for (R1-S part
 * 4g-iii-a: the "Checking your order…" panel and "This order was already placed"),
 * and tells the answers that mean a signed-in customer's session ended from a
 * guest's stale token (R1-S part 4g-iii-b: `sessionEnded`, `retryAfterRefresh`,
 * `retryIfSessionLives`).
 */
export type { Money }

// The quote as `quoteCheckout` answers it (docs/06 §13.4, §14.4; `quoteJson`).
export type QuoteLine = {
  cart_item_id: string
  title: string
  variant_label: string
  quantity: number
  unit_price: Money
  line_total: Money
}

export type QuoteShop = {
  shop: { slug: string; name: string }
  lines: QuoteLine[]
  items_subtotal: Money
  // Null for a group that cannot be delivered or has nothing to buy, with `total` and the estimate.
  shipping_fee: Money | null
  total: Money | null
  delivery_estimate_days: { min: number; max: number } | null
}

// An item of `problems[]`: the `errors[]` item shape of docs/06 §5.1.
export type QuoteProblem = { field: string; code: string; message: string }

export type Quote = {
  cart_version: number
  payment_methods: { method: string; available: boolean }[]
  shops: QuoteShop[]
  grand_total: Money
  problems: QuoteProblem[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

/*
 * Whether a value that came out of a problem's `quote` member has the shape the
 * page reads. A 409 `PRICE_CHANGED` carries one (06 §14.4 variant B); a body
 * that does not is treated as a refusal, so the page asks for a quote itself.
 */
export function isQuote(value: unknown): value is Quote {
  if (!isRecord(value)) return false
  const total = value.grand_total
  return (
    typeof value.cart_version === 'number' &&
    Array.isArray(value.shops) &&
    value.shops.every(
      (shop) => isRecord(shop) && isRecord(shop.shop) && Array.isArray(shop.lines)
    ) &&
    Array.isArray(value.problems) &&
    Array.isArray(value.payment_methods) &&
    isRecord(total) &&
    typeof total.amount_minor === 'number'
  )
}

// ---- the bodies -----------------------------------------------------------

export type GuestContactBody = { name: string; phone: string; email?: string }

export type GuestAddressBody = {
  province_code: string
  district_code: string
  local_level_code: string
  ward_no: number
  area_tole: string
  street_landmark?: string
  location?: LocationPin
}

// What `quoteCheckout` takes: a signed-in customer's saved address, or a guest's own (06 §13.4).
export type QuoteBody =
  | { address_id: string; payment_method: 'cod' }
  | { guest: GuestContactBody; address: GuestAddressBody; payment_method: 'cod' }

// What `placeOrder` takes (06 §13.4, §14.4; `placeOrderValidator`, `placeOrderGuestValidator`).
export type PlaceOrderBody =
  | {
      address_id: string
      payment_method: 'cod'
      expected_grand_total_minor: number
      cart_version: number
      customer_note?: string
    }
  | {
      guest: GuestContactBody & { age_confirmed: true }
      address: GuestAddressBody
      payment_method: 'cod'
      expected_grand_total_minor: number
      cart_version: number
      customer_note?: string
    }

/*
 * What a guest types at step 1, as the form holds it (every value a string, the
 * ward as chosen), in the shape the form's fields have, so a server error at
 * `guest.name` or `address.ward_no` lands on the field of that path (08 §7.1).
 */
export type GuestValues = {
  guest: { name: string; phone: string; email: string }
  address: {
    province_code: string
    district_code: string
    local_level_code: string
    ward_no: string
    area_tole: string
    street_landmark: string
    /** The optional delivery pin, from "Use my current location". */
    location: LocationPin | null
    /** The place the pin was taken for (`placeKey`), so another place leaves it out. */
    location_for: string
  }
}

/*
 * The guest's `quoteCheckout` body (06 §13.4): the name and place trimmed, the
 * phone in E.164 when the shared rule reads it (anything else goes as typed,
 * for the server to refuse), and the email and landmark left out when blank.
 */
export function guestQuoteBody(values: GuestValues): QuoteBody {
  const phone = values.guest.phone.trim()
  const email = values.guest.email.trim()
  const landmark = values.address.street_landmark.trim()
  const pin = pinFor(values.address.location, values.address.location_for, values.address)
  return {
    guest: {
      name: values.guest.name.trim(),
      phone: toNepalMobileE164(phone) ?? phone,
      ...(email === '' ? {} : { email }),
    },
    address: {
      province_code: values.address.province_code,
      district_code: values.address.district_code,
      local_level_code: values.address.local_level_code,
      ward_no: Number(values.address.ward_no),
      area_tole: values.address.area_tole.trim(),
      ...(landmark === '' ? {} : { street_landmark: landmark }),
      ...(pin ? { location: pin } : {}),
    },
    payment_method: 'cod',
  }
}

// Code points after NFC, as the server counts the note (docs/04 §2.8).
const codePoints = (value: string) => [...value.trim().normalize('NFC')].length

export const noteTooLong = (note: string) => codePoints(note) > ORDER_LIMITS.customerNote

/*
 * The `placeOrder` body for the quote the customer is looking at: the step-1
 * body's members, the total and the cart version of that quote, and the note
 * when it is not blank (an omitted note is no note, which the server reads the
 * same as a blank one, so the stored body is the smallest). A guest's body needs
 * the 18+ confirmation, which only a ticked box gives: without it there is no
 * body, so no intent and no key (08 §11.4). Members are added in a fixed order,
 * so the same inputs always make the same JSON (06 §7.2).
 */
export function placeOrderBody(
  input: QuoteBody,
  quote: Quote,
  note: string,
  ageConfirmed: boolean
): PlaceOrderBody | null {
  const text = note.trim()
  const placement = {
    payment_method: 'cod' as const,
    expected_grand_total_minor: quote.grand_total.amount_minor,
    cart_version: quote.cart_version,
    ...(text === '' ? {} : { customer_note: text }),
  }
  if ('address_id' in input) return { address_id: input.address_id, ...placement }
  if (!ageConfirmed) return null
  return {
    guest: { ...input.guest, age_confirmed: true },
    address: input.address,
    ...placement,
  }
}

// ---- problems and what blocks "Place order" -------------------------------

const LINE_FIELD = /^shops\.(\d+)\.lines\.(\d+)$/
const SHOP_FIELD = /^shops\.(\d+)$/

/*
 * The line problems the customer fixes in the cart (docs/06 §13.4 "Cart notices";
 * 08 §11.3): the server refuses these lines in `placeOrder` (05 §4.3 step 5), and
 * what to do about them (a smaller quantity, or removing the line) is the cart
 * page's, so the review step links to `/cart`.
 */
export const CART_LINE_CODES: readonly string[] = [
  'out_of_stock',
  'unavailable',
  'insufficient_stock',
]

/*
 * The one line problem the review step settles itself: a price that moved since
 * the customer added the line. "Accept the new price" does what the cart page's
 * `accept_price` does (`updateCartItem` with the unchanged quantity, 06 §13.4),
 * and the page then asks for a new quote.
 */
export const PRICE_CHANGED_CODE = 'price_changed'

// Every line problem that blocks "Place order" until the customer acts (06 §13.4, AC-FR-CART-002-2).
export const BLOCKING_LINE_CODES: readonly string[] = [...CART_LINE_CODES, PRICE_CHANGED_CODE]

export const isFixedInCart = (code: string) => CART_LINE_CODES.includes(code)

// Whether a line's problems include a price the customer has not accepted.
export const hasPriceChange = (problems: readonly QuoteProblem[]) =>
  problems.some((problem) => problem.code === PRICE_CHANGED_CODE)

// What a line is called in a message: its title and, when it has one, its variant.
export const lineLabel = (line: Pick<QuoteLine, 'title' | 'variant_label'>) =>
  line.variant_label === '' ? line.title : `${line.title}, ${line.variant_label}`

// The problems of one line, in the order the server sent them (a price change first).
export function lineProblems(quote: Quote, shopIndex: number, lineIndex: number): QuoteProblem[] {
  const field = `shops.${shopIndex}.lines.${lineIndex}`
  return quote.problems.filter((problem) => problem.field === field)
}

// The problems of one shop group itself: `delivery_not_available`.
export function groupProblems(quote: Quote, shopIndex: number): QuoteProblem[] {
  return quote.problems.filter((problem) => problem.field === `shops.${shopIndex}`)
}

// The groups that do not deliver to the address, by index.
export function undeliverableShops(quote: Quote): number[] {
  return quote.shops.flatMap((_, index) =>
    groupProblems(quote, index).some((problem) => problem.code === 'delivery_not_available')
      ? [index]
      : []
  )
}

// The reasons COD cannot be used, as the server worded them (`cod_limit_exceeded`).
export function paymentProblems(quote: Quote): QuoteProblem[] {
  return quote.problems.filter((problem) => problem.field === 'payment_method')
}

/*
 * What stops the order being placed (docs/06 §13.4 "The first four block checkout
 * on the review step until the customer removes or changes the line", §14.4;
 * docs/08 §11.3 "At checkout"; 01 AC-FR-CART-002-2; 02 AC-J05-08, AC-J05-09):
 * - `lines`: a line the server will refuse (sold out, no longer offered, short of
 *   stock), which the customer fixes in the cart;
 * - `price`: a line whose price changed since it was added, which the customer
 *   accepts on the review step ("Accept the new price"); the next quote has no
 *   such problem, and its total is the one the button names;
 * - `delivery`: a shop that does not deliver to the address;
 * - `payment`: no way to pay.
 * The server still guards the total itself: 409 `PRICE_CHANGED` for any other
 * total than the one reviewed (AC-J05-17).
 */
export type Blockers = { lines: boolean; price: boolean; delivery: boolean; payment: boolean }

export function blockersOf(quote: Quote): Blockers {
  const cod = quote.payment_methods.find((entry) => entry.method === 'cod')
  const lineCodes = quote.problems
    .filter((problem) => LINE_FIELD.test(problem.field))
    .map((problem) => problem.code)
  return {
    lines: lineCodes.some(isFixedInCart),
    price: lineCodes.includes(PRICE_CHANGED_CODE),
    delivery: undeliverableShops(quote).length > 0,
    payment: paymentProblems(quote).length > 0 || cod === undefined || !cod.available,
  }
}

export const isBlocked = (blockers: Blockers) =>
  blockers.lines || blockers.price || blockers.delivery || blockers.payment

/*
 * The first group that a refusal is about: a line the server will not take or no
 * delivery; only when there is none, a group with a price to accept. The lowest
 * index of its kind.
 */
export function firstAffectedShop(quote: Quote): number | null {
  const refused: number[] = []
  const priced: number[] = []
  for (const problem of quote.problems) {
    const line = LINE_FIELD.exec(problem.field)
    if (line && isFixedInCart(problem.code)) refused.push(Number(line[1]))
    else if (line && problem.code === PRICE_CHANGED_CODE) priced.push(Number(line[1]))
    const shop = SHOP_FIELD.exec(problem.field)
    if (shop && problem.code === 'delivery_not_available') refused.push(Number(shop[1]))
  }
  const found = refused.length > 0 ? refused : priced
  return found.length === 0 ? null : Math.min(...found)
}

// The index of a shop's group in a quote, or null when it has none (its lines left the cart).
export function shopIndexOf(quote: Quote, slug: string): number | null {
  const index = quote.shops.findIndex((group) => group.shop.slug === slug)
  return index === -1 ? null : index
}

// ---- what changed between two quotes --------------------------------------

export type QuoteChanges = {
  // Indexes in the new quote of the groups that differ from the old one.
  shops: number[]
  // `cart_item_id` of each line whose price, quantity or total differs, or that is new.
  lines: string[]
}

const sameMoney = (a: Money | null, b: Money | null) =>
  a === null || b === null ? a === b : a.amount_minor === b.amount_minor

/*
 * What a 409 `PRICE_CHANGED` changed for the customer (AC-J05-06, AC-J05-17):
 * a group is changed when it is new, has other lines, or any of its amounts
 * (subtotal, delivery fee, total) differ; a line when its unit price, quantity
 * or total differ. Groups are matched by shop, lines by `cart_item_id`.
 */
export function changesBetween(before: Quote, after: Quote): QuoteChanges {
  const shops: number[] = []
  const lines: string[] = []
  after.shops.forEach((shop, index) => {
    const old = before.shops.find((candidate) => candidate.shop.slug === shop.shop.slug)
    let changed =
      !old ||
      old.lines.length !== shop.lines.length ||
      !sameMoney(old.items_subtotal, shop.items_subtotal) ||
      !sameMoney(old.shipping_fee, shop.shipping_fee) ||
      !sameMoney(old.total, shop.total)
    for (const line of shop.lines) {
      const was = old?.lines.find((candidate) => candidate.cart_item_id === line.cart_item_id)
      if (
        !was ||
        was.quantity !== line.quantity ||
        !sameMoney(was.unit_price, line.unit_price) ||
        !sameMoney(was.line_total, line.line_total)
      ) {
        lines.push(line.cart_item_id)
        changed = true
      }
    }
    if (changed) shops.push(index)
  })
  return { shops, lines }
}

// ---- what a failed call means ---------------------------------------------

/*
 * The answers that mean the server no longer knows the account a checkout page was
 * rendered for (docs/08 §7.1 "Session expiry", §11.4 rule 4; 07 §3.3 row 2 and the
 * paragraph on routes a guest may call; R1-S part 4g-iii-b). Since R1-S parts 4e and
 * 4f-ii `quoteCheckout`, `placeOrder` and the cart writes accept guests, so a session
 * that ended no longer answers 401 there:
 * - 403 `FORBIDDEN` ("This page is out of date. Reload the page and try again.",
 *   app/exceptions/to_problem.ts): the page's XSRF token is not the one of the session
 *   the server has. That is the end of the session when the session is gone, but a live
 *   signed-in session can fail the check too (07 §3.3), so a signed-in page asks first
 *   whether the account is still there (`retryIfSessionLives`) and sees this answer
 *   only when it is gone, or when the same call fails the same way again. The codes
 *   `EMAIL_NOT_VERIFIED` and `ACCOUNT_SUSPENDED` are other answers and are not this;
 * - 422 `VALIDATION_FAILED` with an `unknown_field` error at `address_id`: the token is
 *   fresh again, the session is not, so the guest validator refused the signed-in body;
 * - 401 `UNAUTHENTICATED`, which the operations that still need an account answer
 *   (`updateMe`, the add-phone form), and a revoked session (07 §3.3 row 3).
 * Callers ask this only on a page rendered with an account (`account !== null`): the
 * answer on a guest's page is not the end of a session (`isStaleToken`).
 */
export function isStaleToken(problem: Pick<Problem, 'code'>): boolean {
  return problem.code === 'FORBIDDEN'
}

function refusedAccountBody(problem: Problem): boolean {
  return (
    problem.code === 'VALIDATION_FAILED' &&
    (problem.errors ?? []).some(
      (item) => item.field === 'address_id' && item.code === 'unknown_field'
    )
  )
}

export function sessionEnded(problem: Problem): boolean {
  return problem.code === 'UNAUTHENTICATED' || isStaleToken(problem) || refusedAccountBody(problem)
}

/*
 * A stale XSRF token, 403 `FORBIDDEN` (`isStaleToken`), is answered to a call before it
 * runs, so the same call may go out again once the page has a fresh token (R1-S part
 * 4g-iii-b). `retryAfterRefresh(send, …)` is `send` with that behaviour: on the error that
 * `isStale` recognises it asks `refresh()` for a fresh token, which says whether the call
 * should go out again, and sends it once more, the same request (for `placeOrder` the
 * same key and body, which is safe, since the key is idempotent, 06 §7). There is one
 * refresh for the whole call (`apiCall` runs `send` again for `IDEMPOTENCY_IN_PROGRESS`,
 * which does not ask for another). A `refresh` that says no gives the first error back,
 * and a second failure of the same call is handled as any other: by `placeOutcomeOf`,
 * `quoteOutcomeOf`. Pure, so a test runs it without a browser.
 *
 * - A guest (a session expires after 2 hours of idleness): `refresh` is one cheap partial
 *   reload of the page, which sets a new session and token, and says yes when it worked.
 *   A guest has no account to sign in to.
 * - A signed-in customer: `retryIfSessionLives`.
 */
export function retryAfterRefresh<T>(
  send: () => Promise<T>,
  options: { isStale: (error: unknown) => boolean; refresh: () => Promise<boolean> }
): () => Promise<T> {
  let refreshed = false
  return async () => {
    try {
      return await send()
    } catch (error) {
      if (refreshed || !options.isStale(error)) throw error
      refreshed = true
      if (!(await options.refresh())) throw error
      return send()
    }
  }
}

// Whether a reloaded `account` prop is still an account (`checkoutAccountJson`: null for a guest's page).
export function accountStillSignedIn(account: unknown): boolean {
  return isRecord(account) && typeof account.email_verified === 'boolean'
}

/*
 * A signed-in customer's 403 is not always the end of the session (07 §3.3: a live
 * session can fail the XSRF check too, if only its cookie is stale). Before the page
 * says "Please sign in again" it asks the server who it is talking to: one partial reload
 * of the page's `account` prop (`reloadAccount`, which also brings a fresh token), and
 * `accountStillSignedIn` reads the answer. Still an account: the 403 was only a stale
 * token, and the same call goes out once more (`retryAfterRefresh`). No account, or a
 * reload that could not be made (`reloadAccount` answers `undefined`), keeps the 403, which
 * `placeOutcomeOf` and the other classifiers then read as `session_ended`: the draft
 * is saved and the customer signs in again. The 422 `unknown_field` and the 401 are not
 * asked about; they say the account is gone.
 */
export function retryIfSessionLives<T>(
  send: () => Promise<T>,
  options: { isStale: (error: unknown) => boolean; reloadAccount: () => Promise<unknown> }
): () => Promise<T> {
  return retryAfterRefresh(send, {
    isStale: options.isStale,
    refresh: async () => accountStillSignedIn(await options.reloadAccount()),
  })
}

/*
 * What a failed `placeOrder` means for the page (docs/08 §11.4 "Outcomes of
 * 'Place order'"). The kinds are the page's reactions, and `unknown` is the one
 * every other answer falls into (a network error is not a problem at all, so it
 * never reaches here): the intent stays `sent`, and the page looks for the
 * order ("Checking your order…", `matchesIntent`) before it offers to resend
 * the same key and body. 422 `IDEMPOTENCY_KEY_REUSED` and 400
 * `IDEMPOTENCY_KEY_REQUIRED` are `unknown` too: an earlier call with the key may
 * have committed. They are client bugs, which the server logs at `warn`
 * (`CLIENT_BUG_CODES`, app/exceptions/handler.ts, 08 §8.3), so the page has
 * nothing more to send.
 *
 * - `price_changed`: 409 `PRICE_CHANGED` with a quote the page can read.
 * - `refused`: a business refusal the server did not store, 409 `OUT_OF_STOCK`
 *   or `CART_CHANGED`, 422 `DELIVERY_NOT_AVAILABLE` or `COD_LIMIT_EXCEEDED`:
 *   the key is no longer needed, the page shows the reason and asks for a
 *   current quote. A `CART_CHANGED` for a cart another tab already converted
 *   is "This order was already placed" instead: the page reads the customer's
 *   latest order and cart first (`lookupOf`, `already`).
 * - `invalid`: 422 `VALIDATION_FAILED`, nothing was stored.
 * - `unverified`, `rate_limited`, `paused`: 403 `EMAIL_NOT_VERIFIED`, 429, 503
 *   `PROVIDER_UNAVAILABLE`.
 * - `session_ended`: on a page rendered for a signed-in customer, an answer that
 *   means the server no longer knows the account (`sessionEnded`, below): nothing
 *   was executed, and the page keeps a draft and sends the customer to sign in
 *   (R1-S part 4g-iii-b). On a guest's page the same answers are what they were:
 *   a 403 is retried once with a fresh token (`retryAfterRefresh`) and, failing
 *   again, is `unknown`.
 */
export type PlaceOutcome =
  | { kind: 'price_changed'; quote: Quote }
  | { kind: 'refused' }
  | { kind: 'invalid' }
  | { kind: 'unverified' }
  | { kind: 'rate_limited' }
  | { kind: 'paused' }
  | { kind: 'session_ended' }
  | { kind: 'unknown' }

/*
 * `signedIn` is whether the page was rendered with an account (`account !== null`):
 * only then are the answers of `sessionEnded` the end of a session.
 */
export function placeOutcomeOf(problem: Problem, signedIn: boolean): PlaceOutcome {
  if (signedIn && sessionEnded(problem)) return { kind: 'session_ended' }
  switch (problem.code) {
    case 'PRICE_CHANGED':
      return isQuote(problem.quote)
        ? { kind: 'price_changed', quote: problem.quote }
        : { kind: 'refused' }
    case 'OUT_OF_STOCK':
    case 'CART_CHANGED':
    case 'DELIVERY_NOT_AVAILABLE':
    case 'COD_LIMIT_EXCEEDED':
      return { kind: 'refused' }
    case 'VALIDATION_FAILED':
      return { kind: 'invalid' }
    case 'EMAIL_NOT_VERIFIED':
      return { kind: 'unverified' }
    case 'RATE_LIMITED':
      return { kind: 'rate_limited' }
    case 'PROVIDER_UNAVAILABLE':
      return { kind: 'paused' }
    default:
      return { kind: 'unknown' }
  }
}

/*
 * What happens to the intent after a press of "Place order" or "Try again"
 * (docs/08 §11.4 rules 2 and 3, "Outcomes of 'Place order'"), decided in one
 * place from what came back and from whether the intent was already `sent` when
 * the press began (`wasSent`: this press is a resend):
 * - `clear`: the order was placed (201, a replay too), or the server refused it
 *   for a business reason it did not store (409 `PRICE_CHANGED`, `OUT_OF_STOCK`,
 *   `CART_CHANGED`; 422 `DELIVERY_NOT_AVAILABLE`, `COD_LIMIT_EXCEEDED`), whatever
 *   came before: the replay of a key that committed comes before these checks, so
 *   such an answer means no earlier call with the key committed. For a first send
 *   only, a 503 `PROVIDER_UNAVAILABLE` clears it too: nothing was stored.
 * - `ready`: nothing was stored, so the same key may go out again, or an edit
 *   re-key it (rule 1): for a first send only, a 422 `VALIDATION_FAILED`, a 403
 *   `EMAIL_NOT_VERIFIED`, a 429, the end of a signed-in customer's session
 *   (`session_ended`: the stale token, the refused body and the unknown account
 *   are all refused before anything runs, 07 §3.3), or a call that never left.
 * - `keep`: the intent stays `sent` and frozen. The outcome of a call may be
 *   unknown (a network failure, a timeout, a 5xx, 409 `IDEMPOTENCY_IN_PROGRESS`
 *   after its retries, 422 `IDEMPOTENCY_KEY_REUSED`, 400
 *   `IDEMPOTENCY_KEY_REQUIRED`, any other 403 on a guest's page). And a resend of
 *   an intent that was already `sent` never unfreezes it, whatever it is answered,
 *   403 `EMAIL_NOT_VERIFIED`, 422 `VALIDATION_FAILED` (an expired session can turn
 *   a resend into one), 429, 503 (the kill switch is checked before the idempotent
 *   replay), `session_ended` or "never left" included: an earlier call with this
 *   key may have committed. The customer who signs in again finds the intent of
 *   their account where it was left (`sent`: "Checking your order…" first).
 */
export type SendResult =
  | PlaceOutcome
  | { kind: 'placed' }
  | { kind: 'offline' }
  | { kind: 'not_sent' }

export type IntentAction = 'clear' | 'ready' | 'keep'

export function intentActionFor(result: SendResult, context: { wasSent: boolean }): IntentAction {
  switch (result.kind) {
    case 'placed':
    case 'price_changed':
    case 'refused':
      return 'clear'
    case 'paused':
      return context.wasSent ? 'keep' : 'clear'
    case 'invalid':
    case 'unverified':
    case 'rate_limited':
    case 'session_ended':
    case 'not_sent':
      return context.wasSent ? 'keep' : 'ready'
    case 'unknown':
    case 'offline':
      return 'keep'
  }
}

/*
 * What a failed `quoteCheckout` means (docs/08 §11.4, §7.1; 02 J-05, AC-J05-14):
 * `fields` is a guest's 422 with field errors, which land on the step-1 form;
 * `unverified` is 403 `EMAIL_NOT_VERIFIED`; `paused` is 503; `rate_limited` is
 * 429, which `useApiMutation` already shows; `gone` is a signed-in customer's
 * `address_id` that is not theirs any more (404); `session_ended` is a signed-in
 * customer's session that the server no longer knows (`sessionEnded`, R1-S part
 * 4g-iii-b); anything else is `failed`, with the message the problem alert gives
 * it. `guest` is whether the body is a guest's, which is whether the page is: only a
 * signed-in customer's page can have its session end.
 */
export type QuoteOutcome =
  | 'fields'
  | 'unverified'
  | 'paused'
  | 'rate_limited'
  | 'gone'
  | 'session_ended'
  | 'failed'

export function quoteOutcomeOf(problem: Problem, guest: boolean): QuoteOutcome {
  if (!guest && sessionEnded(problem)) return 'session_ended'
  if (problem.code === 'EMAIL_NOT_VERIFIED') return 'unverified'
  if (problem.code === 'PROVIDER_UNAVAILABLE') return 'paused'
  if (problem.code === 'RATE_LIMITED') return 'rate_limited'
  if (problem.code === 'NOT_FOUND' && !guest) return 'gone'
  if (problem.code === 'VALIDATION_FAILED' && guest && (problem.errors?.length ?? 0) > 0) {
    return 'fields'
  }
  return 'failed'
}

/*
 * Where the field errors of a 422 `VALIDATION_FAILED` for `placeOrder` belong
 * (docs/08 §7.1): the note and the 18+ box are on the review step; the
 * contact, the address and the saved address are on step 1; anything else (a
 * member only a client bug could get wrong) is `other`.
 */
export type ReviewErrors = {
  note: ProblemItem[]
  age: ProblemItem[]
  delivery: ProblemItem[]
  other: ProblemItem[]
}

const DELIVERY_FIELD = /^(guest(\.|$)|address(\.|_id$|$)|phone$)/

export function reviewErrorsOf(problem: Problem): ReviewErrors {
  const sorted: ReviewErrors = { note: [], age: [], delivery: [], other: [] }
  for (const item of problem.errors ?? []) {
    const field = item.field ?? ''
    if (field === 'customer_note') sorted.note.push(item)
    else if (field === 'guest.age_confirmed') sorted.age.push(item)
    else if (DELIVERY_FIELD.test(field)) sorted.delivery.push(item)
    else sorted.other.push(item)
  }
  return sorted
}

// ---- finding the order after an answer was lost -----------------------------

/*
 * The order the checkout page's `placed_order` prop holds (docs/08 §11.4
 * "Checking your order…"; 02 AC-J05-12, AC-J05-18; R1-S part 4g-iii-a): the
 * caller's newest order of the last 72 hours, as `recentOrderJson` sends it. The
 * time is RFC 3339 UTC, the total a Money object compared by `amount_minor`.
 */
export type PlacedOrder = { number: string; placed_at: string; grand_total: Money }

// The prop's value as the page reads it: an order of the shape above (the total whole paisa, which
// `formatNPR` needs), or null for anything else.
export function placedOrderOf(value: unknown): PlacedOrder | null {
  if (!isRecord(value)) return null
  const { number, placed_at: placedAt, grand_total: total } = value
  if (
    typeof number !== 'string' ||
    number === '' ||
    typeof placedAt !== 'string' ||
    !isRecord(total) ||
    typeof total.amount_minor !== 'number' ||
    !Number.isSafeInteger(total.amount_minor)
  ) {
    return null
  }
  return {
    number,
    placed_at: placedAt,
    grand_total: {
      amount_minor: total.amount_minor,
      currency: typeof total.currency === 'string' ? total.currency : 'NPR',
    },
  }
}

// The tolerance for a phone clock that is wrong [Assumption, docs/08 §11.4]: 5 minutes.
export const CLOCK_TOLERANCE_MS = 5 * 60 * 1000

/*
 * Whether `order` was placed no earlier than `since` (client time, epoch
 * milliseconds) minus the clock tolerance. False for no order, for no `since`
 * and for a time that cannot be read, so a doubtful answer never claims an order.
 */
export function placedSince(order: PlacedOrder | null, since: number | null): boolean {
  if (order === null || since === null || !Number.isFinite(since)) return false
  const placed = Date.parse(order.placed_at)
  return Number.isFinite(placed) && placed >= since - CLOCK_TOLERANCE_MS
}

// What of a stored intent the match reads: the time of its first send and the total it asked for.
export type IntentFacts = { sent_at: number | null; body: { expected_grand_total_minor: number } }

/*
 * Whether `order` is the one the intent asked for (08 §11.4 "Checking your
 * order…" step 2): it was placed no earlier than the intent's `sent_at` minus 5
 * minutes, and its total is the intent's `expected_grand_total_minor`. `sent_at`
 * rather than `created_at`, so an order placed earlier from another device while
 * this review sat open is not mistaken for this one; an intent never sent
 * (`sent_at` null) matches nothing.
 */
export function matchesIntent(order: PlacedOrder | null, intent: IntentFacts): boolean {
  return (
    order !== null &&
    placedSince(order, intent.sent_at) &&
    order.grand_total.amount_minor === intent.body.expected_grand_total_minor
  )
}

/*
 * What the page knows about its order after an answer was lost (08 §11.4), and
 * what the panel it shows says:
 * - `checking`: looking for it; the panel says so, or, while the browser is
 *   offline, waits for the connection (`checkPhase`);
 * - `found`: the order the intent asked for exists (`matchesIntent`) and the
 *   cart is empty, so it is this cart that the order converted;
 * - `none`: the read holds no such order, so "Try again" resends the same key
 *   and body, and the replay decides;
 * - `failed`: the read could not be made (the network, a 5xx), which leads to
 *   the same "Try again";
 * - `already`: a 409 `CART_CHANGED` after an order of the customer's was placed
 *   since this page opened, and the cart is empty (AC-J05-18).
 */
export type Lookup =
  | { kind: 'checking' }
  | { kind: 'none' }
  | { kind: 'failed' }
  | { kind: 'found'; order: PlacedOrder }
  | { kind: 'already'; order: PlacedOrder }

// Whether a reloaded `cart` prop has no line: the cart that an order converted. Anything unreadable is not.
export function cartHasNoLines(cart: unknown): boolean {
  return isRecord(cart) && cart.item_count === 0
}

/*
 * What an order is looked for as:
 * - `sent`: the lost answer of an intent, which `matchesIntent` recognises;
 * - `opened`: a 409 `CART_CHANGED`, for an order placed since the page opened
 *   at `since` (client time, less the clock tolerance).
 */
export type LookupBasis =
  | { kind: 'sent'; intent: IntentFacts | null }
  | { kind: 'opened'; since: number | null }

/*
 * What a read of the customer's latest order shows (08 §11.4 "Checking your
 * order…", 02 AC-J05-18): `found` for the order the intent asked for, `already`
 * for an order placed since the page opened, otherwise `none`. In both cases the
 * cart read with it must have no line (`cartEmpty`): an order that matches by time
 * and total, or was placed a minute ago, did not necessarily convert this cart.
 * An earlier order for the same total, with the same item added again since, or a
 * quantity changed in another tab, leaves lines in the cart, so it says nothing
 * of this one: the replay of "Try again" decides the first, an ordinary refusal
 * the second.
 */
export function lookupOf(
  order: PlacedOrder | null,
  cartEmpty: boolean,
  basis: LookupBasis
): Lookup {
  if (order === null || !cartEmpty) return { kind: 'none' }
  if (basis.kind === 'sent') {
    return basis.intent !== null && matchesIntent(order, basis.intent)
      ? { kind: 'found', order }
      : { kind: 'none' }
  }
  return placedSince(order, basis.since) ? { kind: 'already', order } : { kind: 'none' }
}

// What the "Checking your order…" panel shows: looking, offline and waiting, or the two ends that offer "Try again".
export type CheckPhase = 'checking' | 'offline' | 'none' | 'failed'

export function checkPhase(kind: 'checking' | 'none' | 'failed', online: boolean): CheckPhase {
  return kind === 'checking' && !online ? 'offline' : kind
}
