import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { router, usePage } from '@inertiajs/react'
import { blockedBy, type BlockedBy } from '@shared/ui/chat_block'
import {
  EMPTY_THREAD,
  attemptFor,
  chatFailure,
  draftAfterSend,
  laterTime,
  mergeMessages,
  sendBody,
  withChatMoved,
  withNewest,
  withOlder,
  withSent,
  type Attempt,
  type ChatMessage,
  type Page,
  type Thread,
} from '@shared/ui/chat_thread'
import {
  blocksOf,
  blocksRefused,
  composerNote,
  createReadMarks,
  refusalEnds,
  type MarkAnswer,
  type Refusal,
  type ShopBlocks,
  type ShopConversation,
} from '@shared/ui/inbox'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useChatPhotos } from '~/hooks/use_chat_photos'
import { useInboxAnswer } from '~/hooks/use_inbox_answer'
import { apiCall, type ApiOutcome } from '~/lib/api'
import { shopPhotoCalls } from '~/lib/chat_photo_calls'

/*
 * The seller's side of one conversation on the Messages page (docs/08 §4.3 `InboxThread`; docs/09
 * §13.12 rules 7, 8 and 13; docs/07 §3.4; chat part C2): what it holds, what it writes and what it
 * marks. The thread is keyed by its conversation, so everything here starts again for another
 * conversation, and the text typed in its composer belongs to it: opening another one never
 * carries it over. It follows no channel: the seller layout does (`useShopInbox`), and what a
 * signal brings reaches this hook as new props, which are merged, never swapped in.
 *
 * - The props are the conversation's newest page (`messages`, newest first) and its own row
 *   (`conversation`). Each time they change, after a reload, the page joins the thread
 *   (`withNewest`), so the older pages the member loaded with "Show earlier messages", a message
 *   just sent and the text being typed all stay, and an answer that is older than what the thread
 *   holds never replaces it. "Seen" (`customer_read_at`) only moves forward. When the row says that
 *   the chat has moved into an account (`is_guest` turns false), the held messages of the customer's
 *   side are marked as written as a guest first, so the pages held beyond the newest are as the
 *   page is (`withChatMoved`).
 * - A send is `sendShopMessage`. Its message has a `client_message_id` kept for its retries while
 *   its text is unchanged (`attemptFor`); a failed send keeps the text, and a successful one clears
 *   only what was sent, since the field stays editable during the call (`draftAfterSend`).
 * - A customer message in the open conversation, in a visible tab, is marked read
 *   (`markShopConversationRead`), each message asked for once, so a refused mark is not asked again
 *   and nothing loops. The first mark, the one that opening the conversation owes, is the member's
 *   own act, and counts as their activity; every later one is the page's own and carries
 *   `X-Poll: 1`, so an open page never keeps a seller session awake (docs/07 §3.4). A conversation
 *   that was read to its end when it opened owes none. While chat is off nothing is marked. Which
 *   marks go is `createReadMarks`: the opening's names the newest row of either side, since a member
 *   can have marked the chat as unread, and "Mark as unread" holds them all back (`marks`).
 * - A 503 `PROVIDER_UNAVAILABLE` turns the composer into "Chat is paused.", and a 403
 *   `SHOP_NOT_ACTIVE` into "can't answer right now". Both end from the page's props, not from an
 *   event: the next props that Inertia applied after the refusal (a reload or a visit; the thread
 *   stays mounted across them) end the first when `chat.enabled` is true and the second when the
 *   shop's `status` can answer (`refusalEnds`; the reload brings `current_shop` for it).
 * - Which side has blocked the chat is the row's (chat part C6; `blocksOf`). What an answer says of it
 *   shows at once: a 204 of the ⋮ menu (`changeBlocks`) and a 403 `CHAT_BLOCKED` to a send or an
 *   upload, until the page's props have been read again (`useInboxAnswer`). The text and the photos
 *   stay, for when the chat is unblocked.
 * - A message's photos (chat part C5; docs/09 §13.12 rules 13 and 15) are `useChatPhotos`, wired
 *   here with the shop's calls: a send takes their IDs (`photo_ids`), one that worked clears them,
 *   and a 422 `photo_unavailable` marks the photos it names and keeps the text. A 401 to a photo's
 *   call visits the sign-in page as `useApiMutation` does, and 403 `SHOP_NOT_ACTIVE` is the note of
 *   a send. They are kept with the draft: across a reload of the props, never into another
 *   conversation, since the thread is keyed by it.
 */
const READ_TIMEOUT_MS = 15_000
const WRITE_TIMEOUT_MS = 30_000

type Refused = Extract<ApiOutcome<unknown>, { ok: false }>
type MessagesAnswer = { items: ChatMessage[]; next_cursor: string | null }

// The server answers newest first; the thread is oldest first.
function pageOf(answer: MessagesAnswer): Page {
  return { messages: mergeMessages<ChatMessage>([], answer.items), next: answer.next_cursor }
}

// `listShopConversationMessages` takes `cursor` in its query, which its generated type leaves out
// (the controller reads the query itself), so the arguments are a variable: only a literal is
// checked for members the type lacks.
function listMessages(
  shopSlug: string,
  conversationId: string,
  cursor: string,
  signal: AbortSignal
) {
  const args = {
    params: { shopSlug, conversationId },
    query: { cursor },
    signal,
    timeout: READ_TIMEOUT_MS,
  }
  return apiCall(() => client.request('listShopConversationMessages', args))
}

function markRead(shopSlug: string, conversationId: string, messageId: string, poll: boolean) {
  return apiCall(() =>
    client.request('markShopConversationRead', {
      params: { shopSlug, conversationId },
      body: { last_message_id: messageId },
      // What the page sends by itself is a poll; the mark that opening owes is the member's own act.
      ...(poll ? { headers: { 'X-Poll': '1' } } : {}),
      timeout: READ_TIMEOUT_MS,
    })
  )
}

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener('visibilitychange', notify)
  return () => document.removeEventListener('visibilitychange', notify)
}
const isVisible = () => document.visibilityState === 'visible'
const serverVisible = () => true

export function useInboxThread(input: {
  shopSlug: string
  shopStatus: string
  chatEnabled: boolean
  conversation: ShopConversation
  messages: MessagesAnswer
}) {
  const { shopSlug, shopStatus, chatEnabled, conversation, messages } = input
  const conversationId = conversation.id

  const { props } = usePage()
  const mutation = useApiMutation()
  const [thread, setThread] = useState<Thread>(() => withNewest(EMPTY_THREAD, pageOf(messages)))
  const [seenMessages, setSeenMessages] = useState(messages)
  const [guestChat, setGuestChat] = useState(conversation.customer.is_guest)
  const [readAt, setReadAt] = useState(conversation.customer_read_at)
  const [draft, setDraft] = useState('')
  // What the last send or mark was refused for, with the page's props as they were then.
  const [refusal, setRefusal] = useState<{ kind: Refusal; under: unknown } | null>(null)
  const [sendFailed, setSendFailed] = useState(false)
  const [earlier, setEarlier] = useState<'idle' | 'loading' | 'failed'>('idle')
  const visible = useSyncExternalStore(subscribeVisibility, isVisible, serverVisible)

  const session = useRef<AbortController | null>(null)
  const latestProps = useRef<unknown>(props)
  const attempt = useRef<Attempt | null>(null)
  // The read marks; `marksTurn` grows when "Mark as unread" has failed, so that they are looked at again.
  const [readMarks] = useState(createReadMarks)
  const [marksTurn, setMarksTurn] = useState(0)

  // Who has blocked the chat: the page's row, or what an answer has said since.
  const [answered, showBlocks] = useInboxAnswer<ShopBlocks>()
  const blocks = answered ?? blocksOf(conversation)
  const latestBlocks = useRef(blocks)

  useEffect(() => {
    const abort = new AbortController()
    session.current = abort
    return () => abort.abort()
  }, [])

  useEffect(() => {
    latestProps.current = props
    latestBlocks.current = blocks
  })
  const refuse = useCallback((kind: Refusal) => {
    setRefusal({ kind, under: latestProps.current })
  }, [])
  const changeBlocks = useCallback(
    (change: (held: ShopBlocks) => ShopBlocks) => {
      latestBlocks.current = change(latestBlocks.current)
      showBlocks(latestBlocks.current)
    },
    [showBlocks]
  )
  const refusedBy = useCallback(
    (by: BlockedBy) => changeBlocks((held) => blocksRefused(held, by)),
    [changeBlocks]
  )

  // The message's photos, with the shop's calls.
  const photoCalls = useCallback((id: string) => shopPhotoCalls(shopSlug, id), [shopSlug])
  const signingIn = useRef(false)
  const photos = useChatPhotos({
    calls: photoCalls,
    conversationId,
    // As `useApiMutation` does for a 401: to the sign-in page, and back here afterwards, once.
    onSignedOut: () => {
      if (signingIn.current) return
      signingIn.current = true
      const here = encodeURIComponent(`${window.location.pathname}${window.location.search}`)
      router.visit(`/login?return_to=${here}`)
    },
    onShopInactive: () => refuse('shop_inactive'),
    onBlocked: (_id, by) => refusedBy(by),
  })

  // The customer signed in and the chat moved into their account while it is open: what the thread
  // holds was a guest's, whatever page it came with, so it is marked before the next page joins it
  // (`withChatMoved`). Done as the props arrive, as the page below is, and first.
  const isGuest = conversation.customer.is_guest
  if (guestChat !== isGuest) {
    setGuestChat(isGuest)
    setThread((current) => withChatMoved(current, { wasGuest: guestChat, isGuest }))
  }

  // A reload brought the newest page again: it joins the thread and never shrinks it. Done as the
  // props arrive, not in an effect, so no render shows the thread without it.
  if (seenMessages !== messages) {
    setSeenMessages(messages)
    setThread((current) => withNewest(current, pageOf(messages)))
  }

  // "Seen" only moves forward, so an older answer never undoes a newer one.
  const seenAt = laterTime(readAt, conversation.customer_read_at)
  if (seenAt !== readAt) setReadAt(seenAt)

  // A refusal lasts until the page's props, applied after it, say the shop can answer again (`refusalEnds`):
  // the thread stays mounted across the visits and reloads of the page, so nothing else ends it. Done as
  // the props arrive, as the messages are, so no render shows the note after they say otherwise.
  if (
    refusal !== null &&
    refusalEnds({
      refusal: refusal.kind,
      fresh: props !== refusal.under,
      chatEnabled,
      status: shopStatus,
    })
  ) {
    setRefusal(null)
  }
  const closed = refusal === null ? null : refusal.kind

  const sendMark = useCallback(
    async (messageId: string, poll: boolean): Promise<MarkAnswer> => {
      const outcome = await markRead(shopSlug, conversationId, messageId, poll)
      if (outcome.ok) return 'marked'
      if ('offline' in outcome) return 'offline'
      if (chatFailure(outcome.problem, 'mark') === 'paused') refuse('paused')
      return 'refused'
    },
    [conversationId, refuse, shopSlug]
  )

  // A message the member is looking at is marked read; each message is asked for once.
  useEffect(() => {
    if (!chatEnabled || closed === 'paused') return
    readMarks.look({
      messages: thread.messages,
      unread: conversation.unread,
      visible,
      send: sendMark,
    })
  }, [
    chatEnabled,
    closed,
    conversation.unread,
    marksTurn,
    readMarks,
    sendMark,
    thread.messages,
    visible,
  ])

  // For "Mark as unread": no mark from its press on, and again after it has failed.
  const marks = {
    hold: readMarks.hold,
    release: () => {
      readMarks.release()
      setMarksTurn((turn) => turn + 1)
    },
  }

  const writeFailed = useCallback(
    (outcome: Refused) => {
      if ('offline' in outcome) {
        setSendFailed(true)
        return
      }
      const failure = chatFailure(outcome.problem, 'send')
      if (failure === 'paused') refuse('paused')
      else if (failure === 'shop_inactive') refuse('shop_inactive')
      else if (failure === 'blocked') refusedBy(blockedBy(outcome.problem) ?? 'customer')
      // `RATE_LIMITED` says how long to wait by itself (`retryIn`); a 401 visits the sign-in page.
      else if (failure !== 'signed_out' && outcome.problem.code !== 'RATE_LIMITED') {
        setSendFailed(true)
      }
    },
    [refuse, refusedBy]
  )

  // Whether the message was sent, so the caller can put the focus back in the field.
  async function send(): Promise<boolean> {
    const text = draft.trim()
    const photoIds = photos.photoIds
    // Send waits while a photo is on its way, held, or not added, and needs a text or a photo.
    if (photos.gate(draft, mutation.pending) !== 'ok') return false
    // The field stays editable during the call: what is typed meanwhile is kept (`draftAfterSend`).
    const sentDraft = draft
    // Other photos, or the same in another order, are another message (`attemptFor`).
    const next = attemptFor(attempt.current, draft, () => crypto.randomUUID(), photoIds)
    attempt.current = next
    setSendFailed(false)
    const outcome = await mutation.run(() =>
      client.request('sendShopMessage', {
        params: { shopSlug, conversationId },
        body: sendBody(next.id, text, photoIds),
        timeout: WRITE_TIMEOUT_MS,
      })
    )
    if (outcome === null) return false
    if (!outcome.ok) {
      // 422 `photo_unavailable` marks the photos it names and keeps the text (`refusedBy`).
      if (!photos.refusedBy(photoIds, outcome)) writeFailed(outcome)
      return false
    }
    attempt.current = null
    setDraft((current) => draftAfterSend(current, sentDraft))
    photos.sent(photoIds)
    setThread((current) => withSent(current, outcome.data.data))
    return true
  }

  async function showEarlier() {
    const cursor = thread.older
    const signal = session.current?.signal
    if (typeof cursor !== 'string' || signal === undefined || earlier === 'loading') return
    setEarlier('loading')
    const outcome = await listMessages(shopSlug, conversationId, cursor, signal)
    if (signal.aborted) return
    if (!outcome.ok) {
      setEarlier('failed')
      return
    }
    const page = pageOf({ items: outcome.data.data, next_cursor: outcome.data.meta.next_cursor })
    setThread((current) => withOlder(current, cursor, page))
    setEarlier('idle')
  }

  return {
    messages: thread.messages,
    // "Seen": the time the customer has read up to.
    customerReadAt: seenAt,
    hasEarlier: typeof thread.older === 'string',
    earlier,
    draft,
    setDraft,
    note: composerNote({ chatEnabled, closed, status: shopStatus, blocks }),
    // For the ⋮ menu: whether the shop's own block stands, and what its calls change.
    ownBlock: blocks.own,
    changeBlocks,
    pause: () => refuse('paused'),
    marks,
    sendFailed,
    pending: mutation.pending,
    retryIn: mutation.retryIn,
    send,
    showEarlier,
    photos,
  }
}
