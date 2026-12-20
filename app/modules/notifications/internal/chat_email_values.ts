import { appUrl } from '#config/app'
import { hmacKeys } from '#config/crypto'
import {
  CHAT_LINK_DAYS,
  chatLinkExpiry,
  cleanedForEmail,
  nameInEmail,
  signChatLink,
  signStopLink,
  type MessagesWaitingEmail,
  type ReplyWaitingEmail,
} from '#modules/messaging/queries'
import type { ShopContact } from '#modules/shops/queries'
import type { EmailValues } from '#modules/notifications/internal/render_email'

/*
 * The values of chat's two reply emails (docs/06 §13.8 "Reply emails"; 07 §3.8 "Chat's emailed
 * links", §5.2 rule 6; chat part C4). Each is made when the email is sent, from the rows as they are
 * then and the event's `claimed_at` alone, so every attempt of one email renders the same links. The
 * links are signed here, never earlier: no token is in a job, a delivery row or a log line. The
 * templates only print the values, so every count is a number and every flag a number or a
 * missing value (`EmailValue` has no boolean). No message text, order number or name that a guest
 * typed reaches the customer's email, and the shop's email lists only the names that
 * `nameInEmail` lets through. The shop's name and a product's title, which sellers type and which
 * may hold a line break or a direction mark, are cleaned (`cleanedForEmail`) in both emails: the
 * text part prints them raw, to an address that a stranger may have typed.
 *
 * Each email also names its stop page, which is its `List-Unsubscribe` (07 §3.8).
 */
export type ChatEmail = { values: EmailValues; listUnsubscribe: string }

// The page `path` of this site, as the email links it.
const urlOf = (path: string) => new URL(path, appUrl).toString()

// `claimedAt` is RFC 3339 with microseconds; a `Date` keeps milliseconds, which a link in whole seconds never shows.
const claimedTime = (claimedAt: string) => new Date(claimedAt.replace(/(\.\d{3})\d+Z$/, '$1Z'))

/*
 * Whether the open link of the email claimed at `claimedAt` has expired by `now` (07 §3.8): to the
 * second, as `verifyChatLink` counts it. An email that the queue sends after that, as a redrive
 * of the dead-letter queue can, would say that its link works for days and give a dead one.
 */
export function replyLinkExpired(claimedAt: string, now = new Date()) {
  const expiry = chatLinkExpiry(claimedTime(claimedAt)).getTime()
  return Math.floor(expiry / 1000) * 1000 <= now.getTime()
}

/*
 * `chat.reply_waiting.customer`. `recipient` is whom the send reads now: a conversation that has
 * moved into an account gives the account's address, with no guest lines. The "no other follows"
 * line is printed only when the event said this claim was the last one (`last`) and the address is
 * still unproved as the email is sent, to a guest and to an account in their own words.
 * Values: `shop`, `about` (`product`, `order` or `none`), `productTitle` for a product, `link`,
 * `stopLink`, `days`, `guest` (1) for a guest's chat and `last` (`guest` or `account`).
 */
export function replyWaitingValues(input: {
  email: ReplyWaitingEmail
  shop: ShopContact
  claimedAt: string
  last: boolean
}): ChatEmail {
  const { email, shop } = input
  const key = hmacKeys.chatLink.release()
  const open = signChatLink(key, email.conversationId, chatLinkExpiry(claimedTime(input.claimedAt)))
  const stop = signStopLink(key, { side: 'customer', conversationId: email.conversationId })
  const stopLink = urlOf(`/messages/emails/${stop}`)
  const values: EmailValues = {
    shop: cleanedForEmail(shop.name),
    about: email.item.kind,
    link: urlOf(`/messages/open/${open}`),
    stopLink,
    days: CHAT_LINK_DAYS,
  }
  if (email.item.kind === 'product') values.productTitle = cleanedForEmail(email.item.title)
  const guest = email.recipient?.userId === null
  if (guest) values.guest = 1
  if (input.last && email.recipient !== null && !email.recipient.proved) {
    values.last = guest ? 'guest' : 'account'
  }
  return { values, listUnsubscribe: stopLink }
}

/*
 * `chat.messages_waiting.shop`. A guest's typed name and an account's, which anyone could type at
 * sign-up, are cleaned and judged alike (`nameInEmail`): one that looks like a link, an address or
 * a number is left out, `name` is then empty and the template prints "A guest" or "A customer".
 * Values: `shop`, `count`, `chats` (each `kind`, `name`, `guest` as 1 or 0, and `title` or
 * `number`), `more` when more chats wait than are listed, `link` and `stopLink`.
 */
export function messagesWaitingValues(input: {
  email: MessagesWaitingEmail
  shop: ShopContact
}): ChatEmail {
  const { email, shop } = input
  const key = hmacKeys.chatLink.release()
  const stopLink = urlOf(`/messages/emails/${signStopLink(key, { side: 'shop', shopId: shop.id })}`)
  const values: EmailValues = {
    shop: cleanedForEmail(shop.name),
    count: email.count,
    chats: email.chats.map((chat) => {
      const entry: Record<string, string | number> = {
        kind: chat.item.kind,
        name: nameInEmail(chat.name) ?? '',
        guest: chat.isGuest ? 1 : 0,
      }
      if (chat.item.kind === 'product') entry.title = cleanedForEmail(chat.item.title)
      if (chat.item.kind === 'order') entry.number = chat.item.number
      return entry
    }),
    link: urlOf(`/seller/${encodeURIComponent(shop.slug)}/messages?filter=unread`),
    stopLink,
  }
  const more = email.count - email.chats.length
  if (more > 0) values.more = more
  return { values, listUnsubscribe: stopLink }
}
