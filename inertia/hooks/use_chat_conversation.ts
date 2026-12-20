import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  CATCH_UP_EVERY_MS,
  EMPTY_THREAD,
  askingAbout,
  attemptFor,
  chatFailure,
  draftAfterSend,
  laterTime,
  mergeMessages,
  messageToMark,
  readsByTimer,
  startBody,
  withNewest,
  withOlder,
  withSent,
  type Attempt,
  type ChatEntry,
  type ChatMessage,
  type Page,
  type StartGuest,
  type Thread,
} from '@shared/ui/chat_thread'
import {
  fieldMessages,
  guestMeaning,
  guestPress,
  heldOf,
  readsOnShow,
  requiresGuest,
  startedThread,
  type FieldMessage,
  type FieldName,
  type GuestWrite,
  type Held,
  type PressTrail,
} from '@shared/ui/guest_chat'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useGuestSteps } from '~/hooks/use_guest_steps'
import { useLiveChannel } from '~/hooks/use_live_channel'
import { apiCall, type ApiOutcome } from '~/lib/api'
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
 * `client_message_id`, and comes back from it (`held`). The steps are `useGuestSteps`.
 */
const READ_TIMEOUT_MS = 15_000
const WRITE_TIMEOUT_MS = 30_000

type Refused = Extract<ApiOutcome<unknown>, { ok: false }>

export type ChatPhase = 'loading' | 'ready' | 'failed' | 'signed_out'
// What takes the composer's place: chat paused, a shop that does not take chats, a product off sale
// (a guest's start answers `not_listed`), an order that takes no question here (a guest's start).
export type ChatClosed = 'paused' | 'shop_inactive' | 'not_for_sale' | 'order_lost'
// What the question step says in place of "Ask {shop} a question": the chat left this browser, or
// the code opened nothing; the two `_row` ones are for a window opened from a row of `/messages`.
export type GuestNotice = 'lost' | 'lost_row' | 'no_chat' | 'no_chat_row'
// What step 2 says above its button when its start did not go through.
export type StartFailure = 'retry' | 'cookies' | 'signed_in'
// What a start with `guest` answers its form: sent, a 422 on its fields, or anything else.
export type StartAnswer =
  | { kind: 'sent' }
  | { kind: 'fields'; messages: Partial<Record<FieldName, FieldMessage>> }
  | { kind: 'other' }

type Prepared = { text: string; sentDraft: string; next: Attempt }

// `listMyConversations` takes `shop_slug` in its query, which its generated type leaves out (the
// controller reads the query itself), so the arguments are a variable: only a literal is checked
// for members the type lacks.
function listConversations(shopSlug: string, signal: AbortSignal) {
  const args = { query: { shop_slug: shopSlug }, signal, timeout: READ_TIMEOUT_MS }
  return apiCall(() => client.request('listMyConversations', args))
}

// The same for `cursor` of `listConversationMessages`.
function listMessages(conversationId: string, cursor: string | null, signal: AbortSignal) {
  const args = {
    params: { conversationId },
    query: cursor === null ? {} : { cursor },
    signal,
    timeout: READ_TIMEOUT_MS,
  }
  return apiCall(() => client.request('listConversationMessages', args))
}

function markRead(conversationId: string, messageId: string) {
  return apiCall(() =>
    client.request('markConversationRead', {
      params: { conversationId },
      body: { last_message_id: messageId },
      // The page sent this by itself: it never counts as a seller's activity (docs/07 §3.4).
      headers: { 'X-Poll': '1' },
      timeout: READ_TIMEOUT_MS,
    })
  )
}

// The server answers newest first; the thread is oldest first.
function pageOf(answer: { data: ChatMessage[]; meta: { next_cursor: string | null } }): Page {
  return { messages: mergeMessages<ChatMessage>([], answer.data), next: answer.meta.next_cursor }
}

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
  }
) {
  const { signedIn, held, onHold } = options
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
  const [startFailure, setStartFailure] = useState<StartFailure | null>(null)
  const [notice, setNotice] = useState<GuestNotice | null>(null)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [earlier, setEarlier] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [sent, setSent] = useState(false)
  const visible = useSyncExternalStore(subscribeVisibility, isVisible, serverVisible)

  const session = useRef<AbortController | null>(null)
  // The conversation being read and followed, as the callbacks need it between renders.
  const openId = useRef<string | null>(null)
  const heldIds = useRef<ReadonlySet<string>>(new Set())
  const marked = useRef<string | null>(null)
  const attempt = useRef<Attempt | null>(held?.attempt ?? null)
  // The `client_message_id` of a start with `guest` that got no answer: sent again, a 429 may be its own.
  const unanswered = useRef<string | null>(null)
  const caughtUp = useRef<string | null>(null)
  const reading = useRef({ newest: false, newestAgain: false, listing: false, listingAgain: false })
  const wasVisible = useRef(visible)

  const conversationId = conversation === null ? null : conversation.id

  useEffect(() => {
    heldIds.current = new Set(thread.messages.map((message) => message.id))
  }, [thread.messages])

  // What is typed and not sent goes to the launcher, with the ID it was given, never to storage.
  useEffect(() => {
    onHold(heldOf(draft, attempt.current))
  }, [draft, onHold])

  /*
   * The chat is not this browser's any more (somebody signed in here, its chats were closed, or it
   * went to its email's owner or into an account): the messages go at once, the channel and the
   * timer let go (no conversation, nothing followed), and the window is at the question again with
   * the typed text kept and `notice` saying so.
   */
  const dropChat = useCallback(
    (next: GuestNotice | null) => {
      openId.current = null
      marked.current = null
      caughtUp.current = null
      heldIds.current = new Set()
      setConversation(null)
      setThread(EMPTY_THREAD)
      setSent(false)
      setNotice(next)
      setRefreshFailed(false)
      setPhase('ready')
      goStep({ type: 'to_question' })
    },
    [goStep]
  )

  // What a refused read leaves: no chat (a guest's first list, or a chat that is gone) or a failed read.
  const readFailed = useCallback(
    (outcome: Refused, during: 'load' | 'refresh', first = false): 'none' | 'failed' => {
      if ('problem' in outcome) {
        if (!signedIn) {
          const meaning = guestMeaning(first ? 'first_list' : 'read', outcome.problem)
          if (meaning === 'no_chats' || meaning === 'lost') {
            // Opening, there was no chat on the screen to lose: only a row has something to say.
            dropChat(during === 'refresh' || knownId !== null ? lostNotice : null)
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
    [dropChat, knownId, lostNotice, signedIn]
  )

  // The newest page, again: one read at a time, and a signal meanwhile asks for one more after it.
  const refreshNewest = useCallback(async () => {
    const id = openId.current
    const signal = session.current?.signal
    if (id === null || signal === undefined) return
    if (reading.current.newest) {
      reading.current.newestAgain = true
      return
    }
    reading.current.newest = true
    try {
      do {
        reading.current.newestAgain = false
        const outcome = await listMessages(id, null, signal)
        // A chat that was dropped meanwhile is not to come back with this answer.
        if (signal.aborted || openId.current !== id) return
        if (outcome.ok) {
          const page = pageOf(outcome.data)
          setThread((current) => withNewest(current, page))
          setRefreshFailed(false)
        } else {
          readFailed(outcome, 'refresh')
        }
      } while (reading.current.newestAgain)
    } finally {
      reading.current.newest = false
    }
  }, [readFailed])

  // The conversation's own row, again, for `shop_read_at`: "Seen" only moves forward.
  const refreshListing = useCallback(async () => {
    const signal = session.current?.signal
    if (signal === undefined) return
    if (reading.current.listing) {
      reading.current.listingAgain = true
      return
    }
    reading.current.listing = true
    try {
      do {
        reading.current.listingAgain = false
        const outcome = await listConversations(shopSlug, signal)
        if (signal.aborted) return
        if (outcome.ok) {
          const row = outcome.data.data.find((item) => item.id === openId.current)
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
      } while (reading.current.listingAgain)
    } finally {
      reading.current.listing = false
    }
  }, [readFailed, shopSlug])

  const load = useCallback(
    async (signal: AbortSignal): Promise<'opened' | 'none' | 'failed' | 'stopped'> => {
      const listed = await listConversations(shopSlug, signal)
      if (signal.aborted) return 'stopped'
      if (!listed.ok) return readFailed(listed, 'load', true)
      const rows = listed.data.data
      const row = knownId === null ? rows[0] : rows.find((item) => item.id === knownId)
      const id = knownId ?? row?.id ?? null
      if (id === null) {
        setPhase('ready')
        return 'none'
      }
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
    [knownId, readFailed, shopSlug]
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
      if (outcome.ok) return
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
  }, [conversationId, phase, closed, thread.messages, visible, signedIn, dropChat, lostNotice])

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

  // A guest's refused send or start without `guest`, in the composer; and a start with `guest`, in step 2.
  function guestWriteFailed(
    outcome: Refused,
    call: 'start_guest' | 'start' | 'send',
    trail: PressTrail | null,
    prepared: Prepared
  ): StartAnswer {
    const inDetails = call === 'start_guest'
    const failed = () => {
      if (inDetails) setStartFailure('retry')
      else setSendFailed(true)
    }
    if ('offline' in outcome) {
      // The first may have made the chat and used a point: a 429 to its repeat is waited out (`guestPress`).
      if (inDetails) unanswered.current = prepared.next.id
      failed()
      return { kind: 'other' }
    }
    if (trail?.cookies === true) {
      setStartFailure('cookies')
      return { kind: 'other' }
    }
    const meaning = guestMeaning(call, outcome.problem, { order: orderEntry })
    if (meaning === 'fields') return { kind: 'fields', messages: fieldMessages(outcome.problem) }
    if (
      meaning === 'paused' ||
      meaning === 'shop_inactive' ||
      meaning === 'order_lost' ||
      meaning === 'not_for_sale'
    ) {
      // In place of the composer, with the question kept: step 1 again.
      setClosed(meaning)
      goStep({ type: 'to_question' })
    } else if (meaning === 'lost') {
      dropChat(lostNotice)
    } else if (meaning === 'details') {
      // A conversation that left this browser since the window read it: the name and email are asked.
      dropChat(null)
      goStep({ type: 'to_details' })
    } else if (meaning === 'signed_in') {
      setStartFailure('signed_in')
    } else if (meaning === 'question') {
      goStep({ type: 'to_question' })
      setSendFailed(true)
    } else if (meaning !== 'wait') {
      // `wait` says how long by itself (`retryIn`); anything else is "Not sent. Try again".
      failed()
    }
    return { kind: 'other' }
  }

  // The `client_message_id` and the text of this press; null when there is nothing to send.
  function prepare(): Prepared | null {
    const text = draft.trim()
    if (text === '') return null
    // The field stays editable during the call: what is typed meanwhile is kept (`draftAfterSend`).
    const next = attemptFor(attempt.current, draft, () => crypto.randomUUID())
    attempt.current = next
    onHold(heldOf(draft, next))
    return { text, sentDraft: draft, next }
  }

  // What the guest's presses need from the browser: the read after a 403, and a wait.
  function pressTools() {
    return pressIo(shopSlug, () => session.current?.signal.aborted ?? true)
  }

  // The first send from an entry starts (or reuses) the conversation and adds the entry's card.
  async function runStart(prepared: Prepared, details: StartGuest | null): Promise<StartAnswer> {
    const body = startBody(entry, prepared.next.id, prepared.text, details ?? undefined)
    if (body === null) return { kind: 'other' }
    const call: GuestWrite = details === null ? 'start' : 'start_guest'
    const request = () => client.request('startConversation', { body, timeout: WRITE_TIMEOUT_MS })
    const pressed = signedIn
      ? null
      : guestPress({
          call,
          send: request,
          io: pressTools(),
          unanswered: details !== null && unanswered.current === prepared.next.id,
        })
    const outcome = await mutation.run(pressed ? pressed.run : request)
    if (outcome === null) return { kind: 'other' }
    if (!outcome.ok) {
      if (signedIn) {
        writeFailed(outcome, 'start')
        return { kind: 'other' }
      }
      return guestWriteFailed(outcome, call, pressed?.trail ?? null, prepared)
    }
    const { conversation_id: started, message } = outcome.data.data
    const previous = openId.current
    openId.current = started
    attempt.current = null
    unanswered.current = null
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
        body: { client_message_id: prepared.next.id, body: prepared.text },
        timeout: WRITE_TIMEOUT_MS,
      })
    const pressed = signedIn ? null : guestPress({ call: 'send', send: request, io: pressTools() })
    const outcome = await mutation.run(pressed ? pressed.run : request)
    if (outcome === null) return false
    if (!outcome.ok) {
      if (signedIn) writeFailed(outcome, 'send')
      else guestWriteFailed(outcome, 'send', pressed?.trail ?? null, prepared)
      return false
    }
    const message = outcome.data.data
    attempt.current = null
    setDraft((current) => draftAfterSend(current, prepared.sentDraft))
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
  // comes back and says that the email has no chat with this shop.
  async function openedByCode() {
    const signal = session.current?.signal
    if (signal === undefined) return
    setPhase('loading')
    const result = await load(signal)
    if (result === 'stopped') return
    if (result === 'none') setNotice(knownId === null ? 'no_chat' : 'no_chat_row')
    goStep({ type: 'to_question' })
  }

  // Whether this browser holds a conversation with the shop now: after a try of a code that got no
  // answer, the code may have been used, and a second try is refused though the chats are open.
  async function chatIsThere(): Promise<boolean> {
    const signal = session.current?.signal
    if (signal === undefined) return false
    const outcome = await listConversations(shopSlug, signal)
    if (signal.aborted || !outcome.ok) return false
    const rows = outcome.data.data
    return knownId === null ? rows.length > 0 : rows.some((row) => row.id === knownId)
  }

  async function showEarlier() {
    const id = openId.current
    const cursor = thread.older
    const signal = session.current?.signal
    if (id === null || typeof cursor !== 'string' || signal === undefined) return
    if (earlier === 'loading') return
    setEarlier('loading')
    const outcome = await listMessages(id, cursor, signal)
    if (signal.aborted) return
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
    // A guest's window (chat part C3): its steps and what it needs to draw them.
    isGuest: !signedIn,
    guest,
    notice,
    startFailure,
    startWithGuest,
    openedByCode,
    chatIsThere,
    setCodeBusy,
  }
}
