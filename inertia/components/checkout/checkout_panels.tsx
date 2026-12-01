import type { RefObject } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { t } from '~/lib/checkout_text'
import { Button } from '~/components/ui/button'

/*
 * The two panels that take the place of the checkout steps (docs/08 §2.7,
 * §11.4; 02 J-05, AC-J05-14, AC-FR-CHK-001-2; R1-S part 4g-ii). Each has a
 * heading that takes focus when the panel appears (08 §9.1), and nothing else
 * to do on the page: no quote is asked, no order can be placed.
 *
 * - `PausedPanel`: checkout is off (the kill switch, `checkout_enabled`), seen
 *   when the page opens with it off or when a call answers 503
 *   `PROVIDER_UNAVAILABLE` (`detail` is then the banner text the server
 *   sent). The cart is kept, and the link goes back to it.
 * - `VerifyPanel`: the signed-in customer's email is not verified, which the
 *   API would answer 403 `EMAIL_NOT_VERIFIED`; the link goes to `/verify-email`.
 */
export function PausedPanel({
  headingRef,
  detail,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>
  detail: string | null
}) {
  return (
    <section aria-labelledby="checkout-paused-heading" className="space-y-4 rounded-lg border p-6">
      <h2
        id="checkout-paused-heading"
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-xl font-semibold tracking-tight outline-none"
      >
        {t('checkout.page.paused.heading')}
      </h2>
      <p>{t('checkout.page.paused.body')}</p>
      {detail ? <p className="text-muted-foreground">{detail}</p> : null}
      <Button asChild size="lg" className="min-h-11 w-full sm:w-auto md:min-h-9">
        <Link href="/cart">{t('checkout.page.back_to_cart')}</Link>
      </Button>
    </section>
  )
}

export function VerifyPanel({ headingRef }: { headingRef: RefObject<HTMLHeadingElement | null> }) {
  return (
    <section aria-labelledby="checkout-verify-heading" className="space-y-4 rounded-lg border p-6">
      <h2
        id="checkout-verify-heading"
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-xl font-semibold tracking-tight outline-none"
      >
        {t('checkout.page.verify.heading')}
      </h2>
      <p>{t('checkout.page.verify.body')}</p>
      <Button asChild size="lg" className="min-h-11 w-full sm:w-auto md:min-h-9">
        <Link href="/verify-email">{t('checkout.page.verify.link')}</Link>
      </Button>
    </section>
  )
}
