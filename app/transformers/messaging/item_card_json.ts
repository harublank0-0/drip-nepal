import { productPath } from '#modules/catalog/domain/identifiers'
import type { ItemCardSource, OrderCardSource, ProductCardSource } from '#modules/messaging/queries'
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
 * - An order card: the shop order's number and the reader's own page for it, or null when the
 *   reader has none (chat part C3; openapi `ChatItemCard`): `/account/orders/{orderNumber}` for a
 *   signed-in customer, and only for an order of their own account; `/track/{orderNumber}` for a
 *   guest, only for a guest order whose number this browser's session still lists
 *   (`CardReader.trackable`, from the controller: the numbers it placed and looked up);
 *   `/seller/{shopSlug}/orders/{shopOrderNumber}` for the shop. A guest's card for an order the
 *   session no longer lists, or one that has since moved into an account, links nothing.
 */

// What the card is made from: the reads of the module (`ItemCardSource`), whose types these re-export.
export type { ItemCardSource, OrderCardSource, ProductCardSource }

/*
 * Who reads the card: a signed-in customer (`userId`), a guest browser (`trackable`: the order
 * numbers its session lists, which the controller reads from it), or the shop (whose slug is in the
 * page's address).
 */
export type CardReader =
  | { side: 'customer'; userId: string }
  | { side: 'guest'; trackable: ReadonlySet<string> }
  | { side: 'shop'; shopSlug: string }

export type ChatItemCardJson =
  | {
      type: 'product'
      title: string
      url: string | null
      image: { src: string; alt: string } | null
      price: ReturnType<typeof money> | null
      availability: 'live' | 'sold_out' | 'unavailable'
    }
  | { type: 'order'; shop_order_number: string; url: string | null }

// The reader's own page for an order card, or null when they have none.
function orderUrl(card: OrderCardSource, reader: CardReader): string | null {
  switch (reader.side) {
    case 'customer':
      return card.customerUserId === reader.userId ? `/account/orders/${card.orderNumber}` : null
    case 'guest':
      return card.customerUserId === null && reader.trackable.has(card.orderNumber)
        ? `/track/${card.orderNumber}`
        : null
    case 'shop':
      return `/seller/${reader.shopSlug}/orders/${card.shopOrderNumber}`
  }
}

export function itemCardJson(
  card: ItemCardSource,
  reader: CardReader,
  mediaBase: string
): ChatItemCardJson {
  if (card.type === 'order') {
    return {
      type: 'order',
      shop_order_number: card.shopOrderNumber,
      url: orderUrl(card, reader),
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
