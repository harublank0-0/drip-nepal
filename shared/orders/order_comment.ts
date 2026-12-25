/*
 * A comment on a shop order (04a §11.10; vendor workspace part V4b). `team` is for the shop's
 * people alone and never leaves DripNepal; `courier` is read by the courier's staff too, and the
 * courier's own answers are of that audience.
 */
export const ORDER_COMMENT_AUDIENCES = ['team', 'courier'] as const
export type OrderCommentAudience = (typeof ORDER_COMMENT_AUDIENCES)[number]

export const ORDER_COMMENT_AUTHORS = ['shop', 'courier'] as const
export type OrderCommentAuthor = (typeof ORDER_COMMENT_AUTHORS)[number]

/*
 * How the post of a comment written here for the courier went: waiting to be sent, on the
 * courier's list, sent without an answer that says whether it arrived, or not taken. A comment
 * for the team, and one read from the courier's list, have none.
 */
export const ORDER_COMMENT_POSTING_STATES = ['pending', 'posted', 'unknown', 'failed'] as const
export type OrderCommentPostingState = (typeof ORDER_COMMENT_POSTING_STATES)[number]

// `cancellation_request`: the word that asks the courier to cancel the parcel (docs/05 §6.3), which
// "Cancel booking" posts and the courier's list gives back. It is worked out, never stored.
export type OrderCommentKind = 'comment' | 'cancellation_request'
