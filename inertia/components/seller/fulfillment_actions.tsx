import { useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import type { Route } from '@tuyau/core/types'
import { splitServerErrors, type Problem } from '@shared/api/problem'
import { ORDER_LIMITS } from '@shared/constants/limits'
import { MAX_DELIVERY_ATTEMPTS } from '@shared/orders/fulfillment_events'
import {
  DELIVERY_FAILURE_REASONS,
  type DeliveryFailureReason,
  type FulfillmentAction,
} from '@shared/ui/shop_order_actions'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useIntentKey } from '~/hooks/use_intent_key'
import { messageFor } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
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
  | 'delivery_failed'
  | 'reattempted'
  | 'sent_back'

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

function PlainStepDialog({
  step,
  attemptCount,
  shopSlug,
  number,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: DialogProps & { step: PlainStep; attemptCount: number }) {
  const request = useStepRequest(shopSlug, number, NO_FIELDS)
  const spec = PLAIN_STEP[step]

  async function confirm() {
    if (await request.send({ event: spec.event })) {
      onOpenChange(false)
      onDone(spec.outcome)
    }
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
      pending={request.mutation.pending}
      retryIn={request.mutation.retryIn}
      onConfirm={() => void confirm()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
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

export function FulfillmentActions({
  shopSlug,
  number,
  actions,
  attemptCount,
  tracking,
  outlined,
  onDone,
}: {
  shopSlug: string
  number: string
  actions: readonly FulfillmentAction[]
  attemptCount: number
  tracking: Tracking
  // Another primary action (the courier booking) is offered beside these.
  outlined: boolean
  onDone: (outcome: FulfillmentOutcome) => void
}) {
  const [dialog, setDialog] = useState<FulfillmentAction | null>(null)
  const [open, setOpen] = useState(false)
  const [turn, setTurn] = useState(0)
  const pressed = useRef<HTMLElement | null>(null)
  const done = useRef(false)

  function show(action: FulfillmentAction, button: HTMLElement) {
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
      {actions.length > 0 && (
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
        </div>
      )}
      {(dialog === 'pack' ||
        dialog === 'deliver' ||
        dialog === 'reattempt' ||
        dialog === 'send_back') && (
        <PlainStepDialog key={turn} step={dialog} attemptCount={attemptCount} {...common} />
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
    </>
  )
}
