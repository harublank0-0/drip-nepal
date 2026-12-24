import { useCallback, useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import type { Route } from '@tuyau/core/types'
import type { Problem } from '@shared/api/problem'
import { ORDER_LIMITS } from '@shared/constants/limits'
import {
  REJECTION_REASONS,
  rejectionBody,
  type RejectionReason,
  type ShopOrderAction,
} from '@shared/ui/shop_order_actions'
import { splitServerErrors } from '@shared/api/problem'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useIntentKey } from '~/hooks/use_intent_key'
import { messageFor } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { ChoiceField } from '~/components/forms/choice_field'
import { TextareaField } from '~/components/forms/textarea_field'
import { ProblemAlert } from '~/components/forms/problem_alert'

/*
 * Accepting and rejecting a shop order (docs/08 §2.5 `/orders` and
 * `/orders/{shopOrderNumber}` rows, §7.1, §7.3 tier 1; 02 J-12 steps 4 and
 * 5, AC-J12-03, AC-J12-05, AC-J12-10, AC-J12-14; R1-S part 6b-i), and recording
 * a guest order's phone confirmation (R1-S part 6b-ii). Which actions an order
 * offers is `shopOrderActions` and `offersPhoneConfirmation`
 * (shared/ui/shop_order_actions.ts); the server decides.
 *
 * - "Accept order" sends `acceptShopOrder` ⚷ after a tier 1 `ConfirmDialog`
 *   that says the customer is told and the seller cannot undo it. It has no
 *   fields, and its confirm button is not `--destructive`: accepting is not
 *   what that colour is kept for (08 §1.4).
 * - "Reject order" sends `rejectShopOrder` ⚷ for the whole order
 *   (`scope: "all"`; rejecting some items waits until after the launch, 01
 *   §5.5). The required reason and the optional note are fields inside the
 *   dialog (08 §7.3 rule 3); the note is kept permanently, so it shows the
 *   permanent-note text (08 §7.1), and it is sent only when it holds
 *   something.
 * - "Record phone confirmation" sends `recordPhoneConfirmation` ⚷ (proposed)
 *   after a tier 1 `ConfirmDialog` that asks whether the customer confirmed the
 *   order on the phone and says it cannot be undone. It has no fields: the
 *   staff's verification notes are not the shop's (01 AC-FR-ORD-009-4).
 *
 * Each dialog makes one `Idempotency-Key` per intent (08 §7.3 rule 4): a
 * retry of the same values replays, and a changed reason or note starts a
 * new intent. The caller mounts a dialog per opening (a `key`), so each
 * starts empty and with its own key. A refusal keeps the dialog open and
 * says why in `ProblemAlert`, and the page reads the order again when it
 * is out of date (409 `INVALID_STATE_TRANSITION`, `NOT_FOUND`,
 * `SHOP_NOT_ACTIVE`, or `FORBIDDEN` for a caller whose role changed); what
 * the server says about the rejection's reason or note shows under that
 * field; a `RATE_LIMITED` wait shows next to the confirm button. A success closes the dialog and calls `onDone`; the page shows
 * the toast, reads the order again and moves focus to its heading (the
 * pressed button may be gone by then).
 *
 * `OrderActionButtons` is the order page's pair of buttons, `AcceptRowButton`
 * the list's row shortcut, named with the order's number because a table of
 * "Accept" buttons is ambiguous (08 §1.4, §7.2). The row buttons share one
 * dialog, which `useRowAccept` makes and the list's page renders (a refusal
 * can take the table away, and the dialog must stay). Each remembers the
 * button that was pressed and gives focus back to it when the dialog closes
 * without a change (08 §7.3 rule 1), or to the heading when that button has
 * gone, since a dialog opened from a button of its own has no trigger for
 * the primitive to return to.
 */
export type OrderOutcome = 'accepted' | 'rejected' | 'phone_confirmed'

type RejectBody = Route.Body<'rejectShopOrder'>

type DialogProps = {
  shopSlug: string
  // The shop order's number, as `getShopOrder` and `listShopOrders` answer it.
  number: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: (outcome: OrderOutcome) => void
  onCloseAutoFocus: (event: Event) => void
  // Reads the page's data again after a refusal that says it is out of date (`reloadFor`).
  reload?: () => void
}

const REJECTION_LABEL: Record<RejectionReason, Parameters<typeof t>[0]> = {
  out_of_stock: 'seller.order.reject_reason.out_of_stock',
  cannot_fulfil: 'seller.order.reject_reason.cannot_fulfil',
  pricing_error: 'seller.order.reject_reason.pricing_error',
  other: 'seller.order.reject_reason.other',
}

const BUTTON_LABEL: Record<ShopOrderAction, Parameters<typeof t>[0]> = {
  accept: 'seller.order.accept',
  reject: 'seller.order.reject',
  confirm_phone: 'seller.order.confirm_phone',
}

const REJECT_REASON_ID = 'reject-reason'
const REJECT_NOTE_ID = 'reject-note'

// The page's heading (08 §9.1), where focus goes when the control it came from is gone.
export function focusPageHeading() {
  document.querySelector<HTMLElement>('#main h1')?.focus()
}

// A refusal that tells the page its data is out of date: the order, the shop's status or the
// caller's role changed, so the actions it offers (08 §8.3, 06 §5.2 "hide the action") are read again.
function reloadFor(problem: Problem, reload: () => void = () => router.reload()) {
  if (
    problem.code === 'INVALID_STATE_TRANSITION' ||
    problem.code === 'NOT_FOUND' ||
    problem.code === 'SHOP_NOT_ACTIVE' ||
    problem.code === 'FORBIDDEN'
  ) {
    reload()
  }
}

/*
 * The open state of one dialog and the focus rule of 08 §7.3 rule 1: after a
 * change the page moves focus itself; otherwise it goes back to the button
 * that opened the dialog, or to the heading when that button has gone.
 */
function useOrderDialog() {
  const [open, setOpen] = useState(false)
  const [turn, setTurn] = useState(0)
  const pressed = useRef<HTMLElement | null>(null)
  const done = useRef(false)
  return {
    open,
    turn,
    setOpen,
    show: useCallback((button: HTMLElement) => {
      pressed.current = button
      done.current = false
      setTurn((previous) => previous + 1)
      setOpen(true)
    }, []),
    finish: () => {
      done.current = true
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault()
      if (done.current) return
      const button = pressed.current
      if (button?.isConnected) button.focus()
      else focusPageHeading()
    },
  }
}

export function AcceptOrderDialog({
  shopSlug,
  number,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
  reload,
}: DialogProps) {
  const mutation = useApiMutation()
  const intentKey = useIntentKey<{ number: string }>()
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  async function accept() {
    setProblem(null)
    setOffline(false)
    const key = intentKey.for({ number })
    const outcome = await mutation.run(() =>
      client.request('acceptShopOrder', {
        params: { shopSlug, shopOrderNumber: number },
        headers: { 'Idempotency-Key': key },
        timeout: 30_000,
      })
    )
    if (!outcome) return
    if (outcome.ok) {
      onOpenChange(false)
      onDone('accepted')
      return
    }
    // After a timeout the order may be accepted: the key stays, so a retry replays.
    if ('offline' in outcome) {
      setOffline(true)
      return
    }
    const found = outcome.problem
    // useApiMutation shows the wait next to the confirm button.
    if (found.code === 'RATE_LIMITED') return
    setProblem(found)
    reloadFor(found, reload)
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('seller.order.accept_title', { number })}
      consequence={t('seller.order.accept_consequence')}
      confirmLabel={t('seller.order.accept')}
      pendingLabel={t('seller.order.accepting')}
      destructive={false}
      pending={mutation.pending}
      retryIn={mutation.retryIn}
      onConfirm={() => void accept()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <ProblemAlert problem={problem} offline={offline} entity="shop_order" />
    </ConfirmDialog>
  )
}

export function PhoneConfirmationDialog({
  shopSlug,
  number,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: DialogProps) {
  const mutation = useApiMutation()
  const intentKey = useIntentKey<{ number: string }>()
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  async function confirm() {
    setProblem(null)
    setOffline(false)
    const key = intentKey.for({ number })
    const outcome = await mutation.run(() =>
      client.request('recordPhoneConfirmation', {
        params: { shopSlug, shopOrderNumber: number },
        headers: { 'Idempotency-Key': key },
        timeout: 30_000,
      })
    )
    if (!outcome) return
    if (outcome.ok) {
      onOpenChange(false)
      onDone('phone_confirmed')
      return
    }
    // After a timeout the confirmation may be recorded: the key stays, so a retry replays.
    if ('offline' in outcome) {
      setOffline(true)
      return
    }
    const found = outcome.problem
    if (found.code === 'RATE_LIMITED') return
    setProblem(found)
    reloadFor(found)
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('seller.order.confirm_phone_title', { number })}
      consequence={t('seller.order.confirm_phone_consequence')}
      confirmLabel={t('seller.order.confirm_phone_confirm')}
      pendingLabel={t('seller.order.confirming_phone')}
      destructive={false}
      pending={mutation.pending}
      retryIn={mutation.retryIn}
      onConfirm={() => void confirm()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      {/* A refusal's `current_status` may be the order's verification status, which has no
          badge: the server's detail says why instead. */}
      <ProblemAlert problem={problem} offline={offline} />
    </ConfirmDialog>
  )
}

export function RejectOrderDialog({
  shopSlug,
  number,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: DialogProps) {
  const mutation = useApiMutation()
  const intentKey = useIntentKey<{ number: string; body: RejectBody }>()
  const [reason, setReason] = useState<RejectionReason | ''>('')
  const [note, setNote] = useState('')
  const [reasonMissing, setReasonMissing] = useState(false)
  // What the server said about the two fields (a note NFC made too long, say): under the field.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({})
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  async function reject() {
    setProblem(null)
    setOffline(false)
    setFieldErrors({})
    // Nothing is sent without a reason (AC-J12-05); the field says so and takes focus.
    if (reason === '') {
      setReasonMissing(true)
      document.getElementById(REJECT_REASON_ID)?.focus()
      return
    }
    const body = rejectionBody(reason, note) satisfies RejectBody
    const key = intentKey.for({ number, body })
    const outcome = await mutation.run(() =>
      client.request('rejectShopOrder', {
        params: { shopSlug, shopOrderNumber: number },
        body,
        headers: { 'Idempotency-Key': key },
        timeout: 30_000,
      })
    )
    if (!outcome) return
    if (outcome.ok) {
      onOpenChange(false)
      onDone('rejected')
      return
    }
    // After a timeout the order may be rejected: the values and the key stay, so a retry replays.
    if ('offline' in outcome) {
      setOffline(true)
      return
    }
    const found = outcome.problem
    if (found.code === 'RATE_LIMITED') return
    const split = splitServerErrors(found, new Set(['reason', 'note']), messageFor)
    setFieldErrors(Object.fromEntries(split.fields))
    // Only what no field took goes to the alert; a refusal without field items shows as it is.
    setProblem(split.fields.size > 0 && split.formLevel.length === 0 ? null : found)
    reloadFor(found)
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('seller.order.reject_title', { number })}
      consequence={t('seller.order.reject_consequence')}
      confirmLabel={t('seller.order.reject')}
      pendingLabel={t('seller.order.rejecting')}
      pending={mutation.pending}
      retryIn={mutation.retryIn}
      onConfirm={() => void reject()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <ChoiceField
        id={REJECT_REASON_ID}
        label={t('seller.order.reject_reason_label')}
        placeholder={t('seller.order.reject_reason_placeholder')}
        value={reason}
        options={REJECTION_REASONS.map((value) => ({
          value,
          label: t(REJECTION_LABEL[value]),
        }))}
        errors={
          reasonMissing ? [t('seller.order.reject_reason_required')] : (fieldErrors.reason ?? [])
        }
        onChange={(next) => {
          setReason(next)
          setReasonMissing(false)
          setFieldErrors((previous) => ({ ...previous, reason: [] }))
        }}
      />
      <TextareaField
        id={REJECT_NOTE_ID}
        label={t('seller.order.reject_note')}
        description={t('common.form.permanent_note')}
        maxLength={ORDER_LIMITS.rejectionNote}
        value={note}
        errors={fieldErrors.note ?? []}
        onChange={(next) => {
          setNote(next)
          setFieldErrors((previous) => ({ ...previous, note: [] }))
        }}
        onBlur={() => undefined}
      />
      <ProblemAlert problem={problem} offline={offline} entity="shop_order" />
    </ConfirmDialog>
  )
}

const ACTION_BUTTON = 'h-11 text-base md:h-9 md:text-sm'

/*
 * The order page's buttons for `actions`, each opening its dialog. The
 * dialogs live here, not under the buttons: a refusal reads the order again,
 * which can leave nothing to offer, and the dialog still says why.
 */
export function OrderActionButtons({
  shopSlug,
  number,
  actions,
  onDone,
}: {
  shopSlug: string
  number: string
  actions: readonly ShopOrderAction[]
  onDone: (outcome: OrderOutcome) => void
}) {
  const [dialog, setDialog] = useState<ShopOrderAction | null>(null)
  const control = useOrderDialog()

  function openDialog(action: ShopOrderAction, button: HTMLElement) {
    setDialog(action)
    control.show(button)
  }

  const dialogProps = {
    shopSlug,
    number,
    open: control.open,
    onOpenChange: control.setOpen,
    onDone: (outcome: OrderOutcome) => {
      control.finish()
      onDone(outcome)
    },
    onCloseAutoFocus: control.onCloseAutoFocus,
  }

  return (
    <>
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <Button
              key={action}
              type="button"
              variant={action === 'accept' ? 'default' : 'outline'}
              className={ACTION_BUTTON}
              onClick={(event) => openDialog(action, event.currentTarget)}
            >
              {t(BUTTON_LABEL[action])}
            </Button>
          ))}
        </div>
      )}
      {dialog === 'accept' && <AcceptOrderDialog key={control.turn} {...dialogProps} />}
      {dialog === 'reject' && <RejectOrderDialog key={control.turn} {...dialogProps} />}
      {dialog === 'confirm_phone' && (
        <PhoneConfirmationDialog key={control.turn} {...dialogProps} />
      )}
    </>
  )
}

/*
 * The list's row shortcut: "Accept", named "Accept order <number>" (a table of buttons all
 * named "Accept" would be ambiguous, 08 §1.4, §7.2), which only asks `onPress` to open the
 * list's one dialog (`useRowAccept`). The list offers no rejection: it asks for a reason,
 * which the order's own page has room for (08 §2.5).
 */
export function AcceptRowButton({
  number,
  onPress,
}: {
  number: string
  onPress: (number: string, button: HTMLElement) => void
}) {
  return (
    <Button
      type="button"
      variant="outline"
      aria-label={t('seller.orders.accept_order', { number })}
      className={ACTION_BUTTON}
      onClick={(event) => onPress(number, event.currentTarget)}
    >
      {t('seller.orders.accept')}
    </Button>
  )
}

/*
 * The list's one acceptance dialog, which the rows' buttons open for their order. It lives
 * outside the rows: a refusal reads the list again, and the row it came from may leave the
 * filtered list or stop offering Accept, but the dialog must stay to say why (08 §7.3),
 * as it does on the order's page. Returns what the rows call to open it (`press`) and the
 * dialog to render once, beside the table; each opening mounts its own (a `key`), so it
 * starts with its own idempotency key. `onDone` gets the number that was accepted.
 */
export function useRowAccept({
  shopSlug,
  onDone,
  reload,
}: {
  shopSlug: string
  onDone: (number: string) => void
  // Reads the list again: the table's own reload, which a filter pressed meanwhile cancels.
  reload: () => void
}) {
  const control = useOrderDialog()
  const [target, setTarget] = useState<string | null>(null)
  const dialog =
    target !== null && control.turn > 0 ? (
      <AcceptOrderDialog
        key={control.turn}
        shopSlug={shopSlug}
        number={target}
        open={control.open}
        onOpenChange={control.setOpen}
        onDone={() => {
          control.finish()
          onDone(target)
        }}
        onCloseAutoFocus={control.onCloseAutoFocus}
        reload={reload}
      />
    ) : null
  // One function for the page's life, so the table's columns are made once.
  const { show } = control
  const press = useCallback(
    (number: string, button: HTMLElement) => {
      setTarget(number)
      show(button)
    },
    [show]
  )
  return { press, dialog }
}
