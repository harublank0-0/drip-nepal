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
 * quotes to find what changed, builds the exact `placeOrder` body, and says what
 * each failed `placeOrder` or `quoteCheckout` means for the page.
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

// The cart notices `placeOrder` refuses; `price_changed` is guarded by the total instead (05 §4.3).
export const BLOCKING_LINE_CODES: readonly string[] = [
  'out_of_stock',
  'unavailable',
  'insufficient_stock',
]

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
 * What stops the order being placed (docs/08 §11.3 "At checkout"; 02 AC-J05-08,
 * AC-J05-09): a line the server will refuse (sold out, no longer offered, short
 * of stock), a shop that does not deliver to the address, or no way to pay.
 * A `price_changed` line does not block: the review shows the new price, the
 * button names the new total, and pressing it is the confirmation; the server
 * answers 409 `PRICE_CHANGED` for any other total (AC-J05-17).
 */
export type Blockers = { lines: boolean; delivery: boolean; payment: boolean }

export function blockersOf(quote: Quote): Blockers {
  const cod = quote.payment_methods.find((entry) => entry.method === 'cod')
  return {
    lines: quote.problems.some(
      (problem) => LINE_FIELD.test(problem.field) && BLOCKING_LINE_CODES.includes(problem.code)
    ),
    delivery: undeliverableShops(quote).length > 0,
    payment: paymentProblems(quote).length > 0 || cod === undefined || !cod.available,
  }
}

export const isBlocked = (blockers: Blockers) =>
  blockers.lines || blockers.delivery || blockers.payment

// The first group that a refusal is about: a line the server will not take, or no delivery.
export function firstAffectedShop(quote: Quote): number | null {
  const indexes = quote.problems.flatMap((problem) => {
    const line = LINE_FIELD.exec(problem.field)
    if (line && BLOCKING_LINE_CODES.includes(problem.code)) return [Number(line[1])]
    const shop = SHOP_FIELD.exec(problem.field)
    return shop && problem.code === 'delivery_not_available' ? [Number(shop[1])] : []
  })
  return indexes.length === 0 ? null : Math.min(...indexes)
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
 * What a failed `placeOrder` means for the page (docs/08 §11.4 "Outcomes of
 * 'Place order'"). The kinds are the page's reactions, and `unknown` is the one
 * every other answer falls into (a network error is not a problem at all, so it
 * never reaches here): the intent stays `sent`, and the page offers to resend
 * the same key and body. Part 4g-iii replaces that branch with the "Checking
 * your order…" panel, and gives `IDEMPOTENCY_KEY_REUSED` and
 * `IDEMPOTENCY_IN_PROGRESS` their own handling.
 *
 * - `price_changed`: 409 `PRICE_CHANGED` with a quote the page can read.
 * - `refused`: a business refusal the server did not store, 409 `OUT_OF_STOCK`
 *   or `CART_CHANGED`, 422 `DELIVERY_NOT_AVAILABLE` or `COD_LIMIT_EXCEEDED`:
 *   the key is no longer needed, the page shows the reason and asks for a
 *   current quote. (Part 4g-iii: a `CART_CHANGED` for a cart already converted
 *   is "This order was already placed".)
 * - `invalid`: 422 `VALIDATION_FAILED`, nothing was stored.
 * - `unverified`, `rate_limited`, `paused`: 403 `EMAIL_NOT_VERIFIED`, 429, 503
 *   `PROVIDER_UNAVAILABLE`.
 */
export type PlaceOutcome =
  | { kind: 'price_changed'; quote: Quote }
  | { kind: 'refused' }
  | { kind: 'invalid' }
  | { kind: 'unverified' }
  | { kind: 'rate_limited' }
  | { kind: 'paused' }
  | { kind: 'unknown' }

export function placeOutcomeOf(problem: Problem): PlaceOutcome {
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
 * What a failed `quoteCheckout` means (docs/08 §11.4, §7.1; 02 J-05, AC-J05-14):
 * `fields` is a guest's 422 with field errors, which land on the step-1 form;
 * `unverified` is 403 `EMAIL_NOT_VERIFIED`; `paused` is 503; `rate_limited` is
 * 429, which `useApiMutation` already shows; `gone` is a signed-in customer's
 * `address_id` that is not theirs any more (404); anything else is `failed`,
 * with the message the problem alert gives it.
 */
export type QuoteOutcome = 'fields' | 'unverified' | 'paused' | 'rate_limited' | 'gone' | 'failed'

export function quoteOutcomeOf(problem: Problem, guest: boolean): QuoteOutcome {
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
