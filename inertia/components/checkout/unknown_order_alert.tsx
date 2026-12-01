import { t } from '~/lib/checkout_text'
import { PENDING_BUTTON } from '~/lib/forms'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'

/*
 * "We couldn't confirm your order. Try again." (docs/08 §11.4 "Outcomes of
 * 'Place order'", rule 2; 06 §7.4; R1-S part 4g-ii): the outcome of an order call
 * is not known, so the intent stays `sent` and the button resends the same key
 * and the same body, which the server replays if the first call committed and
 * runs once if it did not. It takes the place of "Place order", so no second key
 * can be made. Part 4g-iii replaces it with the "Checking your order…" panel.
 *
 * Focus lands on the retry button when the alert appears (`UNKNOWN_RETRY_ID`),
 * and the alert stays mounted while the resend runs, the same button reading
 * "Placing order…" and `aria-disabled`, so focus is never dropped to `<body>`. The
 * message is the button's description and the alert is not a live region, so a
 * screen reader reads it once, with the focus. A `RATE_LIMITED` wait shows under
 * it and keeps the button `aria-disabled` until it ends.
 */
export const UNKNOWN_RETRY_ID = 'checkout-unknown-retry'
const MESSAGE_ID = 'checkout-unknown-message'
const RATE_LIMIT_ID = 'checkout-unknown-rate-limit'

export function UnknownOrderAlert({
  placing,
  retryIn,
  onRetry,
}: {
  placing: boolean
  retryIn: number
  onRetry: () => void
}) {
  const inactive = placing || retryIn > 0
  return (
    <div className="space-y-2">
      <Alert role="group" aria-labelledby={MESSAGE_ID} variant="destructive">
        <AlertDescription>
          <p id={MESSAGE_ID}>{t('checkout.page.unknown.message')}</p>
          <Button
            id={UNKNOWN_RETRY_ID}
            type="button"
            variant="outline"
            className={`mt-2 h-11 w-full text-base sm:w-auto ${PENDING_BUTTON}`}
            aria-disabled={inactive || undefined}
            aria-describedby={retryIn > 0 ? `${MESSAGE_ID} ${RATE_LIMIT_ID}` : MESSAGE_ID}
            onClick={() => {
              if (!inactive) onRetry()
            }}
          >
            {placing ? t('checkout.page.placing') : t('checkout.page.unknown.retry')}
          </Button>
        </AlertDescription>
      </Alert>
      <RateLimitNotice id={RATE_LIMIT_ID} seconds={retryIn} />
    </div>
  )
}
