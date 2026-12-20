import type { Refusal } from './guest_chat.js'

/*
 * The rules of the two pages that chat's emails link, and of the chat that opens by itself after
 * the press (docs/08 §3.1 "The pages of chat's emails", §4.3 `ChatLauncher`; docs/09 §13.12
 * rule 14; 02 J-21 step 9, J-22 step 10; chat part C4; T-UI-076). The pages
 * (`inertia/pages/storefront/chat_link.tsx`, `chat_emails.tsx`) and the list of `/messages` only
 * draw and send what these say. Nothing here reads the page, the network or the clock.
 */

// ---- what a refused press shows ------------------------------------------------------------

/*
 * What a refused press on the page of the link shows (`openChatLink`):
 * - `cookies`: the press went again once and was refused again as a 401 or a stale 403, which says
 *   that the browser keeps no cookies (`PressTrail.cookies` of `guestPress`);
 * - `wait`: 429, which the button's own wait shows;
 * - `paused`: chat was switched off between the page and the press (503);
 * - `read_again`: 404, the one answer for a link that ran out, a chat that is gone or one that is
 *   not this caller's, so the page reads its own state again;
 * - `failed`: anything else, and no answer at all (the network, a timeout, a failure of the
 *   server). A press is safe to make again, so the button stays.
 */
export type OpenShows = 'wait' | 'cookies' | 'paused' | 'read_again' | 'failed'

export function openShows(answer: 'offline' | Refusal, cookies: boolean): OpenShows {
  if (cookies) return 'cookies'
  if (answer === 'offline') return 'failed'
  switch (answer.code) {
    case 'RATE_LIMITED':
      return 'wait'
    case 'PROVIDER_UNAVAILABLE':
      return 'paused'
    case 'NOT_FOUND':
      return 'read_again'
    default:
      return 'failed'
  }
}

/*
 * What a refused press on the page of the stop link shows (`setChatEmails`): `wait` for a 429;
 * `not_open` for a 404, a link that does not verify or whose chat or shop is gone, which says that
 * the link does not work any more and takes the button away; `failed` for anything else, a stale
 * page that was sent once more and refused again included. The operation takes no session and no
 * cookie and answers while chat is off, so it has no `paused` and no `cookies`.
 */
export type StopShows = 'wait' | 'not_open' | 'failed'

export function stopShows(answer: 'offline' | Refusal): StopShows {
  if (answer === 'offline') return 'failed'
  if (answer.code === 'RATE_LIMITED') return 'wait'
  return answer.code === 'NOT_FOUND' ? 'not_open' : 'failed'
}

// ---- the token and the state of each page ----------------------------------------------------

/*
 * The token of a page's own address, `/messages/open/{token}` or `/messages/emails/{token}`: it is
 * no prop, so a page reads it from the URL that the server and the browser render alike, as
 * `/verify-email` does. Null for any other address, and for a longer path under the page's.
 */
export function tokenOf(url: string, page: 'open' | 'emails'): string | null {
  const found = new RegExp(String.raw`^/messages/${page}/([^/?#]+)(?:[?#]|$)`).exec(url)
  if (found === null) return null
  try {
    return decodeURIComponent(found[1])
  } catch {
    return null
  }
}

export type LinkState = 'ready' | 'sign_in' | 'other_account' | 'paused' | 'not_open'

/*
 * What the page of the link shows. The server's `state` stands, with two exceptions that both end
 * in `not_open`: a `ready` page whose press was answered 404 and which read its state again
 * (`refused`) and still says `ready`; and a state that names a shop when the page holds no name.
 * "This link opens only this chat." is for a visitor without an account (`signedIn` false), in `ready`.
 */
export function linkShows(input: {
  state: LinkState
  shopName: string | null
  signedIn: boolean
  refused: boolean
}): { state: LinkState; only: boolean } {
  const { state, shopName, signedIn, refused } = input
  const namesNoShop = state !== 'not_open' && shopName === null
  const shown: LinkState = namesNoShop || (state === 'ready' && refused) ? 'not_open' : state
  return { state: shown, only: shown === 'ready' && !signedIn }
}

export type EmailsShows =
  | { state: 'not_open' }
  | { state: 'known'; side: 'customer' | 'shop'; shopName: string }

/*
 * What the page of the stop link shows: the known link with its side and the shop's name, or the
 * words that the link does not work any more, with no button. A press answered 404 (`refused`) and
 * a token that names no side or no shop come to the same.
 */
export function emailsShows(input: {
  state: 'known' | 'not_open'
  side: 'customer' | 'shop' | null
  shopName: string | null
  refused: boolean
}): EmailsShows {
  const { state, side, shopName, refused } = input
  if (state !== 'known' || side === null || shopName === null || refused) {
    return { state: 'not_open' }
  }
  return { state: 'known', side, shopName }
}

// ---- the chat that opens by itself -------------------------------------------------------------

/*
 * The chat to open after the press, kept in memory only: one value that a page sets before it
 * visits `/messages` and the list of that page takes, once. It is never in the address, a
 * fragment, the browser's storage or a `return_to`, since the ID would then be in the history
 * (docs/09 §13.12 rule 14). A store with listeners, so that the list reads it with
 * `useSyncExternalStore` (the server and the render that hydrates get no ID, as `useHydrated`
 * does), and a function and not a module variable, so that a test can make its own.
 */
export type ChatToOpen = {
  openNext: (conversationId: string) => void
  chatToOpen: () => string | null
  forgetChatToOpen: () => void
  subscribe: (listener: () => void) => () => void
}

export function createChatToOpen(): ChatToOpen {
  let next: string | null = null
  const listeners = new Set<() => void>()
  const set = (value: string | null) => {
    if (next === value) return
    next = value
    for (const listener of [...listeners]) listener()
  }
  return {
    openNext: (conversationId) => set(conversationId),
    chatToOpen: () => next,
    forgetChatToOpen: () => set(null),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/*
 * `openOnMount` of a launcher is acted on once: the first time it is true. A launcher makes one of
 * these, and asks it each time the prop is read, so a window that has closed, or a render that
 * comes later, opens nothing. The list gives `openOnMount` only while it holds the chat to open and
 * forgets that after it has drawn (`ConversationList`), so a row that comes back is a new launcher
 * that is never given it.
 */
export function createOpenOnce(): (openOnMount: boolean) => boolean {
  let done = false
  return (openOnMount) => {
    if (!openOnMount || done) return false
    done = true
    return true
  }
}

// How the press's visit to `/messages` ended: Inertia's own flags of a visit that another one cut short.
export type VisitEnd = { cancelled: boolean; interrupted: boolean }

// What it came to: the list's page (`listed`), another page that the reader went to (`left`), or none (`failed`).
export type VisitCame = 'listed' | 'left' | 'failed'

/*
 * What the end of the press's visit to `/messages` does to the chat to open, and what the page
 * says (docs/09 §13.12 rule 14):
 * - `left`: the reader started another visit, which cut this one short. The chat to open is
 *   forgotten and the page says nothing, since nothing failed;
 * - `listed`: the address is `/messages`. The list draws the chat to open and forgets it, but it
 *   may not be drawn (the 404 or 500 page, a list with no chats), so the chat to open is also
 *   forgotten when the next visit starts (`afterNextVisit`), and no later list opens it;
 * - `failed`: the page is still the link's (the connection was lost, or the page was refused). The
 *   chat to open is forgotten, and the page says that it did not work and lets the press be made
 *   again.
 * The address, the memory and the router are passed in, so these orders run without a browser.
 */
export function afterVisit(input: {
  end: VisitEnd
  path: string
  forgetChatToOpen: () => void
  afterNextVisit: (forget: () => void) => void
}): VisitCame {
  const { end, path, forgetChatToOpen, afterNextVisit } = input
  if (end.cancelled || end.interrupted) {
    forgetChatToOpen()
    return 'left'
  }
  if (path === '/messages') {
    afterNextVisit(forgetChatToOpen)
    return 'listed'
  }
  forgetChatToOpen()
  return 'failed'
}
