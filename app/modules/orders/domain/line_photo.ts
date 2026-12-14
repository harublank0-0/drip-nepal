import { imageSources } from '#shared/ui/image_sources'

/*
 * The small photo of a line on the customer's order pages (docs/08 §2.2, §6.2;
 * T-UI-069). The one kept with the order (`order_items.image_url_snapshot`,
 * 04a §11.3), with every width of that same photo while the product still has
 * it. An order without one, such as where the public store is not `https`,
 * shows the variant's photo now: the first of `photos`. Else there is none.
 */
export type LinePhoto = { src: string; srcset: string } | null

export function linePhoto(
  kept: string | null,
  photos: Record<string, string>[],
  mediaBase: string
): LinePhoto {
  const now = photos.map((keys) => imageSources(keys, mediaBase)).filter((one) => one.src !== '')
  if (kept === null) return now[0] ?? null
  return now.find((one) => one.src === kept) ?? { src: kept, srcset: '' }
}
