import { useStorefront } from '~/hooks/use_storefront'
import { useEffect, useRef } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { formatNPR } from '@shared/format/money'
import type { IntentShown } from '@shared/ui/checkout_intent'
import type { CheckPhase } from '@shared/ui/checkout_review'
import { t } from '~/lib/checkout_text'
import { PENDING_BUTTON, TOUCH_BUTTON } from '~/lib/forms'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'

/*
 * "Checking your order…" (docs/08 §11.4, §11.7; 02 J-05 Recovery row,
 * AC-J05-12; 06 §7.4; R1-S part 4g-iii-a): the panel that takes the place of the
 * checkout steps when the answer to "Place order" was never known, after a
 * timeout, a dropped connection or a 5xx, or when a `sent` intent an earlier
 * page load left in this tab is found. The intent stays `sent` and frozen, so
 * "Place order" is not offered and no second key can be made. The page looks for
 * the order first (`CheckoutScreen`, `matchesIntent`); this draws what it found.
 *
 * - `checking`: looking for the order. While the browser is offline (`offline`)
 *   the panel says so and waits for the `online` event, and the page then looks.
 * - `none`: no order matches, "We couldn't confirm your order yet. No order has
 *   been found." `failed`: the look-up itself failed. Both offer "Try again",
 *   which resends the same key and the same body, safe either way: the server
 *   replays the first answer if the first call committed and runs the order once
 *   if it did not. The replay, not the look-up, is the final authority (08 §11.4
 *   step 3). While the resend runs the same button reads "Placing order…" and
 *   stays `aria-disabled` and mounted, so focus is not dropped; a `RATE_LIMITED`
 *   wait shows under it.
 * - It shows the total the stored body would place (`expected_grand_total_minor`)
 *   and, for a guest, the name and place their intent was shown with; a
 *   signed-in customer's body holds only an address ID, so the total is all it
 *   shows. "Back to your cart" is the way out of the page and discards nothing:
 *   the intent stays frozen until an answer settles it.
 *
 * Focus (08 §11.7 rule 4, focus or announcement, not both): each phase has a
 * heading that says it, and the heading takes focus when the panel appears after
 * a call (`focus`) and whenever the phase changes (a new element for each phase,
 * `key`), so a screen reader reads the new state once; nothing is written to a
 * live region. The panel that a `sent` intent found at load brings up (`focus`
 * false) moves no focus on that first render, as no first render does (08 §9.1);
 * its later phases do. The heading is not pulled back when the customer has
 * already moved focus to something else, such as the way back to the cart or the
 * site's navigation.
 */
export const CHECK_RETRY_ID = 'checkout-check-retry'
const HEADING_ID = 'checkout-check-heading'
const BODY_ID = 'checkout-check-body'
const RATE_LIMIT_ID = 'checkout-check-rate-limit'

function textOf(phase: CheckPhase) {
  switch (phase) {
    case 'checking':
      return {
        heading: t('checkout.page.checking.heading'),
        body: t('checkout.page.checking.body'),
      }
    case 'offline':
      return {
        heading: t('checkout.page.checking.offline_heading'),
        body: t('checkout.page.checking.offline_body'),
      }
    case 'none':
      return {
        heading: t('checkout.page.checking.none_heading'),
        body: t('checkout.page.checking.none_body'),
      }
    case 'failed':
      return {
        heading: t('checkout.page.checking.failed_heading'),
        body: t('checkout.page.checking.failed_body'),
      }
  }
}

export function CheckingOrderPanel({
  phase,
  total,
  shown,
  placing,
  retryIn,
  onRetry,
  focus,
}: {
  phase: CheckPhase
  // What the stored order would place, in paisa; null when the intent is no longer there.
  total: number | null
  // A guest's name and place as their order was shown; null for a signed-in customer.
  shown: IntentShown | null
  placing: boolean
  retryIn: number
  onRetry: () => void
  // The panel came up after a call, so its heading takes focus; false when the page opened on it.
  focus: boolean
}) {
  const { paths } = useStorefront()
  const headingRef = useRef<HTMLHeadingElement>(null)
  // The phase whose heading has had its turn: a panel that opens with no focus move starts as shown.
  const turned = useRef<CheckPhase | null>(focus ? null : phase)
  useEffect(() => {
    if (turned.current === phase) return
    turned.current = phase
    // Focus is on the page itself when nothing the customer chose holds it: the panel just came
    // up, or the button they pressed has gone. Anything else they moved to stays where it is.
    const active = document.activeElement
    if (active === null || active === document.body) headingRef.current?.focus()
  }, [phase])

  const { heading, body } = textOf(phase)
  const offersRetry = phase === 'none' || phase === 'failed'
  const inactive = placing || retryIn > 0
  return (
    <section
      aria-labelledby={HEADING_ID}
      aria-busy={phase === 'checking'}
      className="space-y-4 rounded-lg border p-6"
    >
      <h2
        key={phase}
        id={HEADING_ID}
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-xl font-semibold tracking-tight outline-none"
      >
        {heading}
      </h2>
      <p id={BODY_ID} className="flex items-start gap-2">
        {phase === 'checking' ? (
          <Spinner aria-hidden="true" role="presentation" className="mt-1 shrink-0" />
        ) : null}
        <span>{body}</span>
      </p>
      {total === null ? null : (
        <div className="space-y-1 rounded-lg border p-4 text-sm">
          {shown ? (
            <>
              <p className="font-medium break-words">
                {t('checkout.page.checking.for', { name: shown.name })}
              </p>
              <p className="break-words">
                {t('checkout.page.checking.to', { place: shown.place })}
              </p>
            </>
          ) : null}
          <p className="flex items-baseline justify-between gap-4 font-semibold">
            <span>{t('checkout.complete.grand_total_cod')}</span>
            <span className="text-lg tabular-nums">{formatNPR(total)}</span>
          </p>
        </div>
      )}
      {offersRetry ? (
        <div className="space-y-2">
          <Button
            id={CHECK_RETRY_ID}
            type="button"
            size="lg"
            className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
            aria-disabled={inactive || undefined}
            aria-describedby={retryIn > 0 ? `${BODY_ID} ${RATE_LIMIT_ID}` : BODY_ID}
            onClick={() => {
              if (!inactive) onRetry()
            }}
          >
            {placing ? t('checkout.page.placing') : t('checkout.page.checking.retry')}
          </Button>
          <RateLimitNotice id={RATE_LIMIT_ID} seconds={retryIn} />
        </div>
      ) : null}
      <Button asChild variant="outline" size="lg" className="min-h-11 w-full sm:w-auto md:min-h-9">
        <Link href={paths.cart}>{t('checkout.page.back_to_cart')}</Link>
      </Button>
    </section>
  )
}
