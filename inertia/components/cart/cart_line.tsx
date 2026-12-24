import { useStorefront } from '~/hooks/use_storefront'
import { useId } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { InfoIcon, TriangleAlertIcon } from 'lucide-react'
import { formatNPR } from '@shared/format/money'
import { quantityOptions } from '@shared/ui/cart_writes'
import {
  itemLabel,
  lineActions,
  lineAnchor,
  noticeText,
  quantityLocked,
  type CartLine as Line,
  type CartNotice,
  type NoticeText,
} from '@shared/ui/cart_notices'
import { t } from '~/lib/cart_text'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import { PriceTag } from '~/components/catalog/price_tag'

/*
 * One line of the cart page (docs/08 §4.3 `CartShopGroup`, §11.3; 02 AC-J03-01,
 * AC-J03-03, AC-J03-05; R1-S part 4c): the image, the title linking to the
 * product, the option labels, the unit price with its compare-at price struck
 * through, the line's notices beside the price with an icon and text (SC
 * 1.4.1), the quantity control, the actions the notices offer and Remove.
 * Everything shown is the server's: a notice, the unit price and the line total
 * are fields of the line, never worked out here (08 §11.3 "Source of truth").
 *
 * - The quantity is a native `<select>` of 1 to min(10, what is available),
 *   always including the line's own quantity (`quantityOptions`), so it never
 *   shows a value it does not hold; its name carries the product ("Quantity of
 *   Black Hoodie, M"). A sold-out or unavailable line shows its quantity as
 *   text: there is nothing to change.
 * - The notice actions are `lineActions`: "Accept new price" and "Change
 *   quantity to 2" are buttons whose names carry the product; Remove is always
 *   there. A press during a `RATE_LIMITED` wait does nothing, and the buttons
 *   say so with `aria-disabled` (`blocked`).
 * - A sold-out or unavailable line has no line total: the cart's subtotals leave
 *   it out (08 §11.3), and a total next to "Sold out" would say the opposite.
 * - The element is the target of the summary's link (`lineAnchor`), focusable
 *   so following the link lands on it.
 */
const BLOCKED = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50'
// 44 px on phones; the size's own height from `lg` (08 §6.4).
const TAP = 'min-h-11 lg:min-h-0'

const optionsText = (line: Line) =>
  line.options.map((option) => `${option.name}: ${option.label}`).join(', ')

// A flagged line's notice as a sentence (08 §11.3 table); the checkout dialog lists the same texts.
export function noticeSentence(text: NoticeText) {
  switch (text.id) {
    case 'price_changed':
      return text.from
        ? t('cart.notice.price_changed', {
            from: formatNPR(text.from.amount_minor),
            to: formatNPR(text.to.amount_minor),
          })
        : t('cart.notice.price_changed_now', { to: formatNPR(text.to.amount_minor) })
    case 'insufficient_stock':
      return t('cart.notice.insufficient_stock', { count: text.count })
    case 'out_of_stock':
      return t('cart.notice.out_of_stock')
    case 'unavailable':
      return t('cart.notice.unavailable')
  }
}

export function CartLineItem({
  line,
  priority = false,
  notices,
  quantity,
  blocked,
  onQuantity,
  onAccept,
  onRemove,
}: {
  line: Line
  // Its photo is the page's LCP element (`priorityPhotoLine`): eager and high priority.
  priority?: boolean
  // The line's blocking notices (`blockingNotices`).
  notices: CartNotice[]
  // The quantity shown: the customer's pick while its write is under way, else the line's.
  quantity: number
  // A `RATE_LIMITED` wait is running.
  blocked: boolean
  onQuantity: (line: Line, quantity: number) => void
  onAccept: (line: Line) => void
  onRemove: (line: Line) => void
}) {
  const { paths } = useStorefront()
  const quantityId = useId()
  const item = itemLabel(line)
  const locked = quantityLocked(notices)
  const actions = lineActions(notices)
  const options = quantityOptions(line.available_capped, line.quantity)
  const flagged = notices.length > 0
  return (
    <li
      id={lineAnchor(line.id)}
      data-variant-id={line.variant_id}
      tabIndex={-1}
      className="flex gap-3 py-4 outline-none focus-visible:ring-ring/50 focus-visible:ring-3 sm:gap-4"
    >
      <div className="bg-muted size-20 shrink-0 overflow-hidden rounded-md sm:size-24">
        {line.image?.src ? (
          <img
            src={line.image.src}
            srcSet={line.image.srcset}
            sizes="96px"
            alt={line.image.alt}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : undefined}
            decoding="async"
            className={cn('h-full w-full object-cover', locked && 'opacity-60')}
          />
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <h3 className="text-sm font-medium">
              <Link href={paths.product(line.product.href)} className="hover:underline">
                {line.product.title}
              </Link>
            </h3>
            {line.options.length > 0 ? (
              <p className="text-muted-foreground text-sm">{optionsText(line)}</p>
            ) : null}
          </div>
          <div className="text-sm">
            <PriceTag min={line.unit_price} compareAt={line.compare_at} />
          </div>
        </div>
        {flagged ? (
          <ul className="flex flex-col gap-1">
            {notices.map((notice) => {
              const text = noticeText(notice, line)
              if (!text) return null
              const Icon = text.id === 'price_changed' ? InfoIcon : TriangleAlertIcon
              return (
                <li key={notice.kind} className="flex items-start gap-1.5 text-sm font-medium">
                  <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span>{noticeSentence(text)}</span>
                </li>
              )
            })}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {locked ? (
            <p className="text-muted-foreground text-sm">
              {t('cart.quantity_text', { count: line.quantity })}
            </p>
          ) : (
            <div className="flex items-center gap-2">
              <label htmlFor={quantityId} className="text-muted-foreground text-sm">
                {t('cart.quantity')}
              </label>
              <select
                id={quantityId}
                value={quantity}
                aria-label={t('cart.quantity_label', { item })}
                aria-disabled={blocked || undefined}
                onChange={(event) => onQuantity(line, Number(event.target.value))}
                className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-11 min-w-16 rounded-md border px-2 text-base outline-none lg:h-9 lg:text-sm focus-visible:ring-3 aria-disabled:opacity-50 dark:bg-input/30"
              >
                {options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </div>
          )}
          {actions.map((action) => {
            if (action.kind === 'accept_price') {
              return (
                <Button
                  key="accept_price"
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-disabled={blocked || undefined}
                  aria-label={t('cart.action.accept_price_label', { item })}
                  className={cn(BLOCKED, TAP)}
                  onClick={() => onAccept(line)}
                >
                  {t('cart.action.accept_price')}
                </Button>
              )
            }
            if (action.kind === 'change_quantity') {
              return (
                <Button
                  key="change_quantity"
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-disabled={blocked || undefined}
                  aria-label={t('cart.action.change_quantity_label', {
                    item,
                    count: action.quantity,
                  })}
                  className={cn(BLOCKED, TAP)}
                  onClick={() => onQuantity(line, action.quantity)}
                >
                  {t('cart.action.change_quantity', { count: action.quantity })}
                </Button>
              )
            }
            return null
          })}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-disabled={blocked || undefined}
            aria-label={t('cart.remove_label', { item })}
            className={cn(BLOCKED, TAP)}
            onClick={() => onRemove(line)}
          >
            {t('cart.remove')}
          </Button>
          {locked ? null : (
            <p className="ms-auto text-sm font-semibold tabular-nums">
              <span className="sr-only">{t('cart.line_total')} </span>
              {formatNPR(line.line_total.amount_minor)}
            </p>
          )}
        </div>
      </div>
    </li>
  )
}
