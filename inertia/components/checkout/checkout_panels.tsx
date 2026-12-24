import { useStorefront } from '~/hooks/use_storefront'
import { signInTo } from '@shared/ui/storefront_paths'
import { useEffect, useRef, type RefObject } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { formatNPR } from '@shared/format/money'
import { t } from '~/lib/checkout_text'
import { Button } from '~/components/ui/button'

/*
 * The panels that take the place of the checkout steps (docs/08 §2.7, §11.4;
 * 02 J-05, AC-J05-12, AC-J05-14, AC-J05-18, AC-FR-CHK-001-2; R1-S parts 4g-ii and
 * 4g-iii-a). Each has a heading, and nothing else to do on the page: no quote is
 * asked, no order can be placed. `CheckingOrderPanel`, "Checking your order…",
 * is in its own file.
 *
 * - `PausedPanel`: checkout is off (the kill switch, `checkout_enabled`), seen
 *   when the page opens with it off or when a call answers 503
 *   `PROVIDER_UNAVAILABLE` (`detail` is then the banner text the server
 *   sent). The cart is kept, and the link goes back to it. Its heading takes
 *   focus when the panel appears (08 §9.1).
 * - `VerifyPanel`: the signed-in customer's email is not verified, which the
 *   API would answer 403 `EMAIL_NOT_VERIFIED`; the link goes to `/verify-email`.
 *   Its heading takes focus as `PausedPanel`'s does.
 * - `SessionEndedPanel`: a signed-in customer's session ended while they were on the
 *   page (`sessionEnded`, 07 §3.3; 08 §7.1 "Session expiry"; R1-S part 4g-iii-b), so
 *   the server answered 403, 422 or 401 where it knows the account. The page has
 *   kept a draft of the address and note (`saveCheckoutDraft`), and this panel says
 *   so in one polite sentence and offers "Sign in", the link to `/login?return_to=
 *   /checkout`, which brings the customer back here, where the draft is put back.
 *   The customer presses it themselves: a redirect on a timer would take the
 *   sentence away before it could be read, and a timed redirect is a time limit the
 *   customer cannot extend (WCAG 2.2.1). Its heading takes focus when the panel
 *   appears, which is its announcement (08 §11.7 rule 4).
 * - `PlacedOrderPanel`: the order was placed, and the page says so with the
 *   server's own facts (`placed_order`: the number and the total), a link to its
 *   confirmation page and one back to the shop. `placed` is "Your order
 *   DN-7Q4K2MX was placed.": the server's recovery when the page opens with
 *   an empty cart and an order of the last 72 hours (AC-J05-12), and the order
 *   check's own answer when it found the order (08 §11.4 step 2). `already` is
 *   "This order was already placed.": a 409 `CART_CHANGED` after another tab
 *   placed the order (AC-J05-18, 05 §8.3), which is not placed again. The
 *   heading takes focus when the panel appears after a call (`focus`), and when
 *   the page opened with it, nothing is moved, as for every first render.
 */
export function PausedPanel({
  headingRef,
  detail,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>
  detail: string | null
}) {
  const { paths } = useStorefront()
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
        <Link href={paths.cart}>{t('checkout.page.back_to_cart')}</Link>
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

export function SessionEndedPanel({
  headingRef,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>
}) {
  const { paths } = useStorefront()
  return (
    <section
      aria-labelledby="checkout-session-ended-heading"
      className="space-y-4 rounded-lg border p-6"
    >
      <h2
        id="checkout-session-ended-heading"
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-xl font-semibold tracking-tight outline-none"
      >
        {t('checkout.page.session_ended.heading')}
      </h2>
      <p>{t('checkout.page.session_ended.body')}</p>
      <Button asChild size="lg" className="min-h-11 w-full sm:w-auto md:min-h-9">
        <Link href={signInTo(paths.checkout)}>{t('checkout.page.session_ended.sign_in')}</Link>
      </Button>
    </section>
  )
}

export function PlacedOrderPanel({
  kind,
  number,
  total,
  focus,
}: {
  kind: 'placed' | 'already'
  number: string
  // The order's total in paisa, as the server read it.
  total: number
  // The panel just came up after a call, so its heading takes focus, if the customer holds nothing else.
  focus: boolean
}) {
  const { paths } = useStorefront()
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const active = document.activeElement
    if (focus && (active === null || active === document.body)) headingRef.current?.focus()
  }, [focus])
  return (
    <section aria-labelledby="checkout-placed-heading" className="space-y-4 rounded-lg border p-6">
      <h2
        id="checkout-placed-heading"
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-xl font-semibold tracking-tight outline-none"
      >
        {kind === 'placed'
          ? t('checkout.page.placed.heading', { number })
          : t('checkout.page.already.heading')}
      </h2>
      {kind === 'already' ? <p>{t('checkout.page.already.body', { number })}</p> : null}
      <p className="flex items-baseline justify-between gap-4 rounded-lg border p-4 font-semibold">
        <span>{t('checkout.complete.grand_total')}</span>
        <span className="text-lg tabular-nums">{formatNPR(total)}</span>
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button asChild size="lg" className="min-h-11 w-full sm:w-auto md:min-h-9">
          <Link href={paths.complete(number)}>{t('checkout.page.placed.view')}</Link>
        </Button>
        <Button
          asChild
          variant="outline"
          size="lg"
          className="min-h-11 w-full sm:w-auto md:min-h-9"
        >
          <Link href={paths.home}>{t('checkout.complete.continue_shopping')}</Link>
        </Button>
      </div>
    </section>
  )
}
