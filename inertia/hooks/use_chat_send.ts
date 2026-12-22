import { useEffect, useRef, useState } from 'react'
import { blockedBy, type BlockedBy } from '@shared/ui/chat_block'
import {
  attemptFor,
  chatFailure,
  draftAfterSend,
  sendBody,
  startBody,
  type Attempt,
  type ChatEntry,
  type ChatMessage,
  type StartGuest,
} from '@shared/ui/chat_thread'
import {
  fieldMessages,
  gotNoAnswer,
  guestMeaning,
  guestPress,
  guestShows,
  heldOf,
  requiresGuest,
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
import type { useApiMutation } from '~/hooks/use_api_mutation'
import type { ChatPhotos } from '~/hooks/use_chat_photos'
import { useStepFailure, type GuestSteps } from '~/hooks/use_guest_steps'
import type { ApiOutcome } from '~/lib/api'
import { pressIo } from '~/lib/guest_press'

/*
 * What the chat window writes (docs/08 §4.3 `ChatWindow`; docs/09 §13.12 rules 9, 13, 14 and 15;
 * chat part C2): the text in the field and its `client_message_id`, the start and the send, and
 * what a refused one shows. It is the writing half of `useChatConversation`, its only caller, which
 * holds what is read: the conversation, its thread, its channel. This hook looks at the open
 * conversation (`openId`) and never sets it: `landed`, `joined` and `dropChat` change what is read.
 *
 * The first send from an entry calls `startConversation` (which reuses the newest conversation
 * with the shop and adds the entry's card); every later one calls `sendMessage`. Each message
 * has a `client_message_id` kept for its retries while its text is unchanged (`attemptFor`).
 * A failed send keeps the text; a successful one clears only what was sent, since the field
 * stays editable during the call (`draftAfterSend`).
 *
 * A guest's "Send" with no conversation (rule 14; chat part C3; T-UI-075) opens step 2 and makes no
 * call; the start with `guest` goes from there (`startWithGuest`), and every write of a guest goes
 * through a press that sends it again once after the refusals of rule 14 (`guestPress`). What a
 * refused start or send shows is `guestShows`, which this hook applies.
 *
 * What is typed and not sent goes to the launcher (`onHold`) with its `client_message_id` and the
 * photos that are ready, and comes back from it (`held`); a message that was sent, and a start that
 * was answered, are told to it by `onChange` also when the window has closed, since a request
 * outlives the window.
 *
 * A send takes the IDs of the message's photos (rule 15; chat part C5; `photo_ids`, also on a start
 * that reuses the chat), a send that worked clears them, and a 422 `photo_unavailable` marks the
 * photos it names and keeps the text.
 *
 * A start or a send that a block refuses (403 `CHAT_BLOCKED`; rule 16; chat part C6) keeps the text
 * and the photos; `refusedByBlock` of the reads shows the note, or opens the chat it is about.
 */
const WRITE_TIMEOUT_MS = 30_000

type Refused = Extract<ApiOutcome<unknown>, { ok: false }>

// What a start with `guest` answers its form: sent, a 422 on its fields, or anything else.
export type StartAnswer =
  | { kind: 'sent' }
  | { kind: 'fields'; messages: Partial<Record<FieldName, FieldMessage>> }
  | { kind: 'other' }

type Prepared = { text: string; sentDraft: string; next: Attempt; photoIds: readonly string[] }

export function useChatSend(input: {
  entry: ChatEntry
  // The conversation of a row of `/messages`; null for a window from an entry point.
  knownId: string | null
  signedIn: boolean
  // The launcher's, as the window has them.
  held: Held | null
  onHold: (held: Held | null) => void
  onChange: (change: WindowChange) => void
  onChats: () => void
  // The one request of the window, the steps that wait for it, and the photos of the message.
  mutation: ReturnType<typeof useApiMutation>
  guest: GuestSteps
  photos: ChatPhotos
  // Set by the reads and only looked at here: the session, aborted once the window has closed, and
  // the conversation that is open.
  session: { readonly current: AbortController | null }
  openId: { readonly current: string | null }
  // Whether this window has sent a message to the chat on the screen.
  sent: boolean
  setSent: (sent: true) => void
  setPhase: (phase: 'signed_out') => void
  setClosed: (closed: ChatClosed) => void
  lostNotice: GuestNotice
  dropChat: (notice: GuestNotice | null) => void
  // Shows the note of a block that refused a write to the chat `asked`, null for a start without one;
  // false when there is no chat to show it in.
  refusedByBlock: (by: BlockedBy, asked: string | null) => Promise<boolean>
  landed: (started: string, message: ChatMessage) => void
  joined: (message: ChatMessage) => void
}) {
  const { entry, knownId, signedIn, held, onHold, onChange, onChats } = input
  const { mutation, guest, photos, session, openId, sent, setSent } = input
  const { setPhase, setClosed, lostNotice, dropChat, refusedByBlock, landed, joined } = input
  const orderEntry = 'entryPoint' in entry && entry.entryPoint === 'order'
  const { go: goStep } = guest

  const [draft, setDraft] = useState(held?.text ?? '')
  const [sendFailed, setSendFailed] = useState(false)
  // Step 2's notice: a step change clears it, and a new request replaces it.
  const [startFailure, setStartFailure] = useStepFailure<StartFailure>(guest.step)
  // The `client_message_id` of a start with `guest` that was sent and has no answer (yet): sent
  // again, a 429 may be its own (`guestPress`). The launcher keeps it with the text.
  const [unansweredId, setUnansweredId] = useState<string | null>(
    held?.unanswered === true ? (held.attempt?.id ?? null) : null
  )
  const attempt = useRef<Attempt | null>(held?.attempt ?? null)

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
    // `RATE_LIMITED` says how long to wait by itself (`retryIn`), and a block has its note (`blockRefused`).
    else if (failure !== 'blocked' && outcome.problem.code !== 'RATE_LIMITED') setSendFailed(true)
  }

  // After any refused write: a block shows its note, or "Not sent. Try again" when no chat is there for it.
  async function blockRefused(outcome: Refused, asked: string | null) {
    const by = 'problem' in outcome ? blockedBy(outcome.problem) : null
    if (by !== null && !(await refusedByBlock(by, asked))) setSendFailed(true)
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
    return pressIo(entry.shopSlug, () => session.current?.signal.aborted ?? true)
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
      let answer: StartAnswer = { kind: 'other' }
      if (signedIn) writeFailed(outcome, 'start')
      else answer = guestWriteFailed(outcome, call, pressed?.trail ?? null, prepared)
      await blockRefused(outcome, asked)
      return answer
    }
    const { conversation_id: started, message } = outcome.data.data
    // It is written, whatever the window is by now: the launcher drops the text of this ID and the
    // photos this message carried (`photoIds`: one added since the send began stays, `heldAfter`),
    // and the header learns that the customer has a chat (or a guest, one).
    onChange({
      kind: 'sent',
      attemptId: prepared.next.id,
      sentDraft: prepared.sentDraft,
      photoIds: prepared.photoIds,
    })
    onChats()
    photos.sent(prepared.photoIds)
    attempt.current = null
    setUnansweredId(null)
    setDraft((current) => draftAfterSend(current, prepared.sentDraft))
    setSent(true)
    setStartFailure(null)
    landed(started, message)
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
      await blockRefused(outcome, id)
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
    joined(message)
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

  return { draft, setDraft, sendFailed, startFailure, send, startWithGuest }
}
