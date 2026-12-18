/*
 * The document title of every page (docs/08 §2.5 "Messages in the seller area"; chat part C2;
 * T-UI-071): `{title} - {app name}`, as `createInertiaApp`'s `title` option has always made it, with
 * "(n) " in front while n conversations of the shop are unread, which only a seller page can have
 * (`chat.shop_unread`, null elsewhere and while chat is off). Nothing is added at 0 or for no count,
 * so every other page keeps the title it had. `inertia/app.tsx` and `inertia/ssr.tsx` use it once, so
 * no page and no layout writes the count into a title of its own.
 */
export function pageTitle(title: string, appName: string, unread: number | null): string {
  const base = title ? `${title} - ${appName}` : appName
  return unread !== null && unread > 0 ? `(${unread}) ${base}` : base
}

// `chat.shop_unread` of a page's props, or null when the page has none or it is not a count.
export function shopUnreadOf(props: unknown): number | null {
  if (typeof props !== 'object' || props === null || !('chat' in props)) return null
  const chat = props.chat
  if (typeof chat !== 'object' || chat === null || !('shop_unread' in chat)) return null
  const count = chat.shop_unread
  return typeof count === 'number' && Number.isInteger(count) && count >= 0 ? count : null
}
