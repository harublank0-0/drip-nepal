import { Link } from '@adonisjs/inertia/react'
import { ArrowUpRightIcon } from 'lucide-react'
import { homeCardPlacement } from '@shared/ui/home_grid'
import { ProductCard, type ListingCard } from '~/components/catalog/product_card'

/*
 * The two grids a home page has (docs/08 §3.1 "Home" and "Store home"), the marketplace's and a
 * store's: the newest products on the 4:5 plate, and the categories as tiles.
 */

// The cards' displayed width in the home grid, which has no sidebar (08 §10.4):
// the grid classes below, the page gutters of the layout (16, 24, 32 px) and
// `max-w-7xl` (1280 px from 1344 px up).
const HOME_CARD_SIZES =
  '(min-width: 1344px) 302px, (min-width: 1024px) calc((100vw - 136px) / 4), (min-width: 768px) calc((100vw - 96px) / 3), (min-width: 640px) calc((100vw - 64px) / 3), calc((100vw - 44px) / 2)'

// A section's heading in the display face.
export const SECTION_HEADING =
  'font-display text-2xl leading-tight font-semibold tracking-tight md:text-4xl'

export function ArrivalsGrid({
  cards,
  onStorePage = false,
  linked = true,
}: {
  cards: ListingCard[]
  onStorePage?: boolean
  linked?: boolean
}) {
  // In a store a card names no shop, so one brand among them keeps every card's line.
  const brandLine = onStorePage && cards.some((card) => card.brand !== null)
  return (
    <ul className="grid grid-cols-2 gap-x-3 gap-y-8 sm:grid-cols-3 sm:gap-x-4 md:gap-x-6 md:gap-y-10 lg:grid-cols-4">
      {cards.map((card, index) => (
        <li
          key={card.public_id}
          className={homeCardPlacement(index).hiddenInThreeColumns ? 'sm:max-lg:hidden' : undefined}
        >
          <ProductCard
            card={card}
            sizes={HOME_CARD_SIZES}
            onStorePage={onStorePage}
            brandLine={brandLine}
            linked={linked}
          />
        </li>
      ))}
    </ul>
  )
}

export function CategoryTiles({ tiles }: { tiles: { key: string; name: string; href: string }[] }) {
  return (
    <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4">
      {tiles.map((tile) => (
        <li key={tile.key}>
          <Link
            href={tile.href}
            className="group bg-muted hover:bg-foreground hover:text-background focus-visible:outline-ring font-display flex h-full min-h-28 flex-col justify-between gap-6 rounded-xl p-4 text-lg leading-tight font-semibold tracking-tight transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 md:min-h-40 md:p-6 md:text-2xl"
          >
            <ArrowUpRightIcon
              aria-hidden="true"
              strokeWidth={1.5}
              className="size-5 self-end transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 md:size-6"
            />
            {tile.name}
          </Link>
        </li>
      ))}
    </ul>
  )
}
