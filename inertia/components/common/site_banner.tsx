import { usePage } from '@inertiajs/react'
import type { Data } from '@generated/data'
import { InfoIcon } from 'lucide-react'
import { t } from '~/lib/i18n'
import { Alert, AlertDescription } from '~/components/ui/alert'

/*
 * The kill-switch banner (docs/08 §2.7, §4.3 `SiteBanner`; 01 FR-ADM-010,
 * AC-FR-ADM-010-1; 02 AC-J00-11; R1-S part 4b). While the shared prop
 * `checkout.enabled` is false it shows the `maintenance_banner` text
 * (`checkout.banner`), or the catalog's default message when the setting is
 * empty (an [Assumption] of 08 §2.7), directly below the storefront header.
 * It renders nothing while checkout is on.
 *
 * It is in the flow, not fixed over the content, so it never hides a focused
 * element (SC 2.4.11), and it is server-rendered, so it shows without
 * JavaScript. It is a polite `status`, not the `alert` the `Alert` primitive
 * defaults to: it stays on every page for as long as checkout is off, and an
 * assertive announcement on every page load would interrupt the reader each
 * time (08 §7.4 keeps assertive for interruptions). An icon and text carry
 * the meaning, not colour alone (SC 1.4.1). The text is rendered as text,
 * never as HTML. The checkout page shows a panel in place of its steps, with no
 * quote call and no "Place order" (`PausedPanel`, 08 §2.7; R1-S part 4g-ii).
 */
export function SiteBanner() {
  const { checkout } = usePage<Data.SharedProps>().props
  if (checkout.enabled) return null
  return (
    <div className="mx-auto w-full max-w-7xl px-4 pt-3 md:px-6 lg:px-8">
      <Alert role="status" className="border-primary/40">
        <InfoIcon aria-hidden="true" />
        <AlertDescription className="text-foreground">
          {checkout.banner ?? t('storefront.site_banner.default')}
        </AlertDescription>
      </Alert>
    </div>
  )
}
