/*
 * Where chat's entry points show (docs/08 §3.1 "Chat", §4.3 `ChatLauncher`; docs/09 §13.12 rule
 * 11; 02 J-21; chat part C2; `T-UI-072`). Pure, so it is tested without a browser.
 *
 * An entry point shows only while chat is on (`chat.enabled`, the shared prop of docs/09 §13.12
 * rule 12) and the shop takes chats, which is when it is `active` (docs/06 §13.8). The browser is
 * told that as one boolean, `shopActive`, and never the shop's status: a customer may not learn
 * whether a shop is suspended, closed or not yet open (docs/07 §4.4), so the server's
 * transformers decide and no status string reaches a page, a component or this file. The review
 * step of the checkout shows none, whatever the switch and the shop, so the last step leads only
 * to placing the order (08 §11.4). The tracking page (`track`, chat part C3) asks for its own place
 * as the account's order page asks for `order`, and shows the button to the order's account and to a
 * guest alike; the order-complete page asks for none. A page whose shop is necessarily active (the
 * product page) passes `true`; a page whose props lack the boolean gets it from its transformer.
 * Anything but `true`, a missing value included, hides the entry.
 */
export type ChatPlace =
  | 'product'
  | 'buy_bar'
  | 'order'
  | 'track'
  | 'cart'
  | 'checkout_delivery'
  | 'checkout_review'

export function chatEntryVisible({
  enabled,
  shopActive,
  place,
}: {
  enabled: boolean
  shopActive: boolean
  place: ChatPlace
}): boolean {
  if (place === 'checkout_review') return false
  return enabled === true && shopActive === true
}
