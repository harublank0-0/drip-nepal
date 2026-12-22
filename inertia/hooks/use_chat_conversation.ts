import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  NOT_BLOCKED,
  blockAfter,
  customerMenu,
  readIsOld,
  windowBlocks,
  windowNote,
  type BlockEvent,
  type BlockedBy,
} from '@shared/ui/chat_block'
import {
  CATCH_UP_EVERY_MS,
  EMPTY_THREAD,
  askingAbout,
  chatFailure,
  laterTime,
  messageToMark,
  readsByTimer,
  withNewest,
  withOlder,
  withSent,
  type ChatEntry,
  type ChatMessage,
  type Thread,
} from '@shared/ui/chat_thread'
import {
  conversationToOpen,
  guestMeaning,
  newChatThere,
  readsOnShow,
  startedThread,
  stillOpen,
  type ChatClosed,
  type GuestNotice,
  type Held,
  type StartFailure,
  type WindowChange,
} from '@shared/ui/guest_chat'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useChatMenu } from '~/hooks/use_chat_menu'
import { useChatPhotos } from '~/hooks/use_chat_photos'
import { useChatSend, type StartAnswer } from '~/hooks/use_chat_send'
import { useGuestSteps } from '~/hooks/use_guest_steps'
import { useLiveChannel } from '~/hooks/use_live_channel'
import type { ApiOutcome } from '~/lib/api'
import { listConversations, listMessages, markRead, pageOf } from '~/lib/chat_calls'
import { customerPhotoCalls } from '~/lib/chat_photo_calls'
import { pressIo } from '~/lib/guest_press'

/*
 * The customer's side of one conversation in the chat window (docs/08 §4.3 `ChatWindow`; docs/09
 * §13.12 rules 5, 7, 8 and 13; chat part C2): what it reads and marks read, what it follows, and
 * the thread. What it writes, the message in the field, is `useChatSend`, and the calls of the ⋮
 * menu are `useChatMenu`; only this hook calls them: the window has one hook. The window is keyed
 * by its entry, so everything here starts again for another entry, and its unmounting aborts every
 * read in flight and drops what they bring.
 *
 * - On open it reads the customer's conversation with the shop (`listMyConversations` with
 *   `shop_slug`, for its `id` and `shop_read_at`, "Seen"), then its newest messages
 *   (`listConversationMessages`). With no conversation yet the thread is empty and the entry's
 *   item is shown as "Asking about". The reads are JSON reads of the page, never user-initiated.
 * - It follows `chat/conversations/{id}` and reads the newest page on a `message` signal (unless
 *   it already holds that message), the conversation again on a `read` or a `blocked` signal, and
 *   both after a reconnect, which the hook (`useLiveChannel`) reports. Once the channel first goes live it
 *   reads both once more, so an answer sent between the first read and the subscribe is not
 *   missed; that covers a conversation made by the first send too, which starts being followed
 *   the moment it exists.
 * - While the channel is not live (`failed` or `retrying`: a refused subscribe, a stream that is
 *   down or cannot open) and the tab is visible, it reads both every 30 seconds (`readsByTimer`,
 *   `CATCH_UP_EVERY_MS`); the window closing, the channel going live or the tab hiding stops it.
 * - Reads overlap and can answer in any order; the list is a union (`withNewest`, `withOlder`),
 *   so an older answer never replaces a newer one, a refetch of the newest page never drops the
 *   older pages or a message just sent, and at most one read of each kind is in flight (another
 *   signal meanwhile asks for one more after it).
 * - A shop message newer than the customer's mark, in a visible tab, is marked read with
 *   `X-Poll: 1` (the window did it by itself). A message is asked for once: a refused mark is
 *   not asked again, and a 503 while chat is paused turns the window to "Chat is paused".
 *
 * A page without a signed-in user has a guest's window (docs/09 §13.12 rule 14; chat part C3;
 * T-UI-075). It opens with the same first list, which a guest answers 401 when its browser has no
 * chats, and the composer shows once that has answered, so nothing is sent before it. A chat that
 * the server no longer gives this browser (401 or 404) is dropped with its messages, its channel
 * and its timer, the typed text kept (`dropChat`). While it holds a conversation, a guest's window
 * reads it again each time its tab is shown. An answer is for the chat that was open when it was
 * asked for: one that comes after the chat was dropped or another took its place changes nothing
 * (`stillOpen`). The steps are `useGuestSteps`.
 *
 * Every change of the chats is told to the launcher, which reads the header's `chat` prop again
 * for it (`onChats`: a message sent, a shop message marked read, a right code), also when the
 * window has closed.
 *
 * A message's photos (chat part C5; docs/09 §13.12 rules 13 and 15) are `useChatPhotos`, which this
 * hook only wires: it gives it the customer's calls (a guest's upload and finish through
 * `guestPress`), the open conversation once the first read has settled it, and the photos the
 * launcher held. A photo call's 401, 404 or 403 `SHOP_NOT_ACTIVE` comes with the chat it was for,
 * and does what a send's would only while that chat is still the open one (`stillOpen`). Every
 * change of the open conversation, `dropChat` included, drops them.
 *
 * Blocks and the emails about the chat (chat part C6; docs/09 §13.12 rule 16; T-UI-080) are three
 * members of the conversation's row, kept as `ChatBlocks`: a read sets them unless it began before
 * the last answer to the menu or the last refusal, and is then made once more (`blockAfter`).
 */
type Refused = Extract<ApiOutcome<unknown>, { ok: false }>

export type { GuestNotice, StartAnswer, StartFailure }
export type ChatPhase = 'loading' | 'ready' | 'failed' | 'signed_out'

// Reads in flight, per conversation: a read of a chat that is gone must not swallow the first of the next.
const freshReading = () => ({
  newest: false,
  newestAgain: false,
  listing: false,
  listingAgain: false,
})

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener('visibilitychange', notify)
  return () => document.removeEventListener('visibilitychange', notify)
}
const isVisible = () => document.visibilityState === 'visible'
const serverVisible = () => true

export function useChatConversation(
  entry: ChatEntry,
  options: {
    signedIn: boolean
    // What the launcher kept of an earlier window on this page, and where this one keeps its own.
    held: Held | null
    onHold: (held: Held | null) => void
    // A message was sent, or a start was answered: told to the launcher, also after the window closed.
    onChange: (change: WindowChange) => void
    // The chats changed, so the header's `chat` prop is read again (a message was sent, a shop
    // message was marked read, an email code opened chats): told also after the window closed.
    onChats: () => void
  }
) {
  const { signedIn, held, onHold, onChange, onChats } = options
  const shopSlug = entry.shopSlug
  const knownId = 'conversationId' in entry ? entry.conversationId : null
  // Where a chat that is gone leaves the window: the question's words, or the row's own.
  const lostNotice: GuestNotice = knownId === null ? 'lost' : 'lost_row'

  const mutation = useApiMutation({ signInOnUnauthenticated: false })
  // A request of the email-code steps runs (`ContinueChat` says so): Back and Escape wait for it.
  const [codeBusy, setCodeBusy] = useState(false)
  // A start was refused by a block in a chat that this window has not open: its chats are read again.
  const [opening, setOpening] = useState(false)
  const guest = useGuestSteps(mutation.pending || codeBusy || opening)
  const { go: goStep } = guest
  const [phase, setPhase] = useState<ChatPhase>('loading')
  const [conversation, setConversation] = useState<{
    id: string
    shopReadAt: string | null
  } | null>(null)
  const [thread, setThread] = useState<Thread>(EMPTY_THREAD)
  const [closed, setClosed] = useState<ChatClosed | null>(null)
  const [notice, setNotice] = useState<GuestNotice | null>(null)
  // Whether a conversation was on the screen when the notice came: its list then reads the notice out.
  const [noticeListShown, setNoticeListShown] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [earlier, setEarlier] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [sent, setSent] = useState(false)
  // Who has blocked the chat, and whether its emails are stopped.
  const [blocks, setBlocks] = useState(NOT_BLOCKED)
  const visible = useSyncExternalStore(subscribeVisibility, isVisible, serverVisible)

  const session = useRef<AbortController | null>(null)
  // The conversation being read and followed, as the callbacks need it between renders.
  const openId = useRef<string | null>(null)
  const heldIds = useRef<ReadonlySet<string>>(new Set())
  const marked = useRef<string | null>(null)
  const caughtUp = useRef<string | null>(null)
  const reading = useRef(freshReading())
  const wasVisible = useRef(visible)
  // The shop's conversations that the window last saw: what a code that "opened" something is compared with.
  const seenRows = useRef<Set<string>>(new Set())
  // A right code was entered: a row's window then opens the shop's newest chat if its own is gone.
  const codeVerified = useRef(false)
  // The chat that was open when that code was entered: it opens again when the list holds it.
  const openBeforeCode = useRef<string | null>(null)
  // `blocks` as the callbacks need it between renders: a read notes its `turn` as it begins.
  const latestBlocks = useRef(NOT_BLOCKED)

  const conversationId = conversation === null ? null : conversation.id

  useEffect(() => {
    heldIds.current = new Set(thread.messages.map((message) => message.id))
  }, [thread.messages])

  const learnBlocks = useCallback((event: BlockEvent) => {
    latestBlocks.current = blockAfter(latestBlocks.current, event)
    setBlocks(latestBlocks.current)
  }, [])

  // Nothing of the chat on the screen is left, and the reads on their way are forgotten.
  const letGo = useCallback(() => {
    openId.current = null
    marked.current = null
    caughtUp.current = null
    heldIds.current = new Set()
    reading.current = freshReading()
    setConversation(null)
    setThread(EMPTY_THREAD)
    setRefreshFailed(false)
    setEarlier('idle')
    learnBlocks({ type: 'gone' })
  }, [learnBlocks])

  /*
   * The chat is not this browser's any more (somebody signed in here, its chats were closed, or it
   * went to its email's owner or into an account): the messages go at once, the channel and the
   * timer let go (no conversation, nothing followed), the reads on their way are forgotten, and the
   * window is at the question again with the typed text kept and `notice` saying so.
   */
  const dropChat = useCallback(
    (next: GuestNotice | null) => {
      // A conversation on the screen means its list was there with its messages before the notice.
      const shown = openId.current !== null
      if (openId.current !== null) seenRows.current.delete(openId.current)
      letGo()
      setSent(false)
      setNotice(next)
      setNoticeListShown(shown)
      setPhase('ready')
      goStep({ type: 'to_question' })
    },
    [goStep, letGo]
  )

  // What a window with no chat says: nothing for a new one, the row's own words for a row, and "no chat under this email" once a code was right.
  const emptyNotice = useCallback((): GuestNotice | null => {
    if (signedIn) return null
    if (codeVerified.current) return knownId === null ? 'no_chat' : 'no_chat_row'
    return knownId === null ? null : lostNotice
  }, [knownId, lostNotice, signedIn])

  // What a refused read leaves: no chat (a guest's first list, or a chat that is gone) or a failed read.
  const readFailed = useCallback(
    (outcome: Refused, during: 'load' | 'refresh', first = false): 'none' | 'failed' => {
      if ('problem' in outcome) {
        if (!signedIn) {
          const meaning = guestMeaning(first ? 'first_list' : 'read', outcome.problem)
          if (meaning === 'no_chats' || meaning === 'lost') {
            // Opening, there was no chat on the screen to lose: only a row, or a code, has something to say.
            dropChat(during === 'refresh' ? lostNotice : emptyNotice())
            return 'none'
          }
        } else if (chatFailure(outcome.problem, 'read') === 'signed_out') {
          setPhase('signed_out')
          return 'failed'
        }
      }
      if (during === 'load') setPhase('failed')
      else setRefreshFailed(true)
      return 'failed'
    },
    [dropChat, emptyNotice, lostNotice, signedIn]
  )

  // The newest page, again: one read at a time, and a signal meanwhile asks for one more after it.
  const refreshNewest = useCallback(async () => {
    const id = openId.current
    const signal = session.current?.signal
    if (id === null || signal === undefined) return
    const mine = reading.current
    if (mine.newest) {
      mine.newestAgain = true
      return
    }
    mine.newest = true
    try {
      do {
        mine.newestAgain = false
        const outcome = await listMessages(id, null, signal)
        // A chat that was dropped meanwhile is not to come back with this answer.
        if (signal.aborted || !stillOpen(openId.current, id)) return
        if (outcome.ok) {
          const page = pageOf(outcome.data)
          setThread((current) => withNewest(current, page))
          setRefreshFailed(false)
        } else {
          readFailed(outcome, 'refresh')
        }
      } while (mine.newestAgain && stillOpen(openId.current, id))
    } finally {
      mine.newest = false
    }
  }, [readFailed])

  // The conversation's own row, again, for `shop_read_at` ("Seen" only moves forward), the blocks and
  // the switch of the emails.
  const refreshListing = useCallback(async () => {
    const id = openId.current
    const signal = session.current?.signal
    if (id === null || signal === undefined) return
    const mine = reading.current
    if (mine.listing) {
      mine.listingAgain = true
      return
    }
    mine.listing = true
    try {
      do {
        mine.listingAgain = false
        const { turn } = latestBlocks.current
        const outcome = await listConversations(shopSlug, signal)
        if (signal.aborted || !stillOpen(openId.current, id)) return
        if (outcome.ok) {
          seenRows.current = new Set(outcome.data.data.map((item) => item.id))
          const row = outcome.data.data.find((item) => item.id === id)
          if (row) {
            setConversation((current) =>
              current && current.id === row.id
                ? { id: current.id, shopReadAt: laterTime(current.shopReadAt, row.shop_read_at) }
                : current
            )
            learnBlocks({ type: 'read', row, turn })
            // It began before the last answer of the menu, so it says nothing of the blocks: once more.
            if (readIsOld(latestBlocks.current, turn)) mine.listingAgain = true
          } else {
            // A shop's block took the chat out of reach, or it is gone: what its messages answer says it.
            void refreshNewest()
          }
        } else {
          readFailed(outcome, 'refresh')
        }
      } while (mine.listingAgain && stillOpen(openId.current, id))
    } finally {
      mine.listing = false
    }
  }, [learnBlocks, readFailed, refreshNewest, shopSlug])

  const load = useCallback(
    async (signal: AbortSignal): Promise<'opened' | 'none' | 'failed' | 'stopped'> => {
      const { turn } = latestBlocks.current
      const listed = await listConversations(shopSlug, signal)
      if (signal.aborted) return 'stopped'
      if (!listed.ok) return readFailed(listed, 'load', true)
      const rows = listed.data.data
      seenRows.current = new Set(rows.map((item) => item.id))
      const id = conversationToOpen({
        knownId: openBeforeCode.current ?? knownId,
        afterCode: codeVerified.current,
        rows: rows.map((item) => item.id),
      })
      if (id === null) {
        learnBlocks({ type: 'gone' })
        setNotice(emptyNotice())
        setNoticeListShown(false)
        setPhase('ready')
        return 'none'
      }
      const row = rows.find((item) => item.id === id)
      const first = await listMessages(id, null, signal)
      if (signal.aborted) return 'stopped'
      if (!first.ok) return readFailed(first, 'load')
      const page = pageOf(first.data)
      openId.current = id
      // A conversation the customer has read to its end has nothing to mark.
      marked.current =
        row?.unread === false ? (page.messages[page.messages.length - 1]?.id ?? null) : null
      setConversation({ id, shopReadAt: row?.shop_read_at ?? null })
      if (row) learnBlocks({ type: 'read', row, turn })
      setThread((current) => withNewest(current, page))
      setNotice(null)
      setPhase('ready')
      return 'opened'
    },
    [emptyNotice, knownId, learnBlocks, readFailed, shopSlug]
  )

  /*
   * A write to the chat `asked` was refused by a block (403 `CHAT_BLOCKED`). Its note shows at once
   * and the row is read again. A start that knew of no chat (another tab made it) reads the shop's
   * chats as at the opening, and the one that opens has the note. False when no chat can show it:
   * the list holds none, or the chat it was for is gone by now.
   */
  async function refusedByBlock(by: BlockedBy, asked: string | null): Promise<boolean> {
    const signal = session.current?.signal
    if (signal === undefined || signal.aborted) return true
    if (asked !== null || openId.current !== null) {
      if (!stillOpen(openId.current, asked)) return false
      learnBlocks({ type: 'refused', by })
      void refreshListing()
      return true
    }
    learnBlocks({ type: 'refused', by })
    setOpening(true)
    const result = await load(signal)
    setOpening(false)
    if (result === 'stopped') return true
    goStep({ type: 'to_question' })
    return result !== 'none'
  }

  // The message's photos. A guest's upload and finish are presses, as the window's other writes.
  const photoCalls = useCallback(
    (id: string) =>
      customerPhotoCalls(
        id,
        signedIn ? null : pressIo(shopSlug, () => session.current?.signal.aborted ?? true)
      ),
    [signedIn, shopSlug]
  )
  const photos = useChatPhotos({
    calls: photoCalls,
    // Unknown until the first read has said which chat this is: the held photos wait for that.
    conversationId: phase === 'ready' || phase === 'signed_out' ? conversationId : undefined,
    held: held?.photos,
    // A refusal for a chat that is no longer open says nothing about the one on the screen.
    onSignedOut: (id) => {
      if (stillOpen(openId.current, id)) setPhase('signed_out')
    },
    onShopInactive: (id) => {
      if (stillOpen(openId.current, id)) setClosed('shop_inactive')
    },
    // The same question is `refusedByBlock`'s own.
    onBlocked: (id, by) => void refusedByBlock(by, id),
    onLost: (id) => {
      if (stillOpen(openId.current, id)) dropChat(lostNotice)
    },
  })

  // A start was answered: the window shows and follows the conversation its message is in.
  function landed(started: string, message: ChatMessage) {
    const previous = openId.current
    openId.current = started
    seenRows.current.add(started)
    setNotice(null)
    setConversation((current) =>
      current && current.id === started ? current : { id: started, shopReadAt: null }
    )
    // "Not blocked, emails on" until the row of a chat that is new here is read.
    if (previous !== started) learnBlocks({ type: 'gone' })
    if (previous !== null && previous !== started) {
      marked.current = null
      caughtUp.current = null
      reading.current = freshReading()
      setEarlier('idle')
    }
    // A guest's start can land in another conversation than the one on the screen (somebody else
    // signed in here meanwhile): the thread is then the new one's alone, never both.
    setThread((current) =>
      signedIn ? withSent(current, message) : startedThread(current, previous, started, message)
    )
    goStep({ type: 'to_question' })
    // Its card, and any earlier messages of a conversation that was reused.
    void refreshNewest()
  }

  // A message was sent into the open conversation: it joins the thread.
  function joined(message: ChatMessage) {
    setThread((current) => withSent(current, message))
  }

  // Called here, so that its one effect runs after the photos' and before the first read's.
  const { draft, setDraft, sendFailed, startFailure, send, startWithGuest } = useChatSend({
    entry,
    knownId,
    signedIn,
    held,
    onHold,
    onChange,
    onChats,
    mutation,
    guest,
    photos,
    session,
    openId,
    sent,
    setSent,
    setPhase,
    setClosed,
    lostNotice,
    dropChat,
    refusedByBlock,
    landed,
    joined,
  })

  const menu = useChatMenu({
    shopSlug,
    signedIn,
    conversationId,
    session,
    openId,
    answered: (change) => learnBlocks({ type: 'answered', change }),
    signedOut: () => setPhase('signed_out'),
    setClosed,
    lost: () => dropChat(lostNotice),
  })

  // A guest's window starts with the same first list as a customer's, whose answer it needs before
  // it can send: the answer may set the chat cookie, which a first message must be written under.
  useEffect(() => {
    const abort = new AbortController()
    session.current = abort
    // From a callback, so that nothing is set while the effect itself runs: the first read waits for the network.
    void Promise.resolve().then(() => load(abort.signal))
    // The session of a window that a code gave a new one (`freshSession`), else this one.
    return () => session.current?.abort()
  }, [load])

  // No channel once the customer is signed out: `events` would answer 400 for ever. Nor before a
  // conversation exists, nor once a guest's chat has been dropped (`conversation` is null then).
  const live = useLiveChannel(
    conversationId === null || phase === 'signed_out'
      ? null
      : `chat/conversations/${conversationId}`,
    {
      onSignal: (signal) => {
        if (signal.conversation_id !== openId.current) return
        if (signal.type === 'message') {
          if (!heldIds.current.has(signal.message_id)) void refreshNewest()
        } else if (signal.type === 'read' || signal.type === 'blocked') {
          void refreshListing()
        }
      },
      onReconnect: () => {
        void refreshNewest()
        void refreshListing()
      },
    }
  )

  // The first time its channel is live, read once more what the first read may have missed.
  useEffect(() => {
    if (live !== 'live' || conversationId === null || caughtUp.current === conversationId) return
    caughtUp.current = conversationId
    void refreshNewest()
    void refreshListing()
  }, [live, conversationId, refreshNewest, refreshListing])

  // A signal is lost while the channel is not live (a refused subscribe, a stream that is down or
  // cannot open), so the open window reads by itself, through the reads a signal makes, which never
  // overlap (`readsByTimer`). A tab shown again also reads, in the hook (`useLiveChannel`).
  const byTimer = readsByTimer({
    state: live,
    visible,
    following: phase !== 'signed_out' && conversationId !== null,
  })
  useEffect(() => {
    if (!byTimer) return
    const timer = window.setInterval(() => {
      void refreshNewest()
      void refreshListing()
    }, CATCH_UP_EVERY_MS)
    return () => window.clearInterval(timer)
  }, [byTimer, refreshNewest, refreshListing])

  // A guest's window with a conversation reads it again each time its tab is shown, also while the
  // channel is live: the stream outlives the browser's row, so a quiet channel says nothing, and the
  // read answers 401 or 404 once the chat is not this browser's, which `useLiveChannel` would not ask
  // (it reads on `visibilitychange` only in the state `failed`).
  useEffect(() => {
    const shown = visible && !wasVisible.current
    wasVisible.current = visible
    if (shown && readsOnShow({ signedIn, hasConversation: openId.current !== null })) {
      void refreshNewest()
    }
  }, [visible, signedIn, refreshNewest])

  // A shop message the customer is looking at is marked read; each message is asked for once. In a
  // guest's steps ("Get a code") the messages are not on the screen, so none is marked there.
  const step = guest.step
  useEffect(() => {
    if (conversationId === null || phase !== 'ready' || closed === 'paused') return
    if (step !== 'question') return
    const target = messageToMark(thread.messages, marked.current, visible)
    if (target === null) return
    marked.current = target
    const asked = session.current
    void markRead(conversationId, target).then((outcome) => {
      if (outcome.ok) {
        // The unread count of the header changed, whatever the window is by now.
        onChats()
        return
      }
      // A mark for a chat that is gone says nothing about the one on the screen.
      if (asked?.signal.aborted === true || !stillOpen(openId.current, conversationId)) return
      if ('offline' in outcome) {
        // The network failed: ask again at the next chance, which is a new message or the tab shown again.
        if (marked.current === target) marked.current = null
        return
      }
      if (!signedIn) {
        // A refused mark is never sent again; a chat that is gone is dropped.
        const meaning = guestMeaning('mark', outcome.problem)
        if (meaning === 'paused') setClosed('paused')
        else if (meaning === 'lost') dropChat(lostNotice)
        return
      }
      const failure = chatFailure(outcome.problem, 'mark')
      if (failure === 'paused') setClosed('paused')
      else if (failure === 'signed_out') setPhase('signed_out')
    })
  }, [
    conversationId,
    phase,
    step,
    closed,
    thread.messages,
    visible,
    signedIn,
    dropChat,
    lostNotice,
    onChats,
  ])

  // A new session for a window that is still open: what was asked before it is aborted, and its
  // answers change nothing, also when the same chat opens again.
  function freshSession(): AbortSignal | undefined {
    const old = session.current
    if (old === null || old.signal.aborted) return old?.signal
    old.abort()
    const next = new AbortController()
    session.current = next
    return next.signal
  }

  // The right code: the guest's conversation with this shop is read again and opens, or the question
  // comes back and says that the email has no chat with this shop (`load`). A chat that is open is
  // let go of first ("Get a code", chat part C6); it opens again when the list holds it, else the newest.
  async function openedByCode() {
    const before = openId.current
    const signal = freshSession()
    if (signal === undefined) return
    openBeforeCode.current = before
    if (before !== null) letGo()
    codeVerified.current = true
    // Nothing on the screen from before the code, so that a notice that comes now is a new one.
    setNotice(null)
    setPhase('loading')
    // The browser has chats under the email now, whichever shop they are with: the header's link.
    onChats()
    const result = await load(signal)
    if (result === 'stopped') return
    // The next message is a start again, unless this window has written into this very chat.
    if (openId.current !== before) setSent(false)
    goStep({ type: 'to_question' })
  }

  // Whether the shop has a chat for this browser that it did not have before the code: after a try
  // of a code that got no answer, the code may have been used, and a second try is refused though
  // the chats are open.
  async function chatIsThere(): Promise<boolean> {
    const signal = session.current?.signal
    if (signal === undefined) return false
    const outcome = await listConversations(shopSlug, signal)
    if (signal.aborted || !outcome.ok) return false
    return newChatThere({
      before: [...seenRows.current],
      now: outcome.data.data.map((row) => row.id),
    })
  }

  async function showEarlier() {
    const id = openId.current
    const cursor = thread.older
    const signal = session.current?.signal
    if (id === null || typeof cursor !== 'string' || signal === undefined) return
    if (earlier === 'loading') return
    setEarlier('loading')
    const outcome = await listMessages(id, cursor, signal)
    if (signal.aborted || !stillOpen(openId.current, id)) return
    if (!outcome.ok) {
      setEarlier('failed')
      if ('problem' in outcome) {
        if (signedIn) {
          if (chatFailure(outcome.problem, 'read') === 'signed_out') setPhase('signed_out')
        } else if (guestMeaning('read', outcome.problem) === 'lost') {
          dropChat(lostNotice)
        }
      }
      return
    }
    const page = pageOf(outcome.data)
    setThread((current) => withOlder(current, cursor, page))
    setEarlier('idle')
  }

  function retryLoad() {
    const signal = session.current?.signal
    if (signal === undefined) return
    setPhase('loading')
    void load(signal)
  }

  function retryRefresh() {
    setRefreshFailed(false)
    void refreshNewest()
    void refreshListing()
  }

  const note = windowNote(closed, windowBlocks(blocks))

  return {
    phase,
    messages: thread.messages,
    // "Seen": the time the shop has read up to.
    shopReadAt: conversation === null ? null : conversation.shopReadAt,
    hasEarlier: typeof thread.older === 'string',
    earlier,
    asking: askingAbout(entry, thread.messages, sent),
    draft,
    setDraft,
    // What takes the composer's place, if anything does.
    note,
    sendFailed,
    refreshFailed,
    pending: mutation.pending || opening,
    retryIn: mutation.retryIn,
    send,
    showEarlier,
    retryLoad,
    retryRefresh,
    // The open conversation, where photos can be added (`canAttach`), and the photos (chat part C5).
    conversationId,
    photos,
    // The items of the ⋮ menu, none for a window without a chat on the screen, and its calls (chat part C6).
    menuItems: customerMenu({
      ready: phase === 'ready',
      conversationId,
      step: guest.step,
      paused: closed === 'paused',
      ownBlock: blocks.row.blocked_by_customer,
      emailsStopped: blocks.row.emails_stopped,
    }),
    menu,
    // A guest's window (chat part C3): its steps and what it needs to draw them.
    isGuest: !signedIn,
    guest,
    notice,
    noticeListShown,
    startFailure,
    startWithGuest,
    openedByCode,
    chatIsThere,
    setCodeBusy,
  }
}
