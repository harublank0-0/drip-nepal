import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  CATCH_UP_EVERY_MS,
  EMPTY_THREAD,
  askingAbout,
  attemptFor,
  chatFailure,
  draftAfterSend,
  laterTime,
  messageToMark,
  readsByTimer,
  sendBody,
  startBody,
  withNewest,
  withOlder,
  withSent,
  type Attempt,
  type ChatEntry,
  type StartGuest,
  type Thread,
} from '@shared/ui/chat_thread'
import {
  conversationToOpen,
  fieldMessages,
  gotNoAnswer,
  guestMeaning,
  guestPress,
  guestShows,
  heldOf,
  newChatThere,
  readsOnShow,
  requiresGuest,
  startedThread,
  stillOpen,
  type ChatClosed,
  type FieldMessage,
  type FieldName,
  type GuestNotice,
  type GuestWrite,
  type Held,
  type PressTrail,
  type Showing,
  type StartFailure,
  type WindowChange,
} from '@shared/ui/guest_chat'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useChatPhotos } from '~/hooks/use_chat_photos'
import { useGuestSteps, useStepFailure } from '~/hooks/use_guest_steps'
import { useLiveChannel } from '~/hooks/use_live_channel'
import type { ApiOutcome } from '~/lib/api'
import { listConversations, listMessages, markRead, pageOf } from '~/lib/chat_calls'
import { customerPhotoCalls } from '~/lib/chat_photo_calls'
import { pressIo } from '~/lib/guest_press'

/*
 * The customer's side of one conversation in the chat window (docs/08 §4.3 `ChatWindow`; docs/09
 * §13.12 rules 5, 7 and 8; chat part C2): what it reads, what it writes, and what it follows.
 * The window is keyed by its entry, so everything here starts again for another entry, and its
 * unmounting aborts every read in flight and drops what they bring.
 *
 * - On open it reads the customer's conversation with the shop (`listMyConversations` with
 *   `shop_slug`, for its `id` and `shop_read_at`, "Seen"), then its newest messages
 *   (`listConversationMessages`). With no conversation yet the thread is empty and the entry's
 *   item is shown as "Asking about". The reads are JSON reads of the page, never user-initiated.
 * - It follows `chat/conversations/{id}` and reads the newest page on a `message` signal (unless
 *   it already holds that message), the conversation again on a `read` signal, and both after a
 *   reconnect, which the hook (`useLiveChannel`) reports. Once the channel first goes live it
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
 * - The first send from an entry calls `startConversation` (which reuses the newest conversation
 *   with the shop and adds the entry's card); every later one calls `sendMessage`. Each message
 *   has a `client_message_id` kept for its retries while its text is unchanged (`attemptFor`).
 *   A failed send keeps the text; a successful one clears only what was sent, since the field
 *   stays editable during the call (`draftAfterSend`).
 * - A shop message newer than the customer's mark, in a visible tab, is marked read with
 *   `X-Poll: 1` (the window did it by itself). A message is asked for once: a refused mark is
 *   not asked again, and a 503 while chat is paused turns the window to "Chat is paused".
 *
 * A page without a signed-in user has a guest's window (docs/09 §13.12 rule 14; chat part C3;
 * T-UI-075). It opens with the same first list, which a guest answers 401 when its browser has no
 * chats, and the composer shows once that has answered, so nothing is sent before it. With no
 * conversation, "Send" opens step 2 and makes no call; the start with `guest` goes from there
 * (`startWithGuest`), every write of a guest through a press that sends it again once after the
 * refusals of rule 14 (`guestPress`), and a chat that the server no longer gives this browser
 * (401 or 404) is dropped with its messages, its channel and its timer, the typed text kept
 * (`dropChat`). While it holds a conversation, a guest's window reads it again each time its tab
 * is shown. What is typed and not sent goes to the launcher (`onHold`) with its
 * `client_message_id`, and comes back from it (`held`); a message that was sent, and a start that
 * was answered, are told to it by `onChange` also when the window has closed, since a request
 * outlives the window. So is every change of the chats, which the launcher reads the header's
 * `chat` prop again for (`onChats`: a message sent, a shop message marked read, a right code). An
 * answer is for the chat that was open when it was asked for: one that comes after the chat was
 * dropped or another took its place changes nothing (`stillOpen`). The steps are `useGuestSteps`;
 * what a refused start or send shows is `guestShows`, which this hook applies.
 *
 * A message's photos (chat part C5; docs/09 §13.12 rules 13 and 15) are `useChatPhotos`, which this
 * hook only wires: it gives it the customer's calls (a guest's upload and finish through
 * `guestPress`), the open conversation once the first read has settled it, and the photos the
 * launcher held; a send takes their IDs (`photo_ids`, also on a start that reuses the chat), a send
 * that worked clears them, and a 422 `photo_unavailable` marks the photos it names and keeps the
 * text. A photo call's 401, 404 or 403 `SHOP_NOT_ACTIVE` comes with the chat it was for, and does
 * what a send's would only while that chat is still the open one (`stillOpen`). Every change of the
 * open conversation, `dropChat` included, drops them, and the ready ones go to the launcher with the
 * text (`onHold`).
 */
const WRITE_TIMEOUT_MS = 30_000

type Refused = Extract<ApiOutcome<unknown>, { ok: false }>

export type { ChatClosed, GuestNotice, StartFailure }
export type ChatPhase = 'loading' | 'ready' | 'failed' | 'signed_out'
// What a start with `guest` answers its form: sent, a 422 on its fields, or anything else.
export type StartAnswer =
  | { kind: 'sent' }
  | { kind: 'fields'; messages: Partial<Record<FieldName, FieldMessage>> }
  | { kind: 'other' }

type Prepared = { text: string; sentDraft: string; next: Attempt; photoIds: readonly string[] }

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
  const orderEntry = 'entryPoint' in entry && entry.entryPoint === 'order'
  // Where a chat that is gone leaves the window: the question's words, or the row's own.
  const lostNotice: GuestNotice = knownId === null ? 'lost' : 'lost_row'

  const mutation = useApiMutation({ signInOnUnauthenticated: false })
  // A request of the email-code steps runs (`ContinueChat` says so): Back and Escape wait for it.
  const [codeBusy, setCodeBusy] = useState(false)
  const guest = useGuestSteps(mutation.pending || codeBusy)
  const { go: goStep } = guest
  const [phase, setPhase] = useState<ChatPhase>('loading')
  const [conversation, setConversation] = useState<{
    id: string
    shopReadAt: string | null
  } | null>(null)
  const [thread, setThread] = useState<Thread>(EMPTY_THREAD)
  const [draft, setDraft] = useState(held?.text ?? '')
  const [closed, setClosed] = useState<ChatClosed | null>(null)
  const [sendFailed, setSendFailed] = useState(false)
  // Step 2's notice: a step change clears it, and a new request replaces it.
  const [startFailure, setStartFailure] = useStepFailure<StartFailure>(guest.step)
  const [notice, setNotice] = useState<GuestNotice | null>(null)
  // Whether a conversation was on the screen when the notice came: its list then reads the notice out.
  const [noticeListShown, setNoticeListShown] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [earlier, setEarlier] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [sent, setSent] = useState(false)
  // The `client_message_id` of a start with `guest` that was sent and has no answer (yet): sent
  // again, a 429 may be its own (`guestPress`). The launcher keeps it with the text.
  const [unansweredId, setUnansweredId] = useState<string | null>(
    held?.unanswered === true ? (held.attempt?.id ?? null) : null
  )
  const visible = useSyncExternalStore(subscribeVisibility, isVisible, serverVisible)

  const session = useRef<AbortController | null>(null)
  // The conversation being read and followed, as the callbacks need it between renders.
  const openId = useRef<string | null>(null)
  const heldIds = useRef<ReadonlySet<string>>(new Set())
  const marked = useRef<string | null>(null)
  const attempt = useRef<Attempt | null>(held?.attempt ?? null)
  const caughtUp = useRef<string | null>(null)
  const reading = useRef(freshReading())
  const wasVisible = useRef(visible)
  // The shop's conversations that the window last saw: what a code that "opened" something is compared with.
  const seenRows = useRef<Set<string>>(new Set())
  // A right code was entered: a row's window then opens the shop's newest chat if its own is gone.
  const codeVerified = useRef(false)

  const conversationId = conversation === null ? null : conversation.id

  useEffect(() => {
    heldIds.current = new Set(thread.messages.map((message) => message.id))
  }, [thread.messages])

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
      openId.current = null
      marked.current = null
      caughtUp.current = null
      heldIds.current = new Set()
      reading.current = freshReading()
      setConversation(null)
      setThread(EMPTY_THREAD)
      setSent(false)
      setNotice(next)
      setNoticeListShown(shown)
      setRefreshFailed(false)
      setEarlier('idle')
      setPhase('ready')
      goStep({ type: 'to_question' })
    },
    [goStep]
  )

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
    onLost: (id) => {
      if (stillOpen(openId.current, id)) dropChat(lostNotice)
    },
  })

  // What is typed and not sent goes to the launcher, with the ID it was given and the photos that
  // are ready, never to storage.
  useEffect(() => {
    onHold(
      heldOf(
        draft,
        attempt.current,
        unansweredId !== null && unansweredId === attempt.current?.id,
        photos.toHold
      )
    )
  }, [draft, unansweredId, onHold, photos.toHold])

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

  // The conversation's own row, again, for `shop_read_at`: "Seen" only moves forward.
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
          }
        } else {
          readFailed(outcome, 'refresh')
        }
      } while (mine.listingAgain && stillOpen(openId.current, id))
    } finally {
      mine.listing = false
    }
  }, [readFailed, shopSlug])

  const load = useCallback(
    async (signal: AbortSignal): Promise<'opened' | 'none' | 'failed' | 'stopped'> => {
      const listed = await listConversations(shopSlug, signal)
      if (signal.aborted) return 'stopped'
      if (!listed.ok) return readFailed(listed, 'load', true)
      const rows = listed.data.data
      seenRows.current = new Set(rows.map((item) => item.id))
      const id = conversationToOpen({
        knownId,
        afterCode: codeVerified.current,
        rows: rows.map((item) => item.id),
      })
      if (id === null) {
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
      setThread((current) => withNewest(current, page))
      setNotice(null)
      setPhase('ready')
      return 'opened'
    },
    [emptyNotice, knownId, readFailed, shopSlug]
  )

  // A guest's window starts with the same first list as a customer's, whose answer it needs before
  // it can send: the answer may set the chat cookie, which a first message must be written under.
  useEffect(() => {
    const abort = new AbortController()
    session.current = abort
    // From a callback, so that nothing is set while the effect itself runs: the first read waits for the network.
    void Promise.resolve().then(() => load(abort.signal))
    return () => abort.abort()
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
        } else if (signal.type === 'read') {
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

  // A shop message the customer is looking at is marked read; each message is asked for once.
  useEffect(() => {
    if (conversationId === null || phase !== 'ready' || closed === 'paused') return
    const target = messageToMark(thread.messages, marked.current, visible)
    if (target === null) return
    marked.current = target
    void markRead(conversationId, target).then((outcome) => {
      if (outcome.ok) {
        // The unread count of the header changed, whatever the window is by now.
        onChats()
        return
      }
      // A mark for a chat that is gone says nothing about the one on the screen.
      if (!stillOpen(openId.current, conversationId)) return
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
    closed,
    thread.messages,
    visible,
    signedIn,
    dropChat,
    lostNotice,
    onChats,
  ])

  // A signed-in customer's refused write.
  function writeFailed(outcome: Refused, call: 'start' | 'send') {
    if ('offline' in outcome) {
      setSendFailed(true)
      return
    }
    // The session ended and the browser is a known guest's by now: a start gets `required` on `guest`.
    if (call === 'start' && requiresGuest(outcome.problem)) {
      setPhase('signed_out')
      return
    }
    const failure = chatFailure(outcome.problem, call)
    if (failure === 'signed_out') setPhase('signed_out')
    else if (failure === 'paused') setClosed('paused')
    else if (failure === 'shop_inactive') setClosed('shop_inactive')
    // `RATE_LIMITED` says how long to wait by itself (`retryIn`).
    else if (outcome.problem.code !== 'RATE_LIMITED') setSendFailed(true)
  }

  // What a guest's refused start or send decided to show (`guestShows`), applied.
  function show(showing: Showing) {
    if (showing.closed !== null) setClosed(showing.closed)
    if (showing.drop !== null) dropChat(showing.drop.notice)
    if (showing.step !== null)
      goStep({ type: showing.step === 'question' ? 'to_question' : 'to_details' })
    if (showing.failure !== null) setStartFailure(showing.failure)
    if (showing.sendFailed) setSendFailed(true)
  }

  // A guest's refused send or start: in the composer, or, for a start with `guest`, in step 2.
  function guestWriteFailed(
    outcome: Refused,
    call: 'start_guest' | 'start' | 'send',
    trail: PressTrail | null,
    prepared: Prepared
  ): StartAnswer {
    const problem = 'problem' in outcome ? outcome.problem : null
    const noAnswer = gotNoAnswer(problem ?? 'offline')
    if (call === 'start_guest' && !noAnswer) {
      // An answer: the start is not still running, and the launcher is told, also if the window is gone.
      setUnansweredId(null)
      onChange({ kind: 'answered', attemptId: prepared.next.id })
    }
    let answer: 'no_answer' | 'cookies' | ReturnType<typeof guestMeaning>
    if (problem === null || noAnswer) answer = 'no_answer'
    else if (trail?.cookies === true) answer = 'cookies'
    else answer = guestMeaning(call, problem, { order: orderEntry })
    const showing = guestShows({ call, answer, lostNotice })
    show(showing)
    if (showing.fields && problem !== null) {
      return { kind: 'fields', messages: fieldMessages(problem) }
    }
    return { kind: 'other' }
  }

  // The `client_message_id`, the text and the photos of this press; null when there is nothing to send.
  function prepare(): Prepared | null {
    const text = draft.trim()
    const photoIds = photos.photoIds
    if (text === '' && photoIds.length === 0) return null
    // The field stays editable during the call: what is typed meanwhile is kept (`draftAfterSend`).
    // Other photos, or the same in another order, are another message (`attemptFor`).
    const next = attemptFor(attempt.current, draft, () => crypto.randomUUID(), photoIds)
    attempt.current = next
    onHold(heldOf(draft, next, unansweredId === next.id, photos.toHold))
    return { text, sentDraft: draft, next, photoIds }
  }

  // What the guest's presses need from the browser: the read after a 403, and a wait.
  function pressTools() {
    return pressIo(shopSlug, () => session.current?.signal.aborted ?? true)
  }

  // The first send from an entry starts (or reuses) the conversation and adds the entry's card.
  async function runStart(prepared: Prepared, details: StartGuest | null): Promise<StartAnswer> {
    const body = startBody(
      entry,
      prepared.next.id,
      prepared.text,
      details ?? undefined,
      prepared.photoIds
    )
    if (body === null) return { kind: 'other' }
    // The chat whose photos the start carries, if any: a refusal of them is that chat's only.
    const asked = openId.current
    const call: GuestWrite = details === null ? 'start' : 'start_guest'
    const request = () => client.request('startConversation', { body, timeout: WRITE_TIMEOUT_MS })
    const pressed = signedIn
      ? null
      : guestPress({
          call,
          send: request,
          io: pressTools(),
          unanswered: details !== null && unansweredId === prepared.next.id,
        })
    // A start with `guest` is "sent, not answered" from here on: the launcher keeps that with the text.
    const before = unansweredId
    if (details !== null) setUnansweredId(prepared.next.id)
    const outcome = await mutation.run(pressed ? pressed.run : request)
    if (outcome === null) {
      if (details !== null) setUnansweredId(before)
      return { kind: 'other' }
    }
    if (!outcome.ok) {
      // 422 `photo_unavailable` marks the photos it names and keeps the text (`refusedBy`).
      if (stillOpen(openId.current, asked) && photos.refusedBy(prepared.photoIds, outcome)) {
        return { kind: 'other' }
      }
      if (signedIn) {
        writeFailed(outcome, 'start')
        return { kind: 'other' }
      }
      return guestWriteFailed(outcome, call, pressed?.trail ?? null, prepared)
    }
    const { conversation_id: started, message } = outcome.data.data
    // It is written, whatever the window is by now: the launcher drops the text of this ID and the
    // photos it held, which were this message's, since the strip cannot change during a send
    // (`heldAfter`), and the header learns that the customer has a chat (or a guest, one).
    onChange({
      kind: 'sent',
      attemptId: prepared.next.id,
      sentDraft: prepared.sentDraft,
      photoIds: prepared.photoIds,
    })
    onChats()
    photos.sent(prepared.photoIds)
    const previous = openId.current
    openId.current = started
    seenRows.current.add(started)
    attempt.current = null
    setUnansweredId(null)
    setDraft((current) => draftAfterSend(current, prepared.sentDraft))
    setSent(true)
    setStartFailure(null)
    setNotice(null)
    setConversation((current) =>
      current && current.id === started ? current : { id: started, shopReadAt: null }
    )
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
    return { kind: 'sent' }
  }

  // Whether the message was sent, so the caller can put the focus back in the field.
  async function send(): Promise<boolean> {
    // Send waits while a photo is on its way, held, or not added (`sendGate`).
    if (photos.gate(draft, mutation.pending) !== 'ok') return false
    const prepared = prepare()
    if (prepared === null) return false
    setSendFailed(false)
    const id = openId.current

    // A guest with no conversation is asked where the reply goes first, and nothing is sent.
    if (!signedIn && id === null && knownId === null) {
      goStep({ type: 'send' })
      return false
    }

    if (!sent && knownId === null) {
      const answer = await runStart(prepared, null)
      return answer.kind === 'sent'
    }

    if (id === null) return false
    const request = () =>
      client.request('sendMessage', {
        params: { conversationId: id },
        body: sendBody(prepared.next.id, prepared.text, prepared.photoIds),
        timeout: WRITE_TIMEOUT_MS,
      })
    const pressed = signedIn ? null : guestPress({ call: 'send', send: request, io: pressTools() })
    const outcome = await mutation.run(pressed ? pressed.run : request)
    if (outcome === null) return false
    if (!outcome.ok) {
      // A refusal for a chat that is gone says nothing about the one on the screen.
      if (!stillOpen(openId.current, id)) return false
      // 422 `photo_unavailable` marks the photos it names and keeps the text (`refusedBy`).
      if (photos.refusedBy(prepared.photoIds, outcome)) return false
      if (signedIn) writeFailed(outcome, 'send')
      else guestWriteFailed(outcome, 'send', pressed?.trail ?? null, prepared)
      return false
    }
    const message = outcome.data.data
    // It is written: the text and the photos are not sent again, and the launcher drops them.
    attempt.current = null
    setDraft((current) => draftAfterSend(current, prepared.sentDraft))
    photos.sent(prepared.photoIds)
    onChange({
      kind: 'sent',
      attemptId: prepared.next.id,
      sentDraft: prepared.sentDraft,
      photoIds: prepared.photoIds,
    })
    onChats()
    // Into a chat that is gone by now it joins no thread: that one is the notice, or another chat.
    if (!stillOpen(openId.current, id)) return false
    setSent(true)
    setThread((current) => withSent(current, message))
    return true
  }

  // Step 2: the question goes with the guest's name, email and confirmation.
  async function startWithGuest(details: StartGuest): Promise<StartAnswer> {
    const prepared = prepare()
    if (prepared === null) return { kind: 'other' }
    setSendFailed(false)
    setStartFailure(null)
    return runStart(prepared, details)
  }

  // The right code: the guest's conversation with this shop is read again and opens, or the question
  // comes back and says that the email has no chat with this shop (`load`).
  async function openedByCode() {
    const signal = session.current?.signal
    if (signal === undefined) return
    // `openId` is still the old chat during `load`: safe while entry points show only without a conversation; a new one must clear it.
    codeVerified.current = true
    // Nothing on the screen from before the code, so that a notice that comes now is a new one.
    setNotice(null)
    setPhase('loading')
    // The browser has chats under the email now, whichever shop they are with: the header's link.
    onChats()
    const result = await load(signal)
    if (result === 'stopped') return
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
    closed,
    sendFailed,
    refreshFailed,
    pending: mutation.pending,
    retryIn: mutation.retryIn,
    send,
    showEarlier,
    retryLoad,
    retryRefresh,
    // The open conversation, where photos can be added (`canAttach`), and the photos (chat part C5).
    conversationId,
    photos,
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
