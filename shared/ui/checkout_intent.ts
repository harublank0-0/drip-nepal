import type { PlaceOrderBody } from './checkout_review.js'
import {
  clearGuestIntentSlots,
  clearIntentSlots,
  GUEST_OWNER,
  INTENT_SLOT_PREFIX,
  intentSlot,
  isGuestOwner,
} from './checkout_intent_slots.js'

/*
 * The checkout intent (docs/08 §11.4 "The checkout intent", rules 1 to 5 and the
 * sketch after them; 06 §7.1, §7.2; 01 AC-FR-CHK-003-3, -4; 02 AC-J05-03,
 * AC-J05-04; R1-S part 4g-ii): one `Idempotency-Key` for each thing the customer
 * means to order, kept in `sessionStorage` so a timeout, a reload or a retry
 * sends the same key with the same body, and the server replays the first
 * answer instead of placing a second order. Pure, with the store passed in, so
 * the rules run in a unit test (T-UI-017); in the browser the store is the
 * tab's `sessionStorage` (inertia/lib/checkout_intent.ts).
 *
 * - One slot for each owner: `dn.checkout.intent.<user id>`, and
 *   `dn.checkout.intent.guest` for a guest, and one more in each store's own checkout
 *   (`slotOwner`). It holds `key`, `body`, `state`
 *   (`ready`: not sent yet, `sent`: at least one request left the browser),
 *   `created_at` and `sent_at`, and, for a guest only, `shown`: their name and the
 *   place line the review showed, which is display only (never sent, not part of
 *   `sameBody`), so that an order whose answer was never known can be recognised
 *   when the page is opened again.
 * - Rule 1: while `ready`, a different body gets a new key (`intentFor`); the
 *   same body keeps its key. A `sent` intent is never re-keyed by `intentFor`,
 *   because the same key with another body is 422 `IDEMPOTENCY_KEY_REUSED`.
 * - Rule 2: `markSent` sets `sent` and `sent_at` before the request leaves.
 * - Rule 3: `clearIntent` is for a 201 and for the business answers the server
 *   did not store; `clearAllIntents` removes every owner's slot and the store's
 *   memory (the sign-out hook removes the slots itself, through
 *   `checkout_intent_slots.ts`, so that this store stays out of every page's
 *   JavaScript); an entry older than 72 hours, the `placeOrder` key retention
 *   (A-32), is ignored when read.
 * - `backToReady` keeps the key and returns the intent to `ready`, for the
 *   answers where nothing was stored (403 `EMAIL_NOT_VERIFIED`, 422
 *   `VALIDATION_FAILED`, 429): the customer may fix a field, and an edit then
 *   re-keys it under rule 1.
 *
 * An entry whose body does not name the total it asked for as a whole number
 * of paisa (a hand-edited or damaged value) is not an intent: it is dropped when
 * read, so the panel never prints "Rs NaN" (`formatNPR` throws on it) and the
 * order check never compares with one.
 *
 * Storage that is missing, blocked or full never throws out of this module. The
 * store then works from memory for the life of the page, from the first
 * failure on, so a retry on this page still sends the same key; a reload loses
 * the entry, and the server's recovery (AC-J05-12) covers that.
 */
export type IntentStorage = {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

// What a guest's intent shows of its order when it is found again: display only, never sent.
export type IntentShown = { name: string; place: string }

export type Intent = {
  key: string
  body: PlaceOrderBody
  state: 'ready' | 'sent'
  // Client time of creation, which the 72-hour expiry counts from.
  created_at: number
  // Client time of the first send, or null while `ready`.
  sent_at: number | null
  // A guest's name and place as the review showed them, so that an order whose answer was never
  // known can be recognised on a later page load (the signed-in customer's body holds only an
  // address ID, which cannot be shown without a lookup). Not part of the body, so not compared.
  shown?: IntentShown
}

// The slot names are in a module of their own, which the sign-out hook imports (`checkout_intent_slots.ts`).
export { GUEST_OWNER, INTENT_SLOT_PREFIX, intentSlot }
// The `placeOrder` key retention [A-32].
export const INTENT_MAX_AGE_MS = 72 * 60 * 60 * 1000

// By code unit, so the order is the same in every browser and locale.
function byName(a: string, b: string) {
  if (a === b) return 0
  return a < b ? -1 : 1
}

// JSON with the keys of every object in order, so two bodies compare by what they hold.
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    const members = Object.keys(record)
      .filter((name) => record[name] !== undefined)
      .sort(byName)
      .map((name) => `${JSON.stringify(name)}:${canonicalJson(record[name])}`)
    return `{${members.join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export const sameBody = (a: PlaceOrderBody, b: PlaceOrderBody) =>
  canonicalJson(a) === canonicalJson(b)

function isIntent(value: unknown): value is Intent {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return (
    typeof candidate.key === 'string' &&
    candidate.key !== '' &&
    (candidate.state === 'ready' || candidate.state === 'sent') &&
    typeof candidate.created_at === 'number' &&
    Number.isFinite(candidate.created_at) &&
    (candidate.sent_at === null ||
      (typeof candidate.sent_at === 'number' && Number.isFinite(candidate.sent_at))) &&
    hasTotal(candidate.body) &&
    (candidate.shown === undefined || isShown(candidate.shown))
  )
}

// A body that names the total it asked for, in whole paisa (ADR-0007): the panel prints it with
// `formatNPR`, which refuses anything else, and the order check compares it with an order's total.
function hasTotal(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false
  return Number.isSafeInteger((body as Record<string, unknown>).expected_grand_total_minor)
}

function isShown(value: unknown): value is IntentShown {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Record<string, unknown>
  return typeof candidate.name === 'string' && typeof candidate.place === 'string'
}

function parse(raw: string): Intent | null {
  try {
    const value: unknown = JSON.parse(raw)
    return isIntent(value) ? value : null
  } catch {
    return null
  }
}

export type IntentClock = { now: () => number; newKey: () => string }

export function createIntentStore(storage: IntentStorage | null, clock: Partial<IntentClock> = {}) {
  const now = clock.now ?? (() => Date.now())
  const newKey = clock.newKey ?? (() => crypto.randomUUID())
  const memory = new Map<string, Intent>()
  // Once storage has failed once, memory is the store, so a read never disagrees with a write.
  let degraded = storage === null

  const expired = (intent: Intent) => now() - intent.created_at >= INTENT_MAX_AGE_MS

  function removeStored(owner: string) {
    if (degraded || !storage) return
    try {
      storage.removeItem(intentSlot(owner))
    } catch {
      degraded = true
    }
  }

  // The owner's entry, or null: none, an unreadable one, or one older than 72 hours (dropped).
  function readIntent(owner: string): Intent | null {
    if (!degraded && storage) {
      try {
        const raw = storage.getItem(intentSlot(owner))
        const stored = raw === null ? null : parse(raw)
        if (stored === null || expired(stored)) {
          if (raw !== null) removeStored(owner)
          memory.delete(owner)
          return null
        }
        memory.set(owner, stored)
        return stored
      } catch {
        degraded = true
      }
    }
    const held = memory.get(owner) ?? null
    if (held && expired(held)) {
      memory.delete(owner)
      return null
    }
    return held
  }

  function write(owner: string, intent: Intent) {
    memory.set(owner, intent)
    if (degraded || !storage) return
    try {
      storage.setItem(intentSlot(owner), JSON.stringify(intent))
    } catch {
      degraded = true
    }
  }

  // The entry for `body`: a `sent` one as it is (rule 1), the stored one when the body is the same, else a new one.
  function intentFor(
    owner: string,
    body: PlaceOrderBody,
    shown: IntentShown | null = null
  ): Intent {
    const stored = readIntent(owner)
    if (stored && stored.state === 'sent') return stored
    if (stored && sameBody(stored.body, body)) return stored
    const fresh: Intent = {
      key: newKey(),
      body,
      state: 'ready',
      created_at: now(),
      sent_at: null,
      ...(shown ? { shown } : {}),
    }
    write(owner, fresh)
    return fresh
  }

  // Before the request leaves (rule 2); the first send's time stays through later sends.
  function markSent(owner: string, intent: Intent): Intent {
    const sent: Intent = { ...intent, state: 'sent', sent_at: intent.sent_at ?? now() }
    write(owner, sent)
    return sent
  }

  // Nothing was stored by the server: the same key, ready to be sent again or re-keyed by an edit.
  function backToReady(owner: string, intent: Intent): Intent {
    const ready: Intent = { ...intent, state: 'ready', sent_at: null }
    write(owner, ready)
    return ready
  }

  function clearIntent(owner: string) {
    memory.delete(owner)
    removeStored(owner)
  }

  // A guest who signed in: what they typed in any checkout of this tab.
  function clearGuestIntents() {
    for (const owner of memory.keys()) if (isGuestOwner(owner)) memory.delete(owner)
    if (degraded || !storage) return
    try {
      clearGuestIntentSlots(storage)
    } catch {
      degraded = true
    }
  }

  // Sign-out (08 §11.4 rule 3): every owner's entry in this tab.
  function clearAllIntents() {
    memory.clear()
    if (degraded || !storage) return
    try {
      clearIntentSlots(storage)
    } catch {
      degraded = true
    }
  }

  return {
    readIntent,
    intentFor,
    markSent,
    backToReady,
    clearIntent,
    clearGuestIntents,
    clearAllIntents,
  }
}

export type IntentStore = ReturnType<typeof createIntentStore>
