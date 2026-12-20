import { CHAT_LINK_DAYS } from '#modules/messaging/domain/chat_link'
import { WAITING_GAP_SECONDS } from '#modules/messaging/domain/waiting_email'

/*
 * The numbers of [Assumption A-73] as the words of the two pages of chat's emails say them
 * (resources/lang/en/chat.json; docs/08 §3.1). The catalog holds them as text, so the specs that pin
 * those words build the number from its constant here: a changed constant then fails them until the
 * words are changed too.
 */

// The life of an emailed link, in "It may be more than 7 days old."
export const LINK_LIFE_WORDS = `${CHAT_LINK_DAYS} days`

// The gap between two emails, in "at most once an hour."
export const EMAIL_GAP_WORDS =
  WAITING_GAP_SECONDS === 3600 ? 'once an hour' : `once every ${WAITING_GAP_SECONDS / 60} minutes`
