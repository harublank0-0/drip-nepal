import { memberRoutesOpen } from '#shared/ui/shop_access'
import { shopMay } from '#modules/shops/permissions'
import { sellerContextById } from '#modules/shops/queries'

/*
 * The `messaging` module's reads for other layers (docs/03 §4.4, proposed;
 * docs/01 FR-SHOP-015, proposed: customers, guests among them, chat with a
 * shop). The module has no tables yet, so this file holds the one decision
 * the live-update channel of a shop's inbox needs.
 */

// The channel a shop's seller follows to hear that its inbox changed. The
// signal carries IDs only, never message text (docs/07 §4.5).
export const SHOP_INBOX_CHANNEL = 'chat/shops/:shopId'

export function shopInboxChannel(shopId: string) {
  return `chat/shops/${shopId}`
}

/*
 * Whether `userId` may follow the inbox channel of shop `shopId` (docs/07
 * §4.5; T-SHOP-011): the caller is the shop's owner or an `active` member,
 * holds `shop.messages.reply`, and the shop's status leaves the `shop.member`
 * column open (`memberRoutesOpen`: `active` and `suspended` in either mode;
 * the owner only while `pending_review` or `rejected`; nobody once `closed`).
 * An unknown shop, a malformed ID, a stranger and a removed member all answer
 * false alike, so the answer does not say which shop IDs exist (T-SEC-001).
 */
export async function shopInboxFollowable(userId: string, shopId: string) {
  const shop = await sellerContextById(shopId, userId)
  if (!shop) return false
  return shopMay(shop.actor, 'shop.messages.reply') && memberRoutesOpen(shop.status, shop.actor)
}
