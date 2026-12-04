import { useRef, useState } from 'react'
import type { CourierAction } from '@shared/ui/shop_order_actions'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import {
  CancelBookingDialog,
  CourierBookingDialog,
} from '~/components/seller/courier_booking_dialog'

/*
 * The courier lines and buttons of the order page's Shipment section (docs/08 §2.5 orders
 * row; 05 §6.3; 02 J-12 step 9, AC-J12-20; R1-S part 6c-ii).
 *
 * - `CourierShipmentNote`: one line on what happens next for a courier shipment: the
 *   booking is being sent, it waits for the courier's pickup (with the reference the
 *   courier was sent), its outcome is being checked, a cancellation is asked, or why the
 *   courier refused it (its normalised reason, never the courier's message) with "cancel it
 *   to book again"; and, while staff have switched booking off, that.
 * - `CourierShipmentActions`: "Book Nepal Can Move" and "Cancel booking", as `courierActions`
 *   (shared/ui/shop_order_actions.ts) offers them, each opening its dialog. A dialog lives
 *   here, not under its button, and focus goes back to the button, or to the page heading
 *   when it has gone (08 §7.3 rule 1).
 */
export type CourierOutcome = 'booked' | 'booking_cancelled'

const FAILURE_REASON: Record<string, Parameters<typeof t>[0]> = {
  invalid_branch: 'seller.order.booking_failure.invalid_branch',
  invalid_phone: 'seller.order.booking_failure.invalid_phone',
  invalid_cod_amount: 'seller.order.booking_failure.invalid_cod_amount',
  auth_failed: 'seller.order.booking_failure.auth_failed',
  credentials_unavailable: 'seller.order.booking_failure.auth_failed',
  rate_limited: 'seller.order.booking_failure.busy',
  connection_failed: 'seller.order.booking_failure.busy',
  timeout: 'seller.order.booking_failure.busy',
}

export function CourierShipmentNote({
  shipment,
  bookingOff,
}: {
  shipment: {
    status: string
    courier_reference: string | null
    cancel_requested_at: string | null
    booking_failure: { code: string | null; fields: string[] } | null
  } | null
  // Staff switched the shop's courier booking off, in a mode that books on an account.
  bookingOff: boolean
}) {
  const lines: string[] = []
  const status = shipment?.status ?? null
  if (status === 'booking_requested') lines.push(t('seller.order.courier_note.requested'))
  if (status === 'needs_reconciliation') lines.push(t('seller.order.courier_note.checking'))
  if (status === 'booked') {
    lines.push(
      shipment?.cancel_requested_at
        ? t('seller.order.courier_note.cancel_requested')
        : t('seller.order.courier_note.booked')
    )
  }
  if (status === 'booking_failed') {
    const code = shipment?.booking_failure?.code ?? null
    lines.push(
      code !== null && Object.hasOwn(FAILURE_REASON, code)
        ? t(FAILURE_REASON[code])
        : t('seller.order.booking_failure.other')
    )
    lines.push(t('seller.order.courier_note.failed_next'))
  }
  if (bookingOff && (status === 'pending' || status === 'packed')) {
    lines.push(t('seller.order.courier_note.booking_off'))
  }
  if (lines.length === 0 && !shipment?.courier_reference) return null
  return (
    <div className="space-y-1 text-sm">
      {shipment?.courier_reference &&
        (status === 'booked' || status === 'needs_reconciliation') && (
          <p>{t('seller.order.courier_reference', { reference: shipment.courier_reference })}</p>
        )}
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  )
}

const ACTION_BUTTON = 'h-11 text-base md:h-9 md:text-sm'

const BUTTON_LABEL: Record<CourierAction, Parameters<typeof t>[0]> = {
  book_courier: 'seller.order.booking.open',
  cancel_booking: 'seller.order.cancel_booking.open',
}

export function CourierShipmentActions({
  shopSlug,
  number,
  actions,
  failed,
  codAmountMinor,
  onDone,
}: {
  shopSlug: string
  number: string
  actions: readonly CourierAction[]
  // The live shipment is `booking_failed`, for the cancel dialog's consequence.
  failed: boolean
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
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <Button
              key={action}
              type="button"
              variant={action === 'book_courier' ? 'default' : 'outline'}
              className={ACTION_BUTTON}
              onClick={(event) => show(action, event.currentTarget)}
            >
              {t(BUTTON_LABEL[action])}
            </Button>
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
    </>
  )
}
