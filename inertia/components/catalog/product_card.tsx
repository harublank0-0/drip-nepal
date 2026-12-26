import type { ReactNode } from 'react'
import { Link } from '@adonisjs/inertia/react'
import type { ProductTag } from '@shared/ui/product_tag'
import { MediaPlate } from '~/components/catalog/media_plate'
import { PriceTag } from '~/components/catalog/price_tag'
import { useStorefront } from '~/hooks/use_storefront'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'

export type ListingCard = {
  public_id: string
  href: string
  title: string
  shop: { slug: string; name: string }
  brand: { slug: string; name: string } | null
  price_min: { amount_minor: number; currency: string }
  price_max: { amount_minor: number; currency: string }
  compare_at: { amount_minor: number; currency: string } | null
  in_stock: boolean
  image: { alt: string; src: string; srcset: string }
  // Decided on the server (`listingPageCardJson`).
  tag: ProductTag | null
}

/*
 * A product on a listing (docs/08 §4.3 `ProductCard`): the whole card is one
 * link to the product page; the photo sits on the 4:5 `MediaPlate` so the
 * grid does not move while it loads (§10.4), with the brand (or the shop, except on the
 * shop's own page), the title and the price below it. Over it only the tag of a reduced
 * (mustard) or newly listed product (`productTag`, sent by the server); nothing appears only on
 * hover, where the photo grows a little inside its plate. A
 * sale price is crimson (`PriceTag`). A sold out product says so
 * in text, under the price, and its photo is dimmed and grey (`opacity-60
 * grayscale`), so colour is never the only signal. `priority` marks the
 * page's one LCP image.
 */
// The image's displayed width in the listing grid (08 §10.4): two columns with a 16 px gap
// inside the layout's 16 px gutters, three from `sm` (24 px gutters from `md`), then beside the
// 15rem filter sidebar and its 32 px gap inside 32 px gutters from `lg`, four columns from `xl`,
// and at most `max-w-7xl` wide.
export const LISTING_CARD_SIZES =
  '(min-width: 1344px) 240px, (min-width: 1280px) calc((100vw - 384px) / 4), (min-width: 1024px) calc((100vw - 368px) / 3), (min-width: 768px) calc((100vw - 80px) / 3), (min-width: 640px) calc((100vw - 64px) / 3), calc((100vw - 48px) / 2)'

// The tag in the photo's corner: mustard for a reduction, the page's own colour for a new product.
// The reduction is read out as words.
function Tag({ tag }: { tag: ProductTag }) {
  let text: ReactNode = t('storefront.card.new')
  if (tag.kind === 'sale') {
    text =
      tag.percent === null ? (
        t('storefront.card.sale')
      ) : (
        <>
          <span aria-hidden="true">{t('storefront.card.percent', { percent: tag.percent })}</span>
          <span className="sr-only">
            {t('storefront.card.percent_off', { percent: tag.percent })}
          </span>
        </>
      )
  }
  return (
    <span
      className={cn(
        'absolute top-2.5 left-2.5 rounded-full px-2.5 py-1 text-xs leading-none font-semibold',
        tag.kind === 'sale'
          ? 'bg-highlight text-highlight-foreground'
          : 'bg-background text-foreground'
      )}
    >
      {text}
    </span>
  )
}

export function ProductCard({
  card,
  eager = false,
  priority = false,
  sizes = LISTING_CARD_SIZES,
  onStorePage = false,
  brandLine = false,
  linked = true,
}: {
  card: ListingCard
  eager?: boolean
  // The card that is its page's LCP element (none today: the home page's is the hero photo).
  priority?: boolean
  // A grid without the sidebar (the home page) passes its own widths.
  sizes?: string
  // On the store's own page, which has a heading over its products and names the store once.
  onStorePage?: boolean
  // There, whether a card beside this one names a brand: the line stays, empty, so the titles align.
  brandLine?: boolean
  // Not in the preview of a store: a draft's products have no page to open yet.
  linked?: boolean
}) {
  const { paths } = useStorefront()
  const maker = card.brand?.name ?? (onStorePage ? null : card.shop.name)
  const Title = onStorePage ? 'h3' : 'h2'
  const content = (
    <>
      <div className="relative">
        <MediaPlate
          image={card.image}
          sizes={sizes}
          loading={eager ? 'eager' : 'lazy'}
          priority={priority}
          emptyLabel={t('storefront.product.no_image')}
          imageClassName={cn(
            'transition-transform duration-500 ease-out group-hover:scale-[1.03]',
            card.in_stock ? null : 'opacity-60 grayscale'
          )}
        />
        {card.tag && <Tag tag={card.tag} />}
      </div>
      <div className="space-y-1 pt-3.5">
        {maker === null && !brandLine ? null : (
          <p
            aria-hidden={maker === null || undefined}
            className="text-muted-foreground min-h-4 truncate text-xs"
          >
            {maker}
          </p>
        )}
        <Title className="line-clamp-2 text-sm font-medium underline-offset-4 group-hover:underline">
          {card.title}
        </Title>
        <PriceTag
          min={card.price_min}
          max={card.price_max}
          compareAt={card.compare_at}
          className="text-sm"
        />
        {card.in_stock ? null : (
          <p className="text-muted-foreground text-xs">{t('storefront.price.sold_out')}</p>
        )}
      </div>
    </>
  )
  if (!linked) return <div>{content}</div>
  return (
    <Link
      href={paths.product(card.href)}
      className="group focus-visible:ring-ring ring-offset-background block rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
    >
      {content}
    </Link>
  )
}
