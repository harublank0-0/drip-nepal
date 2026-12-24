import vine from '@vinejs/vine'
import { SHOP_SLUG_PATTERN } from '#modules/shops/domain/shop_slug'

/*
 * `shop` of the cart and checkout operations (docs/06 §13.4; 01 FR-SHOP-016, store part S2): the
 * slug of the store whose own cart is meant; left out or null, the marketplace's cart is. Only its
 * shape is checked here (422 `regex`); which shop it names is `cartShopOf`'s question.
 */
export const storeSlug = () =>
  vine.string().trim().toLowerCase().regex(SHOP_SLUG_PATTERN).nullable().optional()
