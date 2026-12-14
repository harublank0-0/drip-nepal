import { lazy, Suspense, useRef, useState } from 'react'
import { t } from '~/lib/track_text'
import { Button } from '~/components/ui/button'

/*
 * "Cancel order" on a package that can still be cancelled (`can_cancel`, docs/08
 * §3.1; 01 FR-ORD-002). The dialog and its form load only when it is pressed, so
 * the tracking page carries nothing extra until then (T-UI-012).
 */
const CancelDialog = lazy(() => import('~/components/track/cancel_dialog'))

export function CancelPackage({
  orderNumber,
  shopOrderNumber,
  byCourier,
}: {
  orderNumber: string
  shopOrderNumber: string
  // A courier is booked, so cancelling asks them first.
  byCourier: boolean
}) {
  const [open, setOpen] = useState(false)
  const [wanted, setWanted] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="outline"
        className="min-h-11 self-start md:min-h-9"
        onClick={() => {
          setWanted(true)
          setOpen(true)
        }}
      >
        {t('track.cancel.open')}
      </Button>
      {wanted && (
        <Suspense fallback={null}>
          <CancelDialog
            orderNumber={orderNumber}
            shopOrderNumber={shopOrderNumber}
            byCourier={byCourier}
            open={open}
            onOpenChange={setOpen}
            opener={button}
          />
        </Suspense>
      )}
    </>
  )
}
