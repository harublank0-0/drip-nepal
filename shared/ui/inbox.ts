import { blockNote, type BlockedBy } from './chat_block.js'
import { laterTime, messageToMark, type ChatItem, type ChatMessage } from './chat_thread.js'
import { messagesReplyable } from './shop_access.js'

/*
 * The rules of the seller's Messages page that need no browser (docs/08 §2.5 "Messages in the
 * seller area", §3.1 "Chat", §4.3 `InboxList` and `InboxThread`; docs/09 §13.12 rules 8 and 11;
 * chat part C2; T-UI-071): how the list's first page, which an Inertia partial reload brings again
 * on every signal, joins the older pages the member loaded with "Load more"; which props that
 * reload asks for; and what replaces the composer. Chat part C6 adds a block of either side, the read
 * marks of the open thread, which "Mark as unread" holds back, and what a refused call of the ⋮ menu
 * shows (rules 7 and 16; T-UI-082). The page's code (`inertia/pages/seller/messages.tsx`,
 * `inertia/components/seller/inbox_*.tsx`) only draws what these say.
 *
 * Timestamps arrive as the answers give them, RFC 3339 UTC to the millisecond (docs/06 §3.3).
 */

export const INBOX_COMPONENT = 'seller/messages'

export type InboxFilter = 'all' | 'unread'

/*
 * One row of the shop's list, as `ShopConversation` of the API gives it (docs/06 §13.8
 * `listShopConversations`): the customer's display name, whether a guest typed it, and nothing
 * else of them (07 §5.2 rule 5), where the conversation started, its newest message's time and
 * first words (null for a message of photos alone, and `last_message_photo_count` then says how many,
 * chat part C5), whether a customer message is unread or a member has marked the chat as unread, the
 * time the customer has read up to ("Seen"), the newest card, and which side has blocked the chat
 * (chat part C6).
 */
export type ShopConversation = {
  id: string
  customer: { display_name: string; is_guest: boolean }
  started_from: 'product' | 'order' | 'cart' | 'checkout'
  last_message_at: string
  last_message_preview: string | null
  last_message_photo_count: number
  unread: boolean
  customer_read_at: string | null
  latest_item: ChatItem | null
  blocked_by_customer: boolean
  blocked_by_shop: boolean
}

/*
 * The list as the page holds it: the filter it was read with, the rows newest message first, and the
 * cursor of the next older page (null at the end of the list).
 */
export type ConversationList = {
  filter: InboxFilter
  items: ShopConversation[]
  next: string | null
}

/*
 * The props the page has of its own (08 §2.5). A reload on a signal or a reconnect reads them with the
 * shared `chat` prop and the shared `current_shop` (its `status` says whether the shop can still answer,
 * and the page would not see a change of it otherwise), and on every other seller page `chat` alone
 * (`reloadProps`).
 */
export const INBOX_PROPS = [
  'filter',
  'conversations',
  'next_cursor',
  'conversation',
  'messages',
  'emails_stopped',
]

export function reloadProps(component: string): string[] {
  return component === INBOX_COMPONENT ? ['chat', 'current_shop', ...INBOX_PROPS] : ['chat']
}

const time = (row: ShopConversation) => Date.parse(row.last_message_at)

// The server's order: newest message first, the ID breaking a tie.
function newestFirst(a: ShopConversation, b: ShopConversation): number {
  const later = time(b) - time(a)
  if (later !== 0) return later
  if (a.id === b.id) return 0
  return a.id < b.id ? 1 : -1
}

/*
 * What to show for one conversation held twice: the row with the later message, the incoming one on
 * a tie (its flags are the newest), so an older answer never replaces a newer one; and "Seen" only
 * moves forward, as a read mark does.
 */
function laterRow(held: ShopConversation, incoming: ShopConversation): ShopConversation {
  const winner = time(held) > time(incoming) ? held : incoming
  return {
    ...winner,
    customer_read_at: laterTime(held.customer_read_at, incoming.customer_read_at),
  }
}

// Both lists, each conversation once, newest message first.
function union(
  held: readonly ShopConversation[],
  incoming: readonly ShopConversation[]
): ShopConversation[] {
  const byId = new Map(held.map((row) => [row.id, row]))
  for (const row of incoming) {
    const had = byId.get(row.id)
    byId.set(row.id, had === undefined ? row : laterRow(had, row))
  }
  return [...byId.values()].sort(newestFirst)
}

/*
 * The list's first page, read again (a signal, a reconnect). It is the truth for the part of the
 * list it covers, down to its last row, and the pages the member loaded below that stay as they were,
 * when the page reaches them:
 *
 * - another filter is another list, and replaces it;
 * - a first page with no next cursor holds the whole list, so it replaces what was held (a
 *   conversation that left the filter, such as one read under Unread, is gone), keeping the later
 *   of two rows for the same conversation;
 * - a page whose last row is held with the same `last_message_at` reaches the held list: a message
 *   only ever moves a conversation to the top, so every conversation between that row and the held
 *   rows below it is in the held list, whatever moved above. Then the page's rows stay and so do the
 *   held rows below its last one that it does not hold: those older than its last row (at its
 *   millisecond too, since the stored times are finer), which are the pages the member loaded and
 *   the rows a new message pushed out of the page. A held row that is newer than the page's last
 *   row and is not in it is gone from the list, and is dropped. The next cursor is the held list's
 *   own when rows below the page stay (they reach to where its cursor starts), else the page's;
 * - a page that does not reach the held list (after a long gap its last row is one that has changed,
 *   so conversations between it and the held rows may be missing, and the held rows are stale)
 *   replaces the list, with the later of two rows for the same conversation (so "Seen" never moves
 *   back), and the member loads the rest again.
 */
export function withFirstPage(held: ConversationList, fresh: ConversationList): ConversationList {
  if (held.filter !== fresh.filter) return fresh
  const had = new Map(held.items.map((row) => [row.id, row]))
  const first = fresh.items.map((row) => {
    const earlier = had.get(row.id)
    return earlier === undefined ? row : laterRow(earlier, row)
  })
  first.sort(newestFirst)
  if (fresh.next === null) return { filter: fresh.filter, items: first, next: null }
  // A page that replaces the list still carries "Seen" forward, as a merged page does.
  const replaced = { filter: fresh.filter, items: first, next: fresh.next }
  const last = fresh.items[fresh.items.length - 1]
  if (last === undefined) return replaced
  const lastHeld = had.get(last.id)
  if (lastHeld === undefined || lastHeld.last_message_at !== last.last_message_at) return replaced
  const inPage = new Set(fresh.items.map((row) => row.id))
  const below = held.items.filter((row) => !inPage.has(row.id) && time(row) <= time(last))
  return {
    filter: fresh.filter,
    items: [...first, ...below].sort(newestFirst),
    next: below.length > 0 ? held.next : fresh.next,
  }
}

/*
 * The open conversation's own row, read again with the page (`conversation`), joins a list that holds
 * it: the row below the first page that was read from a loaded page has no fresh first page to
 * bring its new state (a read mark does not move `last_message_at`, so it never enters the first
 * page), and would keep its dot while the sidebar says otherwise. It is the later of the two rows
 * (`laterRow`), and under Unread it is dropped once that row is not unread, as a first page without
 * it drops it. It is never added to a list that does not hold it: the page says it opens "from its own
 * row" then, and the list shows what the first page and "Load more" gave it.
 */
export function withOpenRow(
  held: ConversationList,
  row: ShopConversation | null
): ConversationList {
  if (row === null) return held
  const at = held.items.findIndex((item) => item.id === row.id)
  if (at === -1) return held
  const merged = laterRow(held.items[at], row)
  const items = [...held.items]
  if (held.filter === 'unread' && !merged.unread) items.splice(at, 1)
  else items[at] = merged
  return { ...held, items }
}

/*
 * The tag a row shows after the name when its conversation started from the cart or the checkout and
 * has no card ("From the cart", "From checkout"); null otherwise, since a card, which is a photo, an
 * order number or a title, says what the conversation is about by itself (08 §4.3 `InboxList`).
 */
export function rowTag(row: ShopConversation): 'cart' | 'checkout' | null {
  if (row.latest_item !== null) return null
  return row.started_from === 'cart' || row.started_from === 'checkout' ? row.started_from : null
}

/*
 * An older page, read with the cursor `used` ("Load more"). It joins only while that cursor is still
 * the list's next one: a read that moved it (or replaced the list) has made this answer old, and
 * it is dropped. A conversation already held, one a new message has moved to the top meanwhile,
 * is kept once, in its newer form.
 */
export function withMore(
  held: ConversationList,
  used: string,
  page: { items: ShopConversation[]; next: string | null }
): ConversationList {
  if (held.next !== used) return held
  return { filter: held.filter, items: union(held.items, page.items), next: page.next }
}

// ---- blocks (docs/08 §3.1 "The ⋮ menu, blocks and emails in chat"; chat part C6) ---------------

// Which side's block stands, as the shop reads it: `own` is the shop's, the one a member can lift.
export type ShopBlocks = { own: boolean; other: boolean }

export function blocksOf(
  row: Pick<ShopConversation, 'blocked_by_shop' | 'blocked_by_customer'>
): ShopBlocks {
  return { own: row.blocked_by_shop, other: row.blocked_by_customer }
}

/*
 * What the page holds after a 403 `CHAT_BLOCKED`, by its `blocked_by` (docs/06 §13.8 "Blocking"): the
 * answer names the shop's own block when both stand, so the customer's alone means that the shop's
 * does not.
 */
export function blocksRefused(held: ShopBlocks, by: BlockedBy): ShopBlocks {
  return by === 'shop' ? { ...held, own: true } : { own: false, other: true }
}

/*
 * What a send or a mark was refused for, which the page keeps until its props say otherwise: a 503
 * `PROVIDER_UNAVAILABLE` (chat is paused for every shop) or a 403 `SHOP_NOT_ACTIVE` (this shop is not).
 */
export type Refusal = 'paused' | 'shop_inactive'

/*
 * What replaces the composer, or null while the shop can answer (docs/08 §3.1 "Chat", key states):
 * "Chat is paused." while chat is off or after a 503 `PROVIDER_UNAVAILABLE`, which wins since the
 * switch is for every shop; the suspended shop's own words; and, for the other statuses a member
 * can open the page in without being able to answer (`messagesReplyable`), or after a 403
 * `SHOP_NOT_ACTIVE`, a plain "can't answer right now". Last a block, in the order of the server's
 * checks, and of two the shop's own first (`blockNote`; chat part C6).
 */
export type ComposerNote = 'paused' | 'suspended' | 'not_active' | 'own_block' | 'other_block'

export function composerNote(input: {
  chatEnabled: boolean
  closed: Refusal | null
  status: string
  blocks: ShopBlocks
}): ComposerNote | null {
  if (!input.chatEnabled || input.closed === 'paused') return 'paused'
  if (input.status === 'suspended') return 'suspended'
  if (!messagesReplyable(input.status) || input.closed === 'shop_inactive') return 'not_active'
  const block = blockNote(input.blocks)
  if (block === null) return null
  return block === 'own' ? 'own_block' : 'other_block'
}

/*
 * Whether the page's props end a refusal (`Refusal`): a page that Inertia applied after the refusal
 * (`fresh`: the page's props are another object than the ones the refusal came under, which an applied
 * reload or visit brings and an answer Inertia did not apply does not) says chat is on again
 * (`chatEnabled`, for `paused`) or the shop's `status` can answer again (`messagesReplyable`, for
 * `shop_inactive`). The props alone cannot tell a fresh `true` from the stale one the refusal came
 * under, since Inertia keeps an equal prop as the same object, so what is fresh is the whole props
 * object: a read that was already on its way when the refusal came may end it too, and the next send
 * is refused again if it was wrong.
 *
 * `answered` is what the answer to a call of the page's own said (chat part C6): a block set, lifted
 * or met by a send, or the shop's emails on again. Any fresh props end it, since they say the same
 * themselves, and there `fresh` is stricter: props that a read brought which began after the answer
 * (`useInboxAnswer`).
 */
export function refusalEnds(
  input:
    | { refusal: Refusal; fresh: boolean; chatEnabled: boolean; status: string }
    | { refusal: 'answered'; fresh: boolean }
): boolean {
  if (!input.fresh) return false
  if (input.refusal === 'answered') return true
  return input.refusal === 'paused' ? input.chatEnabled : messagesReplyable(input.status)
}

// ---- the read marks of the open thread (docs/09 §13.12 rules 7 and 16) -------------------------

// What became of a read mark: `offline` is no answer, which is asked again at the next chance.
export type MarkAnswer = 'marked' | 'refused' | 'offline'

export type ReadMarks = {
  // The thread as it stands: sends the one mark that is owed, if any. `poll` is false for the mark
  // that opening the chat owes, the member's own act, and true for every later one.
  look: (now: {
    messages: readonly Pick<ChatMessage, 'id' | 'side'>[]
    unread: boolean
    visible: boolean
    send: (messageId: string, poll: boolean) => Promise<MarkAnswer>
  }) => void
  // "Mark as unread" was pressed: no mark from now on. Resolves once none is on its way.
  hold: () => Promise<void>
  // That call failed: the marks go on, at the next look.
  release: () => void
}

/*
 * The read marks of one open thread, made with it (chat parts C2 and C6; T-UI-082). Each message is
 * asked for once, so a refused mark is never asked again and nothing loops.
 *
 * - The first look is the chat as it opened. Read to its end, it owes nothing. Unread, it owes the
 *   opening's mark, which names the newest row of either side, a card too: a member can have marked
 *   the chat as unread while its last word is the shop's own, and a mark that waits for a customer's
 *   message would leave it unread for good. Every later mark names the customer's newest message only.
 * - So a chat that somebody marks as unread while it is open here gets no mark for the messages it
 *   had, and stays unread until it is opened again or the customer writes.
 * - A mark that landed after "Mark as unread" would take the unread away for every member. So `hold`
 *   lets no mark start, and waits for those on their way before the call goes.
 */
export function createReadMarks(): ReadMarks {
  // The newest message asked for: undefined until the first look, null when none has been.
  let marked: string | null | undefined
  let opening = false
  let held = false
  const running = new Set<Promise<void>>()

  return {
    look({ messages, unread, visible, send }) {
      if (marked === undefined) {
        const newest = messages[messages.length - 1]
        marked = unread || newest === undefined ? null : newest.id
        opening = unread
      }
      if (held) return
      const first = opening
      const target = messageToMark(messages, marked, visible, first ? 'either' : 'customer')
      if (target === null) return
      marked = target
      opening = false
      const mark: Promise<void> = send(target, !first).then((answer) => {
        running.delete(mark)
        // The network failed: ask again at the next chance, a new message or the tab shown again.
        if (answer !== 'offline' || marked !== target) return
        marked = null
        opening = first
      })
      running.add(mark)
    },
    async hold() {
      held = true
      await Promise.all(running)
    },
    release() {
      held = false
    },
  }
}

// ---- the calls of the menu, the note and the line about the emails (docs/08 §3.1) ---------------

/*
 * What a refused call shows on the seller's page, by the table of docs/08 §3.1: the sign-in page
 * (`useApiMutation` visits it), "Chat is paused.", the wait next to the button (`retryIn`), or
 * "That didn't work. Check your connection and try again." for the rest, no answer among it.
 */
export type ShopCallShows = 'sign_in' | 'paused' | 'wait' | 'failed'

export function shopCallShows(answer: 'offline' | { code: string }): ShopCallShows {
  if (answer === 'offline') return 'failed'
  if (answer.code === 'UNAUTHENTICATED') return 'sign_in'
  if (answer.code === 'PROVIDER_UNAVAILABLE') return 'paused'
  return answer.code === 'RATE_LIMITED' ? 'wait' : 'failed'
}
