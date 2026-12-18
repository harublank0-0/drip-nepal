import { AVAILABLE_CAP } from '#modules/catalog/queries'
import type { CartNotice, CartView, CartViewLine } from '#modules/cart/queries'
import { imageSources, money, productHref } from '#transformers/catalog/storefront_transformer'

/*
 * The cart as `getCart` and every cart write answer it (docs/06 §13.4;
 * openapi `Cart`; R1-S part 4a): lines grouped by shop with the shop's
 * name, each line with its variant's current price and what it is worth,
 * and the revalidation notices (06 "Cart notices"). Every member is listed,
 * so no other column follows into a response, `guest_token_hash` least of
 * all. Prices are integer paisa (ADR-0007). `available_capped` is the
 * available quantity capped at `AVAILABLE_CAP`, as the product page shows it
 * (08 §11.2), so exact stock above that is not published. A notice member
 * that does not apply to its kind is null (06 §3.3).
 */
function lineJson(line: CartViewLine) {
  return {
    id: line.id,
    variant_id: line.variantId,
    product: {
      public_id: line.product.publicId,
      title: line.product.title,
      href: productHref(line.product.slug, line.product.publicId),
    },
    options: line.options.map((option) => ({ name: option.name, label: option.label })),
    image: line.image ? { alt: line.image.alt, srcset_keys: line.image.keys } : null,
    quantity: line.quantity,
    unit_price: money(line.unitPriceMinor, 'NPR'),
    compare_at: line.compareAtMinor === null ? null : money(line.compareAtMinor, 'NPR'),
    line_total: money(line.lineTotalMinor, 'NPR'),
    available_capped: Math.min(line.available, AVAILABLE_CAP),
  }
}

function noticeJson(notice: CartNotice) {
  return {
    kind: notice.kind,
    cart_item_id: notice.cartItemId,
    previous_unit_price:
      notice.previousUnitPriceMinor === null ? null : money(notice.previousUnitPriceMinor, 'NPR'),
    available: notice.available,
  }
}

export function cartJson(view: CartView) {
  return {
    version: view.version,
    item_count: view.itemCount,
    shops: view.shops.map((shop) => ({
      shop: { slug: shop.slug, name: shop.name },
      items: shop.items.map(lineJson),
      items_subtotal: money(shop.itemsSubtotalMinor, 'NPR'),
    })),
    items_subtotal: money(view.itemsSubtotalMinor, 'NPR'),
    notices: view.notices.map(noticeJson),
  }
}

/*
 * The cart page's `cart` prop (docs/08 §2.2 `storefront/cart`, §11.3; R1-S
 * part 4c): `cartJson`, as `getCart` answers it, with each line's image as
 * `<img>` takes it (`alt`, `src` and `srcset` from the public bucket's base
 * URL, as the listing cards and the product page have them), so the page
 * builds no URL in the browser. Each shop also carries its `status`, which the
 * chat link of the cart and of the checkout's delivery step needs (docs/08
 * §3.1 "Chat", `chatEntryVisible`, `T-UI-072`); `getCart` does not answer it,
 * since `ShopSummary` has no such member. The checkout page reads the cart
 * through this too, so it gains no query.
 */
export function cartPageJson(view: CartView, mediaBase: string) {
  const cart = cartJson(view)
  return {
    ...cart,
    // `cartJson` lists `view.shops` in order, so the group and its shop share an index.
    shops: cart.shops.map((group, index) => ({
      ...group,
      shop: { ...group.shop, status: view.shops[index].status },
      items: group.items.map(({ image, ...line }) => ({
        ...line,
        image: image ? { alt: image.alt, ...imageSources(image.srcset_keys, mediaBase) } : null,
      })),
    })),
  }
}
