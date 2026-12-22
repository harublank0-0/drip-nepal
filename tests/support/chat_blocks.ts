import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { FACTORY_PASSWORD } from '#database/factories/user_factory'
import { conversationChannel, shopInboxChannel } from '#modules/messaging/queries'
import {
  callWith,
  codeInJob,
  forgetChatCodes,
  liveCodeOf,
  withChatCookie,
  type ChatGuest,
} from '#tests/support/chat_guests'
import type { Chat, Party, Scene } from '#tests/support/chat_photo_sends'
import { LOG_IN_PATH, forgetKeys, forgetLogin, postJson, type Guest } from '#tests/support/identity'

/*
 * What the tests of a block in a chat need (docs/06 §13.8 "Blocking"; 07 §4.6 "Whom a shop's block
 * follows"; 04a §14.4; chat part C6): the calls of the four operations by either party of a
 * conversation, the three columns of a block as they are stored, the signals of a change, and what
 * a person does to show who they are over HTTP: enter a code, or sign in.
 *
 * A `Party` is one of tests/support/chat_photo_sends.ts. The limiter store commits on its own
 * connection, so a test that uploads, enters a code or signs in deletes the keys it made
 * (`forgetBlockLimits`; docs/10 §3.3).
 */

export const START = '/api/v1/conversations'
export const OPEN = `${START}/open`

// The path of a block, which `party` sets with a POST and lifts with a DELETE.
export const blockPath = (party: Party, conversationId: string) =>
  `${party.conversations}/${conversationId}/block`

export const block = (party: Party, conversationId: string) =>
  party.request('POST', blockPath(party, conversationId))

export const unblock = (party: Party, conversationId: string) =>
  party.request('DELETE', blockPath(party, conversationId))

// The same two, for a test that only needs them done.
export async function setsBlock(party: Party, conversationId: string) {
  const answer = await block(party, conversationId)
  if (answer.status !== 204) throw new Error(`the block answered ${answer.status}: ${answer.text}`)
}

export async function liftsBlock(party: Party, conversationId: string) {
  const answer = await unblock(party, conversationId)
  if (answer.status !== 204) throw new Error(`the lift answered ${answer.status}: ${answer.text}`)
}

// The two parties of a scene by their side, whichever of them sends.
export const partiesOf = (scene: Scene) =>
  scene.sender.side === 'customer'
    ? { customer: scene.sender, shop: scene.reader }
    : { customer: scene.reader, shop: scene.sender }

export type Blocks = { shop: string | null; follows: boolean; customer: string | null }

export const OPEN_CHAT: Blocks = { shop: null, follows: false, customer: null }

// The columns of a block of either side, the times as text so that the microseconds count.
export async function blocksOf(conversationId: string): Promise<Blocks> {
  const result = await db.rawQuery(
    `SELECT shop_blocked_at::text AS shop, shop_block_follows_customer AS follows,
            customer_blocked_at::text AS customer
       FROM conversations WHERE id = ?`,
    [conversationId]
  )
  return result.rows[0] as Blocks
}

// When a side blocked the chat, as text, or null while it does not.
export const blockedAt = (conversationId: string, side: 'customer' | 'shop') =>
  blocksOf(conversationId).then((blocks) => blocks[side])

export type Signal = { channel: string; payload: unknown }

// Signals in one order, so that two lists of them compare whatever order they were sent in.
export const inOrder = (signals: Signal[]) =>
  signals
    .map(({ channel, payload }) => ({ channel, payload }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))

// The two signals of one chat whose block was set or lifted, for each of `chats`.
export const blockedSignals = (...chats: Chat[]) =>
  inOrder(
    chats.flatMap((chat) =>
      [shopInboxChannel(chat.shopId), conversationChannel(chat.id)].map((channel) => ({
        channel,
        payload: { type: 'blocked', conversation_id: chat.id },
      }))
    )
  )

export const startBody = (shopSlug: string, overrides: Record<string, unknown> = {}) => ({
  shop_slug: shopSlug,
  entry_point: 'cart',
  item: null,
  client_message_id: randomUUID(),
  body: 'Can you deliver to Pokhara by Friday?',
  ...overrides,
})

// What a guest types with a first question.
export const contact = (email: string) => ({
  name: 'Sita Shrestha',
  email,
  age_confirmed: true,
})

export const photoBody = () => ({ mime: 'image/jpeg', bytes: 2048 })

const codes: string[] = []
const signIns: { id: string; email: string; ip: string }[] = []
const uploads: string[] = []

// A browser that asks for a code to `email` and enters the one its job holds, over HTTP.
export async function entersCode(guest: ChatGuest, email: string) {
  codes.push(email)
  const ask = await callWith(guest.client, guest.token, 'POST', `${START}/code`, { email })
  if (ask.status !== 202) throw new Error(`requestChatCode answered ${ask.status}: ${ask.text}`)
  const live = await liveCodeOf(guest.id)
  const entered = await callWith(guest.client, guest.token, 'POST', `${START}/code/verify`, {
    email,
    code: await codeInJob(live.id),
  })
  if (entered.status !== 200) {
    throw new Error(`verifyChatCode answered ${entered.status}: ${entered.text}`)
  }
}

/*
 * The sign-in of `user` on `client`, which sends `token` as its chat cookie (or none), as `logIn`
 * does it: the guest chats under the account's verified email move in, and the browser's row is
 * deleted.
 */
export async function signsIn(
  client: Guest,
  user: { id: string; email: string },
  token: string | null
) {
  signIns.push({ id: user.id, email: user.email, ip: client.ip })
  const answer = await postJson(
    client,
    LOG_IN_PATH,
    { email: user.email, password: FACTORY_PASSWORD },
    withChatCookie(client, token)
  )
  if (answer.status !== 200) throw new Error(`logIn answered ${answer.status}: ${answer.text}`)
}

// Notes a chat in which a test asks for an upload, whose `chat_photo` keys `forgetBlockLimits` deletes.
export function uploadsIn(conversationId: string) {
  uploads.push(conversationId)
}

export async function forgetBlockLimits() {
  await forgetChatCodes(...codes.splice(0))
  for (const { id, email, ip } of signIns.splice(0)) {
    await forgetLogin(email, ip)
    await forgetKeys('api_user', id)
  }
  for (const id of uploads.splice(0)) {
    await forgetKeys('chat_photo', id, 'customer')
    await forgetKeys('chat_photo', id, 'shop')
  }
}
