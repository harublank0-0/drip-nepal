import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import type { MessageAuthorSide } from '#modules/messaging/domain/vocabularies'
import { WAITING_DELAY_SECONDS, waitingCheckKey } from '#modules/messaging/domain/waiting_email'
import { attachPhotos } from '#modules/messaging/internal/message_photos'
import { conversationChannel, shopInboxChannel } from '#modules/messaging/queries'
import { sendJob } from '#modules/platform/jobs'
import { broadcastAfterCommit } from '#modules/platform/live'

/*
 * Writing one message of a conversation (docs/04a §14.5 "Writing a message";
 * docs/06 §13.8), the part the customer's `sendMessage` and `startConversation`
 * and the shop's `sendShopMessage` share. The caller's transaction (`withTx`)
 * is `trx`, never a savepoint, since the signals wait for the real commit.
 *
 * Under the conversation's row lock (`SELECT … FOR UPDATE`) the message is
 * inserted through the query builder, with the shop of the row just locked and
 * never one from input. The statement works `created_at` out itself (`NEXT_CREATED_AT`): the time
 * of the insert, taken after the lock, or a millisecond after the newest row when the database's
 * clock has stepped back, so within a conversation `created_at` order is commit order, and a read
 * mark never passes a message that committed after its page drew. A Lucid insert would send the
 * application clock instead (docs/04 §2.15).
 *
 * `INSERT … ON CONFLICT (conversation_id, client_message_id) DO NOTHING` meets
 * the key of a retry. When it inserts nothing, the conversation already holds
 * that `client_message_id`: the first message is the answer, and nothing else
 * is written or sent. For a new message the same transaction moves the
 * conversation's `last_message_at`, the sender's side's last message time and
 * its read time to the message's own `created_at` (the shop's also clears its mark as unread, chat
 * part C6), read back from the row so that the microseconds survive (a JavaScript time keeps
 * milliseconds), and registers the `message` signal on both channels (docs/07 §4.5). The signal
 * holds IDs only, never the text.
 *
 * The photos of a message (chat part C5; 04a §14.5 "Photos"): `photo_count` is the number of them, and
 * right after the insert, before the times move, they are attached in the order given
 * (`attachPhotos`). The caller has claimed them already (`claimPhotos`, which keeps the files and
 * locks their rows) and has answered a retry before that, so a message with photos never meets the
 * conflict below: a retry that reached it with photos would leave them kept and unsent, and is a bug.
 * A message of photos alone has no text: `body` is null.
 *
 * A new message also sends the check of a reply email for the other side, the side to tell
 * (`messaging.message_waiting`, docs/06 §13.8 "Reply emails"; chat part C4), to run after the wait
 * of [Assumption A-73]. The queue is `stately` and the key names the conversation and that side,
 * so while a check waits the send is refused and returns null, which is expected and no error:
 * the waiting check covers this message too. The row lock above is held, so the key adds no new
 * wait (docs/03 §9 "Queue policies"). The job holds IDs only. A retry and an item card, which
 * does not come through here, send none.
 */

/*
 * The `created_at` of a new message or card of the conversation bound to it (docs/04a §14.5 "A
 * backward clock step"). The clock alone could put it before the newest row, and the times that
 * then move to it would break `conversations_last_message_check`. `GREATEST` ignores the null of a
 * conversation without a row. The maximum is one probe of
 * `conversation_messages_conversation_idx`. The step is a millisecond, the unit in which a time
 * leaves the API, so the screens order the rows and place "Seen" as the database does. It holds
 * only under the conversation's row lock.
 */
export const NEXT_CREATED_AT = `GREATEST(clock_timestamp(),
  (SELECT max(created_at) + interval '1 millisecond'
     FROM conversation_messages WHERE conversation_id = ?))`

// The statements are fixed text, one per side: no column name is ever built from a value.
const MOVE_TIMES: Record<MessageAuthorSide, string> = {
  customer: `UPDATE conversations c
     SET last_message_at = m.created_at,
         last_customer_message_at = m.created_at,
         customer_read_at = m.created_at
    FROM conversation_messages m
   WHERE m.id = ? AND m.conversation_id = c.id AND c.id = ?`,
  shop: `UPDATE conversations c
     SET last_message_at = m.created_at,
         last_shop_message_at = m.created_at,
         shop_read_at = m.created_at,
         shop_marked_unread_at = NULL
    FROM conversation_messages m
   WHERE m.id = ? AND m.conversation_id = c.id AND c.id = ?`,
}

export type NewMessage = {
  side: MessageAuthorSide
  // Null for a guest's message: a guest has no user (docs/04a §14.5, `conversation_messages_author_check`).
  authorUserId: string | null
  clientMessageId: string
  // Null for a message of photos alone (chat part C5): the CHECK asks for a text or a photo.
  body: string | null
  // The photos, in the order they show, which the caller has claimed (`claimPhotos`); none by default.
  photoIds?: readonly string[]
  // The request that wrote it, for the check's envelope (docs/09 §7.4).
  requestId?: string | null
}

/*
 * The ID of the message of `conversationId` that holds `clientMessageId`, or null: the answer of a
 * retry, which every send gives before it looks at a photo, the shop's status or anything else.
 * The caller holds the conversation's row, so no other message can take the key meanwhile.
 */
export async function messageHolding(
  trx: TransactionClientContract,
  conversationId: string,
  clientMessageId: string
): Promise<string | null> {
  const row: { id: string } | null = await trx
    .from('conversation_messages')
    .where({ conversation_id: conversationId, client_message_id: clientMessageId })
    .select('id')
    .first()
  return row ? row.id : null
}

export async function appendMessage(
  trx: TransactionClientContract,
  conversation: { id: string; shopId: string },
  message: NewMessage
): Promise<{ created: boolean; messageId: string }> {
  const locked: { shop_id: string } | null = await trx
    .from('conversations')
    .where('id', conversation.id)
    .forUpdate()
    .select('shop_id')
    .first()
  // The caller found the conversation just before, in its own scope, so a miss or another shop is a bug.
  if (!locked || locked.shop_id !== conversation.shopId) {
    throw new InvariantViolation('the conversation of a new message is not the one locked')
  }

  const photoIds = message.photoIds ?? []
  const inserted = (await trx
    .knexQuery()
    .table('conversation_messages')
    .insert({
      conversation_id: conversation.id,
      shop_id: locked.shop_id,
      author_side: message.side,
      author_user_id: message.authorUserId,
      kind: 'message',
      body: message.body,
      client_message_id: message.clientMessageId,
      photo_count: photoIds.length,
      created_at: trx.knexRawQuery(NEXT_CREATED_AT, [conversation.id]),
    })
    .onConflict(['conversation_id', 'client_message_id'])
    .ignore()
    .returning('id')) as { id: string }[]
  const row: { id: string } | undefined = inserted[0]

  if (!row) {
    // A retry is answered before the photos are claimed, so photos here would stay kept and unsent.
    if (photoIds.length > 0) {
      throw new InvariantViolation('a message with photos met the key of a retry')
    }
    const first = await messageHolding(trx, conversation.id, message.clientMessageId)
    // The key conflicted, so a row holds it, and the lock keeps a purge from deleting it meanwhile.
    if (!first) throw new InvariantViolation('a message key conflicted, but no message holds it')
    return { created: false, messageId: first }
  }

  await attachPhotos(trx, conversation, message.side, row.id, photoIds)
  await trx.rawQuery(MOVE_TIMES[message.side], [row.id, conversation.id])
  const toTell = message.side === 'customer' ? 'shop' : 'customer'
  await sendJob(
    trx,
    'messaging.message_waiting',
    {
      conversation_id: conversation.id,
      side: toTell,
      request_id: message.requestId ?? null,
      causation_id: null,
    },
    { singletonKey: waitingCheckKey(conversation.id, toTell), startAfter: WAITING_DELAY_SECONDS }
  )
  const signal = { type: 'message', conversation_id: conversation.id, message_id: row.id }
  broadcastAfterCommit(trx, shopInboxChannel(locked.shop_id), signal)
  broadcastAfterCommit(trx, conversationChannel(conversation.id), signal)
  return { created: true, messageId: row.id }
}
