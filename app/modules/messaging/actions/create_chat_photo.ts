import db from '@adonisjs/lucid/services/db'
import { DomainError } from '#exceptions/domain_error'
import {
  insertUpload,
  signUpload,
  type MediaUpload,
} from '#modules/media/actions/create_media_upload'
import type { ImageMimeType } from '#modules/media/queries'
import { assertCustomerMayWrite, assertNotBlocked } from '#modules/messaging/internal/blocks'
import { chatSideOf, conversationInScope, type ConversationScope } from '#modules/messaging/queries'
import { rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import { withTx } from '#modules/platform/tx'
import { shopIsActive } from '#modules/shops/queries'

/*
 * `createChatPhoto` and `createShopChatPhoto` (docs/06 §13.8 "Photos"; 04a §7.13, §14.10; 07 TM-16;
 * 01 AC-FR-SHOP-015-3; chat part C5, proposed): one side of an existing conversation starts the
 * upload of one photo for a message to come. Not ⚷ (06 §7.7): a repeat starts another upload. The
 * controller has checked the caller (a guest's call limit and the 401, or the shop's permission and
 * the gate `messages_reply`), the chat switch, the query and the body; this action checks and writes,
 * in the order of 06 §13.8 "Order of checks on an upload":
 *
 * 1. The conversation is in the caller's scope (a plain read, `conversationInScope`, with no row
 *    lock: an upload takes the conversation over from nobody and moves none of its columns), else
 *    404 `NOT_FOUND` with the body of an unknown ID (T-SEC-006, T-SEC-046, T-SEC-001). A
 *    conversation that left the caller between this read and the two rows below only leaves a
 *    photo of its customer side that the caller can no longer reach, and the clean-up deletes it
 *    after its time.
 * 2. On the customer's side, its shop is `active`, else 403 `SHOP_NOT_ACTIVE` without the status
 *    and the mode, which a customer may not learn. The shop's own side asked the gate already.
 * 3. No block (chat part C6), else 403 `CHAT_BLOCKED` with `blocked_by`: of either side on this
 *    conversation, and on the customer's side none of the shop's on another of theirs with it
 *    (`assertCustomerMayWrite`). It comes before the limits, so a refused upload takes no point. No
 *    row lock is held here, unlike a send's: a block that lands between this read and the rows
 *    below only leaves an unsent photo, which the send refuses and the clean-up deletes.
 * 4. `chat_photo`, for this side of this conversation, whoever of the side uploads, and for a guest
 *    `chat_photo_guest`, over all the browser's chats (429, 06 §9.1, [Assumption A-74]). They come
 *    after the scope, so nobody uses up the uploads of a chat they do not reach, and before the
 *    URL is signed and anything is written. No point goes back, whatever happens next: they count
 *    uploads started. The limiter's store takes a connection of its own, so they are taken outside
 *    the transaction (as the guest start's are).
 * 5. `signUpload`: the photo's ID and a presigned PUT for its one key, `chat-uploads/<shop_id>/<id>`,
 *    valid 10 minutes, the type bound into the signature (07 TM-16); 503 when the store cannot
 *    sign, with nothing written. Outside any transaction (T-ARCH-003).
 * 6. One short transaction. It locks the conversation's row `FOR KEY SHARE` first, the lock its
 *    foreign key takes anyway, which only a delete of the chat and the few writers that lock it
 *    `FOR UPDATE` wait for: a chat that the nightly clean-up deleted since step 1 is 404
 *    `NOT_FOUND` (04a §14.4), and its insert below would fail on that key. Then the two rows: the
 *    `media_assets` row of kind `chat_image`, `pending_upload`, with its `delete_after`
 *    (`insertUpload`), and the `conversation_photos` row of the caller's side, with the
 *    conversation's shop, copied from its row and never from input. `uploaded_by` is the signed-in
 *    user or the member; a guest has none.
 *
 * It sends no signal and writes no audit row. The photo is no part of any message until a send
 * names it (`photo_ids`); `started_visitor_id` and every taking-over rule are left alone, since the
 * send takes a chat over (07 §4.6 "What a write through a link does").
 */
export type CreateChatPhotoCommand = {
  // The customer's scope for the customer's side, the shop's (from the seller context) for the shop's.
  scope: ConversationScope
  conversationId: string
  mime: ImageMimeType
  bytes: number
  // The signed-in user or the member who starts it; null for a guest.
  uploadedBy: string | null
  // The hash of a guest browser's `dn_chat` token, for `chat_photo_guest`; null for any other caller.
  guestTokenHash: Buffer | null
  requestId: string | null
}

const HOLD_CONVERSATION = `SELECT id FROM conversations WHERE id = ? AND shop_id = ? FOR KEY SHARE`

export async function createChatPhoto(command: CreateChatPhotoCommand): Promise<MediaUpload> {
  const side = chatSideOf(command.scope)
  const conversation = await conversationInScope(command.scope, command.conversationId)
  if (!conversation) throw new DomainError('NOT_FOUND')
  if ('customer' in command.scope) {
    if (!(await shopIsActive(conversation.shopId))) throw new DomainError('SHOP_NOT_ACTIVE')
    await assertCustomerMayWrite(db.connection(), command.scope.customer, conversation)
  } else {
    assertNotBlocked(conversation, 'shop')
  }

  await rateLimiter('chat_photo').consume(rateLimitKey('chat_photo', conversation.id, side))
  if (command.guestTokenHash) {
    await rateLimiter('chat_photo_guest').consume(
      rateLimitKey('chat_photo_guest', command.guestTokenHash.toString('hex'))
    )
  }

  const { id, key, upload } = await signUpload(
    { shopId: conversation.shopId, kind: 'chat_image', mime: command.mime },
    { requestId: command.requestId }
  )
  const asset = await withTx(async (trx) => {
    const held: { rows: { id: string }[] } = await trx.rawQuery(HOLD_CONVERSATION, [
      conversation.id,
      conversation.shopId,
    ])
    if (held.rows.length === 0) throw new DomainError('NOT_FOUND')
    const row = await insertUpload(trx, {
      id,
      key,
      shopId: conversation.shopId,
      kind: 'chat_image',
      mime: command.mime,
      bytes: command.bytes,
      uploadedBy: command.uploadedBy,
    })
    await trx.table('conversation_photos').insert({
      media_asset_id: id,
      conversation_id: conversation.id,
      shop_id: conversation.shopId,
      side,
    })
    return row
  })
  return { asset, upload }
}
