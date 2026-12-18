import { useEffect, useRef, useState, type RefObject } from 'react'
import { stickyBar } from '@shared/ui/buy_bar'
import { useBottomBarHeight } from '~/hooks/use_bottom_bar_height'
import { LOOK_DISABLED } from '~/lib/forms'
import { t } from '~/lib/cart_text'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { PriceTag } from '~/components/catalog/price_tag'
import { ChatLauncher, type ChatEntry } from '~/components/chat/chat_launcher'
import {
  AddedLine,
  Failure,
  selectPrompt,
  type AddToCartControl,
} from '~/components/catalog/add_to_cart'

/*
 * The phone's bottom bar on the product page (docs/08 §6.2, §5.9 z-30; 08
 * §6.1 items 4 and 5; T-UI-054): the price and the add button, shown while
 * the page's own button is out of view and hidden while it is in view, so
 * there are never two visible buttons. Below `md` only. It shares the page
 * control's state (`useAddToCart`), so a press is the same press: before every
 * axis is chosen it says "Select a size" and leads to the first axis without
 * a value, and the answer ("Added to cart", "View cart", a refusal) shows in
 * the bar too, because the page's own line is out of view. It is not in the
 * server HTML and is out of the page (not just hidden) while it does not show.
 * While it shows it sets `--bottom-bar-h` on the root, which `scroll-padding-
 * bottom` uses so a focused field is not hidden behind it (SC 2.4.11), and
 * the layout leaves a spacer of its height after the footer (`h-bottom-bar`),
 * so the footer's links are never under the bar. The safe area of a
 * notched phone is added by `bottom-bar-safe` (`viewport-fit=cover`). Nothing
 * animates.
 *
 * Chat (chat part C2; 08 §3.1 "Chat"): when the page passes an entry, a chat icon
 * comes first on the row, before the price and the button, so the three stay on one
 * row at 320 px with 44 px targets (checked in a browser, T-UI-072). The notice has
 * no such row, so it has no icon. While the bar is out of the page its launcher is
 * too; the page's own Chat button in the shop links is still there.
 */
type Money = { amount_minor: number; currency: string }

// Whether the element is in view: null until the browser has said (and again when `ref` changes
// to another element), so the first render shows nothing.
function useInView(ref: RefObject<Element | null>) {
  const [seen, setSeen] = useState<{ ref: RefObject<Element | null>; inView: boolean } | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) =>
      setSeen({ ref, inView: entry.isIntersecting })
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return seen && seen.ref === ref ? seen.inView : null
}

export function StickyBuyBar({
  buy,
  buttonRef,
  soldOutRef,
  chat,
  price,
}: {
  buy: AddToCartControl
  // The page's own add button, which decides whether the bar shows, and, when the choice is sold
  // out, the "Sold out" line that stands in its place.
  buttonRef: RefObject<HTMLButtonElement | null>
  soldOutRef: RefObject<HTMLDivElement | null>
  // What the icon asks about; null where `chatEntryVisible` says no (chat off).
  chat: ChatEntry | null
  price: { min: Money; max: Money; compareAt: Money | null }
}) {
  const inView = useInView(buy.state.kind === 'sold_out' ? soldOutRef : buttonRef)
  const bar = stickyBar(buy.state, inView, buy.failure !== null)
  const barRef = useRef<HTMLDivElement>(null)
  const noticeRef = useRef<HTMLDivElement>(null)
  const shown = bar.kind !== 'hidden'

  useBottomBarHeight(barRef, shown)

  // The button that was pressed is gone when the bar turns into the notice, and focus fell to the
  // page: focus follows the answer. It is never taken from an element the customer has reached.
  const isNotice = bar.kind === 'notice'
  useEffect(() => {
    const active = document.activeElement
    if (isNotice && (!active || active === document.body)) noticeRef.current?.focus()
  }, [isNotice])

  if (bar.kind === 'hidden') return null

  const rateLimitId = `${buy.quantityId}-bar-rate-limit`
  const answer =
    buy.result?.kind === 'added' ? (
      <AddedLine capped={buy.result.capped} />
    ) : buy.failure ? (
      <Failure text={buy.failure} />
    ) : null
  return (
    <>
      <div
        ref={barRef}
        data-sticky-buy-bar
        className="bottom-bar-safe bg-background fixed inset-x-0 bottom-0 z-30 border-t shadow-xs md:hidden"
      >
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-3">
          {bar.kind === 'notice' ? (
            <div ref={noticeRef} tabIndex={-1} className="flex flex-col gap-1 outline-none">
              <p className="text-sm font-medium">{t('storefront.product.sold_out')}</p>
              {answer}
            </div>
          ) : (
            answer
          )}
          <RateLimitNotice id={rateLimitId} seconds={buy.retryIn} />
          {bar.kind === 'notice' ? null : (
            <div className={cn('flex items-center', chat ? 'gap-2' : 'gap-3')}>
              {chat ? <ChatLauncher entry={chat} variant="icon" className="shrink-0" /> : null}
              <div className="min-w-0 flex-1 text-base">
                <PriceTag min={price.min} max={price.max} compareAt={price.compareAt} />
              </div>
              <Button
                type="button"
                size="lg"
                aria-disabled={buy.pending || buy.retryIn > 0 || undefined}
                aria-describedby={buy.retryIn > 0 ? rateLimitId : undefined}
                className={cn(LOOK_DISABLED, 'h-12 shrink-0 text-base', chat ? 'px-4' : 'px-6')}
                onClick={() => void buy.press()}
              >
                {bar.kind === 'select'
                  ? selectPrompt(bar.axis)
                  : buy.pending
                    ? t('cart.add.adding')
                    : t('cart.add.button')}
              </Button>
            </div>
          )}
        </div>
      </div>
    </>
  )
}
