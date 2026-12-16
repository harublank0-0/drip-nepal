import { productPath } from '#modules/catalog/domain/identifiers'
import { imageSources } from '#shared/ui/image_sources'
import { money } from '#transformers/catalog/storefront_transformer'

/*
 * An item card as the chat answers show it (docs/06 §13.8 "Item cards", openapi
 * `ChatItemCard`; 04a §14.5; chat part C2). A card stores only its reference, so
 * the answer is made with live values each time it is shown. The reads that
 * hand the values in are the module's (`ItemCardSource`); this file only shapes
 * them, with no query of its own (09 §3.11).
 *
 * - A product card: the title from `products`, and, from the product's
 *   `product_listings` row when it has one, `url` (the product page), `image`
 *   (`src`, the widest derivative of at most 640 px from the public bucket, and
 *   `alt`) and `price` (the lowest variant price, as Money, 06 §3.3), with
 *   `availability` `live` (listed and in stock) or `sold_out` (listed, none in
 *   stock). A product with no listing row is `unavailable`: the title only, with
 *   `url`, `image` and `price` null. Where no public bucket is set up (tests,
 *   `MEDIA_PUBLIC_URL` empty) a listed product's `src` is empty, as the
 *   storefront's own cards give it.
 * - An order card: the shop order's number and the reader's own page for it,
 *   `/account/orders/{orderNumber}` for the customer, `/seller/{shopSlug}/orders/{shopOrderNumber}`
 *   for the shop.
 */

export type ProductCardSource = {
  type: 'product'
  title: string
  // The product's `product_listings` row, or null when the product is not listed now.
  listing: {
    slug: string
    publicId: string
    minPriceMinor: number
    currency: string
    inStock: boolean
    imageKeys: Record<string, string>
    imageAlt: string
  } | null
}

export type OrderCardSource = {
  type: 'order'
  // The parent order's number, `DN-XXXXXXX`; the customer's page is the order's, not the package's.
  orderNumber: string
  shopOrderNumber: string
}

export type ItemCardSource = ProductCardSource | OrderCardSource

// Who reads the card: the customer, or the shop (whose slug is in the page's address).
export type CardReader = { side: 'customer' } | { side: 'shop'; shopSlug: string }

export type ChatItemCardJson =
  | {
      type: 'product'
      title: string
      url: string | null
      image: { src: string; alt: string } | null
      price: ReturnType<typeof money> | null
      availability: 'live' | 'sold_out' | 'unavailable'
    }
  | { type: 'order'; shop_order_number: string; url: string }

export function itemCardJson(
  card: ItemCardSource,
  reader: CardReader,
  mediaBase: string
): ChatItemCardJson {
  if (card.type === 'order') {
    return {
      type: 'order',
      shop_order_number: card.shopOrderNumber,
      url:
        reader.side === 'customer'
          ? `/account/orders/${card.orderNumber}`
          : `/seller/${reader.shopSlug}/orders/${card.shopOrderNumber}`,
    }
  }
  const { listing } = card
  if (!listing) {
    return {
      type: 'product',
      title: card.title,
      url: null,
      image: null,
      price: null,
      availability: 'unavailable',
    }
  }
  return {
    type: 'product',
    title: card.title,
    url: productPath(listing.slug, listing.publicId),
    image: { src: imageSources(listing.imageKeys, mediaBase).src, alt: listing.imageAlt },
    price: money(listing.minPriceMinor, listing.currency),
    availability: listing.inStock ? 'live' : 'sold_out',
  }
}
