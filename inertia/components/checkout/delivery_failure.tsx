import { useStorefront } from '~/hooks/use_storefront'
import { Link } from '@adonisjs/inertia/react'
import { messageFor } from '~/lib/forms'
import { t } from '~/lib/checkout_text'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { ProblemAlert } from '~/components/forms/problem_alert'
import type { DeliveryFailure } from '~/components/checkout/checkout_types'

/*
 * A failure of step 1's quote, or an order the server sent back to step 1
 * (docs/08 §7.1, §11.4; 02 J-05; R1-S part 4g-ii), shown above the Continue
 * button, with every value kept:
 * - `CART_CHANGED`: the cart is empty or changed, so the message has a link
 *   back to it.
 * - 422 with `errors[]` for a signed-in customer (the saved address was
 *   refused): each message, worded by the catalog for its code when it has one.
 * - `edited`: the details were changed while they were being checked, so nothing was taken from
 *   them (T-UI-086); the customer presses Continue again.
 * - anything else: `ProblemAlert` (a network failure says the customer seems to
 *   be offline; a 5xx, the generic message with its reference).
 */
export function DeliveryFailureAlert({ failure }: { failure: DeliveryFailure | null }) {
  const { paths } = useStorefront()
  if (!failure) return null
  const { problem } = failure
  if (failure.edited) {
    return (
      <Alert role="alert">
        <AlertDescription>{t('checkout.page.delivery.edited')}</AlertDescription>
      </Alert>
    )
  }
  if (problem?.code === 'CART_CHANGED') {
    return (
      <Alert role="alert" variant="destructive">
        <AlertDescription>
          <p>{problem.detail ?? t('checkout.page.cart_changed')}</p>
          <Link
            href={paths.cart}
            className="text-link inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-8"
          >
            {t('checkout.page.back_to_cart')}
          </Link>
        </AlertDescription>
      </Alert>
    )
  }
  if (problem?.code === 'VALIDATION_FAILED' && (problem.errors?.length ?? 0) > 0) {
    return (
      <Alert role="alert" variant="destructive">
        <AlertDescription>
          {(problem.errors ?? []).map((item, index) => (
            // Two items may share a message; the list is rebuilt for each failure.
            <p key={`${item.field ?? 'form'}-${index}`}>{messageFor(item)}</p>
          ))}
        </AlertDescription>
      </Alert>
    )
  }
  return <ProblemAlert problem={problem} offline={failure.offline} />
}
