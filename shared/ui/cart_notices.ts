/*
 * The cart page's rules (docs/08 §11.3 "Notices and actions", "Placement",
 * "Checkout with flagged lines", "After each action"; 02 AC-J03-03, AC-J03-04,
 * AC-J03-05; R1-S part 4c), pure so they are tested without a browser
 * (T-UI-016). The server decides every notice, total and limit (`getCart`,
 * 08 §11.3 "Source of truth"): nothing here derives one from a price or a
 * stock figure. This module only reads which notices the server attached,
 * and says which lines they flag, what each offers and where a removed line's
 * row sits.
 */
export type Money = { amount_minor: number; currency: string }

export type CartNoticeKind =
  | 'price_changed'
  | 'insufficient_stock'
  | 'out_of_stock'
  | 'unavailable'
  | 'quantity_capped'
  | 'merge_capped'

export type CartNotice = {
  kind: CartNoticeKind
  // Null only for a `merge_capped` notice of a guest line the merge dropped.
  cart_item_id: string | null
  previous_unit_price: Money | null
  available: number | null
}

export type CartLine = {
  id: string
  variant_id: string
  product: { public_id: string; title: string; href: string }
  options: { name: string; label: string }[]
  image: { alt: string; src: string; srcset: string } | null
  quantity: number
  unit_price: Money
  compare_at: Money | null
  line_total: Money
  available_capped: number
}

// `active` is whether the shop takes chats, which the cart and checkout pages carry for the chat
// link's rule (`chatEntryVisible`): a boolean, never the shop's status, which a customer may not
// learn (docs/07 §4.4). `getCart` does not answer it, and a row of a removed line leaves it out.
export type CartShopRef = { slug: string; name: string; active?: boolean }

export type CartGroup = { shop: CartShopRef; items: CartLine[]; items_subtotal: Money }

export type Cart = {
  version: number
  item_count: number
  shops: CartGroup[]
  items_subtotal: Money
  notices: CartNotice[]
}

// The notices that flag a line and block checkout until the customer acts (AC-FR-CART-002-2).
export const BLOCKING_KINDS: readonly CartNoticeKind[] = [
  'price_changed',
  'insufficient_stock',
  'out_of_stock',
  'unavailable',
]
// The notices that only inform: the cart page shows them at the top, with "Dismiss".
export const INFO_KINDS: readonly CartNoticeKind[] = ['merge_capped', 'quantity_capped']

export const blocksCheckout = (kind: CartNoticeKind) => BLOCKING_KINDS.includes(kind)

export const cartLines = (cart: Cart): CartLine[] => cart.shops.flatMap((group) => group.items)

// The line whose photo is the cart page's LCP element: the first line that has one (docs/08
// §10.4). That photo alone loads eagerly at high priority; every other line's loads lazily.
export const priorityPhotoLine = (cart: Cart): string | null =>
  cartLines(cart).find((line) => line.image?.src)?.id ?? null

// The id a line's element carries, which the summary's links point to.
export const lineAnchor = (lineId: string) => `cart-line-${lineId}`

// "Black Hoodie, Black, M": the title and the variant's option labels (08 §11.3 "Removed Black Hoodie, M").
export const itemLabel = (line: CartLine) =>
  [line.product.title, ...line.options.map((option) => option.label)].join(', ')

// The blocking notices of one line, in the order the server sent them.
export function blockingNotices(cart: Cart, lineId: string): CartNotice[] {
  return cart.notices.filter(
    (notice) => notice.cart_item_id === lineId && blocksCheckout(notice.kind)
  )
}

export type FlaggedLine = { line: CartLine; shop: CartShopRef; notices: CartNotice[] }

// The lines with a blocking notice, in cart order: the summary's links and the checkout dialog's list.
export function flaggedLines(cart: Cart): FlaggedLine[] {
  return cart.shops.flatMap((group) =>
    group.items
      .map((line) => ({ line, shop: group.shop, notices: blockingNotices(cart, line.id) }))
      .filter((flagged) => flagged.notices.length > 0)
  )
}

// Whether "Checkout" asks first: some line carries a blocking notice (AC-J03-04).
export const checkoutBlocked = (cart: Cart) => flaggedLines(cart).length > 0

/*
 * The lines "Remove unavailable items" removes: every `out_of_stock` and
 * `unavailable` line, and no other. A `price_changed` or `insufficient_stock`
 * line is the customer's to accept, change or remove, because they may prefer
 * the new price or the smaller quantity (08 §11.3).
 */
export function removableLines(cart: Cart): CartLine[] {
  return flaggedLines(cart)
    .filter(({ notices }) =>
      notices.some((notice) => notice.kind === 'out_of_stock' || notice.kind === 'unavailable')
    )
    .map(({ line }) => line)
}

/*
 * What a flagged line offers (08 §11.3 table), once each, in this order:
 * `accept_price` for a `price_changed` notice (`updateCartItem` with the
 * unchanged quantity, which takes the new price, 06 §13.4); `change_quantity`
 * to what is left for an `insufficient_stock` notice; `remove` for any
 * blocking notice. A line without one offers nothing here: its quantity
 * control and its Remove button are always there.
 */
export type LineAction =
  | { kind: 'accept_price' }
  | { kind: 'change_quantity'; quantity: number }
  | { kind: 'remove' }

export function lineActions(notices: CartNotice[]): LineAction[] {
  const blocking = notices.filter((notice) => blocksCheckout(notice.kind))
  const actions: LineAction[] = []
  if (blocking.some((notice) => notice.kind === 'price_changed'))
    actions.push({ kind: 'accept_price' })
  const short = blocking.find((notice) => notice.kind === 'insufficient_stock')
  if (short && short.available !== null && short.available >= 1) {
    actions.push({ kind: 'change_quantity', quantity: short.available })
  }
  if (blocking.length > 0) actions.push({ kind: 'remove' })
  return actions
}

// A sold-out or unavailable line has nothing to change: its quantity is shown, not offered.
export const quantityLocked = (notices: CartNotice[]) =>
  notices.some((notice) => notice.kind === 'out_of_stock' || notice.kind === 'unavailable')

/*
 * What a flagged line says beside its price (08 §11.3 table), as data for the
 * catalog message: "Price changed from Rs 1,500 to Rs 1,650", "Only 2 left",
 * "Sold out", "No longer available". The current price is the line's own.
 */
export type NoticeText =
  | { id: 'price_changed'; from: Money | null; to: Money }
  | { id: 'insufficient_stock'; count: number }
  | { id: 'out_of_stock' }
  | { id: 'unavailable' }

export function noticeText(notice: CartNotice, line: CartLine): NoticeText | null {
  switch (notice.kind) {
    case 'price_changed':
      return { id: 'price_changed', from: notice.previous_unit_price, to: line.unit_price }
    case 'insufficient_stock':
      return { id: 'insufficient_stock', count: notice.available ?? line.available_capped }
    case 'out_of_stock':
      return { id: 'out_of_stock' }
    case 'unavailable':
      return { id: 'unavailable' }
    default:
      return null
  }
}

/*
 * The information notices at the top of the cart, which wait for "Dismiss"
 * (08 §11.3): `merge_capped` (a line the sign-in's merge capped at 10, or, with
 * no line, guest lines it dropped over 50) and `quantity_capped`. The server
 * shows a merge notice once and removes it, so a reload after the customer's
 * next action no longer carries it: the page keeps what it has been given
 * until it is dismissed, and drops a notice whose line has left the cart.
 */
export type InfoNotice = CartNotice & { kind: 'merge_capped' | 'quantity_capped' }

export const isInfoNotice = (notice: CartNotice): notice is InfoNotice =>
  notice.kind === 'merge_capped' || notice.kind === 'quantity_capped'

export const noticeKey = (notice: CartNotice) => `${notice.kind}:${notice.cart_item_id ?? ''}`

// `cart` is the cart the notices are about: the page's, or a write's answer, which has the new line.
export function keepInfoNotices(
  held: InfoNotice[],
  incoming: CartNotice[],
  cart: { shops: { items: { id: string }[] }[] }
): InfoNotice[] {
  const ids = new Set(cart.shops.flatMap((group) => group.items.map((line) => line.id)))
  const seen = new Set<string>()
  const kept: InfoNotice[] = []
  for (const notice of [...held, ...incoming.filter(isInfoNotice)]) {
    const key = noticeKey(notice)
    if (seen.has(key)) continue
    seen.add(key)
    if (notice.cart_item_id === null || ids.has(notice.cart_item_id)) kept.push(notice)
  }
  return kept
}

// What an information notice says: the catalog message to use and the line it is about, when it has one.
export type InfoText =
  | { id: 'merge_capped' | 'quantity_capped'; item: string }
  | { id: 'merge_dropped' }

export function infoText(notice: InfoNotice, cart: Cart): InfoText | null {
  if (notice.cart_item_id === null)
    return notice.kind === 'merge_capped' ? { id: 'merge_dropped' } : null
  const line = cartLines(cart).find((candidate) => candidate.id === notice.cart_item_id)
  return line ? { id: notice.kind, item: itemLabel(line) } : null
}

/*
 * A removed line's inline row (08 §11.3 "After each action"): "Removed {item}.
 * Undo", which stays where the line was until the customer leaves the page,
 * with no timer (SC 2.2.1). Undo calls `addCartItem` with the variant and the
 * old quantity.
 *
 * The row's place is kept as its neighbours when the line went, by id: `before`
 * is the entry that followed it (a line, or another row, whose id is the id of
 * the line it replaced), null when it was the last of its shop, and `after` is
 * the entry that came before it, null when it was the first. Ids hold when the
 * lines around change, which a position would not: remove B and then A from
 * [A, B, C], and B's row stays between A's row and C.
 */
export type RemovedRow = {
  lineId: string
  variantId: string
  quantity: number
  item: string
  shop: CartShopRef
  before: string | null
  after: string | null
}

export function removedRowOf(
  line: CartLine,
  shop: CartShopRef,
  before: string | null,
  after: string | null
): RemovedRow {
  return {
    lineId: line.id,
    variantId: line.variant_id,
    quantity: line.quantity,
    item: itemLabel(line),
    shop,
    before,
    after,
  }
}

/*
 * The rows without the one whose line came back (Undo) or can no longer come
 * back: a row anchored to it takes its anchors instead, so dropping a row
 * never moves the others. From [A, B, C], remove A, then B, then undo B: A's
 * row was anchored before B's row, and is now anchored before C, as B's was.
 */
export function withoutRow(rows: RemovedRow[], lineId: string): RemovedRow[] {
  const gone = rows.find((row) => row.lineId === lineId)
  if (!gone) return rows
  return rows
    .filter((row) => row.lineId !== lineId)
    .map((row) => ({
      ...row,
      before: row.before === lineId ? gone.before : row.before,
      after: row.after === lineId ? gone.after : row.after,
    }))
}

export type CartEntry = { type: 'line'; line: CartLine } | { type: 'removed'; row: RemovedRow }
// `subtotal` is null for a shop whose only entries are removed rows: the server's cart has no group for it now.
export type DisplayGroup = { shop: CartShopRef; entries: CartEntry[]; subtotal: Money | null }

const entryId = (entry: CartEntry) => (entry.type === 'line' ? entry.line.id : entry.row.lineId)

/*
 * The shop and the neighbours a line has as the page lists it now: what the
 * row made when it is removed is anchored to. Null for a line the groups do
 * not list.
 */
export function neighboursOf(
  groups: DisplayGroup[],
  lineId: string
): { shop: CartShopRef; before: string | null; after: string | null } | null {
  for (const group of groups) {
    const at = group.entries.findIndex((entry) => entry.type === 'line' && entry.line.id === lineId)
    if (at < 0) continue
    const next = group.entries[at + 1]
    const previous = group.entries[at - 1]
    return {
      shop: group.shop,
      before: next ? entryId(next) : null,
      after: previous ? entryId(previous) : null,
    }
  }
  return null
}

/*
 * Where in `entries` a row goes, or null when what it is anchored to is a row
 * not placed yet. Before the entry that followed it; at the end when it was
 * last; when the entry that followed is no longer there (another tab removed
 * that line), right after the entry that came before it, else at the end.
 */
function slotOf(entries: CartEntry[], row: RemovedRow, waiting: Set<string>): number | null {
  const indexOf = (id: string) => entries.findIndex((entry) => entryId(entry) === id)
  if (row.before === null) return entries.length
  const before = indexOf(row.before)
  if (before >= 0) return before
  if (waiting.has(row.before)) return null
  if (row.after !== null) {
    const after = indexOf(row.after)
    if (after >= 0) return after + 1
    if (waiting.has(row.after)) return null
  }
  // A row that was first stays first; any other goes last.
  return row.after === null ? 0 : entries.length
}

// Puts each row at its place among `entries` (the shop's lines still shown), in as many passes as anchors need.
function placeRows(entries: CartEntry[], rows: RemovedRow[]) {
  let pending = rows
  while (pending.length > 0) {
    const waiting = new Set(pending.map((row) => row.lineId))
    const unplaced: RemovedRow[] = []
    for (const row of pending) {
      const slot = slotOf(entries, row, waiting)
      if (slot === null) unplaced.push(row)
      else {
        entries.splice(slot, 0, { type: 'removed', row })
        waiting.delete(row.lineId)
      }
    }
    if (unplaced.length === pending.length) {
      // Anchors that wait for each other: the rows go last, in the order they were removed.
      for (const row of unplaced) entries.push({ type: 'removed', row })
      return
    }
    pending = unplaced
  }
}

/*
 * The shop groups as the page lists them: the server's groups in its order,
 * each line listed unless it has been removed, with each removed row at the
 * place its line had (`placeRows`), then a group for every shop that has only
 * removed rows, so Undo stays reachable after the last line of a shop is
 * removed. A row whose line the server still sends (the reload has not
 * finished) replaces it.
 */
export function displayGroups(groups: CartGroup[], removed: RemovedRow[]): DisplayGroup[] {
  const removedIds = new Set(removed.map((row) => row.lineId))
  const entriesOf = (shop: CartShopRef, items: CartLine[]): CartEntry[] => {
    const entries = items
      .filter((line) => !removedIds.has(line.id))
      .map((line): CartEntry => ({ type: 'line', line }))
    placeRows(
      entries,
      removed.filter((row) => row.shop.slug === shop.slug)
    )
    return entries
  }
  const shown = groups.map((group): DisplayGroup => {
    const entries = entriesOf(group.shop, group.items)
    const hasLines = entries.some((entry) => entry.type === 'line')
    return { shop: group.shop, entries, subtotal: hasLines ? group.items_subtotal : null }
  })
  const slugs = new Set(groups.map((group) => group.shop.slug))
  const extra: DisplayGroup[] = []
  for (const row of removed) {
    if (slugs.has(row.shop.slug)) continue
    slugs.add(row.shop.slug)
    extra.push({ shop: row.shop, entries: entriesOf(row.shop, []), subtotal: null })
  }
  return [...shown, ...extra]
}
