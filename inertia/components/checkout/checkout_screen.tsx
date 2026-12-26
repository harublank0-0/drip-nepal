import { slotOwner } from '@shared/ui/checkout_intent_slots'
import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from 'react'
import { useHydrated } from '~/hooks/use_hydrated'
import { useOnline } from '~/hooks/use_online'
import { router } from '@inertiajs/react'
import type { Problem } from '@shared/api/problem'
import { ORDER_LIMITS } from '@shared/constants/limits'
import { formatNPR } from '@shared/format/money'
import type { Cart } from '@shared/ui/cart_notices'
import { chatEntryVisible } from '@shared/ui/chat_entry'
import {
  blockersOf,
  changesBetween,
  checkPhase,
  firstAffectedShop,
  guestQuoteBody,
  intentActionFor,
  isBlocked,
  lookupOf,
  matchesIntent,
  noteTooLong,
  placeOrderBody,
  placeOutcomeOf,
  quoteOutcomeOf,
  sameQuoteBody,
  reviewErrorsOf,
  sessionEnded,
  shopIndexOf,
  type Lookup,
  type LookupBasis,
  type PlacedOrder,
  type Quote,
  type SendResult,
  type QuoteBody,
  type QuoteChanges,
  type GuestValues,
} from '@shared/ui/checkout_review'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useStorefront } from '~/hooks/use_storefront'
import { announce } from '~/lib/announce'
import { clearCheckoutDraft, readCheckoutDraft, saveCheckoutDraft } from '~/lib/checkout_draft'
import {
  backToReady,
  clearGuestIntents,
  clearIntent,
  GUEST_OWNER,
  intentFor,
  markSent,
  readIntent,
  type Intent,
} from '~/lib/checkout_intent'
import { retryOnStaleToken, retryWhileSignedIn } from '~/lib/fresh_session'
import { messageFor } from '~/lib/forms'
import { readPlacedOrder } from '~/lib/placed_order'
import { reloadQuietly } from '~/lib/reload_quietly'
import { t } from '~/lib/checkout_text'
import type { Place, SavedAddress } from '~/components/account/address_form'
import type { LegalDocumentLink } from '~/components/auth/legal_document_links'
import { CHECK_RETRY_ID, CheckingOrderPanel } from '~/components/checkout/checking_order_panel'
import {
  PausedPanel,
  PlacedOrderPanel,
  SessionEndedPanel,
  VerifyPanel,
} from '~/components/checkout/checkout_panels'
import type {
  AddressBookRead,
  CheckoutAccount,
  DeliveryFailure,
  DeliverySummary,
  GuestDetails,
  QuoteAnswer,
} from '~/components/checkout/checkout_types'
import { DeliveryStep } from '~/components/checkout/delivery_step'
import { summaryOfAddress, summaryOfGuest } from '~/components/checkout/delivery_summary'
import { cn } from '~/lib/utils'
import { DesktopOrderSummary, MobileOrderSummary } from '~/components/checkout/order_summary'
import {
  AGE_ID,
  groupHeadingId,
  NOTE_ID,
  ReviewStep,
  type AcceptedLine,
} from '~/components/checkout/review_step'
import { ActionBar } from '~/components/common/action_bar'
import { photosByLine } from '~/components/checkout/line_thumb'

/*
 * The checkout page's content (docs/08 §2.2, §3.1, §4.3 `CheckoutStepper`, §11.3
 * "At checkout", §11.4; 02 J-05, AC-J05-06 to AC-J05-09, AC-J05-12, AC-J05-14,
 * AC-J05-15, AC-J05-17, AC-J05-18; 01 AC-FR-CHK-001 to -5, AC-FR-CHK-003; R1-S
 * parts 4g-ii and 4g-iii-a): the steps, the quote, and "Place order" with every
 * outcome that has a business meaning, and the look for an order whose answer was lost.
 * The customer completes a cash-on-delivery order here, as a guest or signed in.
 * Nothing is worked out in the browser: every amount, problem and total is the
 * server's (`quoteCheckout`, `placeOrder`, T-SEC-003); this component holds the
 * state and makes the calls, and `DeliveryStep` and `ReviewStep` draw them.
 *
 * - Two steps in R1-S, "Delivery" and "Review": with one payment method (cash on
 *   delivery) "delivery and payment" folds into the review. A step change moves
 *   focus to the step's heading, which is its announcement (08 §11.7 rule 4); the
 *   first render and a page load move none. A signed-in customer whose email is
 *   verified, who has a mobile number and a default address, lands on the review
 *   at once, the quote of that address on its way (J-05 step 1); "Change" brings
 *   step 1 back. The page asks `quoteCheckout` after it renders, so it never
 *   waits on the courier's rate.
 * - Checkout off (`checkout.enabled`, AC-J05-14, 08 §2.7): a panel in place of the
 *   steps, no quote call and no "Place order", the cart kept. A 503 from either
 *   call shows the same panel with the server's text. A signed-in customer whose
 *   email is not verified, or a 403 `EMAIL_NOT_VERIFIED`, gets a panel with the link
 *   to `/verify-email`.
 * - The quote: 200 → the review; a guest's 422 → the fields of step 1 (their
 *   paths, `guest.name`, `address.ward_no`); a saved address that is gone → a
 *   message, back to the choice; 429 → the wait next to the button; anything
 *   else → a problem alert with the reference. The step-1 values stay in state,
 *   so going back never loses them, and so do the note and the 18+ box.
 * - A line whose price changed (a `price_changed` problem) blocks "Place order"
 *   until the customer accepts it (06 §13.4, 01 AC-FR-CART-002-2). "Accept the new
 *   price" on the line sends what the cart page's `accept_price` sends
 *   (`updateCartItem` with the line's unchanged quantity, which takes the current
 *   price), then asks for a new quote with the same step-1 body, so the quote has a
 *   new `cart_version`, the review body is new and its key is new (08 §11.4
 *   rule 1); focus goes to that line's group and the new total is announced.
 *   One write runs at a time and the review is locked while it does; a failure
 *   shows the problem's detail above the groups, and pressing the button again
 *   tries again. A 404 (the line left the cart in another tab) shows the order as
 *   it is now. The other blocking lines (sold out, no longer offered, short of
 *   stock) link to the cart, where they are fixed.
 * - "Place order" and the intent (`~/lib/checkout_intent`, 08 §11.4): the review
 *   makes an intent when it has a quote and whenever its body changes (an
 *   effect, never the render); a press checks the note and the 18+ box, marks
 *   the intent `sent` before the request leaves, and sends the stored body under
 *   the stored key, so a retry is byte-identical. While it is on its way the
 *   review is locked. A guest's intent goes when the 18+ box is unticked and when
 *   they press "Sign in", since its body holds what they typed. `place()` below is
 *   the one place that reads the outcome, and `intentActionFor` (shared/ui/
 *   checkout_review.ts) decides what the intent becomes:
 *   - 201 (a replay too): the intent is cleared, the customer goes to
 *     `next_action.url`, where the confirmation page takes focus.
 *   - 409 `PRICE_CHANGED`: the problem's quote replaces the quote, the groups
 *     and lines that changed are marked, the button names the new total, focus
 *     goes to the first changed group and the change is announced (AC-J05-06,
 *     AC-J05-17); the body is new, so the key is new. A line whose price differs
 *     from the one the customer added it at carries a `price_changed` problem in
 *     that quote, so the customer accepts it as above before ordering.
 *   - 409 `OUT_OF_STOCK`, `CART_CHANGED`, 422 `DELIVERY_NOT_AVAILABLE`,
 *     `COD_LIMIT_EXCEEDED`: the intent is cleared, the server's reason is shown
 *     and announced, and a current quote is asked for with the same step-1 body,
 *     so the review shows the lines and problems as they are now, with focus on
 *     the first group they are about (AC-J05-07 to AC-J05-09, AC-J05-15). If that
 *     quote cannot be had, the reason stays on top of the review, focused, with the
 *     failure and "Check my order again"; "Place order" waits. A `CART_CHANGED` is
 *     asked about first: the page reads the customer's latest order again with
 *     their cart (`readPlacedOrder`, a partial reload of `placed_order` and `cart`),
 *     and `lookupOf` says "already placed" only for an order placed since this page
 *     opened (the time of the first render, less 5 minutes) and a cart with no line:
 *     another tab placed this cart, so the panel says "This order was already
 *     placed." with its number and a link, and no quote is asked (AC-J05-18, 05
 *     §8.3). A cart that still has lines is not that order's, so with it, with no
 *     such order or with no answer, it is a refusal as above.
 *   - 422 `VALIDATION_FAILED`: the intent goes back to `ready` under the same
 *     key; the note and 18+ errors show on the review, the contact, address and
 *     saved-address errors on step 1. 403 `EMAIL_NOT_VERIFIED` and 429, on a first
 *     send: the same key, ready; the verify panel, or the wait beside the button.
 *     503: the paused panel, the intent cleared.
 *   - Anything else (a network failure, a timeout, a 5xx, 409
 *     `IDEMPOTENCY_IN_PROGRESS` after its retries, any other 403 on a guest's page, 422
 *     `IDEMPOTENCY_KEY_REUSED` and 400 `IDEMPOTENCY_KEY_REQUIRED`, which are client
 *     bugs the server logs): the outcome is not known, so the intent stays `sent`
 *     and the page looks for the order before it offers anything (08 §11.4
 *     "Checking your order…"). `lookup` is that look-up: `CheckingOrderPanel`
 *     takes the place of the steps, with the total of the stored order and, for a
 *     guest, who it is for. While the browser is offline it waits for the `online`
 *     event (`useOnline`); then `readPlacedOrder` asks the server for the latest
 *     order of the last 72 hours and the cart, and `lookupOf` says whether it is
 *     this one: placed no earlier than the intent's `sent_at` less 5 minutes, for
 *     the total the intent asked for (`matchesIntent`), and the cart has no line,
 *     since an earlier order for the same total, with the same item added again
 *     since, converted another cart. A match clears the intent and says "Your
 *     order DN-… was placed." with a link to its page. No match, or a look-up that
 *     could not be made, offers "Try again", which resends the same key and the same body,
 *     safe either way: the server replays the first answer or runs the order once
 *     (06 §7.4). A resend never unfreezes the intent: a 403, a 422, a 429, a 503 or
 *     a call that never left keeps it `sent`, because an earlier call with the key
 *     may have committed (a 503 shows the paused panel, a 429 only the wait beside
 *     the button, anything else the look-up again).
 *   - A `sent` intent an earlier page load left in this tab (same owner) is kept,
 *     never re-keyed, and starts the same look-up at once, in place of the steps,
 *     with no quote asked: a review of another body beside a button that sends the
 *     stored one would say one thing and do another. A refusal or a changed price
 *     in answer to its resend clears the intent and the checkout starts again from
 *     step 1 (or the default address's quote), with the server's reason shown
 *     (`startAgain`).
 * - The server's own recovery (08 §11.4 item 4, AC-J05-12): `placed_order` is the
 *   latest order of the last 72 hours. When it exists and the cart has no line (the
 *   order converted it), the page shows "Your order DN-… was placed." with its
 *   total, a link to it and one back to the shop (`PlacedOrderPanel`) instead of
 *   the steps, builds no review and asks for no quote, and clears a `sent` intent
 *   that asked for that order. That is decided from the props of the first render
 *   (`recovery`) and kept: the look-up reloads `cart` and `placed_order`, and the
 *   page must not turn into this view in the middle of it. With items in the cart
 *   it is only data: the page shows the review, and the look-up reads it again
 *   when an answer is lost. The checking panel that a `sent` intent found at load
 *   brings up moves no focus on that first render (08 §9.1); later phases do.
 * - An expired session (docs/08 §7.1 "Session expiry", §11.4 rule 4; 07 §3.3; R1-S part
 *   4g-iii-b). The checkout's operations accept guests, so a signed-in customer whose
 *   session ended is not answered 401 by `quoteCheckout`, `placeOrder` or the review's
 *   `updateCartItem`: it is 403 `FORBIDDEN` for the stale XSRF token, or 422
 *   `unknown_field` at `address_id` once the token is fresh (the guest validator
 *   refusing the account's body), or 401 from `updateMe` (`sessionEnded`,
 *   `placeOutcomeOf`, `quoteOutcomeOf`). A 403 is not always the end of the session (07
 *   §3.3: a live one can fail the XSRF check too), so a signed-in page first reloads its
 *   `account` prop (`retryWhileSignedIn`, which also brings a fresh token): still an
 *   account, and the same call goes out once more (for `placeOrder` the same key and
 *   body), its answer read as any other; no account, and the 403 stands. On a page
 *   rendered with an account that is the
 *   `session_ended` outcome: nothing was executed, the intent is as `intentActionFor`
 *   says (`ready` for a first send, `keep` for a resend), a draft of the chosen saved
 *   address and the note is kept in `sessionStorage` (`saveCheckoutDraft`,
 *   `dn.draft.checkout.<user id>`), and `SessionEndedPanel` takes the place of the
 *   steps with its heading focused, one polite sentence and "Sign in" (`/login?return_to=
 *   /checkout`). The next render of the page for the same customer puts the draft back
 *   once, after hydration (`restoreDraft`): the note, and the saved address if it is
 *   still in the book, whose quote the review then asks for; it fills fields and sends
 *   nothing. A 201 and the sign-out hook remove it. A guest's page has no account to sign
 *   in to: its 403 is retried once after one partial reload of `placed_order`, which brings
 *   a new session and token (`retryOnStaleToken`), with the same request, and for
 *   `placeOrder` the same key and body, which is safe (06 §7); a second failure is handled
 *   as any other answer.
 * - In a store of its own (`/shops/{shopSlug}/checkout`, store part S3b) the screen is the same: the
 *   calls name the store (`useStorefront`), the links stay in it, and the intent and the draft are in
 *   slots of that store (`slotOwner`), so what waits in one checkout is never sent, or shown, in
 *   another.
 * - The forms (guest details, add address, add mobile number) load on demand, so
 *   they are not in the page's initial JavaScript (`lazy_forms.tsx`, T-UI-012);
 *   they are rendered only once the page has hydrated (`useHydrated`), because
 *   the server render does not support Suspense.
 */
type Panel =
  | { kind: 'verify' }
  | { kind: 'paused'; detail: string | null }
  | { kind: 'session_ended' }

// Where focus goes once the render that shows it has happened; `turn` makes each ask a new one.
type FocusTarget =
  | { target: 'group'; index: number }
  | { target: 'notice' }
  | { target: 'field'; id: string }
type Focus = FocusTarget & { turn: number }

// The panel that takes the place of the steps, if any: one a call asked for, else what the page's props say.
function panelFor(asked: Panel | null, enabled: boolean, needsVerification: boolean): Panel | null {
  if (asked) return asked
  if (!enabled) return { kind: 'paused', detail: null }
  return needsVerification ? { kind: 'verify' } : null
}

export function CheckoutScreen({
  cart,
  placedOrder,
  account,
  addresses,
  provinces,
  returnPolicies,
  legalDocuments,
  userId,
  enabled,
  chatEnabled,
}: {
  cart: Cart
  // The caller's latest order of the last 72 hours, or null (`placed_order`, 08 §11.4).
  placedOrder: PlacedOrder | null
  account: CheckoutAccount | null
  addresses: SavedAddress[]
  provinces: Place[]
  // Each shop's return policy text by shop slug, for the review's "Returns" (02 J-05 step 4).
  returnPolicies: Record<string, string>
  legalDocuments: LegalDocumentLink[]
  // The signed-in customer's ID, which names the intent's slot; null for a guest.
  userId: string | null
  // The shared `checkout.enabled` the layout's banner reads.
  enabled: boolean
  // The shared `chat.enabled`: the switch of the chat link under the delivery step's summary.
  chatEnabled: boolean
}) {
  // The page's content, whose primary button the phone's bottom bar stands in for.
  const scope = useRef<HTMLDivElement>(null)
  const { store, api } = useStorefront()
  // Whose slot this checkout's intent and draft are in: one for each store, since each has its cart.
  const owner = slotOwner(userId ?? GUEST_OWNER, store?.slug ?? null)
  const guest = account === null
  // `UNAUTHENTICATED` is handed back, not turned into a visit to the sign-in page: the page keeps a
  // draft first when the session ended (`onSessionEnded`), and a guest's page has no sign-in to go to.
  const quoteMutation = useApiMutation({ signInOnUnauthenticated: false })
  const placeMutation = useApiMutation({ signInOnUnauthenticated: false })
  const acceptMutation = useApiMutation({ signInOnUnauthenticated: false })

  const defaultAddress = addresses.find((address) => address.is_default) ?? addresses[0] ?? null
  const first = account?.email_verified && account.has_phone ? defaultAddress : null

  const [step, setStep] = useState<'delivery' | 'review'>(first ? 'review' : 'delivery')
  const [panel, setPanel] = useState<Panel | null>(null)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [quoteBody, setQuoteBody] = useState<QuoteBody | null>(
    first ? { address_id: first.id, payment_method: 'cod' } : null
  )
  const [summary, setSummary] = useState<DeliverySummary | null>(
    first ? summaryOfAddress(first) : null
  )

  // Step 1.
  const [selectedId, setSelectedId] = useState(first?.id ?? '')
  const [adding, setAdding] = useState(false)
  // The ids the address book held when "Save address" was pressed: the new one is the id not in it.
  const [awaitingNew, setAwaitingNew] = useState<ReadonlySet<string> | null>(null)
  const [seenAddresses, setSeenAddresses] = useState(addresses)
  // The address book after "Save address": being read again, or not to be had (`failed`).
  const [book, setBook] = useState<AddressBookRead>('read')
  const [guestValues, setGuestValues] = useState<GuestValues | null>(null)
  const [deliveryFailure, setDeliveryFailure] = useState<DeliveryFailure | null>(null)
  // A 422 of `placeOrder` for the guest's fields, shown on them when step 1 is back.
  const [serverProblem, setServerProblem] = useState<Problem | null>(null)

  // Step 2.
  const [note, setNote] = useState('')
  const [noteTouched, setNoteTouched] = useState(false)
  const [noteServerError, setNoteServerError] = useState<string | null>(null)
  const [ageConfirmed, setAgeConfirmed] = useState(false)
  const [ageTouched, setAgeTouched] = useState(false)
  const [ageServerError, setAgeServerError] = useState<string | null>(null)
  const [placing, setPlacing] = useState(false)
  // The `cart_item_id` of the line whose new price is being accepted, until the new quote is in.
  const [accepting, setAccepting] = useState<string | null>(null)
  const [acceptFailure, setAcceptFailure] = useState<DeliveryFailure | null>(null)
  /*
   * The order the page is looking for, or has found (08 §11.4). A `sent` intent an earlier
   * page load left in this tab (same owner) starts the look-up at once; it is read once the
   * page has hydrated (never on the server, so the server's markup and the first render
   * agree). `lookup` is `null` while it follows that, `false` once the page has settled
   * the intent another way (`startAgain`), and otherwise what a call or the look-up made of it.
   */
  const hydrated = useHydrated()
  const online = useOnline()
  /*
   * The cart has no line and an order of the last 72 hours exists: that order converted it
   * (AC-J05-12). Decided from the props of the first render and kept, because the look-up
   * reloads `cart` and `placed_order` (`readPlacedOrder`), and an empty cart that a look-up
   * finds is the look-up's to show (`found`, `already`), not a page that opened on it.
   * A visit to the page starts a new component; a reload does not.
   */
  const [recovery] = useState<PlacedOrder | null>(() =>
    cart.item_count === 0 ? placedOrder : null
  )
  const sentAtLoad = useMemo(
    () => hydrated && recovery === null && readIntent(owner)?.state === 'sent',
    [hydrated, recovery, owner]
  )
  const [lookup, setLookup] = useState<Lookup | false | null>(null)
  const looking: Lookup | null =
    lookup === null ? (sentAtLoad ? { kind: 'checking' } : null) : lookup === false ? null : lookup
  // The current quote could not be had after a refusal or an accepted price; the review stays, with why.
  const [refreshFailure, setRefreshFailure] = useState<DeliveryFailure | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [changes, setChanges] = useState<QuoteChanges | null>(null)
  const [reviewProblem, setReviewProblem] = useState<Problem | null>(null)

  const [focus, setFocus] = useState<Focus | null>(null)
  const [headingTurn, setHeadingTurn] = useState(0)
  const stepHeadingRef = useRef<HTMLHeadingElement>(null)
  const panelHeadingRef = useRef<HTMLHeadingElement>(null)
  const noticeRef = useRef<HTMLDivElement>(null)
  const firstStep = useRef(true)
  const started = useRef(false)
  // Client time of the first render in the browser: an order placed after it (less the clock's
  // tolerance) was placed while this page was open (AC-J05-18).
  const openedAt = useRef<number | null>(null)
  const turns = useRef(0)
  // The saved address a draft restored at load (`restoreDraft`), by id: the review asked for after the
  // order check of a `sent` intent (`startAgain`) quotes it, as the first review does.
  const restoredId = useRef<string | null>(null)
  // An order call or an accepted price is under way. The ref decides at once (two presses in one
  // tick), the state draws it.
  const busy = useRef(false)

  // The address book changed (a reload after "Save address"): choose the one that was just added.
  if (seenAddresses !== addresses) {
    setSeenAddresses(addresses)
    setBook('read')
    if (awaitingNew) {
      const created = addresses.find((address) => !awaitingNew.has(address.id))
      if (created) {
        setSelectedId(created.id)
        setAwaitingNew(null)
      }
    }
  }
  // The choice, or the default when the chosen address has left the book.
  const chosenId = addresses.some((address) => address.id === selectedId)
    ? selectedId
    : (defaultAddress?.id ?? '')

  // The choice as it is when a quote's answer comes in (`requestQuote`).
  const chosenNow = useRef(chosenId)
  useEffect(() => {
    chosenNow.current = chosenId
  }, [chosenId])

  const needsVerification = account !== null && !account.email_verified
  const shownPanel = panelFor(panel, enabled, needsVerification)

  // A step change, or a return to step 1, moves focus to the step's heading (08 §4.3, §9.1).
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false
      return
    }
    stepHeadingRef.current?.focus()
  }, [step, headingTurn])

  // A panel that takes the place of the steps takes focus when it appears.
  useEffect(() => {
    if (panel) panelHeadingRef.current?.focus()
  }, [panel])

  // After a refusal, a price change or a failed check: the group, the notice or the field.
  useEffect(() => {
    if (!focus) return
    if (focus.target === 'group') document.getElementById(groupHeadingId(focus.index))?.focus()
    else if (focus.target === 'notice') noticeRef.current?.focus()
    else document.getElementById(focus.id)?.focus()
  }, [focus])

  // The review's body changed, or it just got its quote: the intent follows it (08 §11.4 rule 1).
  useEffect(() => {
    if (step !== 'review' || !quote || !quoteBody) return
    const body = placeOrderBody(quoteBody, quote, note, ageConfirmed)
    // A guest's intent also keeps the name and place the review shows, so that an order whose answer
    // is never known can be recognised on a later load (`CheckingOrderPanel`).
    if (body)
      intentFor(owner, body, guest && summary ? { name: summary.name, place: summary.place } : null)
  }, [step, quote, quoteBody, summary, guest, note, ageConfirmed, owner])

  /*
   * Once, in the browser only (docs/09 §13.8 rule 1). A `sent` intent an earlier page
   * load left in this tab is kept, never re-keyed (08 §11.4 rule 2), and the page
   * looks for its order before anything else (`looking`); no quote is asked
   * meanwhile. A cart that an order of the last 72 hours converted shows that order
   * (`recovery`), builds no review, and forgets an intent that asked for it.
   * Otherwise a customer with a default address gets the quote of that address. The
   * page of a signed-in customer also forgets the guest slot, which holds what a guest typed.
   */
  const onFirstRender = useEffectEvent(() => {
    if (started.current) return
    started.current = true
    openedAt.current = Date.now()
    // A guest who signed in by any route left their intents (name, phone, address) in their slots.
    if (!guest) clearGuestIntents()
    restoreDraft()
    const stored = readIntent(owner)
    if (recovery) {
      if (stored?.state === 'sent' && matchesIntent(recovery, stored)) clearIntent(owner)
      return
    }
    if (stored?.state === 'sent') return
    startReview()
  })
  useEffect(() => {
    onFirstRender()
  }, [])

  /*
   * The look-up of an order whose answer was lost (08 §11.4 "Checking your order…"): while
   * the page is looking, and the browser is online, read the latest order again and say what
   * it makes of the intent. Offline, nothing is asked, and the `online` event runs this again.
   * A read that cannot be made while the browser has gone offline is not a failure: the page
   * keeps waiting. A result that arrives after this effect was cleaned up is dropped.
   */
  const searching = looking?.kind === 'checking'
  useEffect(() => {
    if (!searching || !online) return
    let current = true
    void readPlacedOrder().then((read) => {
      if (!current || read.kind === 'left') return
      if (read.kind === 'failed') {
        if (navigator.onLine) setLookup({ kind: 'failed' })
        return
      }
      const next = lookupOf(read.order, read.cartEmpty, {
        kind: 'sent',
        intent: readIntent(owner),
      })
      // The order that was asked for exists: the intent has done its work.
      if (next.kind === 'found') clearIntent(owner)
      setLookup(next)
    })
    return () => {
      current = false
    }
  }, [searching, online, owner])

  /*
   * The draft an ended session left (`onSessionEnded`), put back once, when the page next renders
   * for the same customer (08 §7.1 "Session expiry"; R1-S part 4g-iii-b): the note goes back into
   * its field and the saved address, if it is still in the book, is the chosen one. It is read and
   * removed at the same time, so it is put back once and never again, and it fills fields only:
   * the 18+ box is not part of it, nothing is sent, and no order is placed by it. A page that opened
   * on an order already placed (`recovery`) has no use for it. The saved address is kept in
   * `restoredId`, which `startReview` quotes in place of the default address, whether the review
   * starts at once or after the order check of a `sent` intent (`startAgain`).
   */
  function restoreDraft() {
    if (guest) return
    const draft = readCheckoutDraft(owner)
    if (draft === null) return
    clearCheckoutDraft(owner)
    if (recovery) return
    if (draft.note !== '') setNote(draft.note)
    const address = addresses.find((candidate) => candidate.id === draft.address_id)
    if (address) {
      setSelectedId(address.id)
      restoredId.current = address.id
    }
  }

  // The quote of the address a draft restored, if it is still in the book, else of the default address, for a customer who lands on the review at once.
  function startReview() {
    if (!first || !enabled || needsVerification) return
    const address = addresses.find((candidate) => candidate.id === restoredId.current) ?? first
    const body: QuoteBody = { address_id: address.id, payment_method: 'cod' }
    void requestQuote(body, summaryOfAddress(address), 'initial')
  }

  function stepBack(failure: DeliveryFailure | null) {
    setDeliveryFailure(failure)
    setStep('delivery')
  }

  /*
   * Reads the customer's latest order after a 409 `CART_CHANGED`, and shows it when the cart was
   * taken by it (`lookupOf`). True when the page has nothing more to say: the order is shown, or
   * the read ended on another page (nothing to check out), which the customer sees now.
   */
  async function showPlacedOrder(basis: LookupBasis): Promise<boolean> {
    const read = await readPlacedOrder()
    if (read.kind === 'left') return true
    if (read.kind === 'failed') return false
    const next = lookupOf(read.order, read.cartEmpty, basis)
    if (next.kind !== 'found' && next.kind !== 'already') return false
    // The order exists: what this page kept to place one has no use any more.
    clearIntent(owner)
    setLookup(next)
    return true
  }

  /*
   * Asks `quoteCheckout` and shows the answer. `continue` is a press of
   * "Continue" on step 1 (a success starts the review afresh); `initial` is the
   * quote of the default address when the page opens; `requote` is the current
   * quote asked for after a refusal or an accepted price. Whatever else happens,
   * the customer is back on step 1 with the reason, except for a guest's 422 on
   * `continue`, which the form that asked puts on its fields, and a `requote`
   * that fails for a reason that is not about step 1's values (the network, a 5xx,
   * a changed cart, a wait): the review stays, with the reason of the refusal
   * still on it and "Check my order again" (`refreshFailure`).
   */
  async function requestQuote(
    body: QuoteBody,
    who: DeliverySummary,
    mode: 'continue' | 'initial' | 'requote',
    // What step 1 would ask for now, for a press of "Continue".
    current: () => QuoteBody = () => body
  ): Promise<QuoteAnswer> {
    const forGuest = !('address_id' in body)
    // The failure that keeps the review (`requote`), or the step-1 alert (every other mode).
    const fail = (failure: DeliveryFailure) => {
      if (mode === 'requote') setRefreshFailure(failure)
      else stepBack(failure)
    }
    // Corrected while this quote was on its way: the review would show, and order with, the
    // details as they were, and an error would stand under a corrected field. Step 1 stays, with
    // what it holds now (T-UI-086).
    const edited = () => !sameQuoteBody(current(), body)
    const stayEdited = (): QuoteAnswer => {
      setDeliveryFailure({ problem: null, offline: false, edited: true })
      return { kind: 'stopped' }
    }
    // The last press's reason, so that it does not stand beside the server's answer to this one.
    if (mode === 'continue') setDeliveryFailure(null)
    const outcome = await quoteMutation.run(guarded(() => api.quote(body)))
    if (!outcome) return { kind: 'stopped' }
    if (outcome.ok) {
      if (edited()) return stayEdited()
      const fresh: Quote = outcome.data.data
      setQuoteBody(body)
      setSummary(who)
      setQuote(fresh)
      setDeliveryFailure(null)
      setRefreshFailure(null)
      setStep('review')
      if (mode === 'continue') {
        setChanges(null)
        setNotice(null)
        setReviewProblem(null)
      }
      if (mode === 'initial') {
        announce(t('checkout.page.ready', { total: formatNPR(fresh.grand_total.amount_minor) }))
      }
      return { kind: 'quoted', quote: fresh }
    }
    if ('offline' in outcome) {
      fail({ problem: null, offline: true })
      return { kind: 'stopped' }
    }
    const { problem } = outcome
    switch (quoteOutcomeOf(problem, forGuest)) {
      case 'fields':
        if (mode === 'continue' && edited()) return stayEdited()
        if (mode === 'continue') return { kind: 'fields', problem }
        setServerProblem(problem)
        stepBack(null)
        return { kind: 'stopped' }
      case 'unverified':
        setPanel({ kind: 'verify' })
        return { kind: 'stopped' }
      case 'paused':
        setPanel({ kind: 'paused', detail: problem.detail ?? null })
        return { kind: 'stopped' }
      case 'rate_limited':
        // useApiMutation shows the wait next to the button that asked (step 1's, or the review's).
        if (mode === 'requote') setRefreshFailure({ problem: null, offline: false })
        else if (mode === 'initial') stepBack(null)
        return { kind: 'stopped' }
      case 'session_ended':
        onSessionEnded()
        return { kind: 'stopped' }
      case 'gone':
        // The saved address left the book (another tab): the list catches up.
        router.reload({ only: ['addresses'] })
        stepBack({ problem, offline: false })
        return { kind: 'stopped' }
      case 'failed':
        // Another tab ordered meanwhile: say so, not that the cart is empty. On step 1 as a reload
        // would (AC-J05-12); on the review as "Place order" does, for an order placed since the page
        // opened (AC-J05-18).
        if (problem.code === 'CART_CHANGED') {
          const basis: LookupBasis =
            mode === 'requote' ? { kind: 'opened', since: openedAt.current } : { kind: 'converted' }
          if (await showPlacedOrder(basis)) return { kind: 'stopped' }
        }
        fail({ problem, offline: false })
        return { kind: 'stopped' }
    }
  }

  function continueWithAddress() {
    const address = addresses.find((candidate) => candidate.id === chosenId)
    if (!address) return
    void requestQuote(
      { address_id: address.id, payment_method: 'cod' },
      summaryOfAddress(address),
      'continue',
      () => ({ address_id: chosenNow.current, payment_method: 'cod' })
    )
  }

  function continueAsGuest(details: GuestDetails) {
    setGuestValues(details.values)
    setServerProblem(null)
    return requestQuote(guestQuoteBody(details.values), summaryOfGuest(details), 'continue', () =>
      guestQuoteBody(details.current())
    )
  }

  function goToDelivery() {
    setDeliveryFailure(null)
    setStep('delivery')
  }

  // "Save address" worked: close the form, reload the book, choose the new address.
  function onAddressAdded() {
    setAwaitingNew(new Set(addresses.map((address) => address.id)))
    readAddresses()
  }

  // While the book is on its way, and when it does not come, the page says that the address is
  // saved: the form alone would invite a second press, and a second address (08 §8.4).
  function readAddresses() {
    let read = false
    setAdding(false)
    setBook('reading')
    setHeadingTurn((turn) => turn + 1)
    router.reload({
      only: ['addresses'],
      onSuccess: () => {
        read = true
      },
      onNetworkError: () => false,
      onHttpException: () => false,
      onFinish: () => setBook(read ? 'read' : 'failed'),
    })
  }

  // "Add your mobile number" worked: the page learns the account has one, and goes on.
  function onPhoneSaved() {
    router.reload({
      only: ['account'],
      onFinish: () => setHeadingTurn((turn) => turn + 1),
    })
  }

  // ---- "Place order" -------------------------------------------------------

  const noteError =
    noteServerError ??
    (noteTouched && noteTooLong(note)
      ? t('checkout.page.note_rule', { max: ORDER_LIMITS.customerNote })
      : null)
  const ageError =
    ageServerError ?? (ageTouched && !ageConfirmed ? t('checkout.page.age_rule') : null)

  function aim(next: FocusTarget) {
    turns.current += 1
    setFocus({ ...next, turn: turns.current })
  }

  // The order call is over, or never left: the review can be used again.
  function release() {
    busy.current = false
    setPlacing(false)
  }

  // The accepted price is done, or never left: the review can be used again.
  function endAccept() {
    busy.current = false
    setAccepting(null)
  }

  /*
   * A call answered 403 for a stale XSRF token is sent once more after one partial reload that
   * brings a fresh token, the same request (for `placeOrder` the same key and body, which is
   * safe, 06 §7). A guest's page reloads `placed_order` and always sends again
   * (`retryOnStaleToken`). A signed-in customer's page reloads `account` and sends again only if
   * it is still an account: a live session can fail the check too (07 §3.3), and a 403 that
   * stands because the account is gone is `onSessionEnded`'s (`retryWhileSignedIn`).
   */
  function guarded<T>(send: () => Promise<T>) {
    return guest ? retryOnStaleToken(send) : retryWhileSignedIn(send)
  }

  /*
   * The server no longer knows the account this page was rendered for (08 §7.1 "Session expiry",
   * §11.4 rule 4; 07 §3.3): the answer was 403 for a stale token and the reload of `account`
   * found none (`retryWhileSignedIn`), 422 `unknown_field` for the `address_id` the guest validator
   * refuses, or 401 (`sessionEnded`). Nothing was executed. The page
   * keeps a draft of the saved address chosen and the note in `sessionStorage`, whatever happens to the
   * intent (`intentActionFor` decides that), and a panel asks the customer to sign in again; the
   * sign-in page brings them back to `/checkout`, where `restoreDraft` puts the draft back. It stays
   * until then: the heading takes focus (`panel`), which is the announcement.
   */
  function onSessionEnded() {
    saveCheckoutDraft(owner, { address_id: chosenId === '' ? null : chosenId, note })
    setPanel({ kind: 'session_ended' })
  }

  /*
   * A current quote of the same step-1 body, after a refusal, an accepted price, or
   * "Check my order again", and where the customer's attention goes: the first group
   * the problems are about, with the reason announced (the focused heading does not
   * hold it); or, when there is none or the quote could not be had, the reason on
   * top of the review, which holds it and the failure.
   */
  async function refresh(reason: string | null) {
    if (!quoteBody || !summary) return null
    const answer = await requestQuote(quoteBody, summary, 'requote')
    if (answer.kind !== 'quoted') {
      aim({ target: 'notice' })
      return null
    }
    const index = firstAffectedShop(answer.quote)
    if (index === null) {
      aim({ target: 'notice' })
    } else {
      aim({ target: 'group', index })
      if (reason) announce(reason)
    }
    return answer.quote
  }

  /*
   * "Accept the new price" on a line: the cart page's `accept_price` (`updateCartItem`
   * with the line's unchanged quantity, 06 §13.4), then a new quote of the same
   * step-1 body. The cart's version moved, so the quote has a new `cart_version`
   * and the review a new body and a new key (08 §11.4 rule 1). One write at a
   * time: `busy` also stops "Place order" meanwhile.
   */
  async function acceptPrice(line: AcceptedLine) {
    if (!quote || !quoteBody || !summary || busy.current || quoteMutation.pending) return
    if (acceptMutation.retryIn > 0) return
    busy.current = true
    setAccepting(line.cartItemId)
    setAcceptFailure(null)
    const outcome = await acceptMutation.run(
      guarded(() => api.setQuantity(line.cartItemId, line.quantity))
    )
    // One call at a time, or a `RATE_LIMITED` wait still running: nothing was sent.
    if (!outcome) {
      endAccept()
      return
    }
    let gone = false
    if (!outcome.ok) {
      if ('offline' in outcome) {
        setAcceptFailure({ problem: null, offline: true })
        endAccept()
        return
      }
      const { problem } = outcome
      // The account is gone: a draft is kept and the customer signs in again (a guest's 403 was retried).
      if (!guest && sessionEnded(problem)) {
        endAccept()
        onSessionEnded()
        return
      }
      if (problem.code !== 'NOT_FOUND') {
        // useApiMutation shows a RATE_LIMITED wait above the groups; anything else shows its detail.
        if (problem.code !== 'RATE_LIMITED') setAcceptFailure({ problem, offline: false })
        endAccept()
        return
      }
      // The line left the cart in another tab: the order is shown as it is now.
      gone = true
    }
    const said = gone ? t('checkout.page.accept_gone') : null
    setNotice(said)
    setChanges(null)
    const fresh = await refresh(said)
    endAccept()
    if (!fresh || gone) return
    const index = shopIndexOf(fresh, line.shopSlug)
    if (index !== null) aim({ target: 'group', index })
    announce(
      t('checkout.page.price_accepted', {
        item: line.item,
        total: formatNPR(fresh.grand_total.amount_minor),
      })
    )
  }

  // 409 `PRICE_CHANGED`: the new quote, what changed in it, and the customer's new confirmation.
  function onPriceChanged(fresh: Quote) {
    const changed = quote ? changesBetween(quote, fresh) : null
    // A line to accept, or only a new total (a delivery fee that moved), which the button names.
    const said = blockersOf(fresh).price
      ? t('checkout.page.price_changed')
      : t('checkout.page.total_changed')
    setQuote(fresh)
    setChanges(changed)
    setNotice(said)
    setRefreshFailure(null)
    const index = changed?.shops[0]
    if (index === undefined) {
      aim({ target: 'notice' })
      return
    }
    aim({ target: 'group', index })
    announce(said)
  }

  // A refusal the server did not store: its reason, then a current quote of the same step-1 body.
  async function onRefused(problem: Problem) {
    const reason = problem.detail ?? t('checkout.page.refused_default')
    setNotice(reason)
    setChanges(null)
    await refresh(reason)
  }

  /*
   * An order that was waiting for an answer is settled without a review to go
   * back to (a `sent` intent an earlier page left, answered by a refusal, a changed
   * price or a validation error): the checkout starts again from what the page
   * has. The server's reason is shown on step 1, or on the review of the customer
   * who lands on one, and the customer's step heading takes focus.
   */
  function startAgain(problem: Problem | null) {
    setLookup(false)
    if (problem) {
      setNotice(problem.detail ?? t('checkout.page.refused_default'))
      setDeliveryFailure({ problem, offline: false })
    }
    setHeadingTurn((turn) => turn + 1)
    startReview()
  }

  // 422 `VALIDATION_FAILED`: nothing was stored; each error goes to the step that has its field.
  function onInvalid(problem: Problem) {
    const errors = reviewErrorsOf(problem)
    if (errors.note.length > 0) setNoteServerError(messageFor(errors.note[0]))
    if (errors.age.length > 0) setAgeServerError(messageFor(errors.age[0]))
    if (errors.delivery.length > 0) {
      if (guest) {
        setServerProblem(problem)
        stepBack(null)
      } else {
        router.reload({ only: ['addresses', 'account'] })
        stepBack({ problem, offline: false })
      }
      return
    }
    if (errors.note.length > 0) aim({ target: 'field', id: NOTE_ID })
    else if (errors.age.length > 0) aim({ target: 'field', id: AGE_ID })
    else setReviewProblem(problem)
  }

  /*
   * "Place order", and "Try again" (`resend`) after an outcome that was not known,
   * in `CheckingOrderPanel`. A press takes the intent, marks it `sent` before the
   * request leaves, and sends its stored body under its stored key.
   * "Place order" first checks the note and the 18+ box and takes the intent for the
   * body the customer is looking at; "Try again" sends the stored `sent` intent as it
   * is, whatever the review shows. What the intent becomes after the answer is
   * `intentActionFor`'s: a resend of a `sent` intent never unfreezes it. When the
   * outcome is not known, the look-up begins (`lookup`), and the panel keeps its
   * button mounted while a resend runs, so focus is never dropped to `<body>`.
   */
  async function place(resend: boolean) {
    if (busy.current || quoteMutation.pending || placeMutation.retryIn > 0) return
    const stored = resend ? readIntent(owner) : null
    let intent: Intent
    if (stored && stored.state === 'sent') {
      intent = stored
    } else if (resend) {
      // The stored intent is gone (older than 72 hours, or storage cleared): nothing to resend.
      startAgain(null)
      return
    } else {
      if (!quote || !quoteBody || isBlocked(blockersOf(quote))) return
      setNoteTouched(true)
      if (noteTooLong(note)) {
        aim({ target: 'field', id: NOTE_ID })
        return
      }
      if (guest && !ageConfirmed) {
        setAgeTouched(true)
        aim({ target: 'field', id: AGE_ID })
        return
      }
      const body = placeOrderBody(quoteBody, quote, note, ageConfirmed)
      if (!body) return
      intent = intentFor(owner, body)
      // A `sent` intent is never re-keyed, and no review may send another body under its key: the
      // page looks for its order first, and "Try again" there is the intent's own.
      if (intent.state === 'sent') {
        setLookup({ kind: 'checking' })
        return
      }
    }
    const wasSent = intent.state === 'sent'
    const sent = markSent(owner, intent)
    busy.current = true
    setPlacing(true)
    setNotice(null)
    setChanges(null)
    setReviewProblem(null)
    setNoteServerError(null)
    setAgeServerError(null)
    // What the intent becomes (08 §11.4 rules 2 and 3), decided by `intentActionFor`.
    const settle = (result: SendResult) => {
      const action = intentActionFor(result, { wasSent })
      if (action === 'clear') clearIntent(owner)
      else if (action === 'ready') backToReady(owner, sent)
      return action
    }
    // The outcome is not known: the panel takes the place of the steps and looks for the order.
    const lookForOrder = () => setLookup({ kind: 'checking' })
    const outcome = await placeMutation.run(guarded(() => api.placeOrder(sent.body, sent.key)))
    // One call at a time, or a `RATE_LIMITED` wait still running: nothing was sent.
    if (!outcome) {
      release()
      if (settle({ kind: 'not_sent' }) === 'keep') aim({ target: 'field', id: CHECK_RETRY_ID })
      return
    }
    if (outcome.ok) {
      settle({ kind: 'placed' })
      // The order exists: what a session that ended would have put back is of no use now.
      if (!guest) clearCheckoutDraft(owner)
      // The order-complete page takes focus on its heading; the review stays locked until it opens.
      // If it does not open, this page says that the order was placed, with its number and the way
      // there: a customer left at "Placing order…" could not know (T-UI-085).
      const order = outcome.data.data
      const sayPlaced = () => {
        release()
        setLookup({ kind: 'found', order })
        return false
      }
      router.visit(order.next_action.url, {
        onNetworkError: sayPlaced,
        onHttpException: sayPlaced,
      })
      return
    }
    if ('offline' in outcome) {
      release()
      settle({ kind: 'offline' })
      lookForOrder()
      return
    }
    const { problem } = outcome
    const result = placeOutcomeOf(problem, !guest)
    const action = settle(result)
    // The server no longer knows the account: nothing was executed (a first send goes back to `ready`,
    // a resend keeps its `sent` intent for the look-up after the next sign-in). A draft is kept and the
    // customer is asked to sign in again; no order is looked for, since the server cannot read it now.
    if (result.kind === 'session_ended') {
      release()
      onSessionEnded()
      return
    }
    // A cart another tab already converted: if an order of this customer's was placed since this
    // page opened, it is that order, which is not placed again, and no quote is asked (AC-J05-18).
    // The review stays locked meanwhile; with no such order it is a refusal like the others.
    if (result.kind === 'refused' && problem.code === 'CART_CHANGED') {
      if (await showPlacedOrder({ kind: 'opened', since: openedAt.current })) {
        release()
        return
      }
    }
    release()
    // On the review the order can be shown as it is now; from a page that opened on the panel there is no review.
    const inReview = quote !== null && quoteBody !== null && summary !== null
    if (action === 'keep' && result.kind !== 'unverified' && result.kind !== 'paused') {
      // A 429 never reached the order: the panel stays as it was, with the wait beside its button.
      if (result.kind !== 'rate_limited') lookForOrder()
      return
    }
    switch (result.kind) {
      case 'price_changed':
        setLookup(false)
        if (inReview) onPriceChanged(result.quote)
        else startAgain(problem)
        return
      case 'refused':
        setLookup(false)
        if (inReview) await onRefused(problem)
        else startAgain(problem)
        return
      case 'address_gone':
        // The saved address left the book (another tab): the list catches up, as after a quote.
        setLookup(false)
        router.reload({ only: ['addresses'] })
        if (inReview) stepBack({ problem, offline: false })
        else startAgain(problem)
        return
      case 'invalid':
        setLookup(false)
        if (inReview) onInvalid(problem)
        else startAgain(problem)
        return
      case 'unverified':
        // The verify panel takes the page; a `sent` intent stays for the next visit.
        setPanel({ kind: 'verify' })
        return
      case 'paused':
        // Checkout is off: nothing can be sent. A `sent` intent (a resend) stays for the next visit.
        setPanel({ kind: 'paused', detail: problem.detail ?? null })
        return
      case 'rate_limited':
        // A first send: the same key, ready; useApiMutation shows the wait next to the button.
        return
      default:
        lookForOrder()
    }
  }

  // Nothing on the review changes while an order is on its way, a price is being accepted, or a
  // current quote is on its way after a refusal (08 §11.4 rule 2). When an outcome is not known
  // the review is not on the page at all: "Checking your order…" has taken its place.
  const locked = placing || accepting !== null || quoteMutation.pending

  // An order that was placed: the one the look-up found, or the one a 409 `CART_CHANGED` came from.
  const placedLookup = looking?.kind === 'found' || looking?.kind === 'already' ? looking : null
  // The look-up that is still going, or has ended without the order (read on the client only:
  // `looking` is null on the server).
  const waiting =
    looking?.kind === 'checking' || looking?.kind === 'none' || looking?.kind === 'failed'
      ? looking.kind
      : null
  // The stored order the panel speaks of, read on the client only.
  const waitingIntent = waiting ? readIntent(owner) : null

  let content: ReactNode
  if (recovery) {
    // The page opened on an empty cart and an order of the last 72 hours: say so, and move no focus.
    content = (
      <PlacedOrderPanel
        kind="placed"
        number={recovery.number}
        total={recovery.grand_total.amount_minor}
        focus={false}
      />
    )
  } else if (placedLookup) {
    content = (
      <PlacedOrderPanel
        kind={placedLookup.kind === 'found' ? 'placed' : 'already'}
        number={placedLookup.order.number}
        total={placedLookup.order.grand_total.amount_minor}
        focus
      />
    )
  } else if (shownPanel?.kind === 'paused') {
    content = <PausedPanel headingRef={panelHeadingRef} detail={shownPanel.detail} />
  } else if (shownPanel?.kind === 'verify') {
    content = <VerifyPanel headingRef={panelHeadingRef} />
  } else if (shownPanel?.kind === 'session_ended') {
    content = <SessionEndedPanel headingRef={panelHeadingRef} />
  } else if (waiting) {
    content = (
      <CheckingOrderPanel
        phase={checkPhase(waiting, online)}
        total={waitingIntent ? waitingIntent.body.expected_grand_total_minor : null}
        shown={waitingIntent?.shown ?? null}
        placing={placing}
        retryIn={placeMutation.retryIn}
        onRetry={() => void place(true)}
        focus={lookup !== null}
      />
    )
  } else if (step === 'delivery') {
    content = (
      <DeliveryStep
        headingRef={stepHeadingRef}
        account={account}
        addresses={addresses}
        provinces={provinces}
        selectedId={chosenId}
        onSelect={setSelectedId}
        adding={adding}
        onAdd={() => setAdding(true)}
        onAddDone={onAddressAdded}
        book={book}
        onReadAgain={readAddresses}
        onAddCancel={() => {
          // The answer to a save may have been lost: the book may hold the address already.
          reloadQuietly(['addresses'])
          setAdding(false)
          setHeadingTurn((turn) => turn + 1)
        }}
        guestValues={guestValues}
        serverProblem={serverProblem}
        onGuestContinue={continueAsGuest}
        onContinue={continueWithAddress}
        onPhoneSaved={onPhoneSaved}
        onSessionEnded={onSessionEnded}
        onSignIn={() => clearIntent(owner)}
        failure={deliveryFailure}
        pending={quoteMutation.pending}
        retryIn={quoteMutation.retryIn}
      />
    )
  } else {
    content = (
      <ReviewStep
        headingRef={stepHeadingRef}
        noticeRef={noticeRef}
        quote={quote}
        itemCount={cart.item_count}
        photos={photosByLine(cart)}
        summary={summary}
        guest={guest}
        returnPolicies={returnPolicies}
        legalDocuments={legalDocuments}
        note={note}
        onNote={(value) => {
          setNote(value)
          setNoteServerError(null)
        }}
        onNoteBlur={() => setNoteTouched(true)}
        noteError={noteError}
        ageConfirmed={ageConfirmed}
        onAge={(value) => {
          setAgeConfirmed(value)
          setAgeServerError(null)
          // Without the box ticked the guest's body is not one that could be sent: its intent goes (08 §11.4).
          if (!value && guest) clearIntent(owner)
        }}
        onAgeBlur={() => setAgeTouched(true)}
        ageError={ageError}
        locked={locked}
        placing={placing}
        refreshing={quoteMutation.pending}
        retryIn={placeMutation.retryIn}
        accepting={accepting}
        acceptRetryIn={acceptMutation.retryIn}
        acceptFailure={acceptFailure}
        onAcceptPrice={(line) => void acceptPrice(line)}
        refreshFailure={refreshFailure}
        refreshRetryIn={quoteMutation.retryIn}
        onRefresh={() => void refresh(notice)}
        changes={changes}
        notice={notice}
        problem={reviewProblem}
        onPlace={() => void place(false)}
        onChangeDelivery={goToDelivery}
      />
    )
  }

  // The two steps have the summary beside them; a panel that takes the page does not.
  const withSummary = !recovery && !placedLookup && !shownPanel && !waiting
  // The shops whose chat link shows under the summary: on the delivery step only, and the rule,
  // not this screen, keeps the review step free of it (docs/08 §11.4, T-UI-072).
  const chatPlace = step === 'delivery' ? 'checkout_delivery' : 'checkout_review'
  const chatShops = cart.shops
    .filter((group) =>
      chatEntryVisible({
        enabled: chatEnabled,
        shopActive: group.shop.active ?? false,
        place: chatPlace,
      })
    )
    .map((group) => group.shop)
  // A quote of an earlier address is stale on step 1, so the summary drops it there.
  const summaryProps = {
    cart,
    quote: step === 'review' ? quote : null,
    addressPending: step === 'delivery',
    chatShops,
  }

  return (
    <>
      <div ref={scope} className={cn('mx-auto max-w-2xl py-4', withSummary && 'lg:max-w-6xl')}>
        <h1
          tabIndex={-1}
          className="font-display mb-4 text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl"
        >
          {t('checkout.page.heading')}
        </h1>
        {/* The wrappers stay put when the summary goes, so the step is never remounted. */}
        <div
          className={cn(
            withSummary && 'lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start lg:gap-10'
          )}
        >
          {withSummary ? <MobileOrderSummary {...summaryProps} className="mb-4 lg:hidden" /> : null}
          <div className="min-w-0">{content}</div>
          {withSummary ? (
            <DesktopOrderSummary {...summaryProps} className="hidden lg:block" />
          ) : null}
        </div>
      </div>
      <ActionBar
        scope={scope}
        amountLabel={
          summaryProps.quote
            ? t('checkout.complete.grand_total_cod')
            : t('checkout.page.items_subtotal')
        }
        amount={formatNPR((summaryProps.quote?.grand_total ?? cart.items_subtotal).amount_minor)}
      />
    </>
  )
}
