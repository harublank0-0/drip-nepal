import type { ChatClosed, GuestStep, Refusal } from './guest_chat.js'

/*
 * The rules of the ⋮ menu and of a blocked chat that need no browser (docs/08 §3.1 "The ⋮ menu,
 * blocks and emails in chat"; docs/09 §13.12 rule 16; chat part C6; T-UI-080), for the customer's
 * window and for the seller's thread.
 */

// ---- the notes -----------------------------------------------------------------------------

// Of two blocks the reader's own first: the one they can lift.
export type BlockNote = 'own' | 'other'

export function blockNote(blocks: { own: boolean; other: boolean }): BlockNote | null {
  if (blocks.own) return 'own'
  return blocks.other ? 'other' : null
}

// What takes the composer's place in the window, in the order of the server's checks: the block last.
export type WindowNote = ChatClosed | BlockNote

export function windowNote(
  closed: ChatClosed | null,
  blocks: { own: boolean; other: boolean }
): WindowNote | null {
  return closed ?? blockNote(blocks)
}

// "Ram T." loses its full stop where the sentence's own follows; also "राम था."
export function nameBeforeStop(name: string): string {
  const shorter = name.trimEnd().replace(/\.$/, '')
  return shorter === '' ? name : shorter
}

// ---- the items of the menus, in their order; none where the button is left out -------------

export type CustomerMenuItem = 'stop_emails' | 'start_emails' | 'block' | 'unblock'
export type ShopMenuItem = 'mark_unread' | 'block' | 'unblock'

// Only while a chat is on the screen: not on a new chat, in a guest's steps, or while chat is paused.
export function customerMenu(state: {
  // The window's first read has ended, with a chat or without one.
  ready: boolean
  conversationId: string | null
  step: GuestStep
  paused: boolean
  ownBlock: boolean
  emailsStopped: boolean
}): readonly CustomerMenuItem[] {
  if (!state.ready || state.conversationId === null) return []
  if (state.step !== 'question' || state.paused) return []
  return [
    state.emailsStopped ? 'start_emails' : 'stop_emails',
    state.ownBlock ? 'unblock' : 'block',
  ]
}

export function shopMenu(state: { paused: boolean; ownBlock: boolean }): readonly ShopMenuItem[] {
  if (state.paused) return []
  return ['mark_unread', state.ownBlock ? 'unblock' : 'block']
}

// ---- who has blocked, as the window knows it -----------------------------------------------

export type BlockedBy = 'customer' | 'shop'

// The side that a 403 `CHAT_BLOCKED` names; null for any other refusal.
export function blockedBy(problem: { code: string; blocked_by?: unknown }): BlockedBy | null {
  if (problem.code !== 'CHAT_BLOCKED') return null
  return problem.blocked_by === 'customer' ? 'customer' : 'shop'
}

// The members of a row of `listMyConversations` that the menu and the notes need.
export type BlockRow = {
  blocked_by_customer: boolean
  blocked_by_shop: boolean
  emails_stopped: boolean
}

/*
 * `row` is what the window takes for the chat's row. `refusedByShop` is a refusal that named the
 * shop: its block can be on another of the customer's chats with it, which this chat's row does
 * not say. `turn` counts what was learned otherwise than by a read, so that a read that began
 * before it is known to be older.
 */
export type ChatBlocks = { row: BlockRow; refusedByShop: boolean; turn: number }

export const NOT_BLOCKED: ChatBlocks = {
  row: { blocked_by_customer: false, blocked_by_shop: false, emails_stopped: false },
  refusedByShop: false,
  turn: 0,
}

export type BlockEvent =
  // A read of the row, and the turn at which it began.
  | { type: 'read'; row: BlockRow; turn: number }
  // A call of the menu worked: the member that it set.
  | { type: 'answered'; change: Partial<BlockRow> }
  // A start, a send or an upload was refused with 403 `CHAT_BLOCKED`.
  | { type: 'refused'; by: BlockedBy }
  // The chat was dropped, or another one takes its place.
  | { type: 'gone' }

// Whether something was learned since a read began: its row is then older than what shows.
export function readIsOld(blocks: ChatBlocks, turn: number): boolean {
  return blocks.turn !== turn
}

/*
 * A refusal that names the customer counts until the next read. One that names the shop stays
 * beside a read that says "not blocked", until a read has said "blocked": from then on the reads
 * alone decide.
 */
export function blockAfter(blocks: ChatBlocks, event: BlockEvent): ChatBlocks {
  switch (event.type) {
    case 'read': {
      if (readIsOld(blocks, event.turn)) return blocks
      const { row } = event
      return {
        ...blocks,
        row: {
          blocked_by_customer: row.blocked_by_customer,
          blocked_by_shop: row.blocked_by_shop,
          emails_stopped: row.emails_stopped,
        },
        refusedByShop: blocks.refusedByShop && !row.blocked_by_shop,
      }
    }
    case 'answered':
      return { ...blocks, row: { ...blocks.row, ...event.change }, turn: blocks.turn + 1 }
    case 'refused':
      return event.by === 'customer'
        ? { ...blocks, row: { ...blocks.row, blocked_by_customer: true }, turn: blocks.turn + 1 }
        : { ...blocks, refusedByShop: true, turn: blocks.turn + 1 }
    case 'gone':
      return { ...NOT_BLOCKED, turn: blocks.turn + 1 }
  }
}

// The two blocks as the customer's window sees them.
export function windowBlocks(blocks: ChatBlocks): { own: boolean; other: boolean } {
  return {
    own: blocks.row.blocked_by_customer,
    other: blocks.row.blocked_by_shop || blocks.refusedByShop,
  }
}

// ---- what a refused call of the menu shows (docs/08 §3.1, the table) -------------------------

/*
 * - `signed_out`: a signed-in customer's window asks to sign in again;
 * - `lost`: a guest's chat is not open in this browser any more;
 * - `paused`: the note of a paused chat, and the button goes;
 * - `wait`: the wait of a 429;
 * - `show_address`: a guest has to show first that the address is theirs, "Get a code";
 * - `failed`: anything else, no answer among it: "That didn't work. …".
 */
export type MenuShows = 'signed_out' | 'lost' | 'paused' | 'wait' | 'show_address' | 'failed'

export function menuShows(input: { answer: 'offline' | Refusal; guest: boolean }): MenuShows {
  const { answer, guest } = input
  if (answer === 'offline') return 'failed'
  switch (answer.code) {
    case 'UNAUTHENTICATED':
      return guest ? 'lost' : 'signed_out'
    case 'NOT_FOUND':
      return guest ? 'lost' : 'failed'
    case 'PROVIDER_UNAVAILABLE':
      return 'paused'
    case 'RATE_LIMITED':
      return 'wait'
    case 'EMAIL_NOT_VERIFIED':
      return guest ? 'show_address' : 'failed'
    default:
      return 'failed'
  }
}
