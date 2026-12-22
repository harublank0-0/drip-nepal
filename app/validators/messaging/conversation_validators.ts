import vine from '@vinejs/vine'
import { DomainError } from '#exceptions/domain_error'
import type { ChatItemInput } from '#modules/messaging/actions/start_conversation'
import { MESSAGE_BODY_MAX, readMessageBody } from '#modules/messaging/domain/message_body'
import {
  CONVERSATION_STARTED_FROM,
  type ConversationStartedFrom,
} from '#modules/messaging/domain/vocabularies'
import { CHAT_PHOTO_LIMITS } from '#shared/constants/limits'
import { accountEmail } from '#validators/support/account_email'
import { nfcText } from '#validators/support/nfc_text'
import { ticked } from '#validators/support/ticked'

/*
 * The customer's chat writes (docs/06 §13.8 `startConversation`, `sendMessage`;
 * openapi `StartConversationRequest`, `SendMessageRequest`; chat part C2). The
 * members are the whole input: anything else, a `shop_id`, a `customer_user_id`
 * or a `started_from` included, is refused with `unknown_field` before this runs
 * (`assertKnownMembers`, T-SEC-003); the shop comes from the slug, and the user
 * from the session.
 *
 * - `body`: trimmed and NFC-normalised, then 1 to 2,000 characters counted in
 *   code points, with no NUL (`readMessageBody`, 04a §14.5). Too long is
 *   `max_length` and a NUL `invalid_character`, each 422 on `body`. Over HTTP an
 *   empty or whitespace-only body is `required`: the body parser trims a string
 *   and turns a blank one into null before any validator runs
 *   (`config/bodyparser.ts`, `convertEmptyStringsToNull`), as for every operation.
 *   The `min_length` branch of the rule stays as a guard for a text that reaches
 *   it blank. With at least one photo (chat part C5) `body` may be null or left out; without
 *   one it is `required` (`readMessageContent`, which the controllers call right after the
 *   validator).
 * - `photo_ids` (chat part C5; 06 §13.8 "Photos"): null, left out, or 1 to 5 UUIDs, each
 *   lower-cased and checked as a UUID here, so that a stray value is 422 on its index and never
 *   reaches a `::uuid[]` cast, and no one twice (`readMessageContent`: 422 `distinct` on
 *   `photo_ids`). Which photos may be sent is the action's check (`photo_unavailable`).
 * - `client_message_id`: a UUID the client draws for the message and sends again
 *   with each retry of it.
 * - `last_message_id` of a read mark: a UUID (`markReadValidator`), the only member.
 * - `shop_slug`: the shape of a slug, any case; whether it names an `active`
 *   shop is the action's check (404).
 * - `entry_point`: `product`, `order`, `cart` or `checkout`, else 422 `enum`.
 * - `item`: `{ type: 'product', product_public_id }`, `{ type: 'order',
 *   shop_order_number }` or `null`; it must agree with `entry_point`
 *   (`startItem`), else 422 on `item`. The product number's alphabet and whether
 *   the product is listed in the shop, and whether the shop order is the caller's
 *   own and visible to the shop, are the action's checks (422, 404).
 * - `guest` (chat part C3; 06 §13.8 "Guests"): `{ name, email, age_confirmed }`, or `null`, or
 *   left out. A guest's start sends it and is checked by `startConversationGuestValidator`
 *   whenever it is sent, also for a conversation that is reused and ignores it; a signed-in
 *   user's start is checked by `startConversationValidator`, which leaves `guest` to
 *   `assertNoGuest` (422 `not_allowed`). `name`: trimmed, NFC-normalised, 1 to 80 characters
 *   counted in code points, no NUL (`required`, `max_length`, `invalid_character`; the column's
 *   CHECK counts them as `nfcText` does). `email`: the account email rule (`accountEmail`:
 *   trimmed, lower-cased, at most 254 characters, never in `.invalid`), required. `age_confirmed`:
 *   the JSON value `true`, a strict boolean, so `false` is `accepted` and a missing one
 *   `required`. Any other member is `unknown_field` (`START_GUEST_MEMBERS`). Whether a creation
 *   needs it, and so 422 `required` on `guest` or the 401, is the action's check.
 */
export const START_CONVERSATION_MEMBERS = [
  'shop_slug',
  'entry_point',
  'item',
  'client_message_id',
  'body',
  'photo_ids',
  'guest',
] as const
export const START_GUEST_MEMBERS = ['name', 'email', 'age_confirmed'] as const
export const GUEST_NAME_MAX = 80
export const SEND_MESSAGE_MEMBERS = ['client_message_id', 'body', 'photo_ids'] as const
export const MARK_READ_MEMBERS = ['last_message_id'] as const
export const SET_EMAILS_STOPPED_MEMBERS = ['stopped'] as const

const ITEM_PRODUCT_MEMBERS = ['type', 'product_public_id'] as const
const ITEM_ORDER_MEMBERS = ['type', 'shop_order_number'] as const

/*
 * The members an `item` may hold, by its own `type`, for `assertKnownObjectMembers`: a product
 * item takes no shop order number and the reverse. An unknown `type` allows both, so the
 * validator's `enum` is what refuses it.
 */
export function startItemMembers(body: unknown): readonly string[] {
  const item =
    body !== null && typeof body === 'object' ? (body as Record<string, unknown>).item : undefined
  const type =
    item !== null && typeof item === 'object' ? (item as Record<string, unknown>).type : undefined
  if (type === 'product') return ITEM_PRODUCT_MEMBERS
  if (type === 'order') return ITEM_ORDER_MEMBERS
  return ['type', 'product_public_id', 'shop_order_number']
}

const messageText = vine.createRule((value, _options, field) => {
  if (typeof value !== 'string') return
  const reading = readMessageBody(value)
  if ('text' in reading) {
    field.mutate(reading.text, field)
  } else if (reading.fault === 'too_long') {
    field.report(
      'The {{ field }} field must not be greater than {{ max }} characters',
      'maxLength',
      field,
      { max: MESSAGE_BODY_MAX }
    )
  } else if (reading.fault === 'empty') {
    field.report(
      'The {{ field }} field must have at least {{ min }} characters',
      'minLength',
      field,
      {
        min: 1,
      }
    )
  } else {
    field.report(
      'The {{ field }} field has a character that is not allowed',
      'invalidCharacter',
      field
    )
  }
})

const messageBody = () => vine.string().use(messageText())

// The text of a message that may have photos instead (chat part C5): `readMessageContent` asks for one of the two.
const optionalMessageBody = () => messageBody().nullable().optional()

// The photos of a message: null, left out or 1 to 5 UUIDs in lower case (06 §13.8 "Photos").
const photoIdsRule = () =>
  vine
    .array(vine.string().trim().toLowerCase().uuid())
    .minLength(1)
    .maxLength(CHAT_PHOTO_LIMITS.perMessage)
    .nullable()
    .optional()

// A NUL is no character of a name, as PostgreSQL's text refuses it (`invalid_character`, as for a body).
const noNul = vine.createRule((value, _options, field) => {
  if (typeof value === 'string' && value.includes('\u0000')) {
    field.report(
      'The {{ field }} field has a character that is not allowed',
      'invalidCharacter',
      field
    )
  }
})

// The members both shapes of the start take, built apart so that the spreads below are not read as a mass assignment.
const startRules = () => ({
  shop_slug: vine
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{3,40}$/),
  entry_point: vine.enum(CONVERSATION_STARTED_FROM),
  item: vine
    .object({
      type: vine.enum(['product', 'order'] as const),
      product_public_id: vine
        .string()
        .trim()
        .regex(/^[0-9A-Za-z]{8}$/)
        .optional(),
      shop_order_number: vine
        .string()
        .trim()
        .toUpperCase()
        .regex(/^DN-[0-9A-Z]{7}-[1-9][0-9]?$/)
        .optional(),
    })
    .nullable(),
  client_message_id: vine.string().uuid(),
  body: optionalMessageBody(),
  photo_ids: photoIdsRule(),
})

const asUser = startRules()

const asGuest = {
  ...startRules(),
  guest: vine
    .object({
      name: nfcText({ min: 1, max: GUEST_NAME_MAX }).use(noNul()),
      email: accountEmail(),
      age_confirmed: vine.boolean({ strict: true }).use(ticked()),
    })
    .nullable()
    .optional(),
}

// A signed-in user's start: `guest` is not read here, and `assertNoGuest` refuses it.
export const startConversationValidator = vine.create(asUser)

// A guest's start: `guest` is checked whenever it is sent.
export const startConversationGuestValidator = vine.create(asGuest)

// Whether the raw body sends a `guest` that is not null (`null` and a missing member are both none).
export function guestSent(body: unknown): boolean {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return false
  const guest = (body as Record<string, unknown>).guest
  return guest !== undefined && guest !== null
}

// From a signed-in user anything but `null` is 422 `not_allowed` on `guest`: the account says who they are.
export function assertNoGuest(body: unknown) {
  if (guestSent(body)) {
    refuse('guest', 'not_allowed', 'You are signed in, so there is nothing to add here.')
  }
}

export const sendMessageValidator = vine.create({
  client_message_id: vine.string().uuid(),
  body: optionalMessageBody(),
  photo_ids: photoIdsRule(),
})

/*
 * What a message holds once the validator has passed (chat part C5): its text, or null, and its
 * photos in the order given, none for a text alone. A message needs one of the two: no text and no
 * photo is 422 `required` on `body`, as a missing text always was. A photo named twice is 422
 * `distinct` on `photo_ids` (the IDs are lower case already, so two spellings of one are caught).
 * The controllers of `startConversation`, `sendMessage` and `sendShopMessage` call it right after
 * the validator and before anything else is read.
 */
export function readMessageContent(input: { body?: string | null; photo_ids?: string[] | null }): {
  body: string | null
  photoIds: string[]
} {
  const ids = input.photo_ids ?? []
  if (new Set(ids).size !== ids.length) {
    refuse('photo_ids', 'distinct', 'Each photo can be sent once.')
  }
  const body = input.body ?? null
  if (body === null && ids.length === 0) {
    refuse('body', 'required', 'This field is required.')
  }
  return { body, photoIds: ids }
}

/*
 * A read mark of either side (`markConversationRead`, `markShopConversationRead`; openapi
 * `MarkReadRequest`): the UUID of the newest message the page showed. Whether it is a message of
 * the conversation is the action's check (422 on the same field).
 */
export const markReadValidator = vine.create({
  last_message_id: vine.string().uuid(),
})

/*
 * The email switch of either side inside chat (`setConversationEmails`, `setShopChatEmails`;
 * openapi `SetEmailsStoppedRequest`; chat part C6): `stopped`, a real boolean, never text or a
 * number. Which chat or shop is the path's.
 */
export const setEmailsStoppedValidator = vine.create({
  stopped: vine.boolean({ strict: true }),
})

type StartItem = {
  type: 'product' | 'order'
  product_public_id?: string
  shop_order_number?: string
} | null

function refuse(field: string, code: string, message: string): never {
  throw new DomainError('VALIDATION_FAILED', {
    detail: 'Some fields need attention.',
    errors: [{ field, code, message }],
  })
}

/*
 * The item the entry point asks for (06 §13.8): a product for `product`, a shop order for
 * `order`, none for `cart` and `checkout`; anything else is 422 on `item`, or on the member the
 * item lacks. Called after the validator, so the shapes are right and only the agreement is left.
 */
export function startItem(
  entryPoint: ConversationStartedFrom,
  item: StartItem
): ChatItemInput | null {
  if (entryPoint === 'cart' || entryPoint === 'checkout') {
    if (item !== null) refuse('item', 'item_mismatch', 'Leave this out when you ask from here.')
    return null
  }
  if (item === null) refuse('item', 'required', 'This field is required.')
  if (entryPoint === 'product') {
    if (item.type !== 'product') {
      refuse('item', 'item_mismatch', 'This item does not go with where you asked from.')
    }
    if (item.product_public_id === undefined) {
      refuse('item.product_public_id', 'required', 'This field is required.')
    }
    return { type: 'product', productPublicId: item.product_public_id }
  }
  if (item.type !== 'order') {
    refuse('item', 'item_mismatch', 'This item does not go with where you asked from.')
  }
  if (item.shop_order_number === undefined) {
    refuse('item.shop_order_number', 'required', 'This field is required.')
  }
  return { type: 'order', shopOrderNumber: item.shop_order_number }
}
