import { useRef, useState } from 'react'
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
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useIntentKey } from '~/hooks/use_intent_key'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { ChoiceField } from '~/components/forms/choice_field'
import { TextareaField } from '~/components/forms/textarea_field'
import { ProblemAlert } from '~/components/forms/problem_alert'

/*
 * Accepting and rejecting a shop order (docs/08 §2.5 `/orders` and
 * `/orders/{shopOrderNumber}` rows, §7.1, §7.3 tier 1; 02 J-12 steps 4 and
 * 5, AC-J12-03, AC-J12-05, AC-J12-10, AC-J12-14; R1-S part 6b-i). Which
 * actions an order offers is `shopOrderActions` (shared/ui/shop_order_actions.ts);
 * the server decides.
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
 *
 * Each dialog makes one `Idempotency-Key` per intent (08 §7.3 rule 4): a
 * retry of the same values replays, and a changed reason or note starts a
 * new intent. The caller mounts a dialog per opening (a `key`), so each
 * starts empty and with its own key. A refusal keeps the dialog open and
 * says why in `ProblemAlert`, and the page reads the order again when it
 * is out of date (409 `INVALID_STATE_TRANSITION`, `NOT_FOUND`,
 * `SHOP_NOT_ACTIVE`); a `RATE_LIMITED` wait shows next to the confirm
 * button. A success closes the dialog and calls `onDone`; the page shows
 * the toast, reads the order again and moves focus to its heading (the
 * pressed button may be gone by then).
 *
 * `OrderActionButtons` is the order page's pair of buttons, `AcceptRowButton`
 * the list's row shortcut, named with the order's number because a table of
 * "Accept" buttons is ambiguous (08 §1.4, §7.2). Both remember the button
 * that was pressed and give focus back to it when the dialog closes without
 * a change (08 §7.3 rule 1), since a dialog opened from a button of its own
 * has no trigger for the primitive to return to.
 */
export type OrderOutcome = 'accepted' | 'rejected'

type RejectBody = Route.Body<'rejectShopOrder'>

type DialogProps = {
  shopSlug: string
  // The shop order's number, as `getShopOrder` and `listShopOrders` answer it.
  number: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: (outcome: OrderOutcome) => void
  onCloseAutoFocus: (event: Event) => void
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
}

const REJECT_REASON_ID = 'reject-reason'
const REJECT_NOTE_ID = 'reject-note'

// The page's heading (08 §9.1), where focus goes when the control it came from is gone.
export function focusPageHeading() {
  document.querySelector<HTMLElement>('#main h1')?.focus()
}

// A refusal that tells the page its data is out of date: the order or the shop's status changed.
function reloadFor(problem: Problem) {
  if (
    problem.code === 'INVALID_STATE_TRANSITION' ||
    problem.code === 'NOT_FOUND' ||
    problem.code === 'SHOP_NOT_ACTIVE'
  ) {
    router.reload()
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
    show: (button: HTMLElement) => {
      pressed.current = button
      done.current = false
      setTurn((previous) => previous + 1)
      setOpen(true)
    },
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
    reloadFor(found)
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
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  async function reject() {
    setProblem(null)
    setOffline(false)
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
    setProblem(found)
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
        errors={reasonMissing ? [t('seller.order.reject_reason_required')] : []}
        onChange={(next) => {
          setReason(next)
          setReasonMissing(false)
        }}
      />
      <TextareaField
        id={REJECT_NOTE_ID}
        label={t('seller.order.reject_note')}
        description={t('common.form.permanent_note')}
        maxLength={ORDER_LIMITS.rejectionNote}
        value={note}
        errors={[]}
        onChange={setNote}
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
    </>
  )
}

/*
 * The list's row shortcut: "Accept", named "Accept order <number>", opening
 * the same dialog as the order page's button. The list offers no rejection:
 * it asks for a reason, which the order's own page has room for (08 §2.5).
 */
export function AcceptRowButton({
  shopSlug,
  number,
  onDone,
}: {
  shopSlug: string
  number: string
  onDone: (outcome: OrderOutcome) => void
}) {
  const control = useOrderDialog()
  return (
    <>
      <Button
        type="button"
        variant="outline"
        aria-label={t('seller.orders.accept_order', { number })}
        className={ACTION_BUTTON}
        onClick={(event) => control.show(event.currentTarget)}
      >
        {t('seller.orders.accept')}
      </Button>
      {/* Mounted per opening: the first press makes `turn` 1. */}
      {control.turn > 0 && (
        <AcceptOrderDialog
          key={control.turn}
          shopSlug={shopSlug}
          number={number}
          open={control.open}
          onOpenChange={control.setOpen}
          onDone={(outcome) => {
            control.finish()
            onDone(outcome)
          }}
          onCloseAutoFocus={control.onCloseAutoFocus}
        />
      )}
    </>
  )
}
