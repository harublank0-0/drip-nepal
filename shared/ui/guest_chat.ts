import { isStaleToken } from '../api/problem.js'
import type { ShrunkBlob } from './photo_shrink.js'
import {
  draftAfterSend,
  samePhotoIds,
  withSent,
  type Attempt,
  type ChatMessage,
  type StartGuest,
  type Thread,
} from './chat_thread.js'

/*
 * The rules of a guest's window that need no browser (docs/08 §3.1 "The guest's steps in the chat
 * window", §4.3 `GuestDetails`, `ContinueChat`; docs/09 §13.12 rule 14; chat part C3; T-UI-075):
 * the steps and where Back leads, what each keeps, what each answer means in a guest's window,
 * how often one press may send, and the checks of a name, an email and a code. The components
 * and hooks (`inertia/components/chat/`, `use_guest_steps.ts`, `use_chat_conversation.ts`) only
 * draw and send what these say. Nothing here reads the page, the network or the clock.
 */

// ---- the steps -----------------------------------------------------------------------------

/*
 * 1 `question` (the messages and the composer), 2 `details` ("Where should the reply go?"),
 * 3 `email` ("Continue an earlier chat") and 4 `code` ("Enter the code"). `emailFrom` is the step
 * that opened step 3, where Back from it leads. `codeKind` says how step 4 was opened: after a
 * request for a code, or by "I already have a code", which sent no request.
 */
export type GuestStep = 'question' | 'details' | 'email' | 'code'

// What the steps share while the window is open: the name, one email for steps 2 to 4, the box.
// The code is not here: it is the code form's own, gone with the step.
export type Kept = { name: string; email: string; ageConfirmed: boolean }

export type Steps = {
  step: GuestStep
  emailFrom: 'question' | 'details'
  codeKind: 'asked' | 'have'
  kept: Kept
}

export const FIRST_STEPS: Steps = {
  step: 'question',
  emailFrom: 'question',
  codeKind: 'asked',
  kept: { name: '', email: '', ageConfirmed: false },
}

export type StepEvent =
  // "Send" with no conversation: step 1 to 2, and no call.
  | { type: 'send' }
  // "Chatted with us before? Continue that chat", from step 1 or 2. While a request runs (`busy`)
  // it waits, as Back does: the answer would pull the guest out of step 3, or hide a field's 422.
  | { type: 'continue'; busy?: boolean }
  // A code was asked for (from step 3, or "Send a new code" in step 4).
  | { type: 'asked' }
  // "I already have a code": step 3 to 4 with no request.
  | { type: 'have_code' }
  // Back, or Escape. While a request runs (`busy`) it waits for the answer.
  | { type: 'back'; busy?: boolean }
  | { type: 'to_details' }
  | { type: 'to_email' }
  | { type: 'to_question' }
  | { type: 'type'; change: Partial<Kept> }
  // Everything forgotten, the email and the box too: the guest's Messages page does it at a right
  // code and when the chats are closed, so no address stays on a page that is handed on.
  | { type: 'reset' }

export function stepsAfter(state: Steps, event: StepEvent): Steps {
  switch (event.type) {
    case 'send':
      return state.step === 'question' ? { ...state, step: 'details' } : state
    case 'continue':
      if (event.busy === true) return state
      return state.step === 'question' || state.step === 'details'
        ? { ...state, step: 'email', emailFrom: state.step }
        : state
    case 'asked':
      return state.step === 'email' || state.step === 'code'
        ? { ...state, step: 'code', codeKind: 'asked' }
        : state
    case 'have_code':
      return state.step === 'email' ? { ...state, step: 'code', codeKind: 'have' } : state
    case 'back':
      if (event.busy === true) return state
      if (state.step === 'details') return { ...state, step: 'question' }
      if (state.step === 'email') return { ...state, step: state.emailFrom }
      if (state.step === 'code') return { ...state, step: 'email' }
      return state
    case 'to_details':
      return { ...state, step: 'details' }
    case 'to_email':
      return { ...state, step: 'email' }
    case 'to_question':
      return { ...state, step: 'question' }
    case 'type':
      return { ...state, kept: { ...state.kept, ...event.change } }
    case 'reset':
      return FIRST_STEPS
  }
}

/*
 * Whether Escape belongs to the steps: in steps 2 to 4 the window takes it before the dialog does
 * and goes one step back, or waits while a request runs; in step 1 and in a chat it closes the
 * window, as before (docs/08 §9.1).
 */
export function escapeTakenByStep(step: GuestStep): boolean {
  return step !== 'question'
}

/*
 * Where the focus goes when the window comes back to the question from a step (docs/08 §9.1): the
 * step that had it is gone, and so no field of the question was there to keep it. The text that
 * takes the composer's place (chat paused, a shop that does not take chats, a product off sale, an
 * order that takes no question) takes it, `noteTakesFocus` of `chat_thread.ts` not covering a note
 * that was there before the field; else the message field has it; and a window with no composer
 * (a row of `/messages` whose chat is gone) gives it to its heading. Null when no step was left.
 */
export type FocusBack = 'note' | 'field' | 'heading'

export function focusAfterStep(input: {
  from: GuestStep
  to: GuestStep
  note: boolean
  composer: boolean
}): FocusBack | null {
  if (input.to !== 'question' || input.from === 'question') return null
  if (!input.composer) return 'heading'
  return input.note ? 'note' : 'field'
}

/*
 * What a failure of a step shows for as long as it is the step it was made in: a new step starts
 * clean. The one exception is `gone` ("This code can't be used here any more"), which is set in
 * step 4 for the step 3 it opens (docs/08 §3.1). Use it with the failure's own state.
 */
export function failureAfterStep<K extends string>(failure: K | null, step: GuestStep): K | null {
  return failure === 'gone' && step === 'email' ? failure : null
}

// ---- what the launcher keeps -----------------------------------------------------------------

/*
 * A photo that was ready when the window closed, kept by the launcher with the typed text (docs/08
 * §3.1 "Photos in chat", "When the window closes"; chat part C5): data only, so that the launcher
 * stays free of code. `blob` is the photo made smaller, for the tile's preview and for "Try again";
 * `photoId` is the server's ID, which the next send names. A window that opens the same
 * conversation shows these again, and one that opens another, or none, drops them.
 */
export type HeldPhoto = {
  conversationId: string
  photoId: string
  blob: ShrunkBlob
  width: number
  height: number
}

/*
 * The text typed and not sent, with its `client_message_id`, and the photos that were ready, which
 * the launcher keeps for as long as the page stays open and hands to the window when it opens
 * again (docs/09 §13.12 rule 9). A signed-in customer's text is kept the same way. Nothing else of
 * the window is: the name, the email, the box and the code go with the window, and none of it is
 * ever written to storage. `unanswered` says that a start with this ID was sent and has not been
 * answered, so that a window opened again sends it as one that may be still running (a 429 to it
 * is waited out, rule 14).
 */
export type Held = {
  text: string
  attempt: Attempt | null
  unanswered: boolean
  photos: readonly HeldPhoto[]
}

const normalised = (raw: string) => raw.trim().normalize('NFC')

/*
 * Null when nothing is typed and no photo is ready; the ID, and what it says, only while it still
 * belongs to the text and to the photos, in their order (`attemptFor`): a text with other photos
 * is another message, so another ID is drawn at the next "Send".
 */
export function heldOf(
  draft: string,
  attempt: Attempt | null,
  unanswered = false,
  photos: readonly HeldPhoto[] = []
): Held | null {
  if (draft.trim() === '' && photos.length === 0) return null
  const own =
    attempt !== null &&
    attempt.text === normalised(draft) &&
    samePhotoIds(
      attempt.photoIds,
      photos.map((photo) => photo.photoId)
    )
      ? attempt
      : null
  return { text: draft, attempt: own, unanswered: own !== null && unanswered, photos: [...photos] }
}

/*
 * What happened in the window that the launcher learns even when the window has closed, since a
 * request outlives it: a message was sent, or a start was answered. That the chats changed (a
 * message sent, a read mark, a code that opened chats) goes to the launcher by a callback of its
 * own, `onChats`, whose rules are `createChatReads` (`shared/ui/chat_reads.ts`).
 */
export type WindowChange =
  | { kind: 'sent'; attemptId: string; sentDraft: string; photoIds?: readonly string[] }
  | { kind: 'answered'; attemptId: string }

/*
 * What the launcher keeps after such a change. A message that was sent leaves nothing of its text
 * (what was typed after it stays, as `draftAfterSend` has it) and nothing of its photos: those named
 * by `photoIds`, or all of them when the change does not say, since the strip is sent whole and
 * cannot change during a send. A start that was answered is no longer a start that may be running. A
 * text that is not this attempt's is left as it is.
 */
export function heldAfter(held: Held | null, change: WindowChange): Held | null {
  if (held === null) return null
  const own = held.attempt !== null && held.attempt.id === change.attemptId
  if (change.kind === 'answered') return own ? { ...held, unanswered: false } : held
  if (own) return null
  const sent = change.photoIds === undefined ? null : new Set(change.photoIds)
  const photos = sent === null ? [] : held.photos.filter((photo) => !sent.has(photo.photoId))
  return heldOf(draftAfterSend(held.text, change.sentDraft), held.attempt, held.unanswered, photos)
}

/*
 * What the launcher keeps once a chat has left the window (`dropChat`, and a guest's `closeGuestChats`;
 * docs/08 §3.1 "When the window closes"): the typed text stays, and the photos held for that chat
 * go, those of `conversationId`, or all of them when it is not given. Nothing is left to keep when
 * there is no text either. An ID drawn for the text and those photos goes with them (`heldOf`).
 */
export function heldWithoutPhotos(held: Held | null, conversationId?: string): Held | null {
  if (held === null) return null
  const photos =
    conversationId === undefined
      ? []
      : held.photos.filter((photo) => photo.conversationId !== conversationId)
  return heldOf(held.text, held.attempt, held.unanswered, photos)
}

// ---- name, email and code --------------------------------------------------------------------

// A guest's name is 1 to 80 characters in code points (`GUEST_NAME_MAX` of the validator).
export const GUEST_NAME_MAX = 80

export const cleanName = normalised

export function nameFits(raw: string): boolean {
  const name = cleanName(raw)
  const length = [...name].length
  return length >= 1 && length <= GUEST_NAME_MAX && !name.includes('\u0000')
}

// The address as the server keeps it: trimmed and in lower case.
export const cleanEmail = (raw: string) => raw.trim().toLowerCase()

/*
 * Whether an address looks like one, by the server's rule (`accountEmail`): at most 254
 * characters, an `@` with text on both sides and a dot after it, no space, and never in the
 * reserved domain `.invalid`. The server is still the authority; this only catches typing slips
 * before a request, and decides when the typed address is shown back.
 */
export function emailFits(raw: string): boolean {
  const email = cleanEmail(raw)
  if (email.length < 3 || email.length > 254) return false
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return false
  return email.slice(email.lastIndexOf('.') + 1) !== 'invalid'
}

// Spaces typed in a code, which a phone's keyboard or a paste brings, are dropped before it is sent.
export const cleanCode = (raw: string) => raw.replace(/\s+/g, '')

export const codeFits = (raw: string) => /^[0-9]{6}$/.test(cleanCode(raw))

// What `startConversation` takes as `guest`: the checked name and email, and the confirmation.
export function guestOf(kept: Kept): StartGuest {
  return { name: cleanName(kept.name), email: cleanEmail(kept.email), age_confirmed: true }
}

/*
 * A message that holds an address (`{email}`) is drawn with the address in bold, wrapped and never
 * cut: the catalog is given this mark for `{email}`, and the component cuts the text at it.
 */
export const EMAIL_MARK = '\u2063'

export function aroundEmail(text: string): { before: string; after: string } {
  const at = text.indexOf(EMAIL_MARK)
  if (at === -1) return { before: text, after: '' }
  return { before: text.slice(0, at), after: text.slice(at + EMAIL_MARK.length) }
}

// ---- what the window shows, and when it says so ---------------------------------------------------

// What takes the composer's place: chat paused, a shop that does not take chats, a product off sale
// (a guest's start answers `not_listed`), an order that takes no question here (a guest's start).
export type ChatClosed = 'paused' | 'shop_inactive' | 'not_for_sale' | 'order_lost'

// What the question step says in place of "Ask {shop} a question": the chat left this browser, or
// the code opened nothing; the two `_row` ones are for a window opened from a row of `/messages`.
export type GuestNotice = 'lost' | 'lost_row' | 'no_chat' | 'no_chat_row'

// What step 2 says above its button when its start did not go through.
export type StartFailure = 'retry' | 'cookies' | 'signed_in'

/*
 * Whether a notice is announced by the window (`announce`, docs/08 §3.1 "Notices are announced").
 * A list that is mounted with its text in it is not read out, which is how most notices arrive:
 * after the right code, or when a row's window opens. The exception is a chat lost while it is on
 * the screen, a row's or the question's: its list is there with its messages before the text, so
 * its `role="log"` reads the text, and announcing it too would say it twice. `listShown` is whether
 * the window held a conversation when the notice came.
 */
export function announcesNotice(listShown: boolean): boolean {
  return !listShown
}

/*
 * Whether an answer belongs to the chat that is open now. Reads, a send, a read mark and "Show
 * earlier messages" are asked for one conversation and answer later; if it was dropped or another
 * one is open by then, the answer changes nothing, so a late answer never puts a message into
 * another chat's thread or drops the chat that took its place (docs/09 §13.12 rule 14).
 */
export function stillOpen(openId: string | null, askedId: string | null): boolean {
  return askedId !== null && openId === askedId
}

/*
 * Which conversation the window opens, from the ids of the shop's conversations in the list,
 * newest first. A window from an entry point opens the newest. A window from a row opens its
 * own, and, once a code was right, the shop's newest when its own is not in the list: that chat
 * went into an account or the code was for another email (docs/08 §3.1). Before a code a row
 * that is not in the list is read all the same, and its 404 is "not open here any more".
 */
export function conversationToOpen(input: {
  knownId: string | null
  afterCode: boolean
  rows: readonly string[]
}): string | null {
  const { knownId, afterCode, rows } = input
  if (knownId === null) return rows[0] ?? null
  if (rows.includes(knownId)) return knownId
  return afterCode ? (rows[0] ?? null) : knownId
}

// Whether the list holds a chat that was not in it before the code (`before` is what the window last saw).
export function newChatThere(input: {
  before: readonly string[]
  now: readonly string[]
}): boolean {
  return input.now.some((id) => !input.before.includes(id))
}

// What a start's answer shows, from the meaning (`guestMeaning`) and the call: the window applies it.
export type Showing = {
  // Go to this step; null stays.
  step: 'question' | 'details' | null
  // The chat is gone: drop it, with this notice (null for none).
  drop: { notice: GuestNotice | null } | null
  closed: ChatClosed | null
  // Above step 2's button.
  failure: StartFailure | null
  // "Not sent. Try again" in the composer.
  sendFailed: boolean
  // The 422 lands on the form's fields.
  fields: boolean
}

const NOTHING: Showing = {
  step: null,
  drop: null,
  closed: null,
  failure: null,
  sendFailed: false,
  fields: false,
}

/*
 * What a refused start or send of a guest shows. `answer` is what the press and the answer said:
 * no answer (the network, a timeout or a failure of the server, which may have followed a commit),
 * the cookie message (`PressTrail.cookies`), or a meaning. A start with `guest` fails in step 2, a
 * send or a start without it in the composer (docs/08 §3.1).
 */
export function guestShows(input: {
  call: 'start_guest' | 'start' | 'send'
  answer: 'no_answer' | 'cookies' | GuestMeaning
  lostNotice: GuestNotice
}): Showing {
  const { call, answer, lostNotice } = input
  const failed: Showing =
    call === 'start_guest' ? { ...NOTHING, failure: 'retry' } : { ...NOTHING, sendFailed: true }
  switch (answer) {
    case 'cookies':
      return { ...NOTHING, failure: 'cookies' }
    case 'fields':
      return { ...NOTHING, fields: true }
    case 'paused':
    case 'shop_inactive':
    case 'order_lost':
    case 'not_for_sale':
      // In place of the composer, with the question kept: step 1 again.
      return { ...NOTHING, step: 'question', closed: answer }
    case 'lost':
      return { ...NOTHING, drop: { notice: lostNotice } }
    case 'details':
      // A conversation that left this browser since the window read it: the name and email are asked.
      return { ...NOTHING, step: 'details', drop: { notice: null } }
    case 'signed_in':
      return { ...NOTHING, failure: 'signed_in' }
    case 'question':
      return { ...NOTHING, step: 'question', sendFailed: true }
    case 'wait':
      // Says how long by itself (`retryIn`).
      return NOTHING
    default:
      return failed
  }
}

// ---- the thread of a guest's window ----------------------------------------------------------

/*
 * What a start's answer does to the thread. A start that answers with another `conversation_id`
 * than the open one (somebody else signed in on this browser meanwhile, and the message went
 * into their account) replaces the thread and never joins it: the messages on the screen are not
 * the answer's (docs/09 §13.12 rule 14).
 */
export function startedThread(
  thread: Thread,
  openId: string | null,
  startedId: string,
  message: ChatMessage
): Thread {
  if (openId !== null && openId !== startedId) return { messages: [message], older: undefined }
  return withSent(thread, message)
}

/*
 * Whether a window that has just been shown again reads its conversation: a guest's window holding
 * one does, whatever the state of its channel, because the stream outlives the browser's row for
 * a long time and the read answers 401 or 404 as soon as the chat is not this browser's. A
 * signed-in customer's window reads by signal and by timer only.
 */
export function readsOnShow(input: { signedIn: boolean; hasConversation: boolean }): boolean {
  return !input.signedIn && input.hasConversation
}

// ---- what an answer means in a guest's window ------------------------------------------------

/*
 * What is asked of the server in a guest's window: the first list, a later read, a read mark, and
 * each write of the window (`WindowWrite`), whose refusals `guestMeaning` reads. The press on the
 * page of an emailed link is no call of a window: what its refusals show is `openShows`
 * (`shared/ui/chat_link.ts`), so it has no place here.
 */
export type GuestCall = 'first_list' | 'read' | 'mark' | WindowWrite

/*
 * What a refusal means for a guest's window:
 * - `no_chats`: the first list answered 401, so this browser has no chats yet;
 * - `lost`: the server no longer knows this browser or this chat: the messages go;
 * - `details`: 422 `required` on `guest`, so step 2 opens;
 * - `signed_in`: 422 `not_allowed`, somebody signed in on this browser meanwhile;
 * - `fields`: 422 on the fields of the step (`fieldMessages`);
 * - `question`: any other 422 of a first message, back to step 1 with "Not sent. Try again";
 * - `not_for_sale`: 422 `not_listed` on the product, which no repeat will change;
 * - `email_step`: a 401 to a try of a code, back to step 3;
 * - `wait`: 429, which the button's own wait shows;
 * - `paused`, `shop_inactive`, `order_lost`: the states that replace the composer;
 * - `retry`: anything else, which a person may try again.
 */
export type GuestMeaning =
  | 'no_chats'
  | 'lost'
  | 'details'
  | 'signed_in'
  | 'fields'
  | 'question'
  | 'not_for_sale'
  | 'email_step'
  | 'wait'
  | 'paused'
  | 'shop_inactive'
  | 'order_lost'
  | 'retry'

// A problem as far as these rules read it; `Problem` of `shared/api/problem.ts` fits.
export type Refusal = {
  code: string
  status?: number
  errors?: readonly { field: string | null; code: string }[]
}

/*
 * Whether an answer is as good as none for a start with `guest` and for a try of a code: the
 * network or a timeout, and a failure of the server (a 502 or a 504 of a proxy arrives as a 5xx
 * after the server may have committed). Chat paused is an answer. Three places read it, a start
 * with `guest`, a try of a code and the close of the guest's Messages page (`closeShows`); a press
 * never sends again for one.
 */
export function gotNoAnswer(answer: 'offline' | Refusal): boolean {
  if (answer === 'offline') return true
  return (
    answer.status !== undefined && answer.status >= 500 && answer.code !== 'PROVIDER_UNAVAILABLE'
  )
}

const GUEST_FIELDS = ['guest.name', 'guest.email', 'guest.age_confirmed']

function items(problem: Refusal) {
  return problem.errors ?? []
}

function unprocessable(call: GuestCall, problem: Refusal): GuestMeaning {
  const found = items(problem)
  if (call === 'start' || call === 'start_guest') {
    if (found.some((item) => item.code === 'not_allowed')) return 'signed_in'
    if (found.some((item) => item.field === 'guest' && item.code === 'required')) return 'details'
    if (
      found.some((item) => item.field === 'item.product_public_id' && item.code === 'not_listed')
    ) {
      return 'not_for_sale'
    }
    if (call === 'start_guest' && found.some((item) => GUEST_FIELDS.includes(item.field ?? ''))) {
      return 'fields'
    }
    return 'question'
  }
  if (call === 'request_code' || call === 'verify_code') {
    if (found.some((item) => item.code === 'not_allowed')) return 'signed_in'
    if (found.some((item) => item.field === 'email' || item.field === 'code')) return 'fields'
  }
  return 'retry'
}

/*
 * The meaning of a refusal to `call` (docs/09 §13.12 rule 14). `about.order` is a start from an
 * order's entry point, whose 404 speaks of the order. A 401 that follows two refusals of a start
 * with `guest` or of a request for a code is the cookie message, which the press decides
 * (`PressTrail.cookies`), so here it is `retry`.
 */
export function guestMeaning(
  call: GuestCall,
  problem: Refusal,
  about: { order?: boolean } = {}
): GuestMeaning {
  switch (problem.code) {
    case 'RATE_LIMITED':
      return 'wait'
    case 'PROVIDER_UNAVAILABLE':
      return 'paused'
    case 'SHOP_NOT_ACTIVE':
      return 'shop_inactive'
    case 'UNAUTHENTICATED':
      if (call === 'first_list') return 'no_chats'
      if (call === 'verify_code') return 'email_step'
      if (call === 'start_guest' || call === 'request_code') return 'retry'
      return 'lost'
    case 'NOT_FOUND':
      if (call === 'start' || call === 'start_guest') {
        return about.order === true ? 'order_lost' : 'shop_inactive'
      }
      if (call === 'read' || call === 'send' || call === 'mark') return 'lost'
      return 'retry'
    case 'VALIDATION_FAILED':
      return unprocessable(call, problem)
    default:
      return 'retry'
  }
}

/*
 * Whether a 422 is "this page has no account": a signed-in customer's window, whose start the
 * server answers `required` on `guest` once the browser has become a known guest, means the
 * session ended. It is the one answer of a guest's window that the signed-in one reads too.
 */
export function requiresGuest(problem: Refusal): boolean {
  return (
    problem.code === 'VALIDATION_FAILED' &&
    items(problem).some((item) => item.field === 'guest' && item.code === 'required')
  )
}

// The form fields of the steps, and the message each gets (the component picks the words).
export type FieldName = 'name' | 'email' | 'age_confirmed' | 'code'
export type FieldMessage = 'name_rule' | 'email_rule' | 'age_rule' | 'code_rule' | 'code_incorrect'

// The server's 422 on a field, as the field that shows it: a code that does not work is one message.
export function fieldMessages(problem: Refusal): Partial<Record<FieldName, FieldMessage>> {
  const messages: Partial<Record<FieldName, FieldMessage>> = {}
  for (const item of items(problem)) {
    if (item.field === 'guest.name') messages.name = 'name_rule'
    else if (item.field === 'guest.email' || item.field === 'email') messages.email = 'email_rule'
    else if (item.field === 'guest.age_confirmed') messages.age_confirmed = 'age_rule'
    else if (item.field === 'code') {
      messages.code = item.code === 'code_incorrect' ? 'code_incorrect' : 'code_rule'
    }
  }
  return messages
}

/*
 * Whether the window reads its list before it says that a code did not work: after a try that got
 * no answer, and after a `code_incorrect` that follows one, since the first try may have been the
 * right one, which uses the code up (docs/06 §7.7). A chat that is there then opens as after a
 * right code.
 */
export function readsBeforeNo(input: {
  answer: 'no_answer' | 'incorrect'
  earlierWithoutAnswer: boolean
}): boolean {
  return input.answer === 'no_answer' || input.earlierWithoutAnswer
}

// ---- one press ---------------------------------------------------------------------------------

/*
 * The writes of a guest's window that go through a press. `start_guest` is a start with `guest`;
 * `start` one without it.
 */
export type WindowWrite = 'start_guest' | 'start' | 'send' | 'request_code' | 'verify_code'

/*
 * What a press can send: the writes of the window, and `open_link`, the press on the page of a
 * link in an email, the first call of a browser that may hold no chat cookie yet (chat part C4).
 */
export type GuestWrite = WindowWrite | 'open_link'

// A start with `guest`, a request for a code and the press on an emailed link are the three that
// a 401 sends once more, and the three whose second refusal says that the browser keeps no
// cookies: each may be the first call of a browser that has none yet.
const COOKIE_CALLS: ReadonlySet<GuestWrite> = new Set(['start_guest', 'request_code', 'open_link'])

// The repeats of a start after a 429 [Assumption, values owned here]: the one exception to "twice".
export const START_REPEAT_WAIT_MS = 5000
export const START_REPEATS = 3

export type PressIo = {
  // The problem an error carries; null for an error that is no answer (the network, a timeout).
  problemOf: (error: unknown) => Refusal | null
  // One read of the guest's list, which answers 200 or 401 and brings a fresh token; whether it did.
  refresh: () => Promise<boolean>
  wait: (ms: number) => Promise<void>
  // The window closed or the page left: nothing more is sent.
  stopped: () => boolean
}

// What the press did, for the caller to read after the answer: how often it sent, and the cookie message.
export type PressTrail = { sends: number; cookies: boolean }

/*
 * One press of a button: `send` once, and again after a refusal that a repeat can mend, never
 * more than twice because of refusals, whatever mix of 401 and 403 comes back (docs/09 §13.12
 * rule 14). It is `retryAfterRefresh` (`shared/ui/checkout_review.ts`) for a call whose answers
 * are told apart here:
 * - a 401 to a start with `guest`, a request for a code or the press on an emailed link: the
 *   browser held no chat cookie and the answer has set one, so the same request goes again at once;
 * - a 403 `FORBIDDEN`, the stale page of a guest whose session ended while the page stayed open
 *   (any other 403, `SHOP_NOT_ACTIVE`, is the shop's): `refresh` reads the list, whose answer
 *   brings a fresh token, and the same request goes again. When that read fails, the 403 is
 *   given back, and it means "Not sent. Try again";
 * - the repeat refused again: the error is given back, and `trail.cookies` is set only for the
 *   calls above, when both refusals were a 401 or a 403 `FORBIDDEN`. On a send, a read mark, a
 *   start without `guest` and a try of a code a 401 keeps its own meaning, after a 403 too.
 * - a 429 to a start with `guest` that was sent before and got no answer (`unanswered`): the first
 *   one may have made the chat and used the point, so it goes again after 5 seconds, three times
 *   at most, and then the 429 is given back for its wait to show.
 * A refusal is given back as the error `send` threw, so the mutation that wraps the press reads it.
 */
export function guestPress<T>(input: {
  call: GuestWrite
  send: () => Promise<T>
  io: PressIo
  unanswered?: boolean
}): { run: () => Promise<T>; trail: PressTrail } {
  const { call, send, io } = input
  const trail: PressTrail = { sends: 0, cookies: false }

  async function run(): Promise<T> {
    let repeated = false
    let waits = 0
    for (;;) {
      trail.sends += 1
      try {
        return await send()
      } catch (error) {
        const problem = io.problemOf(error)
        if (problem === null || io.stopped()) throw error
        if (problem.code === 'RATE_LIMITED') {
          if (call !== 'start_guest' || input.unanswered !== true || waits >= START_REPEATS) {
            throw error
          }
          waits += 1
          await io.wait(START_REPEAT_WAIT_MS)
          if (io.stopped()) throw error
          continue
        }
        const unauthenticated = problem.code === 'UNAUTHENTICATED'
        const stale = isStaleToken(problem)
        if (repeated) {
          trail.cookies = COOKIE_CALLS.has(call) && (unauthenticated || stale)
          throw error
        }
        if (unauthenticated && COOKIE_CALLS.has(call)) {
          repeated = true
          continue
        }
        if (stale) {
          repeated = true
          if (!(await io.refresh()) || io.stopped()) throw error
          continue
        }
        throw error
      }
    }
  }

  return { run, trail }
}

// ---- the guest's Messages page -----------------------------------------------------------------

/*
 * What a refused `closeGuestChats` says in the dialog of "Close my chats on this device" (docs/08
 * §2.4; docs/09 §13.12 rule 14): a 429 shows its wait next to the button (`wait`), no answer at
 * all, which leaves it unknown whether the delete ran, says so (`unknown`: the network, a timeout,
 * or a failure of the server that may have followed the commit, `gotNoAnswer`), and any other
 * refusal, a second 403 or a read after a 403 that failed included, says that the chats are still
 * open (`failed`): the delete did not run, and the guest can press again.
 */
export type CloseShows = 'wait' | 'failed' | 'unknown'

export function closeShows(answer: 'offline' | Refusal): CloseShows {
  if (answer !== 'offline' && answer.code === 'RATE_LIMITED') return 'wait'
  return gotNoAnswer(answer) ? 'unknown' : 'failed'
}

/*
 * What the page announces once a right code has made it read its props again (docs/08 §2.4 "An
 * earlier chat"): the chats are open on this device, or the list is still empty, which says that
 * there are none under this email. `listed` is the number of conversations the page now holds.
 */
export function codeOpened(listed: number): 'opened' | 'none' {
  return listed > 0 ? 'opened' : 'none'
}

/*
 * The asks a guest's page makes, in this order, once a right code has opened chats, until one
 * brings the list: the list again through the refresher, once more, then a visit to `/messages`;
 * and on a later page of the list (`?cursor=`), where a chat that the code opened, the newest, is
 * not, one visit to the first page. A visit, unlike a read, is cancelled by whatever the guest
 * presses meanwhile, and a second would then cancel that press, so there is one (docs/08 §2.4 "An
 * earlier chat").
 */
export type ListAsk = 'read' | 'visit'

export function asksAfterCode(laterPage: boolean): readonly ListAsk[] {
  return laterPage ? ['visit'] : ['read', 'read', 'visit']
}

/*
 * What the asks of `asksAfterCode` came to, from the first that brought the list:
 * - `list`: the list, and the ask that brought it. Only a visit ends the page's forgetting by
 *   itself; a read does it through the refresher's listener, with its mark, so a read that began
 *   before a close cannot undo it;
 * - `failed`: every ask failed while the page was still there, so the page says that the list could
 *   not be loaded and offers to try again, since the code is used up and the guest cannot tell
 *   that it worked;
 * - `stopped`: the page was left or its chats were closed (`stopped`, asked before each ask and
 *   after each answer). Nothing runs on, and an answer that came after is not used: it belongs to
 *   a page that has moved on. The refresher's read and the visit are passed in, so these orders
 *   run without a browser (T-UI-075).
 */
export type AfterCode<L> =
  | { kind: 'list'; list: L; by: ListAsk }
  | { kind: 'failed' }
  | { kind: 'stopped' }

export async function listAfterCode<L>(input: {
  laterPage: boolean
  read: () => Promise<L | null>
  visit: () => Promise<L | null>
  stopped: () => boolean
}): Promise<AfterCode<L>> {
  for (const ask of asksAfterCode(input.laterPage)) {
    if (input.stopped()) return { kind: 'stopped' }
    const list = await (ask === 'read' ? input.read() : input.visit())
    if (input.stopped()) return { kind: 'stopped' }
    if (list !== null) return { kind: 'list', list, by: ask }
  }
  return { kind: 'failed' }
}

/*
 * Whether a line that the page said about its list (the chats are open, the chats are closed) is
 * still true of a list that a later read brought: the same chats, in any order. Another list, from
 * another tab that closed the chats or opened others, makes the line untrue, and it goes.
 */
export function lineStands(said: readonly string[], now: readonly string[]): boolean {
  const ids = new Set(said)
  return said.length === now.length && now.every((id) => ids.has(id))
}
