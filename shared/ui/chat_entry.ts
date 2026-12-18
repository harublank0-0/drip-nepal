/*
 * Where chat's entry points show (docs/08 §3.1 "Chat", §4.3 `ChatLauncher`; docs/09 §13.12 rule
 * 11; 02 J-21; chat part C2; `T-UI-072`). Pure, so it is tested without a browser.
 *
 * An entry point shows only while chat is on (`chat.enabled`, the shared prop of docs/09 §13.12
 * rule 12) and the shop is `active`: a customer starts and writes only to an active shop (docs/06
 * §13.8). The review step of the checkout shows none, whatever the switch and the shop, so the
 * last step leads only to placing the order (08 §11.4). A page whose shop is necessarily active
 * (the product page) passes that status; a page whose props lack it gets it from its controller.
 * Anything but `true` and `'active'`, a missing value included, hides the entry.
 */
export type ChatPlace =
  | 'product'
  | 'buy_bar'
  | 'order'
  | 'cart'
  | 'checkout_delivery'
  | 'checkout_review'

export function chatEntryVisible({
  enabled,
  shopStatus,
  place,
}: {
  enabled: boolean
  shopStatus: string | null
  place: ChatPlace
}): boolean {
  if (place === 'checkout_review') return false
  return enabled === true && shopStatus === 'active'
}
