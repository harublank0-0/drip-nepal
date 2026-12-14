import { usePage } from '@inertiajs/react'
import type { Data } from '@generated/data'
import { t } from '~/lib/track_text'

/*
 * "Need help with this order?" beside an order's details (docs/08 §3.1; 01
 * FR-ADM-009): the configured support contact, as the footer links it; nothing
 * when none is set.
 */
export function OrderHelp() {
  const { support } = usePage<Data.SharedProps>().props
  const href = support.email ? `mailto:${support.email}` : support.whatsapp
  if (!href) return null
  return (
    <section aria-labelledby="order-help" className="rounded-lg border p-4">
      <h2 id="order-help" className="font-heading text-base leading-snug font-medium">
        {t('track.help.heading')}
      </h2>
      <p className="text-muted-foreground mt-1 text-sm">{t('track.help.body')}</p>
      <a
        href={href}
        className="text-link mt-1 inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-8"
      >
        {t('track.help.contact')}
      </a>
    </section>
  )
}
