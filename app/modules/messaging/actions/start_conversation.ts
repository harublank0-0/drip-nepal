import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { chatProductOfShop } from '#modules/catalog/queries'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
import type { ConversationStartedFrom } from '#modules/messaging/domain/vocabularies'
import { whereCustomer } from '#modules/messaging/internal/customer_scope'
import { appendMessage } from '#modules/messaging/internal/messages'
import { customerShopOrderRef } from '#modules/orders/queries'
import { withTx } from '#modules/platform/tx'
import { shopIdBySlug, shopIsActive } from '#modules/shops/queries'

/*
 * `startConversation` (docs/06 §13.8; 04a §14.4, §14.5; 01 FR-SHOP-015, 02 J-21;
 * chat part C2): a signed-in customer asks an `active` shop, in a new
 * conversation or in the newest one they already have with it. Not ⚷ (06 §7.7):
 * the `client_message_id` makes a retry safe. The controller has checked the
 * user, the chat switch and the body; this action checks what needs the database,
 * in this order. The customer is a `ChatCustomer`, and the retry's lookup and the
 * newest conversation are read through `whereCustomer` (docs/07 §4.6); until a guest
 * can start a conversation (chat part C3) the controller refuses one, and the action
 * takes only a signed-in user:
 *
 * 1. The shop by its current slug, in any status, else 404 `NOT_FOUND`.
 * 2. A retry: a plain read for a message with this `client_message_id` in the
 *    customer's conversations with that shop. Found, it is the answer (`created`
 *    false), and nothing is written or sent, whatever has changed since the first
 *    call: the shop's status, the product's listing or the shop order (06 §13.8).
 * 3. The shop is `active`, else the same 404, as the storefront answers for a
 *    shop it does not show.
 * 4. The item, which must agree with the entry point (`product` with a product,
 *    `order` with a shop order, `cart` and `checkout` with none; a bug of the
 *    caller otherwise, since the controller refuses the others with 422). A
 *    product must be listed in that shop (`chatProductOfShop`), else 422 on
 *    `item.product_public_id`. A shop order must be one of the caller's own
 *    orders, in that shop, that the shop can see (`customerShopOrderRef`, 07 §5.2
 *    rule 0), else 404 with the body of an unknown number (T-SEC-006).
 *    The reads run before the transaction: a card shows live values when it
 *    is read, and the composite keys of `conversation_messages` refuse a product
 *    or shop order of another shop whatever happens in between.
 * 5. One transaction. An advisory lock on the pair (shop, customer) first, so
 *    two starts at once make one conversation (04a §14.4 "Locks"); then the
 *    customer's newest conversation with the shop, locked `FOR UPDATE`, reused
 *    (`created` false, `started_from` untouched), or a new one made with
 *    `started_from` the entry point (`created` true). In a reused conversation a
 *    `client_message_id` it already holds returns that first message and writes
 *    nothing, not even a card: the read of step 2 cannot see a first call that
 *    has not committed, so two identical starts at once meet here. Else the item
 *    card goes in before the message, unless the conversation's latest card is
 *    the same product or shop order, and then the message (`appendMessage`: the
 *    times, the read mark and the signals).
 *
 * `created` says whether the conversation is new (201) or reused (200), whether
 * or not a message was added. The controller reads the message to answer it.
 */
export type EntryPoint = ConversationStartedFrom
export type ChatItemInput =
  | { type: 'product'; productPublicId: string }
  | { type: 'order'; shopOrderNumber: string }

export type StartConversationCommand = {
  customer: ChatCustomer
  shopSlug: string
  entryPoint: EntryPoint
  item: ChatItemInput | null
  clientMessageId: string
  body: string
}

type ItemRef = { kind: 'product'; productId: string } | { kind: 'order'; shopOrderId: string }

async function resolveItem(
  command: StartConversationCommand,
  userId: string,
  shopId: string
): Promise<ItemRef | null> {
  const { entryPoint, item } = command
  if (entryPoint === 'product' && item?.type === 'product') {
    const product = await chatProductOfShop(shopId, item.productPublicId)
    if (!product) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Some fields need attention.',
        errors: [
          {
            field: 'item.product_public_id',
            code: 'not_listed',
            message: 'This product is not for sale in this shop.',
          },
        ],
      })
    }
    return { kind: 'product', productId: product.productId }
  }
  if (entryPoint === 'order' && item?.type === 'order') {
    const order = await customerShopOrderRef(userId, shopId, item.shopOrderNumber)
    if (!order) throw new DomainError('NOT_FOUND')
    return { kind: 'order', shopOrderId: order.shopOrderId }
  }
  if ((entryPoint === 'cart' || entryPoint === 'checkout') && item === null) return null
  throw new InvariantViolation('the item of a new conversation does not agree with its entry point')
}

// Whether the conversation's newest card is this product or shop order (a card is a row of kind `item`).
async function latestCardIs(trx: TransactionClientContract, conversationId: string, item: ItemRef) {
  const latest: { product_id: string | null; shop_order_id: string | null } | null = await trx
    .from('conversation_messages')
    .where({ conversation_id: conversationId, kind: 'item' })
    .orderBy([
      { column: 'created_at', order: 'desc' },
      { column: 'id', order: 'desc' },
    ])
    .select('product_id', 'shop_order_id')
    .first()
  if (!latest) return false
  return item.kind === 'product'
    ? latest.product_id === item.productId
    : latest.shop_order_id === item.shopOrderId
}

/*
 * An item card, just before its message and in the same transaction (04a §14.5): it holds one
 * reference and nothing else, moves no time and sends no signal. The shop is the locked
 * conversation's, and the composite keys refuse a product or shop order of another shop.
 */
async function addCard(
  trx: TransactionClientContract,
  conversation: { id: string; shopId: string },
  userId: string,
  item: ItemRef
) {
  await trx
    .knexQuery()
    .table('conversation_messages')
    .insert({
      conversation_id: conversation.id,
      shop_id: conversation.shopId,
      author_side: 'customer',
      author_user_id: userId,
      kind: 'item',
      product_id: item.kind === 'product' ? item.productId : null,
      shop_order_id: item.kind === 'order' ? item.shopOrderId : null,
    })
}

/*
 * The message a retry of this start asks for: one with its `client_message_id` in any of the
 * customer's conversations with the shop (C2 keeps one per pair; C3 may give a pair two), or
 * null. `conversations_customer_idx` finds the customer's conversations, of which the shop's are
 * kept, and `conversation_messages_client_key` the message in each.
 */
async function repeatedStart(
  shopId: string,
  command: StartConversationCommand
): Promise<{ conversationId: string; messageId: string } | null> {
  const query = db
    .from('conversation_messages as m')
    .join('conversations as c', 'c.id', 'm.conversation_id')
    .where('c.shop_id', shopId)
    .where('m.client_message_id', command.clientMessageId)
  whereCustomer(query, command.customer, 'c')
  const row: { id: string; conversation_id: string } | null = await query
    .select('m.id', 'm.conversation_id')
    .first()
  return row ? { conversationId: row.conversation_id, messageId: row.id } : null
}

export async function startConversation(
  command: StartConversationCommand
): Promise<{ created: boolean; conversationId: string; messageId: string }> {
  const { customer } = command
  if (customer.kind !== 'user') {
    throw new InvariantViolation('only a signed-in customer starts a conversation')
  }
  const userId = customer.userId
  const shopId = await shopIdBySlug(command.shopSlug)
  if (!shopId) throw new DomainError('NOT_FOUND')
  const retried = await repeatedStart(shopId, command)
  if (retried) return { created: false, ...retried }
  if (!(await shopIsActive(shopId))) throw new DomainError('NOT_FOUND')
  const item = await resolveItem(command, userId, shopId)

  return withTx(async (trx) => {
    await trx.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
      `chat:start:${shopId}:${userId}`,
    ])
    // The index `conversations_customer_idx` serves this: the customer's newest first.
    const own = trx.from('conversations').where('shop_id', shopId)
    whereCustomer(own, customer)
    const newest: { id: string; shop_id: string } | null = await own
      .orderBy([
        { column: 'last_message_at', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .forUpdate()
      .select('id', 'shop_id')
      .first()

    let conversation: { id: string; shopId: string }
    if (newest) {
      conversation = { id: newest.id, shopId: newest.shop_id }
      const repeated: { id: string } | null = await trx
        .from('conversation_messages')
        .where({ conversation_id: newest.id, client_message_id: command.clientMessageId })
        .select('id')
        .first()
      if (repeated) {
        return { created: false, conversationId: newest.id, messageId: repeated.id }
      }
      if (item && !(await latestCardIs(trx, newest.id, item))) {
        await addCard(trx, conversation, userId, item)
      }
    } else {
      // Both times start equal (`conversations_last_message_check`), and the first message,
      // appended below, moves them to its own `created_at`.
      const now = trx.knexRawQuery('now()')
      const inserted = (await trx
        .knexQuery()
        .table('conversations')
        .insert({
          shop_id: shopId,
          customer_user_id: userId,
          started_from: command.entryPoint,
          last_message_at: now,
          last_customer_message_at: now,
        })
        .returning(['id', 'shop_id'])) as { id: string; shop_id: string }[]
      conversation = { id: inserted[0].id, shopId: inserted[0].shop_id }
      if (item) await addCard(trx, conversation, userId, item)
    }

    const message = await appendMessage(trx, conversation, {
      side: 'customer',
      authorUserId: userId,
      clientMessageId: command.clientMessageId,
      body: command.body,
    })
    return {
      created: newest === null,
      conversationId: conversation.id,
      messageId: message.messageId,
    }
  })
}
