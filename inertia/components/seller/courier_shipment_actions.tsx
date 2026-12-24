import { useRef, useState } from 'react'
import {
  bookingFailureLine,
  retryAsIs,
  type BookingFailureLine,
} from '@shared/ui/courier_booking_failure'
import type { CourierAction, MainOrderAction } from '@shared/ui/shop_order_actions'
import { t } from '~/lib/i18n'
import {
  CancelBookingDialog,
  CourierBookingDialog,
} from '~/components/seller/courier_booking_dialog'
import { CourierAnswerDialog } from '~/components/seller/courier_answer_dialog'
import { OrderActionButton } from '~/components/seller/order_action_button'

/*
 * The courier lines and buttons of the order page's Shipment section (docs/08 §2.5 orders
 * row; 05 §6.3; 02 J-12 step 9, AC-J12-20; R1-S part 6c-ii).
 *
 * - `CourierShipmentNote`: one line on what happens next for a courier shipment: the
 *   booking is being sent, it waits for the courier's pickup (with the reference the
 *   courier was sent), its outcome is being checked, a cancellation is asked, or why the
 *   booking failed (`bookingFailureLine`, shared/ui/courier_booking_failure.ts; the
 *   normalised reason, never the courier's message) with, for a member offered "Cancel
 *   booking", the next step; and, while staff have switched booking off, that.
 * - `CourierShipmentActions`: "Book Nepal Can Move", "Cancel booking" and, once a
 *   cancellation is asked for a parcel on the shop's own account, the courier's two answers,
 *   as `courierActions` (shared/ui/shop_order_actions.ts) offers them, each opening its
 *   dialog. A dialog lives
 *   here, not under its button, and focus goes back to the button, or to the page heading
 *   when it has gone (08 §7.3 rule 1).
 */
export type CourierOutcome =
  | 'booked'
  | 'booking_cancelled'
  | 'courier_cancel_recorded'
  | 'courier_decline_recorded'

const FAILURE_LINE: Record<BookingFailureLine, Parameters<typeof t>[0]> = {
  invalid_branch: 'seller.order.booking_failure.invalid_branch',
  invalid_phone: 'seller.order.booking_failure.invalid_phone',
  invalid_cod_amount: 'seller.order.booking_failure.invalid_cod_amount',
  invalid_name: 'seller.order.booking_failure.invalid_name',
  invalid_address: 'seller.order.booking_failure.invalid_address',
  auth_failed: 'seller.order.booking_failure.auth_failed',
  credentials_unavailable: 'seller.order.booking_failure.credentials_unavailable',
  unreachable: 'seller.order.booking_failure.unreachable',
  refused: 'seller.order.booking_failure.refused',
  courier_fault: 'seller.order.booking_failure.courier_fault',
  not_refused: 'seller.order.booking_failure.not_refused',
}

export function CourierShipmentNote({
  shipment,
  bookingOff,
  canCancel,
}: {
  shipment: {
    status: string
    courier_reference: string | null
    cancel_requested_at: string | null
    cancel_requested_by: string | null
    cancellation_recordable: boolean
    booking_failure: { code: string | null; fields: string[] } | null
  } | null
  // Staff switched the shop's courier booking off, in a mode that books on an account.
  bookingOff: boolean
  // The page offers "Cancel booking" to this member, so the next step can name it.
  canCancel: boolean
}) {
  const lines: string[] = []
  const status = shipment?.status ?? null
  const reference =
    shipment?.courier_reference && (status === 'booked' || status === 'needs_reconciliation')
      ? shipment.courier_reference
      : null
  if (status === 'booking_requested') lines.push(t('seller.order.courier_note.requested'))
  if (status === 'needs_reconciliation') lines.push(t('seller.order.courier_note.checking'))
  if (status === 'booked') {
    lines.push(
      shipment?.cancel_requested_by === 'shop_order'
        ? t('seller.order.courier_note.customer_cancel_requested')
        : shipment?.cancel_requested_at
          ? t('seller.order.courier_note.cancel_requested')
          : t('seller.order.courier_note.booked')
    )
    if (shipment?.cancel_requested_at) {
      lines.push(
        shipment.cancellation_recordable
          ? t('seller.order.courier_note.record_answer')
          : t('seller.order.courier_note.dripnepal_records')
      )
    }
  }
  if (status === 'booking_failed') {
    const line = bookingFailureLine(shipment?.booking_failure?.code ?? null)
    lines.push(t(FAILURE_LINE[line]))
    if (canCancel) {
      lines.push(
        retryAsIs(line)
          ? t('seller.order.courier_note.failed_retry')
          : t('seller.order.courier_note.failed_next')
      )
    }
  }
  if (bookingOff && (status === 'pending' || status === 'packed')) {
    lines.push(t('seller.order.courier_note.booking_off'))
  }
  if (lines.length === 0 && reference === null) return null
  return (
    <div className="space-y-1 text-sm">
      {reference !== null && <p>{t('seller.order.courier_reference', { reference })}</p>}
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  )
}

const BUTTON_LABEL: Record<CourierAction, Parameters<typeof t>[0]> = {
  book_courier: 'seller.order.booking.open',
  cancel_booking: 'seller.order.cancel_booking.open',
  courier_cancelled: 'seller.order.courier_answer.cancelled.open',
  courier_declined: 'seller.order.courier_answer.cancel_declined.open',
}

export function CourierShipmentActions({
  shopSlug,
  number,
  actions,
  main,
  failed,
  customersRequest,
  codAmountMinor,
  onDone,
}: {
  shopSlug: string
  number: string
  actions: readonly CourierAction[]
  // The page's one main action, which may be one of these.
  main: MainOrderAction | null
  // The live shipment is `booking_failed`, for the cancel dialog's consequence.
  failed: boolean
  // The waiting cancellation is the customer's, for the answer dialogs' consequences.
  customersRequest: boolean
  codAmountMinor: number
  onDone: (outcome: CourierOutcome) => void
}) {
  const [dialog, setDialog] = useState<CourierAction | null>(null)
  const [open, setOpen] = useState(false)
  const [turn, setTurn] = useState(0)
  const pressed = useRef<HTMLElement | null>(null)
  const done = useRef(false)

  function show(action: CourierAction, button: HTMLElement) {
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

  function finish(outcome: CourierOutcome) {
    done.current = true
    onDone(outcome)
  }

  return (
    <>
      {actions.length > 0 && (
        <div className="flex flex-wrap gap-2 empty:hidden">
          {actions.map((action) => (
            <OrderActionButton
              key={action}
              main={action === main}
              onPress={(button) => show(action, button)}
            >
              {t(BUTTON_LABEL[action])}
            </OrderActionButton>
          ))}
        </div>
      )}
      {dialog === 'book_courier' && (
        <CourierBookingDialog
          key={turn}
          shopSlug={shopSlug}
          number={number}
          codAmountMinor={codAmountMinor}
          open={open}
          onOpenChange={setOpen}
          onDone={() => finish('booked')}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
      {dialog === 'cancel_booking' && (
        <CancelBookingDialog
          key={turn}
          shopSlug={shopSlug}
          number={number}
          failed={failed}
          open={open}
          onOpenChange={setOpen}
          onDone={() => finish('booking_cancelled')}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
      {(dialog === 'courier_cancelled' || dialog === 'courier_declined') && (
        <CourierAnswerDialog
          key={turn}
          shopSlug={shopSlug}
          number={number}
          answer={dialog === 'courier_cancelled' ? 'cancelled' : 'cancel_declined'}
          customers={customersRequest}
          open={open}
          onOpenChange={setOpen}
          onDone={() =>
            finish(
              dialog === 'courier_cancelled'
                ? 'courier_cancel_recorded'
                : 'courier_decline_recorded'
            )
          }
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
    </>
  )
}
