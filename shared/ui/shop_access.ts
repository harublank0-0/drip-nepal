/*
 * Whether a shop's `shop.member` routes, the overview first, open for the
 * caller: the status gate of docs/07 §4.4 for those routes (proposed,
 * OD-48). Open while the shop is `active` or `suspended` (either mode), to
 * the owner only while it is `pending_review` or `rejected`, and never once
 * it is `closed`. The server's gate (`shopGateAllows` in
 * app/modules/shops/permissions.ts) and the links of the seller UI (the
 * public headers' shop link and menu, the shop switcher) use this one rule, so the
 * UI never links to a page that answers 403. `role` is `owner` or the
 * member's role.
 */
export function memberRoutesOpen(status: string, role: string) {
  if (status === 'active' || status === 'suspended') return true
  return (status === 'pending_review' || status === 'rejected') && role === 'owner'
}

/*
 * Whether the shop's profile may be changed (`updateShopProfile`): the
 * "profile, shipping" column of docs/07 §4.4. Open while the shop is
 * `active`, to the owner only while it is `pending_review` or `rejected`,
 * and never while it is `suspended` (either mode) or `closed`. The
 * permission (`shop.profile.manage`) is checked besides. The server's gate
 * (`shopGateAllows(shop, 'profile')`) and the settings page, which shows the
 * form or the read-only profile, use this one rule (R1-S part 1b).
 */
export function profileEditable(status: string, role: string) {
  if (status === 'active') return true
  return (status === 'pending_review' || status === 'rejected') && role === 'owner'
}

/*
 * Whether the shop's own storefront may be published, taken back to a draft or
 * shown in the marketplace (`updateStorefront`): the `storefront` gate of docs/07
 * §4.4 (proposed), open while the shop is `active` only. The permission
 * (`shop.profile.manage`) is checked besides. The server's gate and the Store
 * settings page, which offers the switches or leaves them out, use this one rule.
 */
export function storefrontEditable(status: string) {
  return status === 'active'
}

/*
 * Whether the shop's catalogue may be changed: the "products edit,
 * publish; inventory" column of docs/07 §4.4, open while the shop is
 * `active` only. The permission (`shop.products.edit`, ...) is checked
 * besides. The server's gate (`shopGateAllows(shop, 'products_edit')`) and
 * the seller product pages, which offer the forms or the saved details,
 * use this one rule (R1-S part 2f-i).
 */
export function catalogEditable(status: string) {
  return status === 'active'
}

/*
 * Whether the shop's catalogue may be read (`listShopProducts`,
 * `getShopProduct`): the `products_view` gate, open while the shop is
 * `active` or `suspended` (either mode). The server's gate and the seller
 * navigation, which links the product pages only when they open, use this
 * one rule (R1-S part 2f-i).
 */
export function catalogViewable(status: string) {
  return status === 'active' || status === 'suspended'
}

/*
 * Whether the shop's orders may be read (`listShopOrders`, `getShopOrder`): the
 * "orders view; customer contact" column of docs/07 §4.4, the `orders_view` gate,
 * open while the shop is `active` or `suspended` (either mode; a `frozen` shop
 * reads its orders but cannot process them). The server's gate and the seller
 * navigation, which links the order pages only when they open, use this one rule
 * (R1-S part 6a).
 */
export function ordersViewable(status: string) {
  return status === 'active' || status === 'suspended'
}

/*
 * Whether the shop's orders may be processed (`acceptShopOrder`, `rejectShopOrder`,
 * `recordPhoneConfirmation`, and
 * from the later parts of R1-S 6 the fulfilment and courier booking operations): the
 * "orders process" column of docs/07 §4.4, the `orders_process` gate, open while the shop
 * is `active`, and while it is `suspended` in `fulfill_existing` mode, which keeps
 * serving the orders it already has; refused `frozen` (the admin handles those) and in
 * every other status. `suspensionMode` is null for a shop that is not suspended. The
 * permission (`shop.orders.process`) is checked besides. The server's gate and the seller
 * order pages, which offer the actions or leave them out, use this one rule (R1-S part
 * 6b-i).
 */
export function ordersProcessable(status: string, suspensionMode: string | null) {
  return status === 'active' || (status === 'suspended' && suspensionMode === 'fulfill_existing')
}

/*
 * Whether the shop may answer a customer (`sendShopMessage`): the `messages_reply` gate of
 * docs/07 §4.4 (chat part C2), open while the shop is `active` only. Reading its chats and marking
 * them read are the `shop.member` routes' own rule (`memberRoutesOpen`, the `messages_view` gate),
 * so a `suspended` shop still reads what its customers wrote and can clear the unread dots, but
 * answers nobody. The permission (`shop.messages.reply`) is checked besides. The server's gate
 * (`shopGateAllows(shop, 'messages_reply')`) and the seller's Messages page, which offers the
 * answer box or leaves it out, use this one rule.
 */
export function messagesReplyable(status: string) {
  return status === 'active'
}
