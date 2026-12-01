import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import { router } from '@inertiajs/react'
import type { Problem } from '@shared/api/problem'
import { ORDER_LIMITS } from '@shared/constants/limits'
import { formatNPR } from '@shared/format/money'
import type { Cart } from '@shared/ui/cart_notices'
import { sameBody } from '@shared/ui/checkout_intent'
import {
  blockersOf,
  changesBetween,
  firstAffectedShop,
  guestQuoteBody,
  isBlocked,
  noteTooLong,
  placeOrderBody,
  placeOutcomeOf,
  quoteOutcomeOf,
  reviewErrorsOf,
  shopIndexOf,
  type Quote,
  type QuoteBody,
  type QuoteChanges,
  type GuestValues,
} from '@shared/ui/checkout_review'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { announce } from '~/lib/announce'
import {
  backToReady,
  clearIntent,
  GUEST_OWNER,
  intentFor,
  markSent,
  readIntent,
  type Intent,
} from '~/lib/checkout_intent'
import { messageFor } from '~/lib/forms'
import { t } from '~/lib/checkout_text'
import type { Place, SavedAddress } from '~/components/account/address_form'
import type { LegalDocumentLink } from '~/components/auth/legal_document_links'
import { PausedPanel, VerifyPanel } from '~/components/checkout/checkout_panels'
import type {
  CheckoutAccount,
  DeliveryFailure,
  DeliverySummary,
  GuestDetails,
  QuoteAnswer,
} from '~/components/checkout/checkout_types'
import { DeliveryStep } from '~/components/checkout/delivery_step'
import { summaryOfAddress, summaryOfGuest } from '~/components/checkout/delivery_summary'
import {
  AGE_ID,
  groupHeadingId,
  NOTE_ID,
  ReviewStep,
  type AcceptedLine,
} from '~/components/checkout/review_step'

/*
 * The checkout page's content (docs/08 §2.2, §3.1, §4.3 `CheckoutStepper`, §11.3
 * "At checkout", §11.4; 02 J-05, AC-J05-06 to AC-J05-09, AC-J05-14, AC-J05-15,
 * AC-J05-17; 01 AC-FR-CHK-001 to -5, AC-FR-CHK-003; R1-S part 4g-ii): the steps,
 * the quote, and "Place order" with every outcome that has a business meaning.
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
 *   review is locked. `place()` below is the one place that reads the outcome:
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
 *     the first group they are about (AC-J05-07 to AC-J05-09, AC-J05-15).
 *   - 422 `VALIDATION_FAILED`: the intent goes back to `ready` under the same
 *     key; the note and 18+ errors show on the review, the contact, address and
 *     saved-address errors on step 1. 403 `EMAIL_NOT_VERIFIED`: the verify panel,
 *     the same key. 429: the same key, the wait beside the button. 503: the
 *     paused panel, the intent cleared.
 *   - Anything else (a network failure, a timeout, a 5xx, 409
 *     `IDEMPOTENCY_IN_PROGRESS` after its retries, any other 403, an idempotency
 *     400 or 422): the intent stays `sent`, and "We couldn't confirm your order.
 *     Try again." resends the same key and the same body, which is safe: the
 *     server replays the first answer or runs the order once (06 §7.4). This is
 *     the branch part 4g-iii replaces with "Checking your order…", the check of
 *     `listMyOrders` and the recovery of a `sent` intent on a later visit; the
 *     "This order was already placed" panel for a converted cart replaces the
 *     `CART_CHANGED` re-quote. A `sent` intent left by an earlier page whose body
 *     is not the review's is dropped at the press, never reused for another body.
 * - The forms (guest details, add address, add mobile number) load on demand, so
 *   they are not in the page's initial JavaScript (`lazy_forms.tsx`, T-UI-012).
 */
type Panel = { kind: 'verify' } | { kind: 'paused'; detail: string | null }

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
  account,
  addresses,
  provinces,
  returnPolicies,
  legalDocuments,
  userId,
  enabled,
}: {
  cart: Cart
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
}) {
  const owner = userId ?? GUEST_OWNER
  const guest = account === null
  const quoteMutation = useApiMutation()
  const placeMutation = useApiMutation()
  const acceptMutation = useApiMutation()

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
  const [unknown, setUnknown] = useState<{ problem: Problem | null } | null>(null)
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
  const turns = useRef(0)
  // An order call or an accepted price is under way. The ref decides at once (two presses in one
  // tick), the state draws it.
  const busy = useRef(false)

  // The address book changed (a reload after "Save address"): choose the one that was just added.
  if (seenAddresses !== addresses) {
    setSeenAddresses(addresses)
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
    if (body) intentFor(owner, body)
  }, [step, quote, quoteBody, note, ageConfirmed, owner])

  // The quote of the default address, once, in the browser only (docs/09 §13.8 rule 1).
  const onFirstRender = useEffectEvent(() => {
    if (started.current || !first || !enabled || needsVerification) return
    started.current = true
    const body: QuoteBody = { address_id: first.id, payment_method: 'cod' }
    void requestQuote(body, summaryOfAddress(first), 'initial')
  })
  useEffect(() => {
    onFirstRender()
  }, [])

  function stepBack(failure: DeliveryFailure | null) {
    setDeliveryFailure(failure)
    setStep('delivery')
  }

  /*
   * Asks `quoteCheckout` and shows the answer. `continue` is a press of
   * "Continue" on step 1 (a success starts the review afresh); `initial` is the
   * quote of the default address when the page opens; `requote` is the current
   * quote asked for after a refusal. Whatever else happens, the customer is
   * back on step 1 with the reason, except for a guest's 422 on `continue`,
   * which the form that asked puts on its fields.
   */
  async function requestQuote(
    body: QuoteBody,
    who: DeliverySummary,
    mode: 'continue' | 'initial' | 'requote'
  ): Promise<QuoteAnswer> {
    const forGuest = !('address_id' in body)
    const outcome = await quoteMutation.run(() =>
      client.request('quoteCheckout', { body, timeout: 30_000 })
    )
    if (!outcome) return { kind: 'stopped' }
    if (outcome.ok) {
      const fresh: Quote = outcome.data.data
      setQuoteBody(body)
      setSummary(who)
      setQuote(fresh)
      setDeliveryFailure(null)
      setStep('review')
      if (mode === 'continue') {
        setChanges(null)
        setNotice(null)
        setUnknown(null)
        setReviewProblem(null)
      }
      if (mode === 'initial') {
        announce(t('checkout.page.ready', { total: formatNPR(fresh.grand_total.amount_minor) }))
      }
      return { kind: 'quoted', quote: fresh }
    }
    if ('offline' in outcome) {
      stepBack({ problem: null, offline: true })
      return { kind: 'stopped' }
    }
    const { problem } = outcome
    switch (quoteOutcomeOf(problem, forGuest)) {
      case 'fields':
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
        // useApiMutation shows the wait next to step 1's button.
        if (mode !== 'continue') stepBack(null)
        return { kind: 'stopped' }
      case 'gone':
        // The saved address left the book (another tab): the list catches up.
        router.reload({ only: ['addresses'] })
        stepBack({ problem, offline: false })
        return { kind: 'stopped' }
      case 'failed':
        stepBack({ problem, offline: false })
        return { kind: 'stopped' }
    }
  }

  function continueWithAddress() {
    const address = addresses.find((candidate) => candidate.id === chosenId)
    if (!address) return
    void requestQuote(
      { address_id: address.id, payment_method: 'cod' },
      summaryOfAddress(address),
      'continue'
    )
  }

  function continueAsGuest(details: GuestDetails) {
    setGuestValues(details.values)
    setServerProblem(null)
    return requestQuote(guestQuoteBody(details.values), summaryOfGuest(details), 'continue')
  }

  function goToDelivery() {
    setDeliveryFailure(null)
    setStep('delivery')
  }

  // "Save address" worked: reload the book, choose the new address, close the form.
  function onAddressAdded() {
    setAwaitingNew(new Set(addresses.map((address) => address.id)))
    router.reload({
      only: ['addresses'],
      onFinish: () => {
        setAdding(false)
        setHeadingTurn((turn) => turn + 1)
      },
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
    const outcome = await acceptMutation.run(() =>
      client.request('updateCartItem', {
        params: { cartItemId: line.cartItemId },
        body: { quantity: line.quantity },
        timeout: 30_000,
      })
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
      if (problem.code !== 'NOT_FOUND') {
        // useApiMutation shows a RATE_LIMITED wait above the groups; anything else shows its detail.
        if (problem.code !== 'RATE_LIMITED') setAcceptFailure({ problem, offline: false })
        endAccept()
        return
      }
      // The line left the cart in another tab: the order is shown as it is now.
      gone = true
    }
    setNotice(gone ? t('checkout.page.accept_gone') : null)
    setChanges(null)
    const answer = await requestQuote(quoteBody, summary, 'requote')
    endAccept()
    if (answer.kind !== 'quoted') return
    if (gone) {
      aim({ target: 'notice' })
      return
    }
    const index = shopIndexOf(answer.quote, line.shopSlug)
    if (index !== null) aim({ target: 'group', index })
    announce(
      t('checkout.page.price_accepted', {
        item: line.item,
        total: formatNPR(answer.quote.grand_total.amount_minor),
      })
    )
  }

  // 409 `PRICE_CHANGED`: the new quote, what changed in it, and the customer's new confirmation.
  function onPriceChanged(fresh: Quote) {
    clearIntent(owner)
    const changed = quote ? changesBetween(quote, fresh) : null
    // A line to accept, or only a new total (a delivery fee that moved), which the button names.
    const said = blockersOf(fresh).price
      ? t('checkout.page.price_changed')
      : t('checkout.page.total_changed')
    setQuote(fresh)
    setChanges(changed)
    setNotice(said)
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
    clearIntent(owner)
    const reason = problem.detail ?? t('checkout.page.refused_default')
    setNotice(reason)
    setChanges(null)
    if (!quoteBody || !summary) return
    const answer = await requestQuote(quoteBody, summary, 'requote')
    if (answer.kind !== 'quoted') return
    const index = firstAffectedShop(answer.quote)
    if (index === null) {
      aim({ target: 'notice' })
      return
    }
    aim({ target: 'group', index })
    announce(reason)
  }

  // 422 `VALIDATION_FAILED`: nothing was stored; each error goes to the step that has its field.
  function onInvalid(problem: Problem, sent: Intent) {
    backToReady(owner, sent)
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
   * "Place order", and "Try again" after an outcome that was not known (`resend`).
   * The first checks the note and the 18+ box, takes the intent for the body the
   * customer is looking at and marks it `sent` before the request leaves; the
   * second sends the stored `sent` intent as it is.
   */
  async function place(resend: boolean) {
    if (!quote || !quoteBody || busy.current || quoteMutation.pending) return
    if (placeMutation.retryIn > 0) return
    const stored = resend ? readIntent(owner) : null
    let intent: Intent
    if (stored && stored.state === 'sent') {
      intent = stored
    } else {
      if (isBlocked(blockersOf(quote))) return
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
      // A `sent` intent an earlier page left holds another review's body: it is dropped, not reused.
      if (intent.state === 'sent' && !sameBody(intent.body, body)) {
        clearIntent(owner)
        intent = intentFor(owner, body)
      }
    }
    const sent = markSent(owner, intent)
    busy.current = true
    setPlacing(true)
    setUnknown(null)
    setNotice(null)
    setChanges(null)
    setReviewProblem(null)
    setNoteServerError(null)
    setAgeServerError(null)
    const outcome = await placeMutation.run(() =>
      client.request('placeOrder', {
        body: sent.body,
        headers: { 'Idempotency-Key': sent.key },
        timeout: 30_000,
      })
    )
    // One call at a time, or a `RATE_LIMITED` wait still running: nothing was sent.
    if (!outcome) {
      backToReady(owner, sent)
      release()
      return
    }
    if (outcome.ok) {
      clearIntent(owner)
      // The order-complete page takes focus on its heading; the review stays locked until it opens.
      router.visit(outcome.data.data.next_action.url)
      return
    }
    release()
    // PART 4g-iii: the unknown outcome ("Checking your order…") replaces both `unknown` branches.
    if ('offline' in outcome) {
      setUnknown({ problem: null })
      return
    }
    const { problem } = outcome
    const result = placeOutcomeOf(problem)
    switch (result.kind) {
      case 'price_changed':
        onPriceChanged(result.quote)
        return
      case 'refused':
        await onRefused(problem)
        return
      case 'invalid':
        onInvalid(problem, sent)
        return
      case 'unverified':
        backToReady(owner, sent)
        setPanel({ kind: 'verify' })
        return
      case 'rate_limited':
        // useApiMutation shows the wait next to the button.
        backToReady(owner, sent)
        return
      case 'paused':
        clearIntent(owner)
        setPanel({ kind: 'paused', detail: problem.detail ?? null })
        return
      case 'unknown':
        setUnknown({ problem })
        return
    }
  }

  const locked = placing || accepting !== null || unknown !== null

  let content: ReactNode
  if (shownPanel?.kind === 'paused') {
    content = <PausedPanel headingRef={panelHeadingRef} detail={shownPanel.detail} />
  } else if (shownPanel?.kind === 'verify') {
    content = <VerifyPanel headingRef={panelHeadingRef} />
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
        onAddCancel={() => {
          setAdding(false)
          setHeadingTurn((turn) => turn + 1)
        }}
        guestValues={guestValues}
        serverProblem={serverProblem}
        onGuestContinue={continueAsGuest}
        onContinue={continueWithAddress}
        onPhoneSaved={onPhoneSaved}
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
        changes={changes}
        notice={notice}
        problem={reviewProblem}
        unknown={unknown}
        onPlace={() => void place(false)}
        onResend={() => void place(true)}
        onChangeDelivery={goToDelivery}
      />
    )
  }

  return (
    <div className="mx-auto max-w-2xl py-4">
      <h1
        tabIndex={-1}
        className="font-heading mb-4 text-2xl font-semibold tracking-tight outline-none md:text-3xl"
      >
        {t('checkout.page.heading')}
      </h1>
      {content}
    </div>
  )
}
