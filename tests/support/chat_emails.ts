import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { sendShopMessage } from '#modules/messaging/actions/send_shop_message'
import { JOB_SCHEMA } from '#modules/platform/jobs'
import { queued } from '#tests/support/jobs'

/*
 * Helpers of the tests of chat's reply emails (docs/06 §13.8 "Reply emails"; docs/10 §6
 * `T-NOT-006`; chat part C4): the check that `appendMessage` sends for the other side
 * (`messaging.message_waiting`), what it queues for `notifications.dispatch`, and a way to move a
 * conversation back in time, since the check asks how old a message is and the wait is 10 minutes.
 *
 * The writes go through the real actions, so that the check is sent as it is in production. A
 * test that runs the check itself calls `takeCheck` first: the test process has no worker, so the
 * waiting job stays `created`, and the stately queue (03 §9 "Queue policies") would refuse the
 * successor that a running check sends; a worker has made it `active` by then. In the concurrency
 * suite the jobs commit, and `forgetChecks` removes them.
 */

const QUEUE = 'messaging.message_waiting'

export type Side = 'customer' | 'shop'

// One row of the queue for a conversation, as the test reads it.
export type Check = {
  side: Side
  state: string
  key: string
  // The wait of the job, in seconds: its `start_after` less the time it was sent.
  delay: number
  data: Record<string, unknown>
}

export async function checksOf(conversationId: string): Promise<Check[]> {
  const result = await db.rawQuery(
    `SELECT state::text AS state, singleton_key, data,
            extract(epoch FROM start_after - created_on)::int AS delay
       FROM ${JOB_SCHEMA}.job
      WHERE name = ? AND data->>'conversation_id' = ?
      ORDER BY singleton_key, state`,
    [QUEUE, conversationId]
  )
  return result.rows.map((row: Record<string, unknown>) => ({
    side: (row.data as { side: Side }).side,
    state: row.state as string,
    key: row.singleton_key as string,
    delay: row.delay as number,
    data: row.data as Record<string, unknown>,
  }))
}

// The checks of `side` that wait, as a worker would find them.
export async function waitingChecks(conversationId: string, side: Side) {
  const all = await checksOf(conversationId)
  return all.filter((check) => check.side === side && check.state === 'created')
}

/*
 * What a worker does before the handler runs: the job that waits becomes `active`, and any job
 * of the same key that was active before is done. From then on a send of the same key is
 * accepted, as it is for the check that is running.
 */
export async function takeCheck(conversationId: string, side: Side) {
  const key = `${conversationId}:${side}`
  await db.rawQuery(
    `UPDATE ${JOB_SCHEMA}.job SET state = 'completed', completed_on = now()
      WHERE name = ? AND singleton_key = ? AND state = 'active'`,
    [QUEUE, key]
  )
  await db.rawQuery(
    `UPDATE ${JOB_SCHEMA}.job SET state = 'active', started_on = now()
      WHERE name = ? AND singleton_key = ? AND state = 'created'`,
    [QUEUE, key]
  )
}

/*
 * Moves every time of a conversation, of its messages and of its shop's row back by `minutes`, the
 * same for all, so that `conversations_last_message_check` still holds and the order of the
 * times does not change. A message written just before is then `minutes` old.
 */
export async function ageChat(conversationId: string, minutes: number) {
  const back = minutes * 60
  await db.rawQuery(
    `UPDATE conversations
        SET created_at = created_at - make_interval(secs => ?),
            last_message_at = last_message_at - make_interval(secs => ?),
            last_customer_message_at = last_customer_message_at - make_interval(secs => ?),
            last_shop_message_at = last_shop_message_at - make_interval(secs => ?),
            customer_read_at = customer_read_at - make_interval(secs => ?),
            shop_read_at = shop_read_at - make_interval(secs => ?),
            customer_emailed_at = customer_emailed_at - make_interval(secs => ?)
      WHERE id = ?`,
    [back, back, back, back, back, back, back, conversationId]
  )
  await db.rawQuery(
    `UPDATE conversation_messages SET created_at = created_at - make_interval(secs => ?)
      WHERE conversation_id = ?`,
    [back, conversationId]
  )
  await db.rawQuery(
    `UPDATE shop_chat_emails SET emailed_at = emailed_at - make_interval(secs => ?)
      WHERE shop_id = (SELECT shop_id FROM conversations WHERE id = ?)`,
    [back, conversationId]
  )
}

// The writes of a customer and of the shop, through the actions, so that the check is sent.
export const guestWrites = (visitorId: string, conversationId: string, requestId?: string) =>
  sendMessage({
    customer: { kind: 'guest', visitorId, verifiedEmail: null, openedIds: [] },
    conversationId,
    clientMessageId: randomUUID(),
    body: 'Is it still in stock?',
    requestId,
  })

export const accountWrites = (userId: string, conversationId: string, requestId?: string) =>
  sendMessage({
    customer: { kind: 'user', userId },
    conversationId,
    clientMessageId: randomUUID(),
    body: 'Is it still in stock?',
    requestId,
  })

export const shopWrites = (
  shopId: string,
  authorUserId: string,
  conversationId: string,
  requestId?: string
) =>
  sendShopMessage({
    shopId,
    authorUserId,
    conversationId,
    clientMessageId: randomUUID(),
    body: 'Yes, M is in stock.',
    requestId,
  })

// What `notifications.dispatch` was sent for a conversation or a shop (the events of chat part C4).
export type ChatEvent = {
  event: 'chat.reply_waiting' | 'chat.messages_waiting'
  event_id: string
  conversation_id?: string
  shop_id?: string
  claimed_at: string
  last?: boolean
  request_id: string | null
  causation_id: string | null
}

// Oldest claim first: the jobs of one test's transaction share their time, but not their claims'.
const byClaim = (left: ChatEvent, right: ChatEvent) =>
  left.claimed_at.localeCompare(right.claimed_at)

export async function replyEventsOf(conversationId: string) {
  const jobs = await queued<ChatEvent>('notifications.dispatch')
  return jobs
    .map((job) => job.data)
    .filter(
      (data) => data.event === 'chat.reply_waiting' && data.conversation_id === conversationId
    )
    .sort(byClaim)
}

export async function shopEventsOf(shopId: string) {
  const jobs = await queued<ChatEvent>('notifications.dispatch')
  return jobs
    .map((job) => job.data)
    .filter((data) => data.event === 'chat.messages_waiting' && data.shop_id === shopId)
    .sort(byClaim)
}

/*
 * For the concurrency suite, whose jobs commit and have no worker: deletes the checks of the
 * conversations and the chat events of the conversations and shops, which would stay queued.
 * `forgetChecksOfShops` finds the conversations of the shops first, so a clean-up calls it before
 * it deletes them.
 */
export async function forgetChecksOfShops(shopIds: string[]) {
  if (shopIds.length === 0) return
  const rows = await db.from('conversations').whereIn('shop_id', shopIds).select('id')
  await forgetChecks(
    rows.map((row) => row.id as string),
    shopIds
  )
}

export async function forgetChecks(conversationIds: string[], shopIds: string[] = []) {
  if (conversationIds.length > 0) {
    await db.rawQuery(
      `DELETE FROM ${JOB_SCHEMA}.job
        WHERE name = ? AND data->>'conversation_id' = ANY(?::text[])`,
      [QUEUE, conversationIds]
    )
  }
  await db.rawQuery(
    `DELETE FROM ${JOB_SCHEMA}.job
      WHERE name = 'notifications.dispatch'
        AND data->>'event' IN ('chat.reply_waiting', 'chat.messages_waiting')
        AND (data->>'conversation_id' = ANY(?::text[]) OR data->>'shop_id' = ANY(?::text[]))`,
    [conversationIds, shopIds]
  )
}
