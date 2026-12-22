import { randomUUID } from 'node:crypto'
import encryption from '@adonisjs/core/services/encryption'
import db from '@adonisjs/lucid/services/db'
import { runtime } from '#config/runtime'
import { chatCookieName, chatTokenHash, newChatToken } from '#modules/messaging/queries'
import { rateLimiter, rateLimitKey, type RateLimitName } from '#modules/platform/rate_limits'
import { call, visitor as newClient } from '#tests/support/checkout'
import { forgetKeys, type Guest } from '#tests/support/identity'
import { queued } from '#tests/support/jobs'
import {
  guestMessageValues,
  insertGuestConversation,
  insertVisitor,
  type GuestConversationRef,
  type Row,
} from '#tests/support/schema_rows'

/*
 * Helpers of the guest chat tests (docs/07 §3.2 "The chat cookie", §4.6; docs/06 §13.8 "Guests";
 * chat part C3): a guest browser is a `chat_visitors` row found by the SHA-256 of the token the
 * test holds, so a test can send exactly the `dn_chat` cookie it means to, and a guest's
 * conversation and message are rows made straight in the tables, as `insertGuestConversation` and
 * `guestMessageValues` make them.
 *
 * The limiter store commits on its own connection, so a test deletes the `chat_guest`,
 * `chat_start_guest`, `chat_photo_guest`, `chat_message` and `chat_message_day` keys its browsers
 * made, and the `chat_message_chat` keys of the conversations of `guestChat` (`forgetChatGuests`,
 * docs/10 §3.3); the
 * `chat_guest_ip` and `chat_start_guest_ip` keys of the networks of `visitor()` and `customer()`
 * go with `forgetMade` of tests/support/checkout.ts.
 */

export type ChatVisitor = { id: string; token: string; hash: Buffer }

// The name the chat cookie has in this run: `dn_chat`, as tests are not served over HTTPS.
export const chatCookieNow = () => chatCookieName(runtime.secureCookies)

// The hex of the token hashes of the visitors made since the last `forgetChatGuests`, the keys of `chat_guest`.
const hexes: string[] = []

// The conversations of `guestChat` since the last `forgetChatGuests`, the keys of `chat_message_chat`.
const chats: string[] = []

// The hex of a token's hash, the key of its `chat_guest` limit; it is remembered for `forgetChatGuests`.
export function limitKeyOf(token: string) {
  const hash = chatTokenHash(token)
  if (!hash) throw new Error('not a well-formed chat token')
  const hex = hash.toString('hex')
  hexes.push(hex)
  return hex
}

// A guest browser's row and the token that names it. `values` overrides columns (`verified_email` needs `verified_at`).
export async function chatVisitor(values: Row = {}): Promise<ChatVisitor> {
  const token = newChatToken()
  const hash = chatTokenHash(token) as Buffer
  limitKeyOf(token)
  const id = await insertVisitor({ token_hash: hash, ...values })
  return { id, token, hash }
}

/*
 * A guest browser a test can make a stream or a call from: its row and token (`ChatVisitor`), a
 * client with a session and a client network of its own, and the headers that send its `dn_chat`
 * cookie (`withChatCookie`). The client's network key is deleted by `forgetMade`.
 */
export type ChatGuest = ChatVisitor & { client: Guest; headers: Record<string, string> }

export async function chatGuest(values: Row = {}): Promise<ChatGuest> {
  const known = await chatVisitor(values)
  const client = await newClient()
  return { ...known, client, headers: withChatCookie(client, known.token) }
}

// A browser that has proved `email`, which must be lower case.
export const verifiedVisitor = (email: string, values: Row = {}) =>
  chatVisitor({ verified_email: email, verified_at: db.raw('now()'), ...values })

export async function forgetChatGuests() {
  for (const hex of hexes.splice(0)) {
    await forgetKeys('chat_guest', hex)
    await forgetKeys('chat_start_guest', hex)
    await forgetKeys('chat_photo_guest', hex)
    await forgetKeys('chat_message', hex)
    await forgetKeys('chat_message_day', hex)
  }
  for (const id of chats.splice(0)) await forgetKeys('chat_message_chat', id)
}

// How many points a limiter key has taken, or null when it has none.
export async function pointsOf(name: RateLimitName, ...parts: string[]) {
  const state = await rateLimiter(name).get(rateLimitKey(name, ...parts))
  return state ? state.consumed : null
}

/*
 * The `Cookie` header of `client`'s browser with `token` as its `dn_chat`, or with none when
 * `token` is null: it replaces the browser's own jar, so a test says exactly what is sent. The
 * session and the XSRF cookie stay, so a signed-in client stays signed in.
 */
export function withChatCookie(client: Guest, token: string | null) {
  const cookies = [
    `dripnepal_session=${client.browser.cookie('dripnepal_session')}`,
    `XSRF-TOKEN=${client.browser.cookie('XSRF-TOKEN')}`,
  ]
  if (token !== null) cookies.push(`${chatCookieNow()}=${token}`)
  return { Cookie: cookies.join('; ') }
}

// A call of `client` that sends `token` as its chat cookie, or none when `token` is null.
export function callWith(
  client: Guest,
  token: string | null,
  method: string,
  path: string,
  body?: unknown
) {
  return call(client, method, path, body, withChatCookie(client, token))
}

// The `Set-Cookie` lines of a response that name the chat cookie.
export const chatCookies = (response: { headers: Headers }) =>
  response.headers.getSetCookie().filter((cookie) => cookie.startsWith(`${chatCookieNow()}=`))

// The value of a `Set-Cookie` line.
export const cookieValue = (setCookie: string) =>
  setCookie.slice(setCookie.indexOf('=') + 1).split(';')[0]

// A guest's conversation with `shopId` and its first message, as a guest's start leaves them.
export async function guestChat(
  shopId: string,
  values: Row = {}
): Promise<GuestConversationRef & { messageId: string; guestEmail: string }> {
  const guestEmail =
    (values.guest_email as string | undefined) ?? `guest-${randomUUID()}@example.com`
  const conversation = await insertGuestConversation(shopId, { guest_email: guestEmail, ...values })
  chats.push(conversation.id)
  const [message] = await db
    .table('conversation_messages')
    .insert(guestMessageValues(conversation))
    .returning('id')
  return { ...conversation, messageId: message.id as string, guestEmail }
}

/*
 * The email codes of the chat tests (docs/07 §3.8, 04a §14.7; chat part C3). A code is in the
 * database only as its HMAC, and in the `chat_code.issued` job only encrypted, so a test reads it
 * the way the job's handler does: `codeInJob` decrypts the job's `token_enc` for its purpose.
 * The limiter store commits on its own connection, so a test deletes the two keys of an address
 * (`forgetChatCodes`); the `chat_code_ip` key of a network goes with `forgetMade` of
 * tests/support/checkout.ts.
 */
export const liveCodeOf = (visitorId: string) =>
  db.from('chat_email_codes').where('visitor_id', visitorId).whereNull('consumed_at').first()

export const codeRow = (codeId: string) => db.from('chat_email_codes').where('id', codeId).first()

// The code of the `chat_code.issued` job of `codeId`, as its email would print it.
export async function codeInJob(codeId: string): Promise<string> {
  const jobs = await queued<{ chat_email_code_id?: string; token_enc?: string }>(
    'notifications.dispatch'
  )
  const job = jobs.find((queuedJob) => queuedJob.data.chat_email_code_id === codeId)
  if (!job?.data.token_enc) throw new Error(`no chat_code.issued job for code ${codeId}`)
  const code = encryption.decrypt<string>(job.data.token_enc, 'email_token:chat_code')
  if (!code) throw new Error(`the job of code ${codeId} does not decrypt`)
  return code
}

// The `chat_code.issued` jobs of the codes of `visitorIds`, oldest first.
export async function codeJobsOf(visitorIds: string[]) {
  const rows = await db.from('chat_email_codes').whereIn('visitor_id', visitorIds).select('id')
  const ids = new Set(rows.map((row) => row.id as string))
  const jobs = await queued<Record<string, unknown>>('notifications.dispatch')
  return jobs.filter(
    (job) => typeof job.data.chat_email_code_id === 'string' && ids.has(job.data.chat_email_code_id)
  )
}

export async function forgetChatCodes(...emails: string[]) {
  for (const email of emails) {
    await forgetKeys('chat_code_email', email)
    await forgetKeys('chat_code_email_day', email)
  }
}

// A browser that holds its `dn_chat` cookie in its jar, as a visit to a page sends it.
export function holding(guest: ChatGuest): Guest {
  guest.client.browser.setCookie(chatCookieNow(), guest.token)
  return guest.client
}
