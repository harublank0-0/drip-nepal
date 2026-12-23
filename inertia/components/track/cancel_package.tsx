import { lazy, Suspense, useRef, useState } from 'react'
import { t } from '~/lib/track_text'
import { Button } from '~/components/ui/button'

/*
 * "Cancel order" on a package that can still be cancelled (`can_cancel`, docs/08
 * §3.1; 01 FR-ORD-002). The dialog and its form load only when it is pressed, so
 * the tracking page carries nothing extra until then (T-UI-012), and they are
 * drawn only once they have loaded: when they do not, a line says so, the page
 * stays as it was and a press tries again (T-UI-083).
 */
const loadDialog = () => import('~/components/track/cancel_dialog')
const CancelDialog = lazy(loadDialog)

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
  const [load, setLoad] = useState<'none' | 'loading' | 'failed' | 'loaded'>('none')
  const button = useRef<HTMLButtonElement>(null)

  function press() {
    if (load === 'loading') return
    if (load === 'loaded') {
      setOpen(true)
      return
    }
    setLoad('loading')
    void loadDialog().then(
      () => {
        setLoad('loaded')
        setOpen(true)
      },
      () => setLoad('failed')
    )
  }

  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="outline"
        className="min-h-11 self-start aria-busy:cursor-progress aria-busy:opacity-60 md:min-h-9"
        aria-busy={load === 'loading' || undefined}
        onClick={press}
      >
        {t('track.cancel.open')}
      </Button>
      {load === 'failed' && (
        <p role="alert" className="text-sm">
          {t('track.cancel.load_failed')}
        </p>
      )}
      {load === 'loaded' && (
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
