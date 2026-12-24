import { useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import type { Route } from '@tuyau/core/types'
import { splitServerErrors, type Problem } from '@shared/api/problem'
import { ORDER_LIMITS } from '@shared/constants/limits'
import { formatWorkspaceNPR } from '@shared/format/money'
import { MAX_DELIVERY_ATTEMPTS } from '@shared/orders/fulfillment_events'
import {
  DELIVERY_FAILURE_REASONS,
  type CodOutcome,
  type DeliveryFailureReason,
  type FulfillmentAction,
} from '@shared/ui/shop_order_actions'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useIntentKey } from '~/hooks/use_intent_key'
import { apiCall } from '~/lib/api'
import { messageFor } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { CheckboxField } from '~/components/forms/checkbox_field'
import { ChoiceField } from '~/components/forms/choice_field'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { TextField } from '~/components/forms/text_field'
import { TextareaField } from '~/components/forms/textarea_field'

/*
 * The shop's own shipment steps on the order page's Shipment section (docs/08 §2.5 orders
 * row, §7.3 tier 1; 05 §6.3 manual path; 02 J-12 steps 7 and 8, J-13; R1-S part 6d-i).
 * `fulfillmentActions` (shared/ui/shop_order_actions.ts) says which buttons show; each
 * opens its dialog, which sends `recordFulfillmentEvent` ⚷ with one key per intent, kept
 * across retries of the same values.
 *
 * - "Mark packed", "Try delivery again" and "Send back to shop" are tier 1 confirmations
 *   with no fields. "Mark delivered" is too, and says it cannot be undone (05 §6.3: the
 *   UI asks before `delivered`; a mistake is put right by DripNepal).
 * - "Mark shipped" asks for the courier (required) and, optionally, the tracking number
 *   and link; "Correct tracking" is the same form with the parcel's details filled in, and
 *   sends them all, so a cleared field is removed (06 §13.8).
 * - "Delivery failed" asks for the reason (required) and an optional note, which is kept
 *   with the parcel's record for good (`common.form.permanent_note`).
 * - "Confirm it came back" (R1-S part 6d-ii) asks, for each line the parcel carried, how
 *   many units can be sold again (all of them to start with), and a note, required once
 *   any unit is not, saying why (05 §5.8). It says that the order is then cancelled.
 * - "Record cash" (`recordCodCollection` ⚷, R1-S part 6d-ii) offers the outcomes
 *   `codOutcomes` allows: collected (the whole amount due, which it states and sends) or
 *   not collected, with an optional note kept with the record.
 * - For a COD order whose cash is not recorded yet, "Mark delivered" also asks whether the
 *   courier collected the amount due, ticked to start with, so both are recorded in one
 *   step (01 AC-FR-FUL-002-1): `delivered`, then `recordCodCollection` `collected`. If the
 *   second fails, the delivery stands, the toast says the cash is still to record, and
 *   the page offers "Record cash".
 *
 * A 422 puts each message under its field and keeps the form; a 409 shows the server's
 * reason with the parcel's status and reads the order again (`reloadFor`); after a timeout
 * the values and the key stay, so a retry replays. A dialog lives here, not under its
 * button, and focus goes back to the button, or to the page heading when it has gone
 * (08 §7.3 rule 1).
 */
export type FulfillmentOutcome =
  | 'packed'
  | 'shipped'
  | 'tracking_corrected'
  | 'delivered'
  | 'delivered_and_collected'
  | 'delivered_cash_pending'
  | 'delivery_failed'
  | 'reattempted'
  | 'sent_back'
  | 'returned'
  | 'cash_collected'
  | 'cash_not_collected'

// A line of the order as the return dialog needs it (`getShopOrder` `items[]`).
export type ParcelLine = {
  id: string
  title: string
  variant_label: string
  shipped_quantity: number | null
}

// The COD payment, for the cash dialogs; null for an order paid another way.
export type CashView = { amountMinor: number; awaiting: boolean; outcomes: CodOutcome[] }

type Body = Route.Body<'recordFulfillmentEvent'>

type Tracking = {
  courier_name: string | null
  tracking_number: string | null
  tracking_url: string | null
}

type DialogProps = {
  shopSlug: string
  number: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: (outcome: FulfillmentOutcome) => void
  onCloseAutoFocus: (event: Event) => void
}

const BUTTON_LABEL: Record<FulfillmentAction, Parameters<typeof t>[0]> = {
  pack: 'seller.order.fulfil.pack',
  ship: 'seller.order.fulfil.ship',
  correct_tracking: 'seller.order.fulfil.correct_tracking',
  deliver: 'seller.order.fulfil.deliver',
  fail_delivery: 'seller.order.fulfil.fail_delivery',
  reattempt: 'seller.order.fulfil.reattempt',
  send_back: 'seller.order.fulfil.send_back',
  confirm_returned: 'seller.order.fulfil.confirm_returned',
}

const REASON_LABEL: Record<DeliveryFailureReason, Parameters<typeof t>[0]> = {
  customer_unreachable: 'seller.order.fulfil.reason.customer_unreachable',
  refused: 'seller.order.fulfil.reason.refused',
  address_problem: 'seller.order.fulfil.reason.address_problem',
  other: 'seller.order.fulfil.reason.other',
}

// The main step of each state looks primary; the rest are outlined.
const PRIMARY: ReadonlySet<FulfillmentAction> = new Set(['ship', 'deliver'])

const ACTION_BUTTON = 'h-11 text-base md:h-9 md:text-sm'

// A refusal that means the page's data is out of date, so the order is read again.
function reloadFor(problem: Problem) {
  if (
    problem.code === 'INVALID_STATE_TRANSITION' ||
    problem.code === 'NOT_FOUND' ||
    problem.code === 'SHOP_NOT_ACTIVE' ||
    problem.code === 'FORBIDDEN'
  ) {
    router.reload()
  }
}

/*
 * One `recordFulfillmentEvent` request with the dialog's error state: `send` answers true
 * when the step was recorded; otherwise the field messages, the problem or the offline
 * note are set for the dialog to show.
 */
function useStepRequest(shopSlug: string, number: string, fields: ReadonlySet<string>) {
  const mutation = useApiMutation()
  const intentKey = useIntentKey<{ number: string; body: Body }>()
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({})

  async function send(body: Body) {
    setProblem(null)
    setOffline(false)
    setFieldErrors({})
    const key = intentKey.for({ number, body })
    const outcome = await mutation.run(() =>
      client.request('recordFulfillmentEvent', {
        params: { shopSlug, shopOrderNumber: number },
        body,
        headers: { 'Idempotency-Key': key },
        timeout: 30_000,
      })
    )
    if (!outcome) return false
    if (outcome.ok) return true
    // After a timeout the step may be recorded: the values and the key stay, so a retry replays.
    if ('offline' in outcome) {
      setOffline(true)
      return false
    }
    const found = outcome.problem
    // useApiMutation shows the wait next to the confirm button.
    if (found.code === 'RATE_LIMITED') return false
    const split = splitServerErrors(found, fields, messageFor)
    setFieldErrors(Object.fromEntries(split.fields))
    // Only what no field took goes to the alert; a refusal without field items shows as it is.
    setProblem(split.fields.size > 0 && split.formLevel.length === 0 ? null : found)
    reloadFor(found)
    return false
  }

  const clearField = (field: string) => setFieldErrors((previous) => ({ ...previous, [field]: [] }))

  return { mutation, problem, offline, fieldErrors, send, clearField }
}

type PlainStep = 'pack' | 'deliver' | 'reattempt' | 'send_back'

const PLAIN_STEP: Record<
  PlainStep,
  {
    event: 'packed' | 'delivered' | 'reattempt' | 'returning'
    outcome: FulfillmentOutcome
    title: Parameters<typeof t>[0]
    consequence: Parameters<typeof t>[0]
    confirm: Parameters<typeof t>[0]
  }
> = {
  pack: {
    event: 'packed',
    outcome: 'packed',
    title: 'seller.order.fulfil.pack_title',
    consequence: 'seller.order.fulfil.pack_consequence',
    confirm: 'seller.order.fulfil.pack',
  },
  deliver: {
    event: 'delivered',
    outcome: 'delivered',
    title: 'seller.order.fulfil.deliver_title',
    consequence: 'seller.order.fulfil.deliver_consequence',
    confirm: 'seller.order.fulfil.deliver',
  },
  reattempt: {
    event: 'reattempt',
    outcome: 'reattempted',
    title: 'seller.order.fulfil.reattempt_title',
    consequence: 'seller.order.fulfil.reattempt_consequence',
    confirm: 'seller.order.fulfil.reattempt',
  },
  send_back: {
    event: 'returning',
    outcome: 'sent_back',
    title: 'seller.order.fulfil.send_back_title',
    consequence: 'seller.order.fulfil.send_back_consequence',
    confirm: 'seller.order.fulfil.send_back',
  },
}

const NO_FIELDS: ReadonlySet<string> = new Set()

const CASH_ID = 'deliver-cash'

function PlainStepDialog({
  step,
  attemptCount,
  cash,
  shopSlug,
  number,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: DialogProps & { step: PlainStep; attemptCount: number; cash: CashView | null }) {
  const request = useStepRequest(shopSlug, number, NO_FIELDS)
  const cashKey = useIntentKey<{ number: string }>()
  const spec = PLAIN_STEP[step]
  // Delivery and the cash in one step, for a COD order whose cash is not recorded yet.
  const asksCash = step === 'deliver' && cash !== null && cash.awaiting
  const [collected, setCollected] = useState(true)
  // The cash request after the delivery: the dialog stays open and pending until it settles.
  const [recordingCash, setRecordingCash] = useState(false)
  const pending = request.mutation.pending || recordingCash

  async function confirm() {
    if (pending) return
    if (!(await request.send({ event: spec.event }))) return
    if (!asksCash || !collected) {
      onOpenChange(false)
      onDone(spec.outcome)
      return
    }
    // The delivery stands whatever happens next; a failed cash record is offered again, and a
    // retry with the same key lands on the server's same-outcome no-op.
    setRecordingCash(true)
    const outcome = await apiCall(() =>
      client.request('recordCodCollection', {
        params: { shopSlug, shopOrderNumber: number },
        body: { outcome: 'collected', amount_minor: cash.amountMinor },
        headers: { 'Idempotency-Key': cashKey.for({ number }) },
        timeout: 30_000,
      })
    )
    setRecordingCash(false)
    onOpenChange(false)
    onDone(outcome.ok ? 'delivered_and_collected' : 'delivered_cash_pending')
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(spec.title, { number })}
      consequence={t(spec.consequence, {
        attempt: attemptCount + 1,
        most: MAX_DELIVERY_ATTEMPTS,
      })}
      confirmLabel={t(spec.confirm)}
      pendingLabel={t('seller.order.fulfil.saving')}
      destructive={false}
      pending={pending}
      retryIn={request.mutation.retryIn}
      onConfirm={() => void confirm()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {asksCash && (
        <CheckboxField
          id={CASH_ID}
          label={t('seller.order.fulfil.deliver_cash', {
            amount: formatWorkspaceNPR(cash.amountMinor),
          })}
          description={t('seller.order.fulfil.deliver_cash_help')}
          checked={collected}
          onChange={setCollected}
          onBlur={() => undefined}
          errors={[]}
        />
      )}
      <ProblemAlert problem={request.problem} offline={request.offline} entity="shipment" />
    </ConfirmDialog>
  )
}

const SHIP_FIELDS: ReadonlySet<string> = new Set([
  'courier_name',
  'tracking_number',
  'tracking_url',
  'note',
])
const COURIER_ID = 'ship-courier'
const TRACKING_NUMBER_ID = 'ship-tracking-number'
const TRACKING_URL_ID = 'ship-tracking-url'
const COURIER_MIN = 2

const orNull = (value: string) => (value.trim() === '' ? null : value.trim())

function ShipDialog({
  correction,
  tracking,
  shopSlug,
  number,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: DialogProps & { correction: boolean; tracking: Tracking }) {
  const request = useStepRequest(shopSlug, number, SHIP_FIELDS)
  const [courier, setCourier] = useState(correction ? (tracking.courier_name ?? '') : '')
  const [trackingNumber, setTrackingNumber] = useState(
    correction ? (tracking.tracking_number ?? '') : ''
  )
  const [trackingUrl, setTrackingUrl] = useState(correction ? (tracking.tracking_url ?? '') : '')
  const [courierMissing, setCourierMissing] = useState(false)

  async function confirm() {
    // Nothing is sent without a courier (AC-FR-FUL-001-1); the field says so and takes focus.
    if (courier.trim().length < COURIER_MIN) {
      setCourierMissing(true)
      document.getElementById(COURIER_ID)?.focus()
      return
    }
    const body = {
      event: 'shipped',
      courier_name: courier.trim(),
      tracking_number: orNull(trackingNumber),
      tracking_url: orNull(trackingUrl),
    } satisfies Body
    if (await request.send(body)) {
      onOpenChange(false)
      onDone(correction ? 'tracking_corrected' : 'shipped')
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(
        correction ? 'seller.order.fulfil.correct_title' : 'seller.order.fulfil.ship_title',
        { number }
      )}
      consequence={t(
        correction
          ? 'seller.order.fulfil.correct_consequence'
          : 'seller.order.fulfil.ship_consequence'
      )}
      confirmLabel={t(
        correction ? 'seller.order.fulfil.correct_confirm' : 'seller.order.fulfil.ship'
      )}
      pendingLabel={t('seller.order.fulfil.saving')}
      destructive={false}
      pending={request.mutation.pending}
      retryIn={request.mutation.retryIn}
      onConfirm={() => void confirm()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <TextField
        id={COURIER_ID}
        label={t('seller.order.fulfil.courier_label')}
        autoComplete="off"
        value={courier}
        errors={
          courierMissing
            ? [t('seller.order.fulfil.courier_required')]
            : (request.fieldErrors.courier_name ?? [])
        }
        onChange={(next) => {
          setCourier(next)
          setCourierMissing(false)
          request.clearField('courier_name')
        }}
        onBlur={() => undefined}
      />
      <TextField
        id={TRACKING_NUMBER_ID}
        label={t('seller.order.fulfil.tracking_number_label')}
        autoComplete="off"
        spellCheck={false}
        value={trackingNumber}
        errors={request.fieldErrors.tracking_number ?? []}
        onChange={(next) => {
          setTrackingNumber(next)
          request.clearField('tracking_number')
        }}
        onBlur={() => undefined}
      />
      <TextField
        id={TRACKING_URL_ID}
        label={t('seller.order.fulfil.tracking_url_label')}
        description={t('seller.order.fulfil.tracking_url_help')}
        type="url"
        inputMode="url"
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        value={trackingUrl}
        errors={request.fieldErrors.tracking_url ?? []}
        onChange={(next) => {
          setTrackingUrl(next)
          request.clearField('tracking_url')
        }}
        onBlur={() => undefined}
      />
      <ProblemAlert problem={request.problem} offline={request.offline} entity="shipment" />
    </ConfirmDialog>
  )
}

const FAILED_FIELDS: ReadonlySet<string> = new Set(['failure_reason', 'note'])
const REASON_ID = 'failed-reason'
const FAILED_NOTE_ID = 'failed-note'

function DeliveryFailedDialog({
  shopSlug,
  number,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: DialogProps) {
  const request = useStepRequest(shopSlug, number, FAILED_FIELDS)
  const [reason, setReason] = useState<DeliveryFailureReason | ''>('')
  const [note, setNote] = useState('')
  const [reasonMissing, setReasonMissing] = useState(false)

  async function confirm() {
    // Nothing is sent without a reason (AC-FR-FUL-002-2); the field says so and takes focus.
    if (reason === '') {
      setReasonMissing(true)
      document.getElementById(REASON_ID)?.focus()
      return
    }
    const body = {
      event: 'delivery_failed',
      failure_reason: reason,
      note: orNull(note),
    } satisfies Body
    if (await request.send(body)) {
      onOpenChange(false)
      onDone('delivery_failed')
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('seller.order.fulfil.failed_title', { number })}
      consequence={t('seller.order.fulfil.failed_consequence')}
      confirmLabel={t('seller.order.fulfil.failed_confirm')}
      pendingLabel={t('seller.order.fulfil.saving')}
      destructive={false}
      pending={request.mutation.pending}
      retryIn={request.mutation.retryIn}
      onConfirm={() => void confirm()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <ChoiceField
        id={REASON_ID}
        label={t('seller.order.fulfil.reason_label')}
        placeholder={t('seller.order.fulfil.reason_placeholder')}
        value={reason}
        options={DELIVERY_FAILURE_REASONS.map((value) => ({
          value,
          label: t(REASON_LABEL[value]),
        }))}
        errors={
          reasonMissing
            ? [t('seller.order.fulfil.reason_required')]
            : (request.fieldErrors.failure_reason ?? [])
        }
        onChange={(next) => {
          setReason(next)
          setReasonMissing(false)
          request.clearField('failure_reason')
        }}
      />
      <TextareaField
        id={FAILED_NOTE_ID}
        label={t('seller.order.fulfil.note_label')}
        description={t('common.form.permanent_note')}
        maxLength={ORDER_LIMITS.fulfillmentNote}
        value={note}
        errors={request.fieldErrors.note ?? []}
        onChange={(next) => {
          setNote(next)
          request.clearField('note')
        }}
        onBlur={() => undefined}
      />
      <ProblemAlert problem={request.problem} offline={request.offline} entity="shipment" />
    </ConfirmDialog>
  )
}

const RETURN_NOTE_ID = 'returned-note'
const returnedCountId = (lineId: string) => `returned-${lineId}`

function ReturnedDialog({
  lines,
  shopSlug,
  number,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: DialogProps & { lines: ParcelLine[] }) {
  const request = useStepRequest(shopSlug, number, new Set(['note']))
  const sent = lines.filter((line) => (line.shipped_quantity ?? 0) > 0)
  const [counts, setCounts] = useState<Record<string, string>>(() =>
    Object.fromEntries(sent.map((line) => [line.id, String(line.shipped_quantity)]))
  )
  const [note, setNote] = useState('')
  const [countErrors, setCountErrors] = useState<Record<string, string>>({})
  const [noteMissing, setNoteMissing] = useState(false)

  async function confirm() {
    const errors: Record<string, string> = {}
    const items = sent.map((line) => {
      const shipped = line.shipped_quantity ?? 0
      const value = counts[line.id]?.trim() ?? ''
      const count = /^\d+$/.test(value) ? Number(value) : Number.NaN
      if (!(count >= 0 && count <= shipped)) {
        errors[line.id] = t('seller.order.fulfil.returned_count_invalid', { most: shipped })
      }
      return { order_item_id: line.id, restock_quantity: count, shipped }
    })
    setCountErrors(errors)
    const firstBad = sent.find((line) => errors[line.id])
    if (firstBad) {
      document.getElementById(returnedCountId(firstBad.id))?.focus()
      return
    }
    // A unit that is not sold again needs its reason (05 §5.8); the field says so and takes focus.
    const damaged = items.some((item) => item.restock_quantity < item.shipped)
    if (damaged && note.trim() === '') {
      setNoteMissing(true)
      document.getElementById(RETURN_NOTE_ID)?.focus()
      return
    }
    const body = {
      event: 'returned_to_origin',
      items: items.map((item) => ({
        order_item_id: item.order_item_id,
        restock_quantity: item.restock_quantity,
      })),
      note: orNull(note),
    } satisfies Body
    if (await request.send(body)) {
      onOpenChange(false)
      onDone('returned')
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('seller.order.fulfil.returned_title', { number })}
      consequence={t('seller.order.fulfil.returned_consequence')}
      confirmLabel={t('seller.order.fulfil.returned_confirm')}
      pendingLabel={t('seller.order.fulfil.saving')}
      destructive={false}
      pending={request.mutation.pending}
      retryIn={request.mutation.retryIn}
      onConfirm={() => void confirm()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {sent.map((line) => (
        <TextField
          key={line.id}
          id={returnedCountId(line.id)}
          label={t('seller.order.fulfil.returned_line', {
            item: line.variant_label === '' ? line.title : `${line.title}, ${line.variant_label}`,
            sent: line.shipped_quantity ?? 0,
          })}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={counts[line.id] ?? ''}
          errors={countErrors[line.id] ? [countErrors[line.id]] : []}
          onChange={(next) => {
            setCounts((previous) => ({ ...previous, [line.id]: next }))
            setCountErrors((previous) => ({ ...previous, [line.id]: '' }))
          }}
          onBlur={() => undefined}
        />
      ))}
      <TextareaField
        id={RETURN_NOTE_ID}
        label={t('seller.order.fulfil.returned_note_label')}
        description={t('common.form.permanent_note')}
        maxLength={ORDER_LIMITS.fulfillmentNote}
        value={note}
        errors={
          noteMissing
            ? [t('seller.order.fulfil.returned_note_required')]
            : (request.fieldErrors.note ?? [])
        }
        onChange={(next) => {
          setNote(next)
          setNoteMissing(false)
          request.clearField('note')
        }}
        onBlur={() => undefined}
      />
      <ProblemAlert problem={request.problem} offline={request.offline} entity="shipment" />
    </ConfirmDialog>
  )
}

type CashBody = Route.Body<'recordCodCollection'>

const CASH_FIELDS: ReadonlySet<string> = new Set(['outcome', 'amount_minor', 'note'])
const CASH_OUTCOME_ID = 'cash-outcome'
const CASH_NOTE_ID = 'cash-note'

function CashDialog({
  cash,
  shopSlug,
  number,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: DialogProps & { cash: CashView }) {
  const mutation = useApiMutation()
  const intentKey = useIntentKey<{ number: string; body: CashBody }>()
  const [outcome, setOutcome] = useState<CodOutcome | ''>(
    cash.outcomes.length === 1 ? cash.outcomes[0] : ''
  )
  const [note, setNote] = useState('')
  const [outcomeMissing, setOutcomeMissing] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({})
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)
  const amount = formatWorkspaceNPR(cash.amountMinor)

  async function confirm() {
    setProblem(null)
    setOffline(false)
    setFieldErrors({})
    if (outcome === '') {
      setOutcomeMissing(true)
      document.getElementById(CASH_OUTCOME_ID)?.focus()
      return
    }
    const body = (
      outcome === 'collected'
        ? { outcome, amount_minor: cash.amountMinor, note: orNull(note) }
        : { outcome, note: orNull(note) }
    ) satisfies CashBody
    const key = intentKey.for({ number, body })
    const result = await mutation.run(() =>
      client.request('recordCodCollection', {
        params: { shopSlug, shopOrderNumber: number },
        body,
        headers: { 'Idempotency-Key': key },
        timeout: 30_000,
      })
    )
    if (!result) return
    if (result.ok) {
      onOpenChange(false)
      onDone(outcome === 'collected' ? 'cash_collected' : 'cash_not_collected')
      return
    }
    // After a timeout the outcome may be recorded: the values and the key stay, so a retry replays.
    if ('offline' in result) {
      setOffline(true)
      return
    }
    const found = result.problem
    if (found.code === 'RATE_LIMITED') return
    const split = splitServerErrors(found, CASH_FIELDS, messageFor)
    setFieldErrors(Object.fromEntries(split.fields))
    setProblem(split.fields.size > 0 && split.formLevel.length === 0 ? null : found)
    reloadFor(found)
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('seller.order.fulfil.cash_title', { number })}
      consequence={t('seller.order.fulfil.cash_consequence', { amount })}
      confirmLabel={t('seller.order.fulfil.cash_confirm')}
      pendingLabel={t('seller.order.fulfil.saving')}
      destructive={false}
      pending={mutation.pending}
      retryIn={mutation.retryIn}
      onConfirm={() => void confirm()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <ChoiceField
        id={CASH_OUTCOME_ID}
        label={t('seller.order.fulfil.cash_outcome_label')}
        placeholder={t('seller.order.fulfil.cash_outcome_placeholder')}
        value={outcome}
        options={cash.outcomes.map((value) => ({
          value,
          label:
            value === 'collected'
              ? t('seller.order.fulfil.cash_collected', { amount })
              : t('seller.order.fulfil.cash_not_collected'),
        }))}
        errors={
          outcomeMissing
            ? [t('seller.order.fulfil.cash_outcome_required')]
            : [...(fieldErrors.outcome ?? []), ...(fieldErrors.amount_minor ?? [])]
        }
        onChange={(next) => {
          setOutcome(next)
          setOutcomeMissing(false)
          setFieldErrors((previous) => ({ ...previous, outcome: [], amount_minor: [] }))
        }}
      />
      <TextareaField
        id={CASH_NOTE_ID}
        label={t('seller.order.fulfil.note_label')}
        description={t('common.form.permanent_note')}
        maxLength={ORDER_LIMITS.codNote}
        value={note}
        errors={fieldErrors.note ?? []}
        onChange={(next) => {
          setNote(next)
          setFieldErrors((previous) => ({ ...previous, note: [] }))
        }}
        onBlur={() => undefined}
      />
      <ProblemAlert problem={problem} offline={offline} entity="cod_payment" />
    </ConfirmDialog>
  )
}

type Dialog = FulfillmentAction | 'record_cash'

export function FulfillmentActions({
  shopSlug,
  number,
  actions,
  attemptCount,
  tracking,
  lines,
  cash,
  outlined,
  onDone,
}: {
  shopSlug: string
  number: string
  actions: readonly FulfillmentAction[]
  attemptCount: number
  tracking: Tracking
  lines: ParcelLine[]
  cash: CashView | null
  // Another primary action (the courier booking) is offered beside these.
  outlined: boolean
  onDone: (outcome: FulfillmentOutcome) => void
}) {
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [open, setOpen] = useState(false)
  const [turn, setTurn] = useState(0)
  const pressed = useRef<HTMLElement | null>(null)
  const done = useRef(false)

  function show(action: Dialog, button: HTMLElement) {
    pressed.current = button
    done.current = false
    setDialog(action)
    setTurn((previous) => previous + 1)
    setOpen(true)
  }

  // After a change the page moves focus itself; otherwise back to the button, or the heading.
  function onCloseAutoFocus(event: Event) {
    event.preventDefault()
    if (done.current) return
    const button = pressed.current
    if (button?.isConnected) button.focus()
    else document.querySelector<HTMLElement>('#main h1')?.focus()
  }

  function finish(outcome: FulfillmentOutcome) {
    done.current = true
    onDone(outcome)
  }

  const recordsCash = cash !== null && cash.outcomes.length > 0
  const common = {
    shopSlug,
    number,
    open,
    onOpenChange: setOpen,
    onDone: finish,
    onCloseAutoFocus,
  }

  return (
    <>
      {(actions.length > 0 || recordsCash) && (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <Button
              key={action}
              type="button"
              variant={PRIMARY.has(action) && !outlined ? 'default' : 'outline'}
              className={ACTION_BUTTON}
              onClick={(event) => show(action, event.currentTarget)}
            >
              {t(BUTTON_LABEL[action])}
            </Button>
          ))}
          {recordsCash && (
            <Button
              type="button"
              variant="outline"
              className={ACTION_BUTTON}
              onClick={(event) => show('record_cash', event.currentTarget)}
            >
              {t('seller.order.fulfil.record_cash')}
            </Button>
          )}
        </div>
      )}
      {(dialog === 'pack' ||
        dialog === 'deliver' ||
        dialog === 'reattempt' ||
        dialog === 'send_back') && (
        <PlainStepDialog
          key={turn}
          step={dialog}
          attemptCount={attemptCount}
          cash={cash}
          {...common}
        />
      )}
      {(dialog === 'ship' || dialog === 'correct_tracking') && (
        <ShipDialog
          key={turn}
          correction={dialog === 'correct_tracking'}
          tracking={tracking}
          {...common}
        />
      )}
      {dialog === 'fail_delivery' && <DeliveryFailedDialog key={turn} {...common} />}
      {dialog === 'confirm_returned' && <ReturnedDialog key={turn} lines={lines} {...common} />}
      {dialog === 'record_cash' && cash !== null && (
        <CashDialog key={turn} cash={cash} {...common} />
      )}
    </>
  )
}
