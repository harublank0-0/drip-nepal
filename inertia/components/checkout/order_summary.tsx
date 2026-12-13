import { ChevronDownIcon } from 'lucide-react'
import { formatNPR } from '@shared/format/money'
import type { Cart } from '@shared/ui/cart_notices'
import type { Quote } from '@shared/ui/checkout_review'
import { t } from '~/lib/checkout_text'
import { cn } from '~/lib/utils'

/*
 * The order summary beside the checkout steps (docs/08 §6.2 "Checkout";
 * redesign 2, the forms 3): the items and, once the server has priced them, the
 * total to pay. Below `lg` it is a closed `<details>` above the step, with the
 * total in its summary line; from `lg` it is a box in the right column, under
 * the header as the page scrolls. It has no control to focus. Every amount is
 * the server's: the quote's once there is one, the cart's before that, and
 * nothing is added up here (T-SEC-003).
 */
type SummaryLine = { key: string; title: string; detail: string; quantity: number; total: number }

type SummaryProps = {
  cart: Cart
  quote: Quote | null
}

function linesOf({ cart, quote }: SummaryProps): SummaryLine[] {
  if (quote) {
    return quote.shops.flatMap((group) =>
      group.lines.map((line) => ({
        key: line.cart_item_id,
        title: line.title,
        detail: line.variant_label,
        quantity: line.quantity,
        total: line.line_total.amount_minor,
      }))
    )
  }
  return cart.shops.flatMap((group) =>
    group.items.map((line) => ({
      key: line.id,
      title: line.product.title,
      detail: line.options.map((option) => option.label).join(', '),
      quantity: line.quantity,
      total: line.line_total.amount_minor,
    }))
  )
}

// The amount the summary leads with: what is to pay once quoted, else the items.
function amountOf({ cart, quote }: SummaryProps) {
  return formatNPR((quote ? quote.grand_total : cart.items_subtotal).amount_minor)
}

function SummaryBody({ cart, quote }: SummaryProps) {
  return (
    <>
      <ul className="divide-y">
        {linesOf({ cart, quote }).map((line) => (
          <li key={line.key} className="flex items-start justify-between gap-4 py-3 text-sm">
            <span className="min-w-0 break-words">
              <span className="block font-medium">{line.title}</span>
              {line.detail === '' ? null : (
                <span className="text-muted-foreground block">{line.detail}</span>
              )}
              <span className="text-muted-foreground block">
                {t('checkout.complete.quantity', { count: line.quantity })}
              </span>
            </span>
            <span className="tabular-nums">{formatNPR(line.total)}</span>
          </li>
        ))}
      </ul>
      <p className="flex items-baseline justify-between gap-4 border-t pt-3 text-sm font-semibold">
        <span>
          {quote ? t('checkout.complete.grand_total_cod') : t('checkout.page.items_subtotal')}
        </span>
        <span className="tabular-nums">{amountOf({ cart, quote })}</span>
      </p>
      {quote ? null : (
        <p className="text-muted-foreground mt-2 text-sm">
          {t('checkout.page.summary.delivery_later')}
        </p>
      )}
    </>
  )
}

export function MobileOrderSummary({ className, ...props }: SummaryProps & { className?: string }) {
  return (
    <details className={cn('group border-y', className)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 py-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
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
