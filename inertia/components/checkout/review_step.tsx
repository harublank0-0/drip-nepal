import { useStorefront } from '~/hooks/use_storefront'
import type { MouseEvent, RefObject } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react'
import type { Problem } from '@shared/api/problem'
import { formatNPR } from '@shared/format/money'
import { ORDER_LIMITS } from '@shared/constants/limits'
import {
  BLOCKING_LINE_CODES,
  blockersOf,
  groupProblems,
  isBlocked,
  isFixedInCart,
  lineLabel,
  lineProblems,
  paymentProblems,
  PRICE_CHANGED_CODE,
  type Quote,
  type QuoteChanges,
} from '@shared/ui/checkout_review'
import { PENDING_BUTTON } from '~/lib/forms'
import { estimateLabel, t } from '~/lib/checkout_text'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import { Spinner } from '~/components/ui/spinner'
import { CheckboxField } from '~/components/forms/checkbox_field'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { TextareaField } from '~/components/forms/textarea_field'
import { LegalDocumentLinks, type LegalDocumentLink } from '~/components/auth/legal_document_links'
import type { DeliveryFailure, DeliverySummary } from '~/components/checkout/checkout_types'
import { DeliveryFailureAlert } from '~/components/checkout/delivery_failure'
import { LineThumb, type photosByLine } from '~/components/checkout/line_thumb'

/*
 * Step 2 of the checkout, "Review" (`CheckoutReview`, docs/08 §4.3, §6.4, §11.3
 * "At checkout", §11.4 "Review step"; 02 J-05 step 4, AC-J05-06 to AC-J05-09,
 * AC-J05-15, AC-J05-17; 01 AC-FR-CHK-002-4, AC-FR-CHK-003-3; 07 §5.3; R1-S part
 * 4g-ii). It lays out the quote the server priced (`quote`) and what the
 * customer entered; every amount, problem and total is the server's, and
 * nothing is worked out here (T-SEC-003). The page's state and calls are
 * `CheckoutScreen`'s; this is the view.
 *
 * - One section for each shop group, headed by the shop's name (the heading
 *   takes focus when a refusal, a price change or an accepted price is about that
 *   group): its lines (title, variant, quantity, unit price, line total), each
 *   with the problem the server found on it, then the items subtotal, the delivery
 *   fee, the group's total and its estimated delivery (worded as the order-complete
 *   page words it). A line the server will refuse (sold out, no longer offered,
 *   short of stock) says so and links to the cart, where it is fixed ("Fix this in
 *   your cart"). A line whose price changed says so and has "Accept the new price",
 *   which does what the cart page's `accept_price` does (`updateCartItem` with the
 *   unchanged quantity); the page then asks for a new quote, whose total the
 *   button names (06 §13.4, 01 AC-FR-CART-002-2). A group that does not deliver to
 *   the address says "Not deliverable to {district}", shows no fee, total or
 *   estimate, and offers "Remove these items" (the cart) and "Change address"
 *   (step 1). After a 409 `PRICE_CHANGED`, the groups and lines that changed are
 *   marked in text.
 *   Each group ends with the shop's return policy in a collapsed "Returns", the
 *   text the product page shows with the shop (02 J-05 step 4).
 * - The delivery address with "Change", and "Payment: cash on delivery" with
 *   what is paid to which courier (one sentence for one shop, the list for
 *   more); a `cod_limit_exceeded` problem shows the server's own message.
 * - An optional note for the shop (`customer_note`, at most 500 characters).
 * - The total box: the total, and for a guest, right above the button, the
 *   required 18+ box and the terms of use and privacy notice they accept by
 *   ordering (07 §5.3), so the consent sits beside the button. Then one button,
 *   "Place order, {total}", at least 44 px high and full width on phones. It is
 *   `aria-disabled` while an order is on its way and while a problem blocks it: a
 *   line the server will refuse, a price the customer has not accepted, a shop
 *   that does not deliver, or no way to pay; the reason is in text next to it
 *   (`aria-describedby`, 08 §11.6). While an order is on its way, a price is
 *   being accepted, or a current quote is on its way after a refusal, the note
 *   and the box are locked (a `fieldset`) and so are the actions ("Change",
 *   "Accept the new price", the links back to step 1), so the body cannot change
 *   under a key that has been sent (08 §11.4 rule 2) and one write runs at a
 *   time. When the outcome of an order call is not known, the whole review gives
 *   way to "Checking your order…" (`CheckingOrderPanel`), so it is not here.
 * - After a refusal the reason stays at the top. If the current quote cannot be
 *   had, the reason stays, with the failure and "Check my order again", and "Place
 *   order" waits (the quote on the page is no longer the order's).
 *
 * The note and the box are plain state, not a TanStack form: they are two fields
 * and keep the form library out of the page's initial JavaScript (T-UI-012).
 * Their rules run on blur and on "Place order", and a server error clears when
 * the field changes. No icon but the three the cart page uses.
 */
export const NOTE_ID = 'checkout-note'
export const AGE_ID = 'checkout-age'
const BLOCKED_ID = 'checkout-blocked'
const RATE_LIMIT_ID = 'checkout-place-rate-limit'
// An `aria-disabled` control keeps focus and says nothing is done by pressing it, dimmed like a disabled one.
const LOCKABLE = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50'

export const groupHeadingId = (index: number) => `checkout-shop-${index}`

// What the page needs to accept a line's new price, and to say which line it was.
export type AcceptedLine = {
  cartItemId: string
  quantity: number
  shopSlug: string
  item: string
}

type Props = {
  headingRef: RefObject<HTMLHeadingElement | null>
  noticeRef: RefObject<HTMLDivElement | null>
  // Null while the first quote is on its way.
  quote: Quote | null
  itemCount: number
  // The cart's photos by line id, beside the quote's lines.
  photos: ReturnType<typeof photosByLine>
  summary: DeliverySummary | null
  guest: boolean
  // Each shop's return policy text by shop slug.
  returnPolicies: Record<string, string>
  legalDocuments: LegalDocumentLink[]
  note: string
  onNote: (value: string) => void
  onNoteBlur: () => void
  noteError: string | null
  ageConfirmed: boolean
  onAge: (value: boolean) => void
  onAgeBlur: () => void
  ageError: string | null
  // An order is on its way, a price is being accepted, or a quote is on its way: the fields cannot change.
  locked: boolean
  placing: boolean
  // A current quote is on its way after a refusal or an accepted price: nothing can be placed meanwhile.
  refreshing: boolean
  retryIn: number
  // The `cart_item_id` of the line whose new price is being accepted, until the new quote is in.
  accepting: string | null
  acceptRetryIn: number
  // The last "Accept the new price" failed: its problem, or offline. Pressing it again tries again.
  acceptFailure: DeliveryFailure | null
  onAcceptPrice: (line: AcceptedLine) => void
  changes: QuoteChanges | null
  // Why the quote changed under the customer: a refusal's reason, or the price change.
  notice: string | null
  // A failure with nothing of its own to show (a 422 of a member the form does not have).
  problem: Problem | null
  // The current quote could not be had after a refusal or an accepted price: why, and the wait if it is a 429.
  refreshFailure: DeliveryFailure | null
  refreshRetryIn: number
  onRefresh: () => void
  onPlace: () => void
  onChangeDelivery: () => void
}

// The refs come out of `props` first: the hooks lint treats an object that holds a ref as one.
export function ReviewStep({ headingRef, noticeRef, ...props }: Props) {
  const { quote } = props
  return (
    <section aria-labelledby="checkout-review-heading" className="space-y-6">
      <h2
        id="checkout-review-heading"
        ref={headingRef}
        tabIndex={-1}
        className="font-heading text-xl font-semibold tracking-tight outline-none"
      >
        {t('checkout.page.step.review')}
      </h2>
      {quote === null ? (
        <p role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
          <Spinner aria-hidden="true" role="presentation" />
          {t('checkout.page.quoting', { count: props.itemCount })}
        </p>
      ) : (
        <ReviewBody {...props} quote={quote} noticeRef={noticeRef} />
      )}
    </section>
  )
}

type BodyProps = Omit<Props, 'headingRef' | 'noticeRef'> & {
  quote: Quote
  noticeRef: Props['noticeRef']
}

function ReviewBody({ noticeRef, ...props }: BodyProps) {
  const { quote, summary, locked, changes } = props
  const blockers = blockersOf(quote)
  const blocked = isBlocked(blockers)
  const dues = quote.shops.flatMap((group) =>
    group.total ? [{ shop: group.shop.name, amount: formatNPR(group.total.amount_minor) }] : []
  )
  const total = formatNPR(quote.grand_total.amount_minor)
  const inactive =
    props.placing ||
    props.refreshing ||
    props.refreshFailure !== null ||
    blocked ||
    props.retryIn > 0
  const payment = paymentProblems(quote)

  return (
    <div className="space-y-6">
      {props.notice || props.refreshFailure ? (
        <div
          ref={noticeRef}
          tabIndex={-1}
          className="focus-visible:ring-ring/50 space-y-3 rounded-lg border p-3 text-sm outline-none focus-visible:ring-3"
        >
          {props.notice ? (
            <p className="flex items-start gap-2">
              <InfoIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>{props.notice}</span>
            </p>
          ) : null}
          {props.refreshFailure ? (
            <>
              <DeliveryFailureAlert failure={props.refreshFailure} />
              <Button
                type="button"
                variant="outline"
                className={cn('min-h-11 md:min-h-8', LOCKABLE)}
                aria-disabled={props.refreshing || props.refreshRetryIn > 0 || undefined}
                onClick={() => {
                  if (!props.refreshing && props.refreshRetryIn === 0) props.onRefresh()
                }}
              >
                {props.refreshing
                  ? t('checkout.page.refreshing')
                  : t('checkout.page.refresh_retry')}
              </Button>
              <RateLimitNotice seconds={props.refreshRetryIn} />
            </>
          ) : null}
        </div>
      ) : null}

      {props.acceptFailure ? (
        <ProblemAlert problem={props.acceptFailure.problem} offline={props.acceptFailure.offline} />
      ) : null}
      <RateLimitNotice seconds={props.acceptRetryIn} />

      <div className="flex flex-col gap-4">
        {quote.shops.map((group, shopIndex) => (
          <GroupCard
            key={group.shop.slug}
            quote={quote}
            shopIndex={shopIndex}
            district={summary?.district ?? ''}
            returnPolicy={props.returnPolicies[group.shop.slug] ?? null}
            changes={changes}
            locked={locked}
            accepting={props.accepting}
            acceptRetryIn={props.acceptRetryIn}
            onAcceptPrice={props.onAcceptPrice}
            onChangeDelivery={props.onChangeDelivery}
            photos={props.photos}
          />
        ))}
      </div>

      {summary ? (
        <section
          aria-labelledby="checkout-address-heading"
          className="space-y-1 rounded-lg border p-4 text-sm"
        >
          <div className="flex items-start justify-between gap-3">
            <h3 id="checkout-address-heading" className="text-base font-semibold">
              {t('checkout.page.address_heading')}
            </h3>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn('min-h-11 md:min-h-8', LOCKABLE)}
              aria-disabled={locked || undefined}
              aria-label={t('checkout.page.change_label')}
              onClick={() => {
                if (!locked) props.onChangeDelivery()
              }}
            >
              {t('checkout.page.change')}
            </Button>
          </div>
          <p className="font-medium">{summary.name}</p>
          <p>{summary.phone}</p>
          {summary.email ? <p className="break-all">{summary.email}</p> : null}
          <p className="break-words">{summary.place}</p>
        </section>
      ) : null}

      <section
        aria-labelledby="checkout-payment-heading"
        className="space-y-2 rounded-lg border p-4 text-sm"
      >
        <h3 id="checkout-payment-heading" className="text-base font-semibold">
          {t('checkout.page.payment_heading')}
        </h3>
        <p className="font-medium">{t('checkout.page.cod')}</p>
        {dues.length === 1 ? <p>{t('checkout.page.cod_one', { amount: dues[0].amount })}</p> : null}
        {dues.length >= 2 ? (
          <p>
            {t('checkout.page.cod_many', {
              list: dues.map((due) => t('checkout.page.cod_due', due)).join(', '),
            })}
          </p>
        ) : null}
        {payment.map((problem, index) => (
          // Two reasons may share a message; the list is rebuilt for each quote.
          <p key={`${problem.code}-${index}`} className="text-destructive flex items-start gap-2">
            <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{problem.message}</span>
          </p>
        ))}
      </section>

      <fieldset disabled={locked} className="min-w-0">
        <TextareaField
          id={NOTE_ID}
          label={t('checkout.page.note')}
          description={t('checkout.page.note_help', { max: ORDER_LIMITS.customerNote })}
          value={props.note}
          errors={props.noteError ? [props.noteError] : []}
          onChange={props.onNote}
          onBlur={props.onNoteBlur}
        />
      </fieldset>

      <div className="space-y-4 rounded-lg border p-4">
        <p className="flex items-baseline justify-between gap-4 font-semibold">
          <span>{t('checkout.complete.grand_total_cod')}</span>
          <span className="text-lg tabular-nums">{total}</span>
        </p>
        {/* From `lg` the summary beside the step says it. */}
        <p className="text-muted-foreground text-sm lg:hidden">{t('checkout.page.tax_included')}</p>
        {props.guest ? (
          <>
            <fieldset disabled={locked} className="min-w-0">
              <CheckboxField
                id={AGE_ID}
                label={t('checkout.page.age')}
                checked={props.ageConfirmed}
                errors={props.ageError ? [props.ageError] : []}
                onChange={props.onAge}
                onBlur={props.onAgeBlur}
              />
            </fieldset>
            <LegalDocumentLinks
              documents={props.legalDocuments}
              intro={t('checkout.page.legal_intro')}
            />
          </>
        ) : null}
        {blocked ? (
          <div id={BLOCKED_ID} className="text-destructive space-y-1 text-sm">
            {blockers.lines ? (
              <p className="flex items-start gap-2">
                <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{t('checkout.page.blocked.lines')}</span>
              </p>
            ) : null}
            {blockers.price ? (
              <p className="flex items-start gap-2">
                <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{t('checkout.page.blocked.price')}</span>
              </p>
            ) : null}
            {blockers.delivery ? (
              <p className="flex items-start gap-2">
                <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{t('checkout.page.blocked.delivery')}</span>
              </p>
            ) : null}
            {blockers.payment ? (
              <p className="flex items-start gap-2">
                <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{t('checkout.page.blocked.payment')}</span>
              </p>
            ) : null}
          </div>
        ) : null}
        <ProblemAlert problem={props.problem} />
        <Button
          type="button"
          size="lg"
          className={cn('min-h-11 w-full text-base', PENDING_BUTTON)}
          data-primary-action
          aria-disabled={inactive || undefined}
          aria-describedby={
            [blocked ? BLOCKED_ID : null, props.retryIn > 0 ? RATE_LIMIT_ID : null]
              .filter(Boolean)
              .join(' ') || undefined
          }
          onClick={() => {
            if (!inactive) props.onPlace()
          }}
        >
          {props.placing && t('checkout.page.placing')}
          {!props.placing && props.refreshing && t('checkout.page.refreshing')}
          {!props.placing && !props.refreshing && t('checkout.page.place_order', { total })}
        </Button>
        <RateLimitNotice id={RATE_LIMIT_ID} seconds={props.retryIn} />
      </div>
    </div>
  )
}

function GroupCard({
  quote,
  shopIndex,
  district,
  returnPolicy,
  changes,
  locked,
  accepting,
  acceptRetryIn,
  onAcceptPrice,
  onChangeDelivery,
  photos,
}: {
  quote: Quote
  photos: ReturnType<typeof photosByLine>
  shopIndex: number
  district: string
  // The shop's return policy text, or null when the page was not given one.
  returnPolicy: string | null
  changes: QuoteChanges | null
  locked: boolean
  accepting: string | null
  acceptRetryIn: number
  onAcceptPrice: (line: AcceptedLine) => void
  onChangeDelivery: () => void
}) {
  const { paths } = useStorefront()
  const group = quote.shops[shopIndex]
  const headingId = groupHeadingId(shopIndex)
  const undeliverable = groupProblems(quote, shopIndex).some(
    (problem) => problem.code === 'delivery_not_available'
  )
  const changed = changes?.shops.includes(shopIndex) ?? false
  const estimate = group.delivery_estimate_days

  return (
    <section
      aria-labelledby={headingId}
      className={cn('rounded-lg border', changed && 'border-foreground ring-ring/30 ring-2')}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <h3
          id={headingId}
          tabIndex={-1}
          className="font-display text-xl font-semibold tracking-tight outline-none"
        >
          {group.shop.name}
        </h3>
        {changed ? (
          <span className="text-sm font-medium">{t('checkout.page.group_changed')}</span>
        ) : null}
      </div>
      <ul className="divide-y px-4">
        {group.lines.map((line, lineIndex) => {
          const problems = lineProblems(quote, shopIndex, lineIndex)
          return (
            <li key={line.cart_item_id} className="py-3 text-sm">
              <div className="flex items-start gap-3">
                <LineThumb image={photos.get(line.cart_item_id)} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words">{line.title}</p>
                  {line.variant_label === '' ? null : (
                    <p className="text-muted-foreground break-words">{line.variant_label}</p>
                  )}
                  <p className="text-muted-foreground">
                    {t('checkout.page.line_price', {
                      quantity: line.quantity,
                      price: formatNPR(line.unit_price.amount_minor),
                    })}
                  </p>
                </div>
                <span className="shrink-0 font-semibold tabular-nums">
                  {formatNPR(line.line_total.amount_minor)}
                </span>
              </div>
              {changes?.lines.includes(line.cart_item_id) ? (
                <p className="mt-1 flex items-start gap-2 font-medium">
                  <InfoIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span>{t('checkout.page.line_changed')}</span>
                </p>
              ) : null}
              {problems.map((problem) => (
                <div key={problem.code} className="mt-1 space-y-2">
                  <p
                    className={cn(
                      'flex items-start gap-2',
                      BLOCKING_LINE_CODES.includes(problem.code) && 'text-destructive'
                    )}
                  >
                    <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                    <span>{problem.message}</span>
                  </p>
                  {problem.code === PRICE_CHANGED_CODE ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={cn('min-h-11 md:min-h-8', LOCKABLE)}
                      aria-disabled={locked || acceptRetryIn > 0 || undefined}
                      aria-label={t('checkout.page.accept_price_label', { item: lineLabel(line) })}
                      onClick={() => {
                        if (locked || acceptRetryIn > 0) return
                        onAcceptPrice({
                          cartItemId: line.cart_item_id,
                          quantity: line.quantity,
                          shopSlug: group.shop.slug,
                          item: lineLabel(line),
                        })
                      }}
                    >
                      {accepting === line.cart_item_id
                        ? t('checkout.page.accepting')
                        : t('checkout.page.accept_price')}
                    </Button>
                  ) : null}
                  {isFixedInCart(problem.code) ? (
                    <Link
                      href={paths.cart}
                      aria-disabled={locked || undefined}
                      className="text-link inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-8"
                      onClick={(event: MouseEvent) => {
                        if (locked) event.preventDefault()
                      }}
                    >
                      {t('checkout.page.fix_in_cart')}
                    </Link>
                  ) : null}
                </div>
              ))}
            </li>
          )
        })}
      </ul>
      {undeliverable ? (
        <div className="space-y-3 border-t px-4 py-3">
          <p className="text-destructive flex items-start gap-2 text-sm font-medium">
            <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{t('checkout.page.undeliverable', { district })}</span>
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              asChild
              variant="outline"
              className={cn('min-h-11 md:min-h-8', LOCKABLE)}
              aria-disabled={locked || undefined}
            >
              <Link
                href={paths.cart}
                onClick={(event: MouseEvent) => {
                  if (locked) event.preventDefault()
                }}
              >
                {t('checkout.page.remove_items')}
              </Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              className={cn('min-h-11 md:min-h-8', LOCKABLE)}
              aria-disabled={locked || undefined}
              onClick={() => {
                if (!locked) onChangeDelivery()
              }}
            >
              {t('checkout.page.change_address')}
            </Button>
          </div>
        </div>
      ) : null}
      {group.total && group.shipping_fee ? (
        <div className="space-y-1 border-t px-4 py-3 text-sm">
          <dl className="space-y-1">
            <div className="flex items-baseline justify-between gap-4">
              <dt>{t('checkout.page.items_subtotal')}</dt>
              <dd className="tabular-nums">{formatNPR(group.items_subtotal.amount_minor)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <dt>{t('checkout.complete.delivery_fee')}</dt>
              <dd className="tabular-nums">{formatNPR(group.shipping_fee.amount_minor)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-4 font-semibold">
              <dt>{t('checkout.complete.package_total')}</dt>
              <dd className="tabular-nums">{formatNPR(group.total.amount_minor)}</dd>
            </div>
          </dl>
          {estimate ? <p>{estimateLabel(estimate.min, estimate.max)}</p> : null}
        </div>
      ) : null}
      {returnPolicy ? (
        <details className="border-t px-4 text-sm">
          <summary className="min-h-11 cursor-pointer py-3 font-medium md:min-h-8 md:py-1.5">
            {t('checkout.page.returns')}
          </summary>
          <p className="pb-3 whitespace-pre-line">{returnPolicy}</p>
        </details>
      ) : null}
    </section>
  )
}
