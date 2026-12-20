import vine from '@vinejs/vine'
import { DomainError } from '#exceptions/domain_error'
import { CHAT_CODE_PATTERN } from '#modules/messaging/domain/chat_code'
import { accountEmail } from '#validators/support/account_email'

/*
 * The two operations of chat's email code (docs/06 §13.8 "Email codes"; openapi
 * `RequestChatCodeRequest`, `VerifyChatCodeRequest`; chat part C3). The members are the whole
 * input: anything else is refused with `unknown_field` before this runs (`assertKnownMembers`).
 *
 * - `email`: the account email rule (`accountEmail`: trimmed, lower-cased, at most 254 characters,
 *   never in `.invalid`), required, as a guest's email in `startConversation` is.
 * - `code`: six digits after trimming, else 422 `regex`, and a missing one `required`. Whether the
 *   code is the right one is the action's check (422 `code_incorrect`, one answer for every code
 *   that does not work, docs/07 §3.8).
 */
export const REQUEST_CHAT_CODE_MEMBERS = ['email'] as const
export const VERIFY_CHAT_CODE_MEMBERS = ['email', 'code'] as const

export const requestChatCodeValidator = vine.create({
  email: accountEmail(),
})

export const verifyChatCodeValidator = vine.create({
  email: accountEmail(),
  code: vine.string().trim().regex(CHAT_CODE_PATTERN),
})

/*
 * A signed-in user's account has its chats with its verified email, not with a code: 422
 * `not_allowed` on `email` from both operations, right after the chat switch and whatever the rest
 * of the body holds (06 §13.8 "Email codes").
 */
export function refuseSignedIn(): never {
  throw new DomainError('VALIDATION_FAILED', {
    detail: 'Some fields need attention.',
    errors: [
      {
        field: 'email',
        code: 'not_allowed',
        message: 'You are signed in, so your chats come with your account.',
      },
    ],
  })
}
