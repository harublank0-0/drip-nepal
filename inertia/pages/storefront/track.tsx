import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/track_text'
import { PageSeo } from '~/components/seo/page_seo'
import { TrackOrderForm } from '~/components/track/track_order_form'

/*
 * `/track` (docs/08 §2.2 `storefront/track`; 02 J-07 step 1; 01 §4.7; R1-S part 5a):
 * the form a guest finds an order with, from its number and the mobile number
 * given at checkout. Server-rendered in the storefront layout, `noindex`: the
 * page is personal, and so is what it leads to (ADR-0017 decision 8). The page
 * renders; `TrackOrderForm` does the work.
 */
type Props = InertiaProps<{
  seo: { canonical: string }
}>

export default function TrackPage({ seo }: Props) {
  return (
    <>
      <Head title={t('track.form.title')} />
      <PageSeo canonical={seo.canonical} noindex />
      <div className="mx-auto max-w-md py-4">
        <h1
          tabIndex={-1}
          className="font-heading mb-3 text-2xl font-semibold tracking-tight outline-none md:text-3xl"
        >
          {t('track.form.heading')}
        </h1>
        <p className="mb-6 text-sm">{t('track.form.intro')}</p>
        <TrackOrderForm />
      </div>
    </>
  )
}
