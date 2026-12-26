import { useStorefront } from '~/hooks/use_storefront'
import { signInTo } from '@shared/ui/storefront_paths'
import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/track_text'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { PageSeo } from '~/components/seo/page_seo'
import { TrackOrderForm } from '~/components/track/track_order_form'

/*
 * `/track` (docs/08 §2.2 `storefront/track`; 02 J-07 step 1; 01 §4.7; R1-S part 5a):
 * the form a guest finds an order with, from its number and the mobile number
 * given at checkout. Server-rendered in the storefront layout, `noindex`: the
 * page is personal, and so is what it leads to (ADR-0017 decision 8). The page
 * renders; `TrackOrderForm` does the work.
 *
 * `link_expired` is true when the signed link of an order email,
 * `/track/open/{token}` (R1-S part 5b), did not open the order: the link has
 * expired or is not valid. A notice above the form says so and asks for the
 * number and the mobile number instead. It is not focused: the first render
 * moves no focus, and the notice is read after the heading and the intro.
 *
 * `order_number` is the number of `/track/{number}` when this browser may not
 * read it and no user is signed in, else null. It fills the form's first field,
 * and a line under the form links to sign-in, which comes back to that address.
 * The line shows for every number alike: the server does not say whose it is.
 * The form is keyed by the number, so a visit to another number shows that one.
 */
type Props = InertiaProps<{
  seo: { canonical: string }
  link_expired: boolean
  order_number: string | null
}>

export default function TrackPage({ seo, link_expired, order_number }: Props) {
  const { paths } = useStorefront()
  return (
    <>
      <Head title={t('track.form.title')} />
      <PageSeo canonical={seo.canonical} noindex />
      {/* The link page renders this form with its token in the URL: no referrer, as the server header says. */}
      <Head>
        <meta name="referrer" content="no-referrer" />
      </Head>
      <div className="mx-auto max-w-md py-4">
        <h1
          tabIndex={-1}
          className="font-display mb-3 text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl"
        >
          {t('track.form.heading')}
        </h1>
        <p className="mb-6 text-sm">{t('track.form.intro')}</p>
        {link_expired && (
          <Alert role="status" className="mb-6">
            <AlertDescription>{t('track.form.link_expired')}</AlertDescription>
          </Alert>
        )}
        <TrackOrderForm key={order_number ?? ''} initialNumber={order_number ?? ''} />
        {order_number !== null && (
          <p className="text-muted-foreground mt-6 text-sm">
            {t('track.form.account_question')}{' '}
            <a
              className="text-link underline underline-offset-4"
              href={signInTo(paths.track(order_number))}
            >
              {t('track.form.sign_in')}
            </a>
          </p>
        )}
      </div>
    </>
  )
}
