import type { RefObject } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { formatNPR } from '@shared/format/money'
import type { IntentShown } from '@shared/ui/checkout_intent'
import { t } from '~/lib/checkout_text'
import { Button } from '~/components/ui/button'
import { UnknownOrderAlert } from '~/components/checkout/unknown_order_alert'

/*
 * The three panels that take the place of the checkout steps (docs/08 §2.7,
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
 * - `PendingOrderPanel`: this tab holds an intent that was `sent` and never
 *   answered, from an earlier page load (docs/08 §11.4 rules 2 and 3). It is never
 *   re-keyed, so the page offers one thing, resending the same key and body
 *   (`UnknownOrderAlert`), in place of the steps: a review of another address or
 *   total beside a button that sends the stored order would say one thing and do
 *   another. It says which order that is: the total the stored body would place
 *   (`expected_grand_total_minor`) and, for a guest, the name and place their intent
 *   was shown with; a signed-in customer's body holds only an address ID, so the
 *   total is all it shows. "Back to your cart" is the way out of the page; it
 *   discards nothing, since the intent stays frozen (rule 2). Part 4g-iii replaces
 *   it with the "Checking your order…" panel.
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

export function PendingOrderPanel({
  headingRef,
  total,
  shown,
  placing,
  retryIn,
  onRetry,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>
  // What the stored order would place, in paisa; null when the intent is no longer there.
  total: number | null
  // A guest's name and place as their order was shown; null for a signed-in customer.
  shown: IntentShown | null
  placing: boolean
  retryIn: number
  onRetry: () => void
}) {
  return (
    <section aria-labelledby="checkout-pending-heading" className="space-y-4 rounded-lg border p-6">
      <h2
        id="checkout-pending-heading"
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-xl font-semibold tracking-tight outline-none"
      >
        {t('checkout.page.pending.heading')}
      </h2>
      <p>{t('checkout.page.pending.body')}</p>
      {total === null ? null : (
        <div className="space-y-1 rounded-lg border p-4 text-sm">
          {shown ? (
            <>
              <p className="font-medium break-words">
                {t('checkout.page.pending.for', { name: shown.name })}
              </p>
              <p className="break-words">{t('checkout.page.pending.to', { place: shown.place })}</p>
            </>
          ) : null}
          <p className="flex items-baseline justify-between gap-4 font-semibold">
            <span>{t('checkout.complete.grand_total_cod')}</span>
            <span className="text-lg tabular-nums">{formatNPR(total)}</span>
          </p>
        </div>
      )}
      <UnknownOrderAlert placing={placing} retryIn={retryIn} onRetry={onRetry} />
      <Button asChild variant="outline" size="lg" className="min-h-11 w-full sm:w-auto md:min-h-9">
        <Link href="/cart">{t('checkout.page.back_to_cart')}</Link>
      </Button>
    </section>
  )
}
