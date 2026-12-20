/*
 * When a page reads the shared `chat` prop again after a chat window (docs/08 §2.2 "Chat on these
 * pages", §2.7; docs/09 §13.12 rule 12; chat part C3; `T-UI-072`). Pure, so it is tested without a
 * browser; `inertia/lib/read_chat.ts` makes the read and `ChatLauncher` owns one of these.
 *
 * The header's "Messages" link and its dot follow `chat.has_conversations` and `chat.unread`, which
 * a window changes: a message sent, a shop message marked read, or an email code that opened a
 * guest's chats. The window tells the launcher when that happens (`changed`), and the launcher
 * reads once when the window has closed, never when nothing changed. A request outlives its
 * window, so a change that is told after the window has closed is read at once, as its own read.
 * A window that closes to follow a link reads nothing: the page is going away and the next one has
 * the prop, and neither does a launcher that has left the page (`stop`).
 */
export type ChatReads = {
  // The launcher is on the page, or has left it: nothing is read for a launcher that is not.
  start(): void
  stop(): void
  // The window opened.
  opened(): void
  // The window is gone: one read when something changed in it, none when the page is going away.
  closed(input: { leaving: boolean }): void
  // The chats changed: owed at the close while a window is open, read at once when none is.
  changed(): void
}

export function createChatReads(read: () => void): ChatReads {
  let running = false
  let open = false
  let owed = false
  return {
    start() {
      running = true
    },
    stop() {
      running = false
      open = false
      owed = false
    },
    opened() {
      open = true
    },
    closed({ leaving }) {
      open = false
      const due = owed
      owed = false
      if (due && !leaving && running) read()
    },
    changed() {
      if (!running) return
      if (open) owed = true
      else read()
    },
  }
}

/*
 * Whether a read's answer is the page that asked for it: its address has the same path as the
 * page's, whatever its query or hash. A read of the page's own address can be answered by another
 * page when it is redirected: the sign-in page when the session has ended, the product's new
 * address when its slug changed. Inertia puts such an answer in the page's place, also for a
 * background read, so a read that is not this page's own is dropped (`readChat`). `answerUrl` is
 * the page object's `url`, a path and a query, or an address.
 */
export function staysOnPage(pathname: string, answerUrl: string): boolean {
  try {
    return new URL(answerUrl, 'http://page.invalid').pathname === pathname
  } catch {
    return false
  }
}

/*
 * `openOnMount` of a launcher is acted on once: the first time it is true. A launcher makes one of
 * these, and asks it each time the prop is read, so a window that has closed, or a render that
 * comes later, opens nothing. The list gives `openOnMount` only while it holds the chat to open and
 * forgets that after it has drawn (`ConversationList`), so a row that comes back is a new launcher
 * that is never given it. It is in this file, which the launcher imports already, so that no rule
 * of the two pages of chat's emails (`chat_link.ts`) goes into the bundle of every shop page
 * (chat part C4; T-UI-076).
 */
export function createOpenOnce(): (openOnMount: boolean) => boolean {
  let done = false
  return (openOnMount) => {
    if (!openOnMount || done) return false
    done = true
    return true
  }
}
