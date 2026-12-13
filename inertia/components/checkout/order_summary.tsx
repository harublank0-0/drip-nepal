import { ChevronDownIcon } from 'lucide-react'
import { formatNPR } from '@shared/format/money'
import { blockingNotices, quantityLocked, type Cart, type CartLine } from '@shared/ui/cart_notices'
import { lineProblems, type Quote } from '@shared/ui/checkout_review'
import { t } from '~/lib/checkout_text'
import { LineThumb, photosByLine } from '~/components/checkout/line_thumb'
import { cn } from '~/lib/utils'

/*
 * The order summary beside the checkout steps (docs/08 §6.2 "Checkout";
 * redesign 2, the forms 3): the items, the delivery fees and, once the server
 * has priced them, the total to pay. Below `lg` it is a closed `<details>`
 * above the step, with the total in its summary line; from `lg` it is a box in
 * the right column, under the header as the page scrolls. Every amount is the
 * server's: the quote's once the review shows one, the cart's before that, and
 * nothing is added up here (T-SEC-003). A line the total leaves out (sold out,
 * no longer offered, or of a shop that does not deliver) says so instead of
 * showing an amount.
 */
type SummaryLine = {
  key: string
  image: CartLine['image'] | undefined
  title: string
  detail: string
  quantity: number
  // Null for a line the total does not count.
  total: number | null
}

type SummaryProps = {
  cart: Cart
  // The quote the review shows; null on the delivery step, where an earlier one is stale.
  quote: Quote | null
  // Step 1: the delivery fee is not known until the address is.
  addressPending: boolean
}

const LEFT_OUT = ['out_of_stock', 'unavailable']

function linesOf({ cart, quote }: SummaryProps): SummaryLine[] {
  if (quote) {
    const photos = photosByLine(cart)
    return quote.shops.flatMap((group, shopIndex) =>
      group.lines.map((line, lineIndex) => {
        const leftOut =
          group.total === null ||
          lineProblems(quote, shopIndex, lineIndex).some((problem) =>
            LEFT_OUT.includes(problem.code)
          )
        return {
          key: line.cart_item_id,
          image: photos.get(line.cart_item_id),
          title: line.title,
          detail: line.variant_label,
          quantity: line.quantity,
          total: leftOut ? null : line.line_total.amount_minor,
        }
      })
    )
  }
  return cart.shops.flatMap((group) =>
    group.items.map((line) => ({
      key: line.id,
      image: line.image,
      title: line.product.title,
      detail: line.options.map((option) => option.label).join(', '),
      quantity: line.quantity,
      total: quantityLocked(blockingNotices(cart, line.id)) ? null : line.line_total.amount_minor,
    }))
  )
}

// The delivery fee of each shop the quote prices, named when there is more than one shop.
function feesOf({ quote }: SummaryProps) {
  if (!quote) return []
  return quote.shops.flatMap((group) =>
    group.shipping_fee
      ? [
          {
            key: group.shop.slug,
            label:
              quote.shops.length > 1
                ? t('checkout.page.summary.delivery_of', { shop: group.shop.name })
                : t('checkout.complete.delivery_fee'),
            fee: group.shipping_fee.amount_minor,
          },
        ]
      : []
  )
}

// The amount the summary leads with: what is to pay once quoted, else the items.
function amountOf({ cart, quote }: SummaryProps) {
  return formatNPR((quote ? quote.grand_total : cart.items_subtotal).amount_minor)
}

function SummaryBody(props: SummaryProps) {
  const { quote, addressPending } = props
  return (
    <>
      <ul className="divide-y">
        {linesOf(props).map((line) => (
          <li key={line.key} className="flex items-start gap-3 py-3 text-sm">
            <LineThumb image={line.image} />
            <span className="min-w-0 flex-1 break-words">
              <span className="block font-medium">{line.title}</span>
              {line.detail === '' ? null : (
                <span className="text-muted-foreground block">{line.detail}</span>
              )}
              <span className="text-muted-foreground block">
                {t('checkout.complete.quantity', { count: line.quantity })}
              </span>
            </span>
            {line.total === null ? (
              <span className="text-muted-foreground shrink-0">
                {t('checkout.page.summary.not_included')}
              </span>
            ) : (
              <span className="shrink-0 tabular-nums">{formatNPR(line.total)}</span>
            )}
          </li>
        ))}
      </ul>
      {feesOf(props).map((fee) => (
        <p
          key={fee.key}
          className="flex items-baseline justify-between gap-4 border-t py-3 text-sm"
        >
          <span className="min-w-0 break-words">{fee.label}</span>
          <span className="tabular-nums">{formatNPR(fee.fee)}</span>
        </p>
      ))}
      <p className="flex items-baseline justify-between gap-4 border-t pt-3 text-sm font-semibold">
        <span>
          {quote ? t('checkout.complete.grand_total_cod') : t('checkout.page.items_subtotal')}
        </span>
        <span className="tabular-nums">{amountOf(props)}</span>
      </p>
      {addressPending ? (
        <p className="text-muted-foreground mt-2 text-sm">
          {t('checkout.page.summary.delivery_later')}
        </p>
      ) : null}
    </>
  )
}

export function MobileOrderSummary({ className, ...props }: SummaryProps & { className?: string }) {
  return (
    <details className={cn('group border-y', className)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 py-2 text-sm font-medium focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          {t('checkout.page.summary.title', { count: props.cart.item_count })}
          <ChevronDownIcon
            aria-hidden="true"
            className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none"
          />
        </span>
        <span className="tabular-nums">{amountOf(props)}</span>
      </summary>
      <div className="pb-4">
        <SummaryBody {...props} />
      </div>
    </details>
  )
}

export function DesktopOrderSummary({
  className,
  ...props
}: SummaryProps & { className?: string }) {
  return (
    <aside
      aria-labelledby="checkout-summary-heading"
      className={cn(
        'h-fit rounded-lg border p-4 lg:sticky lg:top-[calc(var(--header-h)+1rem)]',
        className
      )}
    >
      <h2 id="checkout-summary-heading" className="font-display text-2xl font-semibold">
        {t('checkout.page.summary.heading')}
      </h2>
      <div className="mt-2">
        <SummaryBody {...props} />
      </div>
    </aside>
  )
}
