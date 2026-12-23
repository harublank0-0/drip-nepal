import { formatDateTime } from '../format/date.js'
import type { LiveState } from './live_connection.js'

/*
 * The rules of the chat thread that need no browser (docs/08 §4.3 `MessageList`, `Composer`,
 * `ItemCard`, `ChatWindow`; docs/09 §13.12 rule 11; chat part C2; T-UI-071): the Kathmandu day
 * lines, "Seen", which words in a message are links, the Enter key, the length of a text as the
 * server counts it, how reads that arrive in any order make one list, and what a failed call
 * means for the window. The window's code (`inertia/components/chat/`) only draws what these say.
 *
 * Timestamps arrive as the answers give them, RFC 3339 UTC to the millisecond (docs/06 §3.3),
 * and are compared as that: a read mark moves to the exact `created_at` of the message the
 * reader was shown, so "Seen" is `read_at >= created_at` (08 §4.3, "Seen" and its known limit).
 */

// A message is 1 to 2,000 characters after trimming and NFC normalisation, counted in code
// points as the server counts them (docs/06 §13.8 "Text"; `app/modules/messaging/domain/message_body.ts`).
export const MESSAGE_MAX = 2000

// The counter shows in the last 200 characters [Assumption, docs/08 §4.3 `Composer`].
export const COUNTER_FROM = MESSAGE_MAX - 200

type Money = { amount_minor: number; currency: string }

export type ChatPhoto = { src: string; alt: string }

/*
 * A photo of a message, as `ChatPhoto` of the API gives it (docs/06 §13.8 "Photos", openapi
 * `ChatPhoto`; chat part C5): its size as displayed, so the page keeps its place before it loads,
 * and the two addresses of the reader's own view operation, never a storage address. It is not
 * called `ChatPhoto` here because that name is the item card's photo above.
 */
export type MessagePhoto = {
  id: string
  width: number
  height: number
  thumb_url: string
  full_url: string
}

/*
 * What a question is about, as `ChatItemCard` of the API gives it (docs/06 §13.8 "Item cards").
 * Its optional members are what the window's own "Asking about" lacks before the first send,
 * when it knows only the title and a photo (08 §4.3 `ItemCard`).
 */
export type ChatItem =
  | {
      type: 'product'
      title: string
      url?: string | null
      image?: ChatPhoto | null
      price?: Money | null
      availability?: 'live' | 'sold_out' | 'unavailable'
    }
  | { type: 'order'; shop_order_number: string; url?: string | null }

/*
 * A message or an item card of a conversation, as `ConversationMessage` of the API gives it. The
 * shop's answers (`ShopConversationMessage`) add `written_as_guest`, which the seller's thread says in
 * words; the customer's never have it. `photo_count` is how many photos it was sent with and `photos`
 * those still there, in order, so the two differ by the photos removed by hand and those no longer
 * ready (chat part C5); an item card has 0 and an empty list, and a message of photos alone has
 * a null `body`.
 */
export type ChatMessage = {
  id: string
  side: 'customer' | 'shop'
  kind: 'message' | 'item'
  body: string | null
  item: ChatItem | null
  photo_count: number
  photos: MessagePhoto[]
  created_at: string
  written_as_guest?: boolean
}

/*
 * One row of the customer's Messages page, as `CustomerConversation` of the API gives it (docs/06
 * §13.8 `listMyConversations`). `shop.url` is the shop's page `/shops/{slug}`, which does not exist
 * yet: the page never links it.
 */
export type CustomerConversation = {
  id: string
  shop: { name: string; slug: string; url: string }
  started_from: 'product' | 'order' | 'cart' | 'checkout'
  last_message_at: string
  // Null for a message of photos alone; `last_message_photo_count` then says how many (chat part C5).
  last_message_preview: string | null
  last_message_photo_count: number
  unread: boolean
  shop_read_at: string | null
  latest_item: ChatItem | null
}

/*
 * What `ChatLauncher` hands the window (docs/09 §13.12 rule 9): the entry point with its product
 * or shop order, or, from `/messages`, the conversation. The product's title and photo and the
 * order's number are for "Asking about" only; the card in the thread is read from the server
 * each time it is shown (08 §4.3 `ItemCard`).
 */
export type ChatEntry =
  | {
      entryPoint: 'product'
      shopSlug: string
      shopName: string
      productPublicId: string
      productTitle: string
      photo?: ChatPhoto | null
    }
  | { entryPoint: 'order'; shopSlug: string; shopName: string; shopOrderNumber: string }
  | { entryPoint: 'cart' | 'checkout'; shopSlug: string; shopName: string }
  | { conversationId: string; shopSlug: string; shopName: string }

// A key that changes with the entry, so a window for another entry starts again.
export function entryKey(entry: ChatEntry): string {
  if ('conversationId' in entry) return `conversation:${entry.conversationId}`
  if (entry.entryPoint === 'product') return `product:${entry.shopSlug}:${entry.productPublicId}`
  if (entry.entryPoint === 'order') return `order:${entry.shopSlug}:${entry.shopOrderNumber}`
  return `${entry.entryPoint}:${entry.shopSlug}`
}

// The item "Asking about" shows before the first message about it; the cart and the checkout have none.
export function entryItem(entry: ChatEntry): ChatItem | null {
  if ('conversationId' in entry) return null
  if (entry.entryPoint === 'product') {
    return { type: 'product', title: entry.productTitle, image: entry.photo ?? null }
  }
  if (entry.entryPoint === 'order') {
    return { type: 'order', shop_order_number: entry.shopOrderNumber }
  }
  return null
}

function sameItem(a: ChatItem, b: ChatItem): boolean {
  if (a.type === 'product') return b.type === 'product' && a.title === b.title
  return b.type === 'order' && a.shop_order_number === b.shop_order_number
}

/*
 * The item to show as "Asking about", or null: none once a message has been sent from this window
 * (the thread holds its card then), and none while the conversation's latest card is already this
 * one, since the server adds a card only when the latest one differs (docs/06 §13.8 "Item cards").
 */
export function askingAbout(
  entry: ChatEntry,
  messages: readonly Pick<ChatMessage, 'kind' | 'item'>[],
  sent: boolean
): ChatItem | null {
  const item = entryItem(entry)
  if (sent || item === null) return null
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const card = messages[index].item
    if (messages[index].kind === 'item' && card) return sameItem(item, card) ? null : item
  }
  return item
}

// What a guest's first message carries as `guest` (docs/06 §13.8 "Guests"; chat part C3): the checked name and email, and the 18+ confirmation, which is always `true`.
export type StartGuest = { name: string; email: string; age_confirmed: true }

/*
 * The body of `startConversation` (docs/06 §13.8): the entry point and its item agree, or the API
 * answers 422. `body` is left out beside photos and no text, and `photo_ids` when there are none
 * (chat part C5): a start that reuses a conversation carries the photos, one that would make it
 * refuses them.
 */
export type StartBody = {
  shop_slug: string
  entry_point: 'product' | 'order' | 'cart' | 'checkout'
  item:
    | { type: 'product'; product_public_id: string }
    | { type: 'order'; shop_order_number: string }
    | null
  client_message_id: string
  body?: string
  photo_ids?: string[]
  // Only a guest's start that must make the conversation has it; a start that reuses one leaves it out.
  guest?: StartGuest
}

/*
 * The text and the photos of a send, as the writes take them (docs/06 §13.8 "Photos"): `body` is the
 * trimmed text and is left out when it is empty, `photo_ids` are in the strip's order and are left
 * out when there are none. Both are never left out together, since Send needs one of them.
 */
export type MessageContent = { body?: string; photo_ids?: string[] }

function contentOf(body: string, photoIds: readonly string[] | undefined): MessageContent {
  return {
    ...(body === '' ? {} : { body }),
    ...(photoIds === undefined || photoIds.length === 0 ? {} : { photo_ids: [...photoIds] }),
  }
}

// The body of `sendMessage` and `sendShopMessage`: the ID of the attempt, the text and the photos.
export type SendBody = MessageContent & { client_message_id: string }

export function sendBody(
  clientMessageId: string,
  body: string,
  photoIds?: readonly string[]
): SendBody {
  return { client_message_id: clientMessageId, ...contentOf(body, photoIds) }
}

// Null for an entry that is a conversation already: it never starts one, it writes into it.
export function startBody(
  entry: ChatEntry,
  clientMessageId: string,
  body: string,
  guest?: StartGuest,
  photoIds?: readonly string[]
): StartBody | null {
  if ('conversationId' in entry) return null
  const base = {
    shop_slug: entry.shopSlug,
    client_message_id: clientMessageId,
    ...contentOf(body, photoIds),
    ...(guest === undefined ? {} : { guest }),
  }
  if (entry.entryPoint === 'product') {
    return {
      ...base,
      entry_point: 'product',
      item: { type: 'product', product_public_id: entry.productPublicId },
    }
  }
  if (entry.entryPoint === 'order') {
    return {
      ...base,
      entry_point: 'order',
      item: { type: 'order', shop_order_number: entry.shopOrderNumber },
    }
  }
  return { ...base, entry_point: entry.entryPoint, item: null }
}

// ---- days and times (Asia/Kathmandu, docs/08 §11.8) -----------------------------------------

const DAY_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Kathmandu',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// The Kathmandu calendar day of a time, as `YYYY-MM-DD`: a day starts at 18:15 UTC, not at 00:00.
export function dayKey(iso: string): string {
  const parts: Record<string, string> = {}
  for (const part of DAY_PARTS.formatToParts(new Date(iso))) {
    if (part.type !== 'literal') parts[part.type] = part.value
  }
  return `${parts.year}-${parts.month}-${parts.day}`
}

/*
 * The messages of one conversation, oldest first, cut into runs of one Kathmandu day, as indexes
 * into the list: a day line sits before each run.
 */
export function dayGroups(
  messages: readonly { created_at: string }[]
): { day: string; indexes: number[] }[] {
  const groups: { day: string; indexes: number[] }[] = []
  for (const [index, message] of messages.entries()) {
    const day = dayKey(message.created_at)
    const last = groups[groups.length - 1]
    if (last && last.day === day) last.indexes.push(index)
    else groups.push({ day, indexes: [index] })
  }
  return groups
}

// The Kathmandu day it is now, for "Today" and "Yesterday".
export function todayKey(): string {
  return dayKey(new Date().toISOString())
}

export type DayLabel = { kind: 'today' } | { kind: 'yesterday' } | { kind: 'date'; text: string }

// A day key as its date ("16 Dec 2026"), which never depends on the moment it is read.
export function dateText(day: string): string {
  const [year, month, date] = day.split('-').map(Number)
  return `${date} ${MONTHS[month - 1]} ${year}`
}

// "Today", "Yesterday", else the date ("16 Dec 2026"); `today` is the day key of now.
export function describeDay(day: string, today: string): DayLabel {
  if (day === today) return { kind: 'today' }
  const [year, month, date] = today.split('-').map(Number)
  if (day === new Date(Date.UTC(year, month - 1, date - 1)).toISOString().slice(0, 10)) {
    return { kind: 'yesterday' }
  }
  return { kind: 'date', text: dateText(day) }
}

// A message's time as "10:42 am", in Kathmandu time (the text of `formatDateTime` after its date).
export function clockTime(iso: string): string {
  const text = formatDateTime(iso)
  return text.slice(text.indexOf(', ') + 2)
}

// The later of two read times; a read mark only moves forward, so an older answer never undoes a newer one.
export function laterTime(a: string | null, b: string | null): string | null {
  if (a === null) return b
  if (b === null) return a
  return Date.parse(b) > Date.parse(a) ? b : a
}

// ---- "Seen" -----------------------------------------------------------------------------------

/*
 * The index of the message "Seen" sits under, or null: the last text message of `side` (the
 * customer's in the chat window, the shop's on the seller's page), and only when the other
 * side's read time has reached it. An earlier message of that side never shows it, and an item
 * card is not a message (docs/08 §4.3, "Seen" and its known limit).
 */
export function seenUnder(
  messages: readonly { side: string; kind: string; created_at: string }[],
  side: 'customer' | 'shop',
  otherReadAt: string | null
): number | null {
  if (otherReadAt === null) return null
  const readAt = Date.parse(otherReadAt)
  if (Number.isNaN(readAt)) return null
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.side === side && message.kind === 'message') {
      return readAt >= Date.parse(message.created_at) ? index : null
    }
  }
  return null
}

// ---- links in a message (docs/08 §4.3 `MessageList`; docs/07 TM-11) --------------------------

/*
 * `/products/ab12cd34`, or `https://<this site>/products/ab12cd34?x=1`, as a path on the app
 * (`/products/ab12cd34?x=1`); anything else is not a link, so null: another site's URL,
 * `//host`, `/\host`, `https://<this site>//host`, `javascript:` and any text with a space in it.
 * The browser's own URL parser decides which origin a text names, so a trick it reads as another
 * site is refused.
 */
export function internalLink(text: string, appOrigin: string): string | null {
  const candidate = text.trim()
  if (candidate === '' || /\s/.test(candidate)) return null
  if (!candidate.startsWith('/') && !/^https?:\/\//i.test(candidate)) return null
  let origin: string
  let url: URL
  try {
    origin = new URL(appOrigin).origin
    url = new URL(candidate, origin)
  } catch {
    return null
  }
  // A path that starts with `//` is another site once it is an `href` of its own, however it was written.
  if (origin === 'null' || url.origin !== origin || url.pathname.startsWith('//')) return null
  return `${url.pathname}${url.search}${url.hash}`
}

export type TextSegment = { text: string; href: string | null }

const LEADING_MARKS = /^[("'[{<]+/
const TRAILING_MARKS = /[.,;:!?)"'\]}>]+$/

/*
 * A message's text cut into plain runs and links: the words that `internalLink` accepts, without
 * the brackets and the sentence's punctuation around them. Every character of the text is in
 * exactly one segment, so the line breaks and spaces are kept.
 */
export function linkSegments(body: string, appOrigin: string): TextSegment[] {
  const segments: TextSegment[] = []
  const push = (text: string, href: string | null) => {
    if (text === '') return
    const last = segments[segments.length - 1]
    if (last && last.href === null && href === null) last.text += text
    else segments.push({ text, href })
  }
  for (const part of body.split(/(\s+)/)) {
    const lead = LEADING_MARKS.exec(part)?.[0] ?? ''
    const rest = part.slice(lead.length)
    const trail = TRAILING_MARKS.exec(rest)?.[0] ?? ''
    const core = rest.slice(0, rest.length - trail.length)
    const href = internalLink(core, appOrigin)
    if (href === null) {
      push(part, null)
      continue
    }
    push(lead, null)
    push(core, href)
    push(trail, null)
  }
  return segments
}

// A click the browser may handle itself (a new tab, a download) is not ours to follow in place.
export function plainClick(event: {
  button: number
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
}): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

// ---- the composer (docs/08 §4.3 `Composer`, §9.2) --------------------------------------------

// The `keyCode` of a key that an input method is handling.
const IME_KEY_CODE = 229

/*
 * Whether Enter sends: with a fine pointer (a mouse or a touchpad) Enter sends and Shift+Enter
 * makes a new line; with a coarse pointer (a touch screen) Enter never sends, since a phone
 * keyboard's Enter key is the only way to start a line; and it never sends while an input method
 * is composing, so a romanized Nepali keyboard can finish its word. Safari fires the Enter that
 * commits a word after `compositionend`, with `isComposing` already false and `keyCode` 229, so
 * either one means composing.
 */
export function sendsOnEnter(input: {
  pointerFine: boolean
  shiftKey: boolean
  composing?: boolean
  keyCode?: number
}): boolean {
  return (
    input.pointerFine &&
    !input.shiftKey &&
    input.composing !== true &&
    input.keyCode !== IME_KEY_CODE
  )
}

// A text's length as the server counts it: code points of the trimmed NFC text.
export function messageLength(raw: string): number {
  return [...raw.trim().normalize('NFC')].length
}

export type DraftState = {
  length: number
  empty: boolean
  // How many characters are over the maximum; 0 when none.
  over: number
  // Whether the counter shows: in the last 200 characters, and over the maximum.
  counter: boolean
}

export function draftState(raw: string): DraftState {
  const length = messageLength(raw)
  return {
    length,
    empty: length === 0,
    over: Math.max(0, length - MESSAGE_MAX),
    counter: length >= COUNTER_FROM,
  }
}

/*
 * The `client_message_id` of a send: drawn when the text is first sent and kept for its retries,
 * so a retry after a lost answer never posts twice (docs/06 §13.8, §7.7). Another text is another
 * message, and gets a new one: the same ID with a changed text would answer the first message. So
 * do other photos, and the same photos in another order: a conversation that holds the ID answers
 * its first message before it looks at any photo (docs/06 §13.8 "With a retry", chat part C5).
 */
export type Attempt = { id: string; text: string; photoIds: readonly string[] }

const normalised = (raw: string) => raw.trim().normalize('NFC')

// Whether two lists of photo IDs are the same photos in the same order.
export function samePhotoIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

export function attemptFor(
  previous: Attempt | null,
  raw: string,
  draw: () => string,
  photoIds: readonly string[] = []
): Attempt {
  const text = normalised(raw)
  return previous !== null && previous.text === text && samePhotoIds(previous.photoIds, photoIds)
    ? previous
    : { id: draw(), text, photoIds: [...photoIds] }
}

/*
 * The draft once a send has succeeded. `sent` is the text of the field when the send began, and
 * the field stays editable while the call is in flight, so `current` may hold more: what was
 * typed after the sent text becomes the new draft, and nothing typed is ever deleted. A field
 * that still holds exactly the sent text is emptied; one whose sent part was edited meanwhile
 * (a word changed or removed) is left as it is, since which part was sent is no longer clear.
 */
export function draftAfterSend(current: string, sent: string): string {
  if (current === sent) return ''
  if (current.startsWith(sent)) return current.slice(sent.length).trimStart()
  return current
}

// ---- failures (docs/08 §3.1 "Chat", key states) ----------------------------------------------

/*
 * What a refused call means for the window: `signed_out` (401), `paused` (503 `PROVIDER_UNAVAILABLE`:
 * chat is paused), `shop_inactive` (`SHOP_NOT_ACTIVE`, or a start that finds no `active` shop, 404),
 * `blocked` (403 `CHAT_BLOCKED`; whose block it is says `blockedBy` of `chat_block.ts`), and `retry`
 * for anything else, which a person may try again.
 */
export type ChatFailure = 'signed_out' | 'paused' | 'shop_inactive' | 'blocked' | 'retry'

export function chatFailure(
  problem: { code: string },
  call: 'start' | 'send' | 'read' | 'mark'
): ChatFailure {
  if (problem.code === 'UNAUTHENTICATED') return 'signed_out'
  if (problem.code === 'PROVIDER_UNAVAILABLE') return 'paused'
  if (problem.code === 'SHOP_NOT_ACTIVE') return 'shop_inactive'
  if (problem.code === 'CHAT_BLOCKED') return 'blocked'
  if (problem.code === 'NOT_FOUND' && call === 'start') return 'shop_inactive'
  return 'retry'
}

/*
 * Who wrote a message, in words, for a reader who cannot see which side it sits on (WCAG 1.3.1,
 * docs/08 §9): the reader's own messages are `names.mine` ("You"), the other side's `names.theirs`
 * (the shop's name in the customer's window, the customer's display name on the seller's page).
 */
export function writerOf(
  side: 'customer' | 'shop',
  viewer: 'customer' | 'shop',
  names: { mine: string; theirs: string }
): string {
  return side === viewer ? names.mine : names.theirs
}

/*
 * Whether the note that replaces the composer takes the focus (docs/08 §9.1): only when it
 * replaced a field the person was in and the focus was lost with it. A note that is there from the
 * first render (a paused chat, a suspended shop) leaves the focus where the page put it.
 */
export function noteTakesFocus(input: { replacedField: boolean; focusLost: boolean }): boolean {
  return input.replacedField && input.focusLost
}

// ---- a channel that is not live (docs/09 §13.12 rule 8) ---------------------------------------

// How often an open chat reads by itself while its channel is not live, in milliseconds [Assumption].
export const CATCH_UP_EVERY_MS = 30_000

/*
 * Whether a page that follows a live channel reads by itself on a timer. The channel tells the page
 * what changed only while it is `live`; when the subscribe was refused (`failed`) or the stream is
 * down or waiting to be replaced, such as after a 429 on `events` (`retrying`), a signal is lost
 * and the only other read is a tab shown again, so an open chat would go quiet. `following` is
 * whether there is something to read (the customer is signed in and the conversation exists, or the
 * seller layout has a channel); the owner of the timer lives only while its window is open or its
 * layout is mounted, and the rule ends it when the channel is live again or the tab is hidden, which
 * is when nothing may be seen anyway. The reads it makes are the ones a signal makes, so they never
 * overlap (`refreshNewest`, `createReloadQueue`).
 */
export function readsByTimer(input: {
  state: LiveState
  visible: boolean
  following: boolean
}): boolean {
  return (
    input.following && input.visible && (input.state === 'failed' || input.state === 'retrying')
  )
}

// ---- the list (docs/09 §13.12 rule 8) ---------------------------------------------------------

/*
 * Reads of one conversation arrive in any order and overlap: a signal, a reconnect, a send and a
 * "Show earlier messages" may each be waiting. So the list is a union by `id`, kept in time order,
 * and a read can only add: an older answer never removes what a newer one brought, and a refetch
 * of the newest page keeps the older pages already loaded and a message just sent that the page
 * was read too early to hold. A card sorts before the message it came with when both carry the
 * same millisecond, as the server wrote them in that order.
 */
function byTime(a: Pick<ChatMessage, 'id' | 'kind' | 'created_at'>, b: typeof a): number {
  const time = Date.parse(a.created_at) - Date.parse(b.created_at) || 0
  if (time !== 0) return time
  if (a.kind !== b.kind) return a.kind === 'item' ? -1 : 1
  if (a.id === b.id) return 0
  return a.id < b.id ? -1 : 1
}

// Both lists, each message once (the incoming one wins: a card's values are the newest), oldest first.
export function mergeMessages<M extends Pick<ChatMessage, 'id' | 'kind' | 'created_at'>>(
  current: readonly M[],
  incoming: readonly M[]
): M[] {
  const byId = new Map<string, M>()
  for (const message of current) byId.set(message.id, message)
  for (const message of incoming) byId.set(message.id, message)
  return [...byId.values()].sort(byTime)
}

// `older` is the cursor of the next older page, null once the oldest message is held, undefined while unknown.
export type Thread = { messages: ChatMessage[]; older: string | null | undefined }

// One answer of `listConversationMessages`: the page oldest first, and the cursor it gave for older ones.
export type Page = { messages: ChatMessage[]; next: string | null }

export const EMPTY_THREAD: Thread = { messages: [], older: undefined }

// A message the customer just sent, whatever the reads in flight will hold.
export function withSent(thread: Thread, message: ChatMessage): Thread {
  return { messages: mergeMessages(thread.messages, [message]), older: thread.older }
}

/*
 * The newest page, read again. It joins the list and never shrinks it. The one case it replaces
 * the list is a hole: a page that reaches back further than nothing we hold and has older
 * messages of its own (a long gap since the last read), where keeping both would leave messages
 * out of the middle with no cursor to reach them. A page that holds the whole conversation says
 * there is nothing older (`next` null).
 */
export function withNewest(thread: Thread, page: Page): Thread {
  if (thread.messages.length === 0) return { messages: page.messages, older: page.next }
  const held = new Set(thread.messages.map((message) => message.id))
  const overlaps = page.next === null || page.messages.some((message) => held.has(message.id))
  const newestHeld = thread.messages[thread.messages.length - 1]
  const oldestRead = page.messages[0]
  if (!overlaps && oldestRead !== undefined && byTime(oldestRead, newestHeld) > 0) {
    return { messages: page.messages, older: page.next }
  }
  // Nothing is older once the page holds the start; else the cursor stays the older pages' own.
  let older = thread.older
  if (page.next === null) older = null
  else if (older === undefined) older = page.next
  return { messages: mergeMessages(thread.messages, page.messages), older }
}

/*
 * A guest's chat that moves into an account while the seller has it open (docs/06 §13.8, 07 §5.2
 * rule 5; chat part C3). While `customer.is_guest` is true the conversation says it for all of its
 * messages, so each held one has `written_as_guest: false`. Once the row says the customer has an
 * account, the server marks what a guest wrote, and it marks the newest page of the next read only.
 * Everything the thread holds until then was a guest's, whatever page it came with, so the held
 * rows of the customer's side are marked first, and the next page, which wins by `id`, brings the
 * account's own new messages as they are. The shop's own messages are nobody's guest messages.
 */
const MOVED = { wasGuest: true, isGuest: false }

export function withChatMoved(
  thread: Thread,
  move: { wasGuest: boolean; isGuest: boolean }
): Thread {
  if (!move.wasGuest || move.isGuest) return thread
  return {
    messages: thread.messages.map((message) =>
      message.side === 'customer' && message.written_as_guest !== true
        ? { ...message, written_as_guest: true }
        : message
    ),
    older: thread.older,
  }
}

/*
 * An older page, read with the cursor `used`. It joins only while that cursor is still the
 * list's next one: another read that moved it (or replaced the list) has made this answer
 * old, and it is dropped. In the seller's thread a page that was read before a guest's chat moved
 * into an account, and arrives after it, is marked as the held rows were (`withChatMoved`): when
 * the oldest of the customer's rows held was written as a guest, so was everything older.
 */
export function withOlder(thread: Thread, used: string, page: Page): Thread {
  if (thread.older !== used) return thread
  const oldest = thread.messages.find((message) => message.side === 'customer')
  const older =
    oldest?.written_as_guest === true
      ? withChatMoved({ messages: page.messages, older: page.next }, MOVED).messages
      : page.messages
  return { messages: mergeMessages(thread.messages, older), older: page.next }
}

/*
 * The message a read mark names, or null: the newest message of the list, when it is the other
 * side's (`from`: the shop's in the customer's window, the default; the customer's on the seller's
 * page), the tab is visible, and it has not been marked already (`marked` is the last one asked
 * for), so a refused mark is never asked again for the same message and nothing loops (docs/09
 * §13.12 rule 7). Sending marks the sender's own side by itself, so a reader's own newest message
 * needs none, with one exception: a shop's chat that a member has marked as unread is unread though
 * its last word may be the shop's own, so the mark that opening it owes names the newest row of
 * `either` side (chat part C6).
 */
export function messageToMark(
  messages: readonly Pick<ChatMessage, 'id' | 'side'>[],
  marked: string | null,
  visible: boolean,
  from: 'customer' | 'shop' | 'either' = 'shop'
): string | null {
  if (!visible) return null
  const newest = messages[messages.length - 1]
  if (newest === undefined || newest.id === marked) return null
  return from === 'either' || newest.side === from ? newest.id : null
}
