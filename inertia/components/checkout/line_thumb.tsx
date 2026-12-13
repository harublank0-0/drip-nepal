import { cartLines, type Cart, type CartLine } from '@shared/ui/cart_notices'
import { MediaPlate } from '~/components/catalog/media_plate'

/*
 * The small photo beside an item on the checkout page (docs/08 §6.2 "Checkout"),
 * on the 4:5 plate of every product photo. It is decoration, because the title
 * is beside it; a line without a photo is a plain plate. A quote line carries no
 * photo, so it is the one of the cart line with the same id.
 */
export const photosByLine = (cart: Cart) =>
  new Map(cartLines(cart).map((line) => [line.id, line.image]))

export function LineThumb({ image }: { image: CartLine['image'] | undefined }) {
  return (
    <MediaPlate
      image={{ alt: '', src: image?.src ?? '', srcset: image?.srcset ?? '' }}
      sizes="56px"
      className="w-14 shrink-0"
    />
  )
}
