import vine from '@vinejs/vine'

/*
 * The press on the link in an email (docs/06 §13.8 "The link in an email"; openapi
 * `OpenChatLinkRequest`; chat part C4). The member is the whole input: anything else, the
 * conversation's ID included, is refused with `unknown_field` before this runs
 * (`assertKnownMembers`, T-SEC-003), since only the signed link says which conversation opens.
 *
 * `token` is required and at most as long as the page's route takes. Whether it is a link of ours is
 * the action's check (404): a malformed one is answered as an expired one is.
 */
export const OPEN_CHAT_LINK_MEMBERS = ['token'] as const
export const CHAT_LINK_TOKEN_MAX = 200

export const openChatLinkValidator = vine.create({
  token: vine.string().maxLength(CHAT_LINK_TOKEN_MAX),
})

/*
 * The press on the stop link of a reply email (docs/06 §13.8 "Stopping the emails"; openapi
 * `SetChatEmailsRequest`; chat part C4): the two members are the whole input, and anything else
 * is refused with `unknown_field` before this runs (`assertKnownMembers`, T-SEC-003), since only
 * the signed token says what is stopped. `stopped` must be a real boolean, never text or a
 * number. Whether `token` is a stop link of ours is the action's check (404).
 */
export const SET_CHAT_EMAILS_MEMBERS = ['token', 'stopped'] as const

export const setChatEmailsValidator = vine.create({
  token: vine.string().maxLength(CHAT_LINK_TOKEN_MAX),
  stopped: vine.boolean({ strict: true }),
})
