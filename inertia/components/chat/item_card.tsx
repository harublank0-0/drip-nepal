import type { MouseEvent } from 'react'
import { plainClick, type ChatItem } from '@shared/ui/chat_thread'
import { t } from '~/lib/chat_text'
import { cn } from '~/lib/utils'
import { MediaPlate } from '~/components/catalog/media_plate'
import { PriceTag } from '~/components/catalog/price_tag'

/*
 * What a question is about, a product or a shop order (docs/08 §4.3 `ItemCard`; docs/06 §13.8
 * "Item cards"; chat part C2). Its values come from the server each time it is shown, never from
 * the page that opened the chat; before the first message the window shows its own entry (the
 * title and a photo, no price) under "Asking about", which is why every member after the title
 * is optional.
 *
 * - A product card: the photo on its plate, the title, the price and "Live" or "Sold out" in
 *   words, linking the product page. A product no longer listed shows its title and "No longer
 *   listed", with no link, photo or price.
 * - An order card: "Order {number}", linking the reader's own order page (the customer's account
 *   order, the seller's order).
 * - `thumb` is the row of a list: the small photo, or the order number (read as "Order {number}"),
 *   or a title as text, and no link, since the row is the link and takes its name from this text.
 *   The thread's card sits across the middle.
 *
 * `onFollow` takes a plain click on the link in place of the browser (the chat window closes
 * first and then visits, docs/09 §13.12 rule 10); without it the link is a plain link, and a
 * click with a modifier key is always the browser's own. Nothing here knows which side reads it.
 */
export function ItemCard({
  item,
  variant = 'card',
  onFollow,
}: {
  item: ChatItem
  variant?: 'card' | 'thumb'
  onFollow?: (href: string) => void
}) {
  const photo = item.type === 'product' ? (item.image ?? null) : null
  const unlisted = item.type === 'product' && item.availability === 'unavailable'
  const title =
    item.type === 'product' ? item.title : t('chat.item.order', { number: item.shop_order_number })

  if (variant === 'thumb') {
    return photo && !unlisted ? (
      <MediaPlate
        image={{ src: photo.src, alt: '', srcset: '' }}
        sizes="40px"
        className="w-10 shrink-0 rounded-md"
      />
    ) : (
      <span
        className={cn(
          'bg-muted text-muted-foreground flex h-12 w-10 shrink-0 items-center justify-center',
          'rounded-md p-0.5 text-center text-[0.625rem] leading-tight break-all'
        )}
      >
        {item.type === 'order' ? (
          <>
            <span className="sr-only">{title}</span>
            <span aria-hidden="true">{item.shop_order_number}</span>
          </>
        ) : (
          title
        )}
      </span>
    )
  }

  const href = unlisted ? null : (item.url ?? null)
  const body = (
    <>
      {photo && !unlisted ? (
        <MediaPlate
          image={{ src: photo.src, alt: '', srcset: '' }}
          sizes="48px"
          className="w-12 shrink-0"
        />
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="text-muted-foreground block text-xs font-medium tracking-wide uppercase">
          {t('chat.thread.asking_about')}
        </span>
        <span className="block truncate text-sm font-semibold">{title}</span>
        <ItemStatus item={item} />
      </span>
    </>
  )
  const frame = 'bg-background flex w-full max-w-72 items-center gap-3 rounded-lg border p-2'

  if (href === null) return <div className={cn(frame, 'self-center')}>{body}</div>
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    if (onFollow === undefined || !plainClick(event)) return
    event.preventDefault()
    onFollow(href)
  }
  return (
    <a
      href={href}
      onClick={follow}
      className={cn(
        frame,
        'hover:bg-muted focus-visible:outline-ring self-center focus-visible:outline-2',
        'focus-visible:outline-offset-2'
      )}
    >
      {body}
    </a>
  )
}

// The price and whether a product is live, as words: a colour is never the only signal.
function ItemStatus({ item }: { item: ChatItem }) {
  if (item.type !== 'product') return null
  if (item.availability === 'unavailable') {
    return <span className="text-muted-foreground block text-sm">{t('chat.item.unlisted')}</span>
  }
  if (!item.price && !item.availability) return null
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
      {item.price ? <PriceTag min={item.price} className="text-sm" /> : null}
      {item.availability ? (
        <span className="text-muted-foreground">
          {item.availability === 'live' ? t('chat.item.live') : t('chat.item.sold_out')}
        </span>
      ) : null}
    </span>
  )
}
