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
  type Thread,
} from '@shared/ui/chat_thread'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useLiveChannel } from '~/hooks/use_live_channel'
import { apiCall, type ApiOutcome } from '~/lib/api'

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
 */
const READ_TIMEOUT_MS = 15_000
const WRITE_TIMEOUT_MS = 30_000

type Refused = Extract<ApiOutcome<unknown>, { ok: false }>

export type ChatPhase = 'loading' | 'ready' | 'failed' | 'signed_out'
export type ChatClosed = 'paused' | 'shop_inactive'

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

export function useChatConversation(entry: ChatEntry, signedIn: boolean) {
  const shopSlug = entry.shopSlug
  const knownId = 'conversationId' in entry ? entry.conversationId : null

  const mutation = useApiMutation({ signInOnUnauthenticated: false })
  const [phase, setPhase] = useState<ChatPhase>(signedIn ? 'loading' : 'signed_out')
  const [conversation, setConversation] = useState<{
    id: string
    shopReadAt: string | null
  } | null>(null)
  const [thread, setThread] = useState<Thread>(EMPTY_THREAD)
  const [draft, setDraft] = useState('')
  const [closed, setClosed] = useState<ChatClosed | null>(null)
  const [sendFailed, setSendFailed] = useState(false)
  const [refreshFailed, setRefreshFailed] = useState(false)
  const [earlier, setEarlier] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [sent, setSent] = useState(false)
  const visible = useSyncExternalStore(subscribeVisibility, isVisible, serverVisible)

  const session = useRef<AbortController | null>(null)
  // The conversation being read and followed, as the callbacks need it between renders.
  const openId = useRef<string | null>(null)
  const heldIds = useRef<ReadonlySet<string>>(new Set())
  const marked = useRef<string | null>(null)
  const attempt = useRef<Attempt | null>(null)
  const caughtUp = useRef<string | null>(null)
  const reading = useRef({ newest: false, newestAgain: false, listing: false, listingAgain: false })

  const conversationId = conversation === null ? null : conversation.id

  useEffect(() => {
    heldIds.current = new Set(thread.messages.map((message) => message.id))
  }, [thread.messages])

  const readFailed = useCallback((outcome: Refused, during: 'load' | 'refresh') => {
    if ('problem' in outcome && chatFailure(outcome.problem, 'read') === 'signed_out') {
      setPhase('signed_out')
    } else if (during === 'load') {
      setPhase('failed')
    } else {
      setRefreshFailed(true)
    }
  }, [])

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
        if (signal.aborted) return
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
    async (signal: AbortSignal) => {
      const listed = await listConversations(shopSlug, signal)
      if (signal.aborted) return
      if (!listed.ok) {
        readFailed(listed, 'load')
        return
      }
      const rows = listed.data.data
      const row = knownId === null ? rows[0] : rows.find((item) => item.id === knownId)
      const id = knownId ?? row?.id ?? null
      if (id === null) {
        setPhase('ready')
        return
      }
      const first = await listMessages(id, null, signal)
      if (signal.aborted) return
      if (!first.ok) {
        readFailed(first, 'load')
        return
      }
      const page = pageOf(first.data)
      openId.current = id
      // A conversation the customer has read to its end has nothing to mark.
      marked.current =
        row?.unread === false ? (page.messages[page.messages.length - 1]?.id ?? null) : null
      setConversation({ id, shopReadAt: row?.shop_read_at ?? null })
      setThread((current) => withNewest(current, page))
      setPhase('ready')
    },
    [knownId, readFailed, shopSlug]
  )

  useEffect(() => {
    if (!signedIn) return
    const abort = new AbortController()
    session.current = abort
    // From a callback, so that nothing is set while the effect itself runs: the first read waits for the network.
    void Promise.resolve().then(() => load(abort.signal))
    return () => abort.abort()
  }, [signedIn, load])

  // No channel once the customer is signed out: `events` would answer 400 for ever.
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
      const failure = chatFailure(outcome.problem, 'mark')
      if (failure === 'paused') setClosed('paused')
      else if (failure === 'signed_out') setPhase('signed_out')
    })
  }, [conversationId, phase, closed, thread.messages, visible])

  function writeFailed(outcome: Refused, call: 'start' | 'send') {
    if ('offline' in outcome) {
      setSendFailed(true)
      return
    }
    const failure = chatFailure(outcome.problem, call)
    if (failure === 'signed_out') setPhase('signed_out')
    else if (failure === 'paused') setClosed('paused')
    else if (failure === 'shop_inactive') setClosed('shop_inactive')
    // `RATE_LIMITED` says how long to wait by itself (`retryIn`).
    else if (outcome.problem.code !== 'RATE_LIMITED') setSendFailed(true)
  }

  // Whether the message was sent, so the caller can put the focus back in the field.
  async function send(): Promise<boolean> {
    const text = draft.trim()
    if (text === '') return false
    // The field stays editable during the call: what is typed meanwhile is kept (`draftAfterSend`).
    const sentDraft = draft
    const next = attemptFor(attempt.current, draft, () => crypto.randomUUID())
    attempt.current = next
    setSendFailed(false)
    const id = openId.current

    // The first send from an entry starts (or reuses) the conversation and adds the entry's card.
    if (!sent && knownId === null) {
      const body = startBody(entry, next.id, text)
      if (body === null) return false
      const outcome = await mutation.run(() =>
        client.request('startConversation', { body, timeout: WRITE_TIMEOUT_MS })
      )
      if (outcome === null) return false
      if (!outcome.ok) {
        writeFailed(outcome, 'start')
        return false
      }
      const { conversation_id: started, message } = outcome.data.data
      openId.current = started
      attempt.current = null
      setDraft((current) => draftAfterSend(current, sentDraft))
      setSent(true)
      setConversation((current) =>
        current && current.id === started ? current : { id: started, shopReadAt: null }
      )
      setThread((current) => withSent(current, message))
      // Its card, and any earlier messages of a conversation that was reused.
      void refreshNewest()
      return true
    }

    if (id === null) return false
    const outcome = await mutation.run(() =>
      client.request('sendMessage', {
        params: { conversationId: id },
        body: { client_message_id: next.id, body: text },
        timeout: WRITE_TIMEOUT_MS,
      })
    )
    if (outcome === null) return false
    if (!outcome.ok) {
      writeFailed(outcome, 'send')
      return false
    }
    const message = outcome.data.data
    attempt.current = null
    setDraft((current) => draftAfterSend(current, sentDraft))
    setSent(true)
    setThread((current) => withSent(current, message))
    return true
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
      if ('problem' in outcome && chatFailure(outcome.problem, 'read') === 'signed_out') {
        setPhase('signed_out')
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
  }
}
