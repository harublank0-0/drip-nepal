import { useEffect, useState } from 'react'
import { router } from '@inertiajs/react'
import { announce } from '~/lib/announce'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'

/*
 * Says that the page is out of date after a deploy (docs/08 §8.4; T-UI-084). Inertia loads the
 * whole page when a visit finds a new version of the site, but it drops a `router.reload` without
 * a word: `onSuccess` never runs, and a seller who saved a stock change would still see the old
 * number and might save it again. The page is not reloaded for the person, because another form on
 * it, or a message, may hold typed text.
 *
 * Inertia tells `location` of a visit that loads the page too. That one leaves at once, so the
 * notice waits a second and never shows for it.
 *
 * In the root layout, fixed at the bottom above a page's own bar (`--bottom-bar-h`), on the layer
 * of the sticky bars (docs/08 §5.9). It renders nothing on the server and on the first render.
 */
const LEAVING_MS = 1000

export function NewVersionNotice() {
  const [shown, setShown] = useState(false)

  useEffect(() => {
    let timer: number | undefined
    const stop = router.on('location', (event) => {
      if (!event.detail.versionChange) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        setShown(true)
        announce(t('common.version.changed'))
      }, LEAVING_MS)
    })
    return () => {
      stop()
      window.clearTimeout(timer)
    }
  }, [])

  if (!shown) return null
  return (
    <section
      aria-label={t('common.version.label')}
      className="bg-popover text-popover-foreground fixed inset-x-4 bottom-[calc(var(--bottom-bar-h,0px)+1rem)] z-30 flex flex-col gap-3 rounded-lg border p-4 text-sm shadow-md md:start-auto md:end-6 md:w-96"
    >
      <p>{t('common.version.changed')}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          className="min-h-11 md:min-h-9"
          onClick={() => window.location.reload()}
        >
          {t('common.load.reload')}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 md:min-h-9"
          onClick={() => setShown(false)}
        >
          {t('common.version.later')}
        </Button>
      </div>
    </section>
  )
}
